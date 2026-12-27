// Empty done reports (task P10.SS1.SH1.T189). On 20 Dec 2026 three local-model workers reported done with nothing
// built: their branches changed no file. `fleetctl report done` from a build Task's berth is now refused when the
// berth branch has no committed file change against its base (plan.json left out), with a plain reason. The refusal
// is recorded in the spacedock's ledger (`ship.report_refused`) against the route and model the Task was dispatched
// on, and counted per route in the fleet home (`director/refused-routes.json`). After one, the route is off for build
// work: the Director starts no new build Task there until the owner turns it back on with
// `fleetctl director route on <route>`. Scout work is never refused, and the Director starts only build work, so
// nothing else changes for the route. Standard library only.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { newestBase } from "./berth.ts";
import { branchHead } from "./branch-head.ts";
import { isGrillTask } from "./brief.ts";
import type { LedgerRecord } from "./ledger.ts";
import { freshenOrigin } from "./origin-base.ts";
import { joinPath, type Platform } from "./paths.ts";
import { findItem, PLAN_FILE, readPlan } from "./plan-store.ts";
import { isRetroFile } from "./retro-commits.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The ledger kind of a refused done report. */
export const EMPTY_DONE_KIND = "ship.report_refused";

const PLAT = { platform: process.platform as Platform };

/** One route's empty done reports, as the fleet home keeps them. */
export interface RefusedRoute {
  /** `<class>` or `<class>:<model>`: what `director show` prints and `director route on` takes. */
  key: string;
  class: string;
  model?: string;
  /** How many done reports from this route were refused, ever. */
  refusals: number;
  /** True while the route gets no new build Task. */
  off: boolean;
  /** The latest refusal. */
  last?: { task: string; spacedock: string; at: string };
  /** When the owner last turned the route back on. */
  turned_on_at?: string;
}

/** The key of a route: its class, and its model when one is known. */
export function routeKey(cls: string, model?: string): string {
  return model === undefined || model === "" ? cls : `${cls}:${model}`;
}

export function refusedRoutesPath(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "director", "refused-routes.json");
}

export function readRefusedRoutes(fleetHome: string): RefusedRoute[] {
  try {
    const raw = JSON.parse(readFileSync(refusedRoutesPath(fleetHome), "utf8"));
    if (Array.isArray(raw?.routes))
      return (raw.routes as RefusedRoute[]).filter(
        (r) => typeof r?.key === "string" && typeof r?.class === "string",
      );
  } catch {
    // none yet
  }
  return [];
}

function writeRefusedRoutes(fleetHome: string, routes: RefusedRoute[]): void {
  const file = refusedRoutesPath(fleetHome);
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(
    tmp,
    `${JSON.stringify({ schema_version: 1, routes }, null, 2)}\n`,
  );
  renameSync(tmp, file);
}

/** Count one refusal against a route and turn it off for build work. */
export function countRefusal(
  fleetHome: string,
  route: { class: string; model?: string },
  last: { task: string; spacedock: string; at: string },
): RefusedRoute {
  const routes = readRefusedRoutes(fleetHome);
  const key = routeKey(route.class, route.model);
  let r = routes.find((x) => x.key === key);
  if (r === undefined) {
    r = {
      key,
      class: route.class,
      ...(route.model === undefined ? {} : { model: route.model }),
      refusals: 0,
      off: true,
    };
    routes.push(r);
  }
  r.refusals += 1;
  r.off = true;
  r.last = last;
  writeRefusedRoutes(fleetHome, routes);
  return r;
}

/** The owner turns a refused route back on for build work. Throws when no route has that key. */
export function turnRouteOn(
  fleetHome: string,
  key: string,
  now: Date = new Date(),
): RefusedRoute {
  const routes = readRefusedRoutes(fleetHome);
  const r = routes.find((x) => x.key === key);
  if (r === undefined)
    throw new Error(
      `no refused route "${key}"; refused routes: ${routes.map((x) => x.key).join(", ") || "none"}`,
    );
  r.off = false;
  r.turned_on_at = now.toISOString();
  writeRefusedRoutes(fleetHome, routes);
  return r;
}

const sameModel = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * The refused route a build Task on `cls` with `model` would use, if it is off. A refusal that names no model
 * covers the whole class; one that names a model covers that model, and a route whose model is not known.
 */
export function refusedFor(
  routes: readonly RefusedRoute[],
  cls: string,
  model: string | undefined,
): RefusedRoute | undefined {
  return routes.find(
    (r) =>
      r.off &&
      r.class === cls &&
      (r.model === undefined ||
        model === undefined ||
        sameModel(r.model, model)),
  );
}

/** What a berth branch changes against its base: committed files (plan.json left out) and uncommitted entries. */
export interface BranchChanges {
  base: string;
  files: string[];
  /** Files the branch changes that are only plan.json. */
  planOnly: boolean;
  uncommitted: number;
}

