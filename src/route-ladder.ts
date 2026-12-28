// Cheaper routes by proof (task P29.SS4.SH1.T1; spec .scratch/orchestration-layers/spec.md section 8, D33). A
// template may list `routes`, most capable first. In `step-down` mode three accepted Tasks in a row whose proof held
// move it one step down; a rejected or failed Task moves it one step up. `fixed` and `owner` never step.
//
// The record is the plan's, so it travels between machines and every one of them works out the same step. It is kept
// in an item's `detail`, which every version carries: dispatch marks the Task with its template and route
// (`route_run`), the accept or reject leaves the verdict on it (`route_verdict`), and the mode changes are a list on
// the plan's first item (`route_modes`). Nothing is stored beside the plan and nothing asks another machine.
// src/plan-store.ts imports this file, so this one loads it only inside the functions that write.

import { existsSync } from "node:fs";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import type { Plan, PlanItem } from "./plan-store.ts";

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

const RUN = "route_run";
const VERDICT = "route_verdict";
const MODES = "route_modes";

const listOf = (i: PlanItem, key: string): string[] | undefined => {
  const v = i.detail?.[key];
  return Array.isArray(v) ? v : undefined;
};

export function runOf(i: PlanItem): RouteRun | undefined {
  const [template, route, at, counts] = listOf(i, RUN) ?? [];
  return template === undefined || route === undefined || at === undefined
    ? undefined
    : { template, route, at, counts: counts === "counts" };
}

export function verdictOf(i: PlanItem): RouteVerdict | undefined {
  const [result, template, route, at] = listOf(i, VERDICT) ?? [];
  return template === undefined || route === undefined || at === undefined
    ? undefined
    : {
        task: i.id,
        result: result as LadderEntry["result"],
        template,
        route,
        at,
      };
}

/** A template's mode changes, wherever a merge of two plans left them. */
const modeChanges = (plan: Plan | undefined, slug: string): ModeChange[] =>
  (plan?.items ?? []).flatMap((i) =>
    (listOf(i, MODES) ?? []).flatMap((line) => {
      const [at = "", of, mode, owner] = line.split("|");
      return of === slug
        ? [{ at, mode: mode as RouteMode, ...(owner ? { owner } : {}) }]
        : [];
    }),
  );

/** The `detail` of an item with one more list, marked as fleetctl's own record. */
const withList = (i: PlanItem, key: string, value: string[]) => ({
  detail: { ...(i.detail ?? {}), [key]: value },
  detail_sources: {
    ...(i.detail_sources ?? {}),
    [key]: "recorded" as const,
  },
});
const runList = (r: RouteRun): string[] => [
  r.template,
  r.route,
  r.at,
  r.counts ? "counts" : "off",
];
const verdictList = (v: RouteVerdict): string[] => [
  v.result,
  v.template,
  v.route,
  v.at,
];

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
  items: readonly PlanItem[],
  records: readonly LedgerRecord[],
): Map<string, RouteVerdict> {
  const open = new Map<string, RouteRun>();
  for (const i of items) {
    const run = runOf(i);
    if (run?.counts === true && verdictOf(i) === undefined) open.set(i.id, run);
  }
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
 * or has a verdict already. An accept is a pass only when the last look at its proof here held. It never throws: the
 * verdict on the Task must go through whatever the ledger is like.
 */
export function verdictMark(
  root: string,
  item: PlanItem,
  verdict: "accept" | "reject",
  at: string,
  o: LadderOptions = {},
): Pick<PlanItem, "detail" | "detail_sources"> {
  try {
    const run = runOf(item);
    if (run?.counts !== true || verdictOf(item) !== undefined) return {};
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
    return withList(
      item,
      VERDICT,
      verdictList({
        task: item.id,
        result,
        template: run.template,
        route: run.route,
        at,
      }),
    );
  } catch {
    return {};
  }
}

/**
 * A template's state, worked out from the plan: every verdict and mode change in the order given. Undefined for a
 * template with no `routes` whose mode was never set: it runs as it always did.
 */
export function ladderState(
  plan: Plan | undefined,
  root: string,
  slug: string,
  routes: readonly string[],
  o: LadderOptions = {},
): LadderState | undefined {
  const changes = modeChanges(plan, slug);
  if (routes.length === 0 && changes.length === 0) return undefined;
  const items = plan?.items ?? [];
  const local = failures(items, recordsOf(root, o));
  const verdicts = items.flatMap((i) => {
    const v = verdictOf(i) ?? local.get(i.id);
    return v?.template === slug ? [v] : [];
  });
  let state = newState();
  // At one time (a verdict and a switch in the same millisecond) the verdict counts first: it was given under the mode before.
  const order = (e: ModeChange | RouteVerdict) => ("mode" in e ? 1 : 0);
  const events = [...changes, ...verdicts].sort(
    (a, b) => a.at.localeCompare(b.at) || order(a) - order(b),
  );
  for (const e of events)
    if ("mode" in e)
      state = {
        ...state,
        passes: 0,
        mode: e.mode,
        owner: "owner" in e ? e.owner : undefined,
      };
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
  const { updatePlan } = await import("./plan-store.ts");
  await updatePlan(root, o, (current) => {
    if (current === undefined) return { plan: undefined, result: null };
    const failed = failures(current.items, records);
    const at = new Date().toISOString();
    return {
      plan: {
        ...current,
        items: current.items.map((i) => {
          const verdict = failed.get(i.id);
          const next =
            verdict === undefined
              ? i
              : { ...i, ...withList(i, VERDICT, verdictList(verdict)) };
          return i.id === task
            ? { ...next, ...withList(next, RUN, runList({ ...run, at })) }
            : next;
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
  const { updatePlan } = await import("./plan-store.ts");
  await updatePlan(root, o, (current) => {
    const first = current?.items[0];
    if (current === undefined || first === undefined)
      throw new Error("this project has no plan to keep the route mode in");
    const line = [
      new Date().toISOString(),
      slug,
      ...("owner" in change ? ["owner", change.owner] : [change.mode]),
    ].join("|");
    return {
      plan: {
        ...current,
        items: current.items.map((i) =>
          i.id === first.id
            ? {
                ...i,
                ...withList(i, MODES, [...(listOf(i, MODES) ?? []), line]),
              }
            : i,
        ),
      },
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
