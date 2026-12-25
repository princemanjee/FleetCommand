// `fleetctl teardown <task>` and `fleetctl recover` (plan task 46): the inverse of dispatch,
// and the map of Tasks to terminals rebuilt from what dispatch recorded. It composes the
// modules that already exist and adds no second copy of any of them: the berth
// (src/berth.ts), the terminal close of the Ship Class adapters (src/adapters.ts), the event
// ledger (src/ledger.ts) and the labels dispatch put on a Commander's terminal
// (src/dispatch.ts).
//
// Teardown, in order: find the Task's terminals (by the `fleet.task` label, finished ones
// included) and its berth; if there is none of either, it is a no-op; look at what removing
// them would lose and refuse, naming it, unless `force` is set; keep the report in
// `.fleet/reports/<task>.json`; close the terminals; discard the berth (its branch and the
// commits on it stay); append `ship.teardown` to the ledger. A step that fails stops the
// rest and the error says what was already done; running it again finishes the job.
//
// What a teardown refuses (without `force`), and says it would lose:
//   - uncommitted changes in the berth (removing the berth throws them away);
//   - commits that no other branch holds (the branch is kept, so they stay reachable by it,
//     except commits on a detached HEAD, which removing the berth would lose);
//   - a Commander that never reported `done` since it was dispatched.
//
// The core keeps its terminals, with their labels, across a restart: the program in each is
// gone, and the terminal shows as finished or, when it was kept, as live with only a shell in it
// (`agentMissing`, task P30.SS1.SH1.T25). `rebuildTaskMap` reads those labels, the ledger
// and the berths and says, per Task, whether its agent is running, stopped responding or left over.
// Standard library only.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { agentMissing, closeAgent } from "./adapters.ts";
import {
  type Berth,
  berthRootOf,
  berthTaskOfWorktree,
  checkTaskName,
  defaultBase,
  inspectBerth,
  listBerths,
  listWorktrees,
  returnBerthWithRetry,
} from "./berth.ts";
import { readBridgeLog } from "./bridge-log.ts";
import { loadCharter } from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import { DISPATCH_EVENT, LABEL_ROLE, LABEL_TASK } from "./dispatch.ts";
import type { HcClient } from "./herdr/client.ts";
import type { Terminal } from "./herdr/types.ts";
import { asleepOf } from "./idle-sleep.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { findItem, findRepoRoot, PlanError, readPlan } from "./plan-store.ts";
import { REPORT_KIND, REPORT_STATES } from "./report.ts";
import { RESUME_EVENT } from "./resume.ts";
import {
  dispatchSession,
  type PreflightDeps,
  preflightSession,
  type SessionPreflight,
} from "./session-preflight.ts";
import { TASK_BRANCH_PREFIX } from "./ship-merge.ts";
import { SUPERVISOR_SKIPPED_KIND } from "./supervisor-log.ts";

export const TEARDOWN_EVENT = "ship.teardown";
/** Where the report of a torn-down Task is kept, under the spacedock's silo. */
export const REPORTS_DIR = "reports";

export class TeardownError extends Error {
  /**
   * `not_commissioned`, `usage`, `unsafe` (refused: the message lists what would be lost),
   * `close`, `berth`, `report` or `ledger`.
   */
  readonly kind: string;
  /** The reasons, one per refusal, when `kind` is `unsafe`. */
  readonly refusals: string[];
  constructor(kind: string, message: string, refusals: string[] = []) {
    super(message);
    this.kind = kind;
    this.refusals = refusals;
  }
}

