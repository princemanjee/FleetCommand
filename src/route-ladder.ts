// Cheaper routes by proof (task P29.SS4.SH1.T1; spec .scratch/orchestration-layers/spec.md section 8, D33). A
// template may list `routes`, most capable first. In `step-down` mode three accepted Tasks in a row whose proof held
// move it one step down; a rejected or failed Task moves it one step up. `fixed` and `owner` never step.
//
// The record is the plan's, so it travels between machines and every one of them works out the same step: dispatch
// marks the Task with its template and route (`route_run`), the accept or reject leaves the verdict on it
// (`route_verdict`), and a mode change is a key of the plan (`route_mode_<slug>`). Each is a key of its own, which the
// plan merge takes by itself. Nothing is stored beside the plan and nothing asks another machine.

import { existsSync } from "node:fs";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import {
  type Plan,
  type PlanItem,
  readPlan,
  updatePlan,
} from "./plan-store.ts";

export type RouteMode = "step-down" | "fixed" | "owner";

/** Proven passes in a row that move a template one step down. */
export const PASSES_TO_STEP = 3;

/** What `fixed` runs: the rank's row of the rule pack section 13 table. */
export const FIXED_ROUTES: Readonly<Record<string, string>> = {
  orchestrator: "claude-code:opus",
  machine: "claude-code:opus",
  "first-mate": "claude-code:opus",
  admiral: "claude-code:opus",
  commodore: "claude-code:opus",
  captain: "claude-code:opus",
  commander: "claude-code:sonnet",
  lieutenant: "claude-code:haiku",
};

/** One Task's verdict. `unproven` is an accept whose proof did not hold or was not there. */
export interface LadderEntry {
  task: string;
  result: "pass" | "fail" | "unproven";
  route: string;
  at: string;
}

export interface LadderState {
  mode: RouteMode;
  /** The route set with `fleetctl agent template route`, used in `owner` mode. */
  owner?: string;
  /** Index into the template's `routes`. */
  step: number;
  /** Proven passes in a row toward the next step down. */
  passes: number;
  record: LadderEntry[];
}

/** What dispatch leaves on a Task. `counts` is false for a start that named another route or a prepared model. */
export interface RouteRun {
  template: string;
  route: string;
  at: string;
  counts: boolean;
}

/** What a Task came to on the route it ran; the first verdict stays. */
export type RouteVerdict = LadderEntry & { template: string };

/** One change of a template's mode, with the owner's route when it is `owner`. */
export interface ModeChange {
  at: string;
  mode: RouteMode;
  owner?: string;
}

type Marked = PlanItem & {
  route_run?: RouteRun;
  route_verdict?: RouteVerdict;
};
const modeKey = (slug: string): string => `route_mode_${slug}`;
const modeChanges = (plan: Plan | undefined, slug: string): ModeChange[] =>
  (plan as unknown as Record<string, ModeChange[] | undefined> | undefined)?.[
    modeKey(slug)
  ] ?? [];

export interface LadderOptions {
  platform?: Platform;
  home?: string;
}

/** `class:model`, split at the first colon. Undefined when it is not of that shape. */
export function parseRoute(
  route: string,
): { class: string; model: string } | undefined {
  const at = route.indexOf(":");
  if (at <= 0 || at === route.length - 1) return undefined;
  return { class: route.slice(0, at), model: route.slice(at + 1) };
}

export const newState = (): LadderState => ({
  mode: "step-down",
  step: 0,
  passes: 0,
  record: [],
});

/** The step in force: a ladder that was shortened keeps the template on its new bottom. */
const stepIn = (state: LadderState, routes: readonly string[]): number =>
  Math.max(0, Math.min(state.step, routes.length - 1));