function git(cwd: string, args: string[]): string | undefined {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return undefined;
  return r.stdout;
}

const isPlanFile = (path: string) =>
  (path.split("/").pop() ?? path) === PLAN_FILE;

/** The berth branch's changes against origin's default branch, fetched first. Undefined when git cannot tell. */
export function branchChanges(
  top: string,
  root: string,
): BranchChanges | undefined {
  freshenOrigin(root);
  const base = newestBase(root);
  const fork = git(top, ["merge-base", base, "HEAD"])?.trim();
  if (fork === undefined || fork === "") return undefined;
  const names = git(top, ["diff", "--name-only", "-z", fork, "HEAD"]);
  if (names === undefined) return undefined;
  const all = names.split("\0").filter(Boolean);
  const files = all.filter((f) => !isPlanFile(f) && !isRetroFile(f));
  const status = git(top, ["status", "--porcelain", "-z"]) ?? "";
  return {
    base,
    files,
    planOnly: all.length > 0 && files.length === 0,
    uncommitted: status.split("\0").filter(Boolean).length,
  };
}

/** The latest dispatch of a Task in the ledger. */
export function lastDispatch(
  records: readonly LedgerRecord[],
  task: string,
): LedgerRecord | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind === "ship.dispatch" && r.data?.task === task) return r;
  }
  return undefined;
}

/**
 * Whether a branch with no changes left against `base` is work that is already on it (task P30.SS1.SH1.T47), not a
 * branch nothing was built on: its tip is in `base`, and since the latest dispatch fleetctl merged the Task or the
 * branch got a commit of its own (its reflog; a plain update from `base` is no commit).
 */
export function alreadyOnBase(
  top: string,
  task: string,
  base: string,
  records: readonly LedgerRecord[],
): boolean {
  if (git(top, ["merge-base", "--is-ancestor", "HEAD", base]) === undefined)
    return false;
  const sent = Date.parse(lastDispatch(records, task)?.ts ?? "") || 0;
  if (
    records.some(
      (r) =>
        r.kind === "ship.merge" &&
        r.data?.task === task &&
        Date.parse(r.ts) >= sent,
    )
  )
    return true;
  const log =
    git(top, [
      "reflog",
      "show",
      "--date=unix",
      "--format=%gd %gs",
      `refs/heads/fleet/cmd/${task}`,
      "--",
    ]) ?? "";
  // git keeps whole seconds
  return log.split("\n").some((l) => {
    const m = /@\{(\d+)\} (?:commit|cherry-pick)\b/.exec(l);
    return m !== null && Number(m[1]) >= Math.floor(sent / 1000);
  });
}

/**
 * Whether a Task is build work: its latest dispatch was not a scout, and it is neither a REA task nor a grilling
 * Task (those finish with a written report, checked on their own). A Task with no dispatch record is build work.
 */
export function isBuildTask(
  root: string,
  task: string,
  dispatch: LedgerRecord | undefined,
  popts: { platform?: Platform; home?: string } = {},
): boolean {
  if (dispatch?.data?.kind === "scout") return false;
  try {
    const plan = readPlan(root, popts);
    const item = plan === undefined ? undefined : findItem(plan, task);
    if (item?.kind === "rea") return false;
    if (plan !== undefined && item !== undefined && isGrillTask(plan, item))
      return false;
  } catch {
    // no readable plan: the dispatch record decides
  }
  return true;
}

/**
 * Whether a Task is a loop's run that found nothing and changed nothing (task P29.SS2.SH1.T1): there is no work to
 * prove. `line` is what it is reported done with. The kind and the prefix are src/loops.ts's, which imports this side.
 */
export function quietLoopRun(
  root: string,
  task: string,
  records: readonly LedgerRecord[],
  line: string,
): boolean {
  if (
    !line.trim().toLowerCase().startsWith("quiet:") ||
    !records.some((r) => r.kind === "loop.run" && r.data?.task === task)
  )
    return false;
  const head = branchHead(root, task);
  return (
    head === undefined ||
    git(root, ["diff", "--quiet", `${newestBase(root)}...${head}`]) !==
      undefined
  );
}

/** The plain reason a done report with these changes is refused, or undefined when it may go through. */
export function emptyDoneReason(
  task: string,
  c: BranchChanges,
): string | undefined {
  if (c.files.length > 0) return undefined;
  const what = c.planOnly
    ? `changes only ${PLAN_FILE}, which does not count`
    : "has no file changes";
  const pending =
    c.uncommitted > 0
      ? ` It has ${c.uncommitted} uncommitted change${c.uncommitted === 1 ? "" : "s"}: commit them on the branch, then report done again.`
      : " Build the Task, commit the work on the branch, then report done again; if it cannot be built, report failed or blocked.";
  return `${task} is a build Task and its branch ${what} against ${c.base}, so it cannot be reported done.${pending}`;
}