function problem(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// What the ledger says about a Task

/** One report a Commander made, as kept. */
export interface KeptReport {
  id: string;
  ts: string;
  state: string;
  line: string;
  key?: string;
  status?: string;
}

export interface TaskHistory {
  /** The latest `ship.dispatch` of the Task, null if there is none. */
  dispatch: LedgerRecord | null;
  /** True when a `ship.teardown` came after that dispatch. */
  tornDown: boolean;
  /** The reports made since that dispatch (all of them when it was never dispatched), in order. */
  reports: KeptReport[];
}

function sameTask(a: unknown, b: string, platform: Platform): boolean {
  if (typeof a !== "string") return false;
  return platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase();
}

/** What the ledger records say about `task`: its latest dispatch and the reports since. */
export function taskHistory(
  records: readonly LedgerRecord[],
  task: string,
  platform: Platform = process.platform as Platform,
): TaskHistory {
  let at = -1;
  records.forEach((r, i) => {
    if (r.kind === DISPATCH_EVENT && sameTask(r.data?.task, task, platform))
      at = i;
  });
  const after = records.slice(at + 1);
  const berth = `cmd-${task}`;
  const reports: KeptReport[] = [];
  for (const r of after) {
    if (r.kind !== REPORT_KIND || !sameTask(r.actor, berth, platform)) continue;
    const d = r.data ?? {};
    reports.push({
      id: r.id,
      ts: r.ts,
      state: String(d.state ?? ""),
      line: String(d.line ?? ""),
      ...(typeof d.key === "string" ? { key: d.key } : {}),
      ...(typeof d.status === "string" ? { status: d.status } : {}),
    });
  }
  return {
    dispatch: at < 0 ? null : (records[at] ?? null),
    tornDown: after.some(
      (r) =>
        r.kind === TEARDOWN_EVENT && sameTask(r.data?.task, task, platform),
    ),
    reports,
  };
}

/** The latest report that states how the Task stands (a `resolved` only closes a record). */
export function lastStatus(reports: readonly KeptReport[]): KeptReport | null {
  for (let i = reports.length - 1; i >= 0; i--) {
    const r = reports[i] as KeptReport;
    if ((REPORT_STATES as readonly string[]).includes(r.state)) return r;
  }
  return null;
}

/**
 * The state of the latest status report of `task`'s berth over its whole history, across every
 * dispatch (task P10.SS1.SH1.T235): a Commander that reported done, followed by a catch-up
 * dispatch that has not reported yet, still stands as done.
 */
export function lastStatusEver(
  records: readonly LedgerRecord[],
  task: string,
  platform: Platform = process.platform as Platform,
): string | undefined {
  const berth = `cmd-${task}`;
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind !== REPORT_KIND || !sameTask(r.actor, berth, platform)) continue;
    const state = String(r.data?.state ?? "");
    if ((REPORT_STATES as readonly string[]).includes(state)) return state;
  }
  return undefined;
}

/**
 * Why the watcher's last try did not start `task` again (task P30.SS1.SH1.T31): the `not_started` of
 * its `supervisor.skipped` record. Null when there is none since the latest dispatch or start.
 */
export function lastNotStarted(
  records: readonly LedgerRecord[],
  task: string,
  platform: Platform = process.platform as Platform,
): string | null {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (!sameTask(r.data?.task, task, platform)) continue;
    if (r.kind === DISPATCH_EVENT || r.kind === RESUME_EVENT) return null;
    if (
      r.kind === SUPERVISOR_SKIPPED_KIND &&
      typeof r.data?.not_started === "string"
    )
      return r.data.not_started;
  }
  return null;
}

// ---------------------------------------------------------------------------
// The map of Tasks to terminals

export interface MapTerminal {
  address: string;
  name: string | null;
  /** `live` or `finished`. */
  state: string;
  /** Live, but with only a shell where the agent was. */
  agent_missing?: true;
  /** Why a finished one ended (`server_stop` after a core restart). */
  reason: string | null;
  exitCode: number | null;
  /** The program's own status word, null when it has none. */
  status: string | null;
}

export type TaskState =
  /** A terminal labelled with the Task is live with its agent inside. */
  | "running"
  /** Dispatched and not torn down, but no live terminal with an agent in it. */
  | "stopped responding"
  /** Put to sleep after being idle (task P16.SS2.SH1.T1): no terminal on purpose; the next inbox message wakes it. */
  | "asleep"
  /** A terminal or isolated copy left over for a Task the ledger has no open dispatch for. */
  | "left over";