/** The state after one more verdict. Only `step-down` with a ladder moves; every mode keeps the record. */
export function applyVerdict(
  state: LadderState,
  routes: readonly string[],
  entry: LadderEntry,
): LadderState {
  const next = { ...state, record: [...state.record, entry] };
  if (state.mode !== "step-down" || routes.length === 0) return next;
  let step = stepIn(state, routes);
  let passes = 0;
  if (entry.result === "fail") step = Math.max(0, step - 1);
  else if (entry.result === "pass") {
    passes = state.passes + 1;
    if (passes >= PASSES_TO_STEP) {
      step = Math.min(routes.length - 1, step + 1);
      passes = 0;
    }
  }
  return { ...next, step, passes };
}

const recordsOf = (root: string, o: LadderOptions): readonly LedgerRecord[] => {
  const file = ledgerPath(root, o);
  return existsSync(file) ? readLedger(file).records : [];
};

/**
 * The verdicts of the `failed` reports in this machine's ledger that the plan does not hold yet: the ledger does not
 * travel, so the next dispatch here puts them on the plan (`markRun`).
 */
function failures(
  items: readonly Marked[],
  records: readonly LedgerRecord[],
): Map<string, RouteVerdict> {
  const open = new Map<string, RouteRun>();
  for (const i of items)
    if (i.route_run?.counts === true && i.route_verdict === undefined)
      open.set(i.id, i.route_run);
  const out = new Map<string, RouteVerdict>();
  for (const r of records) {
    if (r.kind !== "ship.report" || r.data?.state !== "failed") continue;
    const task = r.actor?.replace(/^cmd-/, "") ?? "";
    const run = open.get(task);
    if (run === undefined || r.ts < run.at || out.has(task)) continue;
    out.set(task, {
      task,
      result: "fail",
      template: run.template,
      route: run.route,
      at: r.ts,
    });
  }
  return out;
}

/**
 * What an accept or a reject puts on the Task, to be spread into it: nothing when the Task did not run a counted route
 * or has a verdict already. An accept is a pass only when the last look at its proof here held.
 */
export function verdictMark(
  root: string,
  item: PlanItem,
  verdict: "accept" | "reject",
  at: string,
  o: LadderOptions = {},
): { route_verdict?: RouteVerdict } {
  const { route_run: run, route_verdict: had } = item as Marked;
  if (run?.counts !== true || had !== undefined) return {};
  let result: LadderEntry["result"] = "fail";
  if (verdict === "accept") {
    let held = false;
    for (const r of recordsOf(root, o)) {
      if (r.data?.task !== item.id) continue;
      if (r.kind === "task.proof_checked") held = r.data.held === true;
      else if (r.kind === "task.proof_passed_over") held = false;
    }
    result = held ? "pass" : "unproven";
  }
  return {
    route_verdict: {
      task: item.id,
      result,
      template: run.template,
      route: run.route,
      at,
    },
  };
}

/**
 * A template's state, worked out from the plan: every verdict and mode change in the order given. Undefined for a
 * template with no `routes` whose mode was never set: it runs as it always did.
 */
export function ladderState(
  root: string,
  slug: string,
  routes: readonly string[],
  o: LadderOptions = {},
): LadderState | undefined {
  const plan = readPlan(root, o);
  const changes = modeChanges(plan, slug);
  if (routes.length === 0 && changes.length === 0) return undefined;
  const items = (plan?.items ?? []) as Marked[];
  const local = failures(items, recordsOf(root, o));
  const verdicts = items.flatMap((i) => {
    const v = i.route_verdict ?? local.get(i.id);
    return v?.template === slug ? [{ ...v, task: i.id }] : [];
  });
  let state = newState();
  const events = [...changes, ...verdicts].sort((a, b) =>
    a.at.localeCompare(b.at),
  );
  for (const e of events)
    if ("mode" in e)
      state = { ...state, passes: 0, mode: e.mode, owner: e.owner };
    else {
      const { template: _, ...entry } = e;
      state = applyVerdict(state, routes, entry);
    }
  return state;
}

