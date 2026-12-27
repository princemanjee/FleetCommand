// Cheaper routes by proof (task P29.SS4.SH1.T1; spec .scratch/orchestration-layers/spec.md section 8, D33). A
// template may list `routes`, most capable first. In `step-down` mode three accepted Tasks in a row whose proof held
// move it one step down; a rejected or failed Task moves it one step up. `fixed` and `owner` never step. The state is
// kept in the plan home's `.fleet/route-ladder.json` and brought up to date from the ledger when it is read, so an
// accept writes nothing for it. Standard library plus the ledger and paths.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";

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

export interface LadderFile {
  schema_version: 1;
  templates: Record<string, LadderState>;
}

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

/**
 * The verdicts the ledger holds on Tasks dispatched on this template's route (`route_ladder` on the dispatch), in the
 * order they were given, the first one of each Task only. A dispatch that named another route is left out.
 */
export function ledgerVerdicts(
  records: readonly LedgerRecord[],
  slug: string,
  counted: ReadonlySet<string>,
): LadderEntry[] {
  const runs = new Map<string, { route: string; held: boolean }>();
  const done = new Set(counted);
  const out: LadderEntry[] = [];
  for (const r of records) {
    const d = r.data ?? {};
    const task =
      typeof d.task === "string"
        ? d.task
        : r.kind === "ship.report"
          ? r.actor?.replace(/^cmd-/, "")
          : undefined;
    if (task === undefined) continue;
    if (r.kind === "ship.dispatch") {
      if (d.template === slug && d.route_ladder === true)
        runs.set(task, { route: `${d.class}:${d.model}`, held: false });
      else runs.delete(task);
      continue;
    }
    const run = runs.get(task);
    if (run === undefined) continue;
    let result: LadderEntry["result"] | undefined;
    if (r.kind === "task.proof_checked") run.held = d.held === true;
    else if (r.kind === "task.proof_passed_over") run.held = false;
    else if (r.kind === "task.accepted")
      result = run.held ? "pass" : "unproven";
    else if (r.kind === "task.rejected") result = "fail";
    else if (r.kind === "ship.report" && d.state === "failed") result = "fail";
    if (result === undefined || done.has(task)) continue;
    done.add(task);
    out.push({ task, result, route: run.route, at: r.ts });
  }
  return out;
}

export function ladderPath(root: string, o: LadderOptions = {}): string {
  const platform = o.platform ?? (process.platform as Platform);
  return joinPath(
    { platform, home: o.home },
    root,
    ".fleet",
    "route-ladder.json",
  );
}

/** The record file; empty when there is none. A file that cannot be read is an error, so it is never written over. */
export function readLadderFile(
  root: string,
  o: LadderOptions = {},
): LadderFile {
  const file = ladderPath(root, o);
  if (!existsSync(file)) return { schema_version: 1, templates: {} };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as LadderFile;
    if (typeof raw.templates === "object" && raw.templates !== null) return raw;
  } catch {
    // said below
  }
  throw new Error(
    `${file} cannot be read as the route record; repair or remove it`,
  );
}

function save(
  root: string,
  slug: string,
  state: LadderState,
  o: LadderOptions,
): void {
  const file = ladderPath(root, o);
  const all = readLadderFile(root, o);
  all.templates[slug] = state;
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(all, null, 2)}\n`);
  renameSync(tmp, file);
}

/**
 * A template's state, brought up to date with the ledger and saved. Undefined for a template with no `routes` whose
 * mode was never set: nothing is kept for it and it runs as it always did.
 */
export function syncLadder(
  root: string,
  slug: string,
  routes: readonly string[],
  o: LadderOptions = {},
): LadderState | undefined {
  const kept = readLadderFile(root, o).templates[slug];
  if (kept === undefined && routes.length === 0) return undefined;
  let state = kept ?? newState();
  const file = ledgerPath(root, o);
  const fresh = existsSync(file)
    ? ledgerVerdicts(
        readLedger(file).records,
        slug,
        new Set(state.record.map((e) => e.task)),
      )
    : [];
  for (const entry of fresh) state = applyVerdict(state, routes, entry);
  if (kept === undefined || fresh.length > 0) save(root, slug, state, o);
  return state;
}

/**
 * Set the owner's route (mode `owner`), or switch to `step-down` or `fixed`. What the ledger holds is counted under
 * the old mode first; the step is kept and the passes toward the next one start over.
 */
export function setRouteMode(
  root: string,
  slug: string,
  routes: readonly string[],
  change: { owner: string } | { mode: "step-down" | "fixed" },
  o: LadderOptions = {},
): LadderState {
  const state = syncLadder(root, slug, routes, o) ?? newState();
  const next: LadderState = {
    ...state,
    passes: 0,
    ...("owner" in change
      ? { mode: "owner", owner: change.owner }
      : { mode: change.mode }),
  };
  save(root, slug, next, o);
  return next;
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