export interface TaskRow {
  task: string;
  ship: string | null;
  state: TaskState;
  terminals: MapTerminal[];
  berth: { path: string; branch: string | null; state: string } | null;
  dispatch: { id: string; ts: string; terminal: string | null } | null;
  /** The Commander's latest status report since the dispatch. */
  report: { state: string; line: string; ts: string } | null;
  /** Whether its native session can be resumed (task P16.SS1.SH1.T2); read-only. */
  session: SessionPreflight;
  /** Why the watcher did not start it again, when it stopped responding and the last try was refused. */
  not_started: string | null;
  /** What to run next, in words, naming the commands. */
  next: string;
  /**
   * The commands to run from the repo, in order, each as its words; empty when there is
   * nothing to run now. `<your words>` is where the owner types their own.
   */
  commands: string[][];
}

function mapTerminal(t: Terminal): MapTerminal {
  return {
    address: t.address,
    name: t.name ?? null,
    state: t.state,
    ...(agentMissing(t) ? { agent_missing: true as const } : {}),
    reason: t.reason ?? null,
    exitCode: t.exit_code ?? null,
    status: t.status?.state ?? null,
  };
}

export interface TeardownDeps {
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** How the native session is checked; tests pass fakes. */
  preflight?: Pick<PreflightDeps, "machine" | "run">;
  /**
   * Files the finished Task's reports (Memory Alpha, plan task 89) once it is torn down. A
   * failure is a warning, never a failed teardown.
   */
  fileReport?: (info: {
    root: string;
    task: string;
    reports: KeptReport[];
  }) => Promise<void>;
}

function popts(deps: TeardownDeps): { platform: Platform; home?: string } {
  return {
    platform: deps.platform ?? (process.platform as Platform),
    home: deps.home,
  };
}