/** Put a started run on its Task, and with it the failures this machine knows of. */
export async function markRun(
  root: string,
  task: string,
  run: Omit<RouteRun, "at">,
  o: LadderOptions = {},
): Promise<void> {
  const records = recordsOf(root, o);
  await updatePlan(root, o, (current) => {
    if (current === undefined) return { plan: undefined, result: null };
    const items = current.items as Marked[];
    // Only a Task of a template with a ladder or a mode is ever marked.
    if (
      !run.counts &&
      items.find((i) => i.id === task)?.route_run === undefined
    )
      return { plan: undefined, result: null };
    const failed = failures(items, records);
    const at = new Date().toISOString();
    return {
      plan: {
        ...current,
        items: items.map((i) => {
          const verdict = failed.get(i.id);
          const next =
            verdict === undefined ? i : { ...i, route_verdict: verdict };
          return i.id === task ? { ...next, route_run: { ...run, at } } : next;
        }),
      },
      result: null,
    };
  });
}

/**
 * Set the owner's route (mode `owner`), or switch to `step-down` or `fixed`. The step is kept and the passes toward
 * the next one start over.
 */
export async function setRouteMode(
  root: string,
  slug: string,
  change: { owner: string } | { mode: "step-down" | "fixed" },
  o: LadderOptions = {},
): Promise<void> {
  await updatePlan(root, o, (current) => {
    if (current === undefined)
      throw new Error("this project has no plan to keep the route mode in");
    const next: ModeChange = {
      at: new Date().toISOString(),
      ...("owner" in change
        ? { mode: "owner", owner: change.owner }
        : { mode: change.mode }),
    };
    return {
      plan: {
        ...current,
        [modeKey(slug)]: [...modeChanges(current, slug), next],
      } as Plan,
      result: null,
    };
  });
}

/** The route in force and why, or undefined when the template's own class and model stand. */
export function routeInForce(
  state: LadderState,
  routes: readonly string[],
  rank: string,
): { route: string; why: string } | undefined {
  if (state.mode === "owner" && state.owner !== undefined)
    return {
      route: state.owner,
      why: "owner mode: the route set with fleetctl agent template route",
    };
  if (state.mode === "fixed") {
    const route = FIXED_ROUTES[rank];
    return route === undefined
      ? undefined
      : {
          route,
          why: `fixed mode: the ${rank} row of the rule pack section 13 table`,
        };
  }
  if (routes.length === 0) return undefined;
  const step = stepIn(state, routes);
  const toward =
    step === routes.length - 1
      ? "the bottom step"
      : `${state.passes} of ${PASSES_TO_STEP} proven passes toward the next step down`;
  return {
    route: routes[step] as string,
    why: `step-down mode: step ${step + 1} of ${routes.length} of the ladder, ${toward}`,
  };
}

/** What `fleetctl agent template show` says of a template's route, one line each. */
export function ladderLines(
  state: LadderState,
  routes: readonly string[],
  rank: string,
): string[] {
  const now = routeInForce(state, routes, rank);
  const count = (r: LadderEntry["result"]) =>
    state.record.filter((e) => e.result === r).length;
  return [
    `route mode: ${state.mode}`,
    `ladder: ${routes.length === 0 ? "none" : routes.map((r, i) => `${i + 1}. ${r}`).join(", ")}`,
    `current step: ${routes.length === 0 ? "none" : `${stepIn(state, routes) + 1} of ${routes.length}`}`,
    now === undefined
      ? "route in force: the template's own class and model"
      : `route in force: ${now.route} (${now.why})`,
    `record: ${count("pass")} passed, ${count("fail")} failed, ${count("unproven")} accepted without a proof that held`,
    "a dispatch with --class, --model or a prepared model uses what it names instead, and does not count",
    ...state.record.map(
      (e) => `  ${e.task}: ${e.result} on ${e.route}, ${e.at}`,
    ),
  ];
}