/** The spacedock's main working tree, from a folder inside it or inside one of its berths. */
function spacedockRoot(repo: string, deps: TeardownDeps): string {
  const p = popts(deps);
  let found: string;
  try {
    found = findRepoRoot(repo, p);
  } catch (e) {
    if (e instanceof PlanError)
      throw new TeardownError("not_commissioned", e.message);
    throw e;
  }
  let root = found;
  try {
    const main = listWorktrees(found, p)[0];
    if (main !== undefined) root = main.path;
  } catch (e) {
    throw new TeardownError("berth", problem(e));
  }
  if (!existsSync(joinPath(p, root, SILO_DIR)))
    throw new TeardownError(
      "not_commissioned",
      `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
    );
  return root;
}

/**
 * Whether a terminal is one of this repo's: on this machine (a connected machine's address is
 * `machine/t7`) and started in a berth of this repo. A terminal of another repo, or of another
 * machine, can carry the same task number.
 */
export function inThisRepo(
  t: Pick<Terminal, "address" | "cwd">,
  berthRoot: string,
  p: { platform: Platform; home?: string },
): boolean {
  if (t.address.includes("/")) return false;
  if (typeof t.cwd !== "string" || t.cwd === "") return false;
  let cwd: string;
  try {
    cwd = normalizePath(t.cwd, p);
  } catch {
    return false;
  }
  return berthTaskOfWorktree(cwd, berthRoot, p.platform) !== null;
}

/**
 * The map of Tasks to terminals, rebuilt from the labels on the core's terminals (finished
 * ones included), the ledger and the berths. Only this repo's tasks show: a terminal counts
 * when it runs on this machine in one of this repo's berths. It reads only. A task with neither a
 * terminal nor an isolated copy is not listed.
 */
export async function rebuildTaskMap(
  client: Pick<HcClient, "call">,
  repo: string,
  deps: TeardownDeps = {},
): Promise<TaskRow[]> {
  const p = popts(deps);
  const root = spacedockRoot(repo, deps);
  const listed = await client.call("terminal.list", { all: true });
  const byTask = new Map<string, Terminal[]>();
  const key = (task: string): string =>
    p.platform === "linux" ? task : task.toLowerCase();
  const names = new Map<string, string>();
  const berthRoot = berthRootOf(root, p.platform, p.home);
  for (const t of listed.terminals) {
    const task = t.labels?.[LABEL_TASK];
    if (typeof task !== "string") continue;
    if (!inThisRepo(t, berthRoot, p)) continue;
    byTask.set(key(task), [...(byTask.get(key(task)) ?? []), t]);
    names.set(key(task), task);
  }
  const berths = new Map<string, Berth>();
  try {
    for (const b of listBerths(root, p)) {
      berths.set(key(b.task), b);
      names.set(key(b.task), b.task);
    }
  } catch (e) {
    throw new TeardownError("berth", problem(e));
  }
  const records = readLedger(ledgerPath(root, deps.ledger ?? p)).records;
  for (const r of records)
    if (r.kind === DISPATCH_EVENT && typeof r.data?.task === "string")
      names.set(key(r.data.task), r.data.task);

  const rows: TaskRow[] = [];
  for (const [k, task] of names) {
    const terminals = byTask.get(k) ?? [];
    const berth = berths.get(k) ?? null;
    const history = taskHistory(records, task, p.platform);
    const open = history.dispatch !== null && !history.tornDown;
    // A task with no terminal and no isolated copy is not listed.
    if (terminals.length === 0 && (berth === null || berth.state !== "in-use"))
      continue;
    const live = terminals.some(
      (t) =>
        t.state === "live" &&
        t.labels?.[LABEL_ROLE] !== "shell" &&
        !agentMissing(t),
    );
    const state: TaskState = live
      ? "running"
      : open
        ? asleepOf(records, task, p.platform) !== null
          ? "asleep"
          : "stopped responding"
        : "left over";
    const status = lastStatus(history.reports);
    const dispatched = history.dispatch;
    const ship = dispatched?.data?.ship;
    const notStarted =
      state === "stopped responding"
        ? lastNotStarted(records, task, p.platform)
        : null;
    const advised = withSessionAdvice(
      adviceFor(root, task, state, status, p),
      state,
      preflightSession(
        dispatched === null
          ? null
          : dispatchSession(
              records,
              records.indexOf(dispatched),
              task,
              (a, b) => sameTask(a, b, p.platform),
            ),
        { home: deps.home, ...deps.preflight },
      ),
    );
    rows.push({
      task,
      ship: typeof ship === "string" ? ship : null,
      state,
      terminals: terminals.map(mapTerminal),
      berth:
        berth === null
          ? null
          : { path: berth.path, branch: berth.branch, state: berth.state },
      dispatch:
        dispatched === null
          ? null
          : {
              id: dispatched.id,
              ts: dispatched.ts,
              terminal:
                typeof dispatched.data?.terminal === "string"
                  ? dispatched.data.terminal
                  : null,
            },
      report:
        status === null
          ? null
          : { state: status.state, line: status.line, ts: status.ts },
      ...advised,
      not_started: notStarted,
      ...(notStarted === null
        ? {}
        : {
            next: `the watcher did not start it again: ${notStarted}; ${advised.next}`,
          }),
    });
  }
  return rows.sort((a, b) => a.task.localeCompare(b.task));
}

// ---------------------------------------------------------------------------
// What to do next

/**
 * Adds the native-session preflight (task P16.SS1.SH1.T2) to a row's advice. A ready session
 * is resumed (after the steps that protect unmerged work); a missing or empty one cannot be,
 * so the Task is torn down and dispatched again. The commands are not changed.
 */
function withSessionAdvice(
  advice: { next: string; commands: string[][] },
  state: TaskState,
  session: SessionPreflight,
): { session: SessionPreflight; next: string; commands: string[][] } {
  if (state !== "stopped responding") return { session, ...advice };
  let say: string;
  if (session.status === "ready" && session.resume !== null)
    say = `its native session is ready: resume it (${commandLine(session.resume)}) in its isolated copy`;
  else if (session.status === "missing" || session.status === "empty")
    say = `its native session is ${session.status} (${session.detail}), so it cannot be resumed: tear it down and dispatch it again`;
  else return { session, ...advice };
  return { session, ...advice, next: `${say}; ${advice.next}` };
}

/**
 * A command as the owner types it: a word with a space or a shell sign is put in quotes, and
 * a `<placeholder>` is left as it is for the owner to fill in.
 */
export function commandLine(argv: readonly string[]): string {
  return argv
    .map((a) =>
      /^[^\s"'`$;&|]+$/.test(a) || /^<[^<>]+>$/.test(a) ? a : `"${a}"`,
    )
    .join(" ");
}

function gitOk(cwd: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

function commitsOn(n: number, branch: string): string {
  return `${branch} has ${n} commit${n === 1 ? "" : "s"}`;
}

/**
 * What to do next with a task, and the commands for it, chosen so that following them never
 * ends in a refusal. A running agent is left alone. Otherwise uncommitted changes are never
 * advised away; commits not yet on the branch they land on are reviewed and merged first (with
 * the owner's acceptance first when they land on the default branch); and cleanup is advised
 * only once nothing would be lost, with `--force` only to pass over an agent that never
 * reported done.
 */
function adviceFor(
  root: string,
  task: string,
  state: TaskState,
  status: KeptReport | null,
  p: { platform: Platform; home?: string },
): { next: string; commands: string[][] } {
  if (state === "running")
    return {
      next: `running: wait for its report (fleetctl inbox send ${task} <text> steers it); once it has reported done, review and merge its work, then fleetctl teardown ${task}`,
      commands: [],
    };
  if (state === "asleep")
    return {
      next: `asleep after being idle: its isolated copy and native session are kept, and the next message (fleetctl inbox send ${task} <text>) wakes it into its own conversation`,
      commands: [],
    };
  const again = "then run fleetctl recover again";
  const done = status?.state === "done";
  const teardown = ["fleetctl", "teardown", task, ...(done ? [] : ["--force"])];
  const forced = done
    ? ""
    : " (--force only because the agent never reported done)";
  let work: ReturnType<typeof inspectBerth>;
  try {
    work = inspectBerth(root, task, p);
  } catch (e) {
    return {
      next: `its isolated copy cannot be read (${problem(e)}): look at it by hand, ${again}`,
      commands: [],
    };
  }
  if (work !== null && work.uncommitted.length > 0) {
    const n = work.uncommitted.length;
    const look = ["git", "-C", work.berth.path, "status"];
    return {
      next: `${n} uncommitted change${n === 1 ? "" : "s"} in ${work.berth.path} would be lost by a cleanup: look at them (${commandLine(look)}) and commit them there or remove them, ${again}`,
      commands: [look],
    };
  }
  const branch = `${TASK_BRANCH_PREFIX}${task}`;
  const unmerged = work?.unmerged ?? [];
  const other = unmerged.find((u) => u.branch !== branch);
  if (work !== null && other !== undefined) {
    const look = ["git", "-C", work.berth.path, "log", "--oneline", "-5"];
    const where =
      other.branch === null
        ? "are on no branch"
        : `are on ${other.branch}, not ${branch}`;
    return {
      next: `${other.commits.length} commit${other.commits.length === 1 ? "" : "s"} in ${work.berth.path} ${where}, so they would not be merged: put them on ${branch} by hand (${commandLine(look)} shows them), ${again}`,
      commands: [look],
    };
  }
  const mine = unmerged.find((u) => u.branch === branch);
  if (mine === undefined)
    return {
      next: `nothing would be lost (${work === null ? "no isolated copy is left" : "no uncommitted changes and no unmerged commits"}): clean up with ${commandLine(teardown)}${forced}${done ? "" : ", and dispatch it again after that if the work is still wanted"}`,
      commands: [teardown],
    };

  // Commits not merged yet: where they land, and what the merge needs.
  const count = commitsOn(mine.commits.length, branch);
  let item: ReturnType<typeof findItem> | undefined;
  try {
    const plan = readPlan(root, p);
    item = plan === undefined ? undefined : findItem(plan, task);
  } catch {
    item = undefined;
  }
  if (item === undefined || item.level !== "task" || item.parent === null) {
    const look = ["git", "log", "--oneline", "-5", branch];
    return {
      next: `${count} on no other branch, and ${task} is not a task in the plan, so fleetctl cannot merge them: review them (${commandLine(look)}) and merge them by hand before any cleanup, ${again}`,
      commands: [look],
    };
  }
  let target: string;
  let toDefault = false;
  try {
    const log = readBridgeLog(root, item.parent, p);
    if (log !== undefined) target = log.branch;
    else {
      target = defaultBase(root);
      toDefault = true;
    }
  } catch (e) {
    return {
      next: `${count} not merged, and the branch they land on cannot be found (${problem(e)}); ${again}`,
      commands: [],
    };
  }
  const review = ["git", "log", "--oneline", `${target}..${branch}`];
  const accept =
    toDefault && item.accepted === undefined
      ? ["fleetctl", "task", "accept", task, "<your words>"]
      : null;
  let policy = "fast-forward";
  if (toDefault)
    try {
      policy = loadCharter(root, p).charter.merge.policy;
    } catch {
      // the merge names a broken charter itself
    }
  // A merge the branch is not ready for is refused: bring it up to date first.
  const head = gitOk(root, [
    "rev-parse",
    "--verify",
    `refs/heads/${target}^{commit}`,
  ]);
  const tip = gitOk(root, [
    "rev-parse",
    "--verify",
    `refs/heads/${branch}^{commit}`,
  ]);
  if (head.ok && tip.ok) {
    const behind = !gitOk(root, [
      "merge-base",
      "--is-ancestor",
      head.out,
      tip.out,
    ]).ok;
    const conflicts =
      behind &&
      !gitOk(root, [
        "merge-tree",
        "--write-tree",
        "--name-only",
        "--no-messages",
        head.out,
        tip.out,
      ]).ok;
    if (conflicts || (toDefault && policy === "fast-forward" && behind)) {
      const rebase = ["git", "-C", work?.berth.path ?? root, "rebase", target];
      return {
        next: `${count} not yet on ${target}, and ${target} has moved on${conflicts ? " in a way that conflicts with them" : ""}, so a merge would be refused: review them (${commandLine(review)}), bring the branch up to date in its isolated copy (${commandLine(rebase)}${conflicts ? ", resolving the conflicts" : ""}), ${again}`,
        commands: [review, rebase],
      };
    }
  }
  const accepting =
    accept === null ? "" : `, accept the task (${commandLine(accept)})`;
  if (toDefault && policy === "pull-request") {
    const pr = ["fleetctl", "pr", "create", "--task", task];
    return {
      next: `${count} not yet on ${target}: review them (${commandLine(review)})${accepting}, and open a pull request (${commandLine(pr)}); clean up only once it is merged`,
      commands: [review, ...(accept === null ? [] : [accept]), pr],
    };
  }
  const merge = ["fleetctl", "ship", "merge", task];
  return {
    next: `${count} not yet on ${target}: review them (${commandLine(review)})${accepting}, merge them (${commandLine(merge)}), and only then clean up (${commandLine(teardown)})${forced}`,
    commands: [review, ...(accept === null ? [] : [accept]), merge, teardown],
  };
}

// ---------------------------------------------------------------------------
// Teardown

export interface TeardownInput {
  /** The Task's id. */
  task: string;
  /** Folder inside the spacedock's repository. */
  repo: string;
  /** Tear down although it would lose work or the Commander never reported done. */
  force?: boolean;
}

export interface TornDown {
  task: string;
  /** `torn_down`, or `nothing` when there was no terminal and no berth (a repeat run). */
  action: "torn_down" | "nothing";
  /** Terminals that were closed and removed. */
  closed: string[];
  /** The berth that was removed, null when the Task had none. */
  berth: { path: string; removal: string } | null;
  /** The berth's branch, which stays. */
  branch: string | null;
  /** Where the report was kept, relative to the spacedock; null when nothing was torn down. */
  reportFile: string | null;
  /** The Commander's last status report, null when it made none. */
  report: { state: string; line: string } | null;
  /** True when the refusals below were overridden. */
  forced: boolean;
  /** What was thrown away or left unreported because of `force`. */
  overridden: string[];
  /** The ledger record's id; null for a no-op. */
  event: string | null;
  warnings: string[];
}

const SHOWN = 8;

function listed(items: string[], more: string): string {
  const shown = items.slice(0, SHOWN).join(", ");
  return items.length > SHOWN
    ? `${shown}, and ${items.length - SHOWN} ${more}`
    : shown;
}

/** Why a teardown of this Task would lose something, one sentence each; empty when it is safe. */
export function refusalsFor(
  work: ReturnType<typeof inspectBerth>,
  history: TaskHistory,
): string[] {
  const out: string[] = [];
  if (work !== null && work.uncommitted.length > 0)
    out.push(
      `${work.uncommitted.length} uncommitted change${work.uncommitted.length === 1 ? "" : "s"} in ${work.berth.path} would be thrown away (${listed(
        work.uncommitted.map((l) => l.trim()),
        "more",
      )})`,
    );
  for (const u of work?.unmerged ?? [])
    out.push(
      u.branch === null
        ? `${u.commits.length} commit${u.commits.length === 1 ? "" : "s"} on a detached HEAD in ${work?.berth.path} are on no branch and would be lost (${listed(u.commits, "more")})`
        : `${u.commits.length} commit${u.commits.length === 1 ? "" : "s"} on ${u.branch} are on no other branch, so they are not merged (${listed(u.commits, "more")}); the branch stays`,
    );
  const status = lastStatus(history.reports);
  if (status?.state !== "done")
    out.push(
      status === null
        ? "the Commander never reported done (it made no report since it was dispatched)"
        : `the Commander never reported done (its last report was ${status.state}: "${status.line}")`,
    );
  return out;
}

function keepReport(
  root: string,
  task: string,
  history: TaskHistory,
  extra: Record<string, unknown>,
  p: { platform: Platform; home?: string },
): string {
  const dir = joinPath(p, root, SILO_DIR, REPORTS_DIR);
  const file = joinPath(p, dir, `${task}.json`);
  const body = {
    task,
    dispatch:
      history.dispatch === null
        ? null
        : { id: history.dispatch.id, ts: history.dispatch.ts },
    final: lastStatus(history.reports),
    reports: history.reports,
    ...extra,
  };
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  } catch (e) {
    throw new TeardownError(
      "report",
      `could not keep the report in ${file}: ${problem(e)}; nothing was torn down`,
    );
  }
  return `${SILO_DIR}/${REPORTS_DIR}/${task}.json`;
}

/**
 * Tear down a Task: keep its report, close its terminals, discard its berth, record it.
 * Resolves with `action: "nothing"` and changes nothing when there is no terminal and no
 * berth for the Task. Without `force` it refuses (TeardownError `unsafe`) before changing
 * anything when that would lose work or when the Commander never reported done.
 */
export async function teardownTask(
  client: Pick<HcClient, "call">,
  input: TeardownInput,
  deps: TeardownDeps = {},
): Promise<TornDown> {
  const p = popts(deps);
  try {
    checkTaskName(input.task);
  } catch (e) {
    throw new TeardownError("usage", problem(e));
  }
  const task = input.task;
  const root = spacedockRoot(input.repo, deps);
  const force = input.force === true;
  const warnings: string[] = [];

  // --- Read: nothing is changed until this has all succeeded.
  const found = await client.call("terminal.list", {
    all: true,
    labels: { [LABEL_TASK]: task },
  });
  // The label alone is shared by every repo that has this task number: keep only the
  // terminals started in this repo's berths, on this machine.
  const berthRoot = berthRootOf(root, p.platform, p.home);
  const terminals = found.terminals.filter((t) => inThisRepo(t, berthRoot, p));
  let work: ReturnType<typeof inspectBerth>;
  try {
    work = inspectBerth(root, task, p);
  } catch (e) {
    throw new TeardownError("berth", problem(e));
  }
  const records = readLedger(ledgerPath(root, deps.ledger ?? p)).records;
  const history = taskHistory(records, task, p.platform);

  if (terminals.length === 0 && work === null)
    return {
      task,
      action: "nothing",
      closed: [],
      berth: null,
      branch: null,
      reportFile: null,
      report: null,
      forced: false,
      overridden: [],
      event: null,
      warnings,
    };

  const refusals = refusalsFor(work, history);
  if (refusals.length > 0 && !force)
    throw new TeardownError(
      "unsafe",
      `teardown of ${task} refused: ${refusals.join("; ")}. Nothing was changed. Merge or commit and report, or run it again with --force to tear down anyway.`,
      refusals,
    );

  const status = lastStatus(history.reports);
  const branch = work?.berth.branch ?? null;
  const ship = history.dispatch?.data?.ship;
  const when = (deps.now ?? (() => new Date()))().toISOString();

  // --- Act. Keep the report first: a report that cannot be kept stops the teardown.
  const reportFile = keepReport(
    root,
    task,
    history,
    {
      torn_down_at: when,
      forced: force && refusals.length > 0,
      overridden: force ? refusals : [],
    },
    p,
  );

  const closed: string[] = [];
  for (const t of terminals) {
    try {
      await closeAgent(client, t.address);
      closed.push(t.address);
    } catch (e) {
      throw new TeardownError(
        "close",
        `could not close terminal ${t.address}: ${problem(e)}; ${closed.length > 0 ? `closed ${closed.join(", ")}` : "nothing was closed"}; the berth was not touched; run the teardown again`,
      );
    }
  }

  let berth: TornDown["berth"] = null;
  if (work !== null) {
    try {
      const r = await returnBerthWithRetry(
        root,
        task,
        { ...p, force, discard: true },
        { sleep: deps.sleep },
      );
      berth = {
        path: work.berth.path,
        removal: "removal" in r && r.removal !== undefined ? r.removal : "git",
      };
    } catch (e) {
      throw new TeardownError(
        "berth",
        `could not remove the berth ${work.berth.path}: ${problem(e)}; ${closed.length > 0 ? `closed ${closed.join(", ")}` : "no terminal was left"}; the report is in ${reportFile}; run the teardown again`,
      );
    }
  }

  let event: string;
  try {
    const r = await appendEvent(
      root,
      {
        kind: TEARDOWN_EVENT,
        data: {
          task,
          ...(typeof ship === "string" ? { ship } : {}),
          closed,
          berth: berth?.path ?? null,
          branch,
          report_file: reportFile,
          report:
            status === null ? null : { state: status.state, line: status.line },
          forced: force && refusals.length > 0,
          overridden: force ? refusals : [],
        },
      },
      deps.ledger ?? p,
    );
    event = r.record.id;
    if (r.mirrorError !== undefined)
      warnings.push(`ledger mirror not updated: ${r.mirrorError}`);
  } catch (e) {
    throw new TeardownError(
      "ledger",
      `${task} was torn down (${closed.length} terminal(s) closed, berth removed) but the ledger record could not be written: ${problem(e)}`,
    );
  }

  if (deps.fileReport !== undefined && history.reports.length > 0) {
    try {
      await deps.fileReport({ root, task, reports: history.reports });
    } catch (e) {
      warnings.push(`the report was not filed in Memory Alpha: ${problem(e)}`);
    }
  }

  return {
    task,
    action: "torn_down",
    closed,
    berth,
    branch,
    reportFile,
    report: status === null ? null : { state: status.state, line: status.line },
    forced: force && refusals.length > 0,
    overridden: force ? refusals : [],
    event,
    warnings,
  };
}
