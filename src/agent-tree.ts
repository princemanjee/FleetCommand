// Ending a terminal together with everything its program started (task P30.SS2.SH5.T5, ticket W5).
//
// The core's `terminal.kill` ends the terminal's program and what hangs on its terminal. A
// program that was started apart from it survives: on the Mac one with its own process group
// (the way an agent program starts each command), on Windows one under a shell that ended
// first. A closed agent so left its test run going.
//
// So the tree under the terminal's program is noted before the terminal is ended, each process
// with the moment it started, and whatever of it still runs afterwards is ended, with all it
// started since. A process is ended only while it is the very one that was noted (same number
// and same start), so a number the system gave to another program meanwhile is left alone, and
// nothing outside the tree is touched. Files are never touched: work that is not committed
// stays where it is.
//
// What is left is asked to end first and forced only after a few seconds, so a program in the
// middle of writing (a `git commit` holding `index.lock`) can finish. Then the machine is looked
// at once more: only a program that is seen gone counts as ended, and one that still runs is
// named. Nothing says "stopped" on the word of the ending alone.
//
// One function for every caller: `stopTerminal` (close, teardown, sleep and the Stop button all
// reach it through `closeAgent` or `fleetctl agent stop`), and `seeTree` + `endTree` for a
// caller that ends a tree without a terminal.
import { spawn, spawnSync } from "node:child_process";
import {
  processEndExact,
  processJobs,
  processName,
  processStarted,
} from "./check-procs.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";
import { processEnd } from "./proc.ts";
import { sampleParents } from "./process-tree.ts";

/** One process of a noted tree: its number and when it started, as its machine words it. */
export interface Seen {
  pid: number;
  started: string;
}

/** A process that still runs after the ending, with its program's name when the machine gave one. */
export interface Left extends Seen {
  name?: string;
}

/** The processes of one machine, as far as ending a tree needs them. */
export interface TreeHost {
  /**
   * True where a process keeps its parent's number after the parent ended (Windows), so the
   * number may by now belong to another program. A child there counts only when it did not
   * start before its parent. `started` is then a whole number that grows with time.
   */
  parentsGoStale: boolean;
  /** The parent of every running process; undefined when the machine cannot tell. */
  parents(): Promise<Map<number, number> | undefined>;
  /** When each of these started, for the ones running now. */
  started(pids: number[]): Promise<Map<number, string>>;
  /**
   * End exactly these processes, each alone. Not `force`: ask (SIGTERM; Windows has no way to
   * ask a program without a window, so there it is only waited for). `force`: end outright.
   * `seen` gives each one's start, for a machine that can end a process only while it is still
   * the one noted.
   */
  end(pids: number[], force: boolean, seen?: readonly Seen[]): Promise<void>;
  /** The program name of each of these, where the machine tells. */
  names?(pids: number[]): Promise<Map<number, string>>;
  /** A `started` value in milliseconds, for telling how long after another one it was. */
  ms?(started: string): number;
  /**
   * The present moment, worded like `started`, on a machine where `parentsGoStale` and this
   * program's clock is the machine's own. With it, what a process started just before it was
   * ended here is still found (see `under`).
   */
  now?(): string;
  /** Processes never ended: the program doing the closing and what it runs under. */
  spare?(parents: Map<number, number>): Set<number>;
  /**
   * Hold these processes still (SIGSTOP), where the system can: a process held still starts
   * nothing. `end` afterwards lets them go again (asked: SIGTERM, then SIGCONT) or ends them.
   */
  freeze?(seen: readonly Seen[]): Promise<void>;
  /**
   * The holding is over: end whatever `freeze` set up to let the processes go again should this
   * program be ended half-way. `told` false: they could not be told to end, so let them go now.
   */
  release?(told: boolean): void | Promise<void>;
  /** A new `Family` for one ending, where the machine has a way to hold a tree together. */
  family?(): Family | undefined;
}

/**
 * What finds a process of a tree whose parent is gone, for one ending. A child born in the
 * instant its parent was ended names a dead parent (Windows) or the system's first program
 * (elsewhere), and a walk by parents never reaches it. The machine's own grouping does:
 *   - Windows: a job object. Every process of the tree is put in a job of its own at the first
 *     look, before anything is ended; whatever it starts from then on is in that job.
 *   - macOS and Linux: the process group, and the session (Linux) or the terminal's tty while
 *     the terminal stands (macOS, where the session cannot be read). A child inherits them.
 * Only what was not running when the ending began is taken up this way, so a program the agent
 * cut loose long before is left alone as before.
 */
export interface Family {
  /**
   * `tree`: what runs of the tree by its parents, at this look. Returns the running processes
   * that belong to it and are not in `tree`. The first call is made before anything is ended.
   */
  more(tree: readonly Seen[], stands: boolean): Promise<Seen[]>;
  /** Free what it holds; the ending is over. */
  close?(): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Whether `child` may be a child of `parent` by their start times (see `parentsGoStale`). */
function startedAfter(child: string, parent: string): boolean {
  try {
    return BigInt(child) >= BigInt(parent);
  } catch {
    return false;
  }
}

/**
 * The running processes under `roots`, the roots included: each root that still is the process
 * with that start, then every child of one already found.
 */
async function under(
  host: TreeHost,
  parents: Map<number, number>,
  roots: Seen[],
  endedAt?: ReadonlyMap<number, string>,
): Promise<Seen[]> {
  const children = new Map<number, number[]>();
  for (const [pid, ppid] of parents) {
    if (pid === ppid) continue;
    const list = children.get(ppid);
    if (list === undefined) children.set(ppid, [pid]);
    else list.push(pid);
  }
  const rootAt = await host.started(
    roots.map((r) => r.pid).filter((p) => parents.has(p)),
  );
  const found = new Map<number, string>();
  let level = roots.filter((r) => rootAt.get(r.pid) === r.started);
  for (const r of level) found.set(r.pid, r.started);
  // What a noted process started in the instant before it was ended here (a program that starts
  // a new one every 100 ms). Where a child keeps its parent's number, it is still found by it:
  // the number is no running program's now, and the child started while the noted one ran, so
  // it cannot be the child of a later program with the same number.
  if (host.parentsGoStale && endedAt !== undefined && endedAt.size > 0) {
    const kids = roots
      .filter((r) => !parents.has(r.pid) && endedAt.has(r.pid))
      .flatMap((p) => (children.get(p.pid) ?? []).map((k) => [k, p] as const))
      .filter(([k]) => !found.has(k));
    const at =
      kids.length > 0 ? await host.started(kids.map(([k]) => k)) : new Map();
    for (const [k, parent] of kids) {
      const started = at.get(k);
      if (started === undefined || found.has(k)) continue;
      if (!startedAfter(started, parent.started)) continue;
      if (!startedAfter(endedAt.get(parent.pid) as string, started)) continue;
      found.set(k, started);
      level.push({ pid: k, started });
    }
  }
  while (level.length > 0) {
    const kids = level
      .flatMap((p) => (children.get(p.pid) ?? []).map((k) => [k, p] as const))
      .filter(([k]) => !found.has(k));
    if (kids.length === 0) break;
    const at = await host.started(kids.map(([k]) => k));
    const next: Seen[] = [];
    for (const [k, parent] of kids) {
      const started = at.get(k);
      if (started === undefined || found.has(k)) continue;
      if (host.parentsGoStale && !startedAfter(started, parent.started))
        continue;
      found.set(k, started);
      next.push({ pid: k, started });
    }
    level = next;
  }
  return [...found].map(([pid, started]) => ({ pid, started }));
}

/**
 * Note the tree under the process `root`, the root included. Undefined when the machine cannot
 * tell or no such process runs.
 */
export async function seeTree(
  host: TreeHost,
  root: number,
): Promise<Seen[] | undefined> {
  if (!Number.isInteger(root) || root <= 1) return undefined;
  const parents = await host.parents();
  if (parents === undefined || !parents.has(root)) return undefined;
  const started = (await host.started([root])).get(root);
  if (started === undefined) return undefined;
  return under(host, parents, [{ pid: root, started }]);
}

export interface EndTreeOptions {
  /** How long a program that was asked to end is given before it is forced, in ms; default 3000. */
  graceMs?: number;
  /** How many times what is left is forced and looked at again; default 4. */
  passes?: number;
  /**
   * How long the whole ending may take, in ms; default 10000. Past it nothing more is forced:
   * one last look says what still runs. (A look at another machine can take seconds.)
   */
  budgetMs?: number;
  /** The pause between two looks, in ms; default 250. */
  waitMs?: number;
}

export interface EndResult {
  /** The processes that were asked or forced to end and were then seen gone. */
  ended: number[];
  /** The processes of the tree that still run at the last look. */
  left: Left[];
  /** False when the machine could not be looked at after the ending: nothing is known then. */
  looked: boolean;
}

/**
 * End what still runs of a noted tree, and all it started since: asked first, forced after
 * `graceMs`. The machine is looked at after every step; the result holds what was seen gone
 * and what still runs. A noted process that is gone, or whose number now belongs to another
 * program, is left alone.
 */
export async function endTree(
  host: TreeHost,
  seen: Seen[],
  o: EndTreeOptions = {},
): Promise<EndResult> {
  const e = ending(host, seen);
  if ((await ask(e, o)) === undefined) {
    e.family?.close?.();
    return { ended: [], left: [], looked: false };
  }
  return force(e, o);
}

/** A noted tree while it is being ended: what belongs to it, and what was told to end. */
interface Ending {
  host: TreeHost;
  mine: Map<number, string>;
  told: Set<number>;
  /** When the ending began, for `budgetMs`. */
  from: number;
  /** A moment at which each of these still ran, taken just before it was ended (`TreeHost.now`). */
  endedAt: Map<number, string>;
  /** What finds a process of the tree whose parent is gone; made at the first look. */
  family?: Family | null;
  /** True while the terminal of the tree still stands (its tty is then no other terminal's). */
  stands: boolean;
}

const ending = (host: TreeHost, seen: Seen[], stands = false): Ending => ({
  host,
  mine: new Map(seen.map((s) => [s.pid, s.started])),
  told: new Set(),
  from: Date.now(),
  endedAt: new Map(),
  stands,
});

/** What of the tree runs now, the spared ones left out; undefined when the machine cannot tell. */
async function look(e: Ending): Promise<Seen[] | undefined> {
  const parents = await e.host.parents();
  if (parents === undefined) return undefined;
  const running = await under(
    e.host,
    parents,
    [...e.mine].map(([pid, started]) => ({ pid, started })),
    e.endedAt,
  );
  // A child whose parent ended in the instant it was born hangs on no noted process any more.
  // The machine's own grouping still holds it (see `Family`); it is taken up here, and what it
  // starts is then found under it like the rest.
  // The program doing the closing is never held with the tree: what it starts is not the tree's.
  const spare = e.host.spare?.(parents) ?? new Set<number>();
  const left = running.filter((p) => !spare.has(p.pid));
  try {
    if (e.family === undefined) e.family = e.host.family?.() ?? null;
    if (e.family != null) {
      const have = new Set(running.map((p) => p.pid));
      for (const p of await e.family.more([...left], e.stands)) {
        if (have.has(p.pid) || spare.has(p.pid) || p.pid <= 1) continue;
        have.add(p.pid);
        left.push(p);
      }
    }
  } catch {
    // Without it the tree is still followed by its parents.
  }
  // What was started since is followed on the next look too.
  for (const p of left) e.mine.set(p.pid, p.started);
  return left;
}

/** Note the moment before these are ended: each was just seen running, so it ran until now. */
function stamp(e: Ending, running: readonly Seen[]): void {
  const now = e.host.now?.();
  if (now === undefined) return;
  for (const p of running) if (!e.endedAt.has(p.pid)) e.endedAt.set(p.pid, now);
}

/**
 * Tell these to end. Where the machine can hold a process still (`freeze`), they are held first
 * and looked at again, until a look finds no more of them: a process held still starts nothing,
 * so none is born while the rest is being ended. `not`: never told (see `ask`).
 */
async function tell(
  e: Ending,
  left: Seen[],
  hard: boolean,
  not: ReadonlySet<number> = new Set(),
): Promise<void> {
  if (left.length === 0) return;
  let all = left;
  let told = false;
  try {
    if (e.host.freeze !== undefined) {
      const held = new Set<number>();
      for (let round = 0; round < 5; round++) {
        const fresh = all.filter((p) => !held.has(p.pid));
        if (fresh.length === 0) break;
        await e.host.freeze(fresh);
        for (const p of fresh) held.add(p.pid);
        // A look that fails must not leave them held still: they are told all the same.
        const again = await look(e).catch(() => undefined);
        if (again === undefined) break;
        all = again.filter((p) => !not.has(p.pid));
      }
      if (all.length === 0) return;
    }
    if (hard) stamp(e, all);
    await e.host.end(
      all.map((p) => p.pid),
      hard,
      all,
    );
    told = true;
  } finally {
    // Told: nothing has to let them go any more. Not told: they are let go now.
    await e.host.release?.(told);
  }
  for (const p of all) e.told.add(p.pid);
}

/**
 * Ask the tree to end, all but `not`, and wait until it has or `graceMs` is over. Returns what
 * still runs (the ones in `not` left out), or undefined when the machine cannot tell.
 */
async function ask(
  e: Ending,
  o: EndTreeOptions,
  not: ReadonlySet<number> = new Set(),
): Promise<Seen[] | undefined> {
  const others = (l: Seen[] | undefined) => l?.filter((p) => !not.has(p.pid));
  let left = others(await look(e));
  if (left === undefined || left.length === 0) return left;
  await tell(e, left, false, not);
  const until = Date.now() + (o.graceMs ?? 3000);
  for (;;) {
    left = others(await look(e));
    if (left === undefined || left.length === 0 || Date.now() >= until)
      return left;
    await sleep(o.waitMs ?? 250);
  }
}

/** Force what is left, look again, and say what was seen gone and what still runs. */
async function force(e: Ending, o: EndTreeOptions): Promise<EndResult> {
  const unknown: EndResult = { ended: [], left: [], looked: false };
  let left = await look(e);
  const passes = o.passes ?? 4;
  const until = e.from + (o.budgetMs ?? 10_000);
  // Nothing is called ended on one look: a program born in the instant of the ending shows on
  // the next. Only two looks in a row that find nothing end this.
  let quiet = 0;
  for (let pass = 0; left !== undefined; ) {
    if (left.length === 0) {
      if (++quiet >= 2) break;
    } else {
      quiet = 0;
      // What is left is always forced once; after that only while there is time.
      if (pass >= passes || (pass > 0 && Date.now() >= until)) break;
      await tell(e, left, true);
      pass++;
    }
    await sleep(o.waitMs ?? 250);
    left = await look(e);
  }
  try {
    e.family?.close?.();
  } catch {
    // nothing to free
  }
  if (left === undefined) return unknown;
  const still = new Set(left.map((p) => p.pid));
  const names =
    left.length > 0 && e.host.names !== undefined
      ? await e.host.names(left.map((p) => p.pid)).catch(() => undefined)
      : undefined;
  return {
    ended: [...e.told].filter((pid) => !still.has(pid)),
    left: left.map((p) => {
      const name = names?.get(p.pid);
      return name === undefined ? p : { ...p, name };
    }),
    looked: true,
  };
}

/** `name (number)` for each, for a message that says what still runs. */
export function namesOf(left: readonly Left[]): string {
  return left.map((p) => `${p.name ?? "a program"} (${p.pid})`).join(", ");
}

// ---------------------------------------------------------------------------
// Reading the system's own listings

export interface Listed {
  ppid: number;
  started: string;
  name?: string;
  /** Its process group, its session (0 where the system does not say) and its terminal, where listed. */
  pgid?: number;
  sid?: number;
  tty?: string;
}

/** `ps -o lstart=` prints `Fri Dec 25 10:00:01 2026`. */
const LSTART = String.raw`\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4}`;
const PS_LINE = new RegExp(
  // pid parent [group session tty] state start name
  String.raw`^\s*(\d+)\s+(\d+)\s+(?:(\d+)\s+(\d+)\s+(\S+)\s+)?(\S+)\s+(${LSTART})\s*(.*?)\s*$`,
);

/** The last part of a program's path, as a name to show. */
const shortName = (s: string): string =>
  s.trim().split(/[\\/]/).pop() ?? s.trim();

/**
 * Read `pid parent start [name]` lines (Windows) or `ps -o pid=,ppid=,stat=,lstart=[,comm=]`
 * lines (elsewhere). A process that has ended and only waits for its parent (`Z`) is left out.
 */
export function parseProcessList(
  text: string,
  windows: boolean,
): Map<number, Listed> {
  const out = new Map<number, Listed>();
  for (const line of text.split(/\r?\n/)) {
    if (windows) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)(?:\s+(.*?))?\s*$/.exec(line);
      if (m === null) continue;
      const name = (m[4] ?? "").trim();
      out.set(Number(m[1]), {
        ppid: Number(m[2]),
        started: m[3] as string,
        ...(name === "" ? {} : { name }),
      });
      continue;
    }
    const m = PS_LINE.exec(line);
    if (m === null || (m[6] as string).startsWith("Z")) continue;
    const name = shortName(m[8] ?? "");
    out.set(Number(m[1]), {
      ppid: Number(m[2]),
      started: (m[7] as string).replace(/\s+/g, " "),
      ...(name === "" ? {} : { name }),
      ...(m[3] === undefined
        ? {}
        : { pgid: Number(m[3]), sid: Number(m[4]), tty: m[5] as string }),
    });
  }
  return out;
}

/** `ps` writes `??` (macOS) or `?` (Linux) for a process with no terminal. */
const realTty = (tty: string | undefined): string | undefined =>
  tty === undefined || /^\?+$/.test(tty) || tty === "-" ? undefined : tty;

/**
 * The `Family` of macOS and Linux, from full listings (`KIN_ARGV`). A process that was not
 * running at the first listing belongs to the tree when:
 *   - it is in a process group whose leader is a process of the tree; or
 *   - it is in the session the tree's first process leads (Linux; macOS does not say); or
 *   - it is on the first process's terminal, while that terminal stands and the first process
 *     leads its group (macOS: after the terminal is ended its tty name can be another's).
 * A group or session number is not given out again while one of its processes runs, so these
 * cannot be another program's. `started` words the starts the way the host does.
 */
export function kinFamily(
  list: () => Promise<Map<number, Listed> | undefined>,
  started: (pids: number[]) => Promise<Map<number, string>>,
): Family {
  let first: Map<number, string> | undefined;
  const ever = new Set<number>();
  const groups = new Set<number>();
  let session: number | undefined;
  let tty: string | undefined;
  return {
    more: async (tree, stands) => {
      const now = await list();
      if (now === undefined) return [];
      for (const p of tree) ever.add(p.pid);
      if (first === undefined) {
        first = new Map([...now].map(([pid, p]) => [pid, p.started]));
        const root = tree[0] === undefined ? undefined : now.get(tree[0].pid);
        const rootPid = tree[0]?.pid;
        if (root !== undefined && root.sid === rootPid) session = rootPid;
        if (root !== undefined && root.pgid === rootPid)
          tty = realTty(root.tty);
      }
      for (const p of tree) {
        const g = now.get(p.pid)?.pgid;
        // Only a group one of the tree's own processes leads: a tree inside a larger group
        // (a stuck command under its agent) must not take up the rest of that group.
        if (g !== undefined && g > 1 && ever.has(g)) groups.add(g);
      }
      const found: number[] = [];
      for (const [pid, p] of now) {
        if (ever.has(pid) || first.get(pid) === p.started) continue;
        const kin =
          (p.pgid !== undefined && groups.has(p.pgid)) ||
          (session !== undefined && p.sid === session) ||
          (stands && tty !== undefined && p.tty === tty);
        if (kin) found.push(pid);
      }
      if (found.length === 0) return [];
      const at = await started(found);
      return found.flatMap((pid) => {
        const s = at.get(pid);
        return s === undefined ? [] : [{ pid, started: s }];
      });
    },
  };
}

/**
 * The `Family` of a Windows machine that is only listed, not reached (no job object can be made
 * there). A process that was not running at the first listing belongs to the tree when it names
 * a process of the tree as its parent, that number is no running process's now, and it did not
 * start before that parent.
 */
export function staleFamily(
  list: () => Promise<Map<number, Listed> | undefined>,
): Family {
  let first: Map<number, string> | undefined;
  const ever = new Map<number, string>();
  return {
    more: async (tree) => {
      const now = await list();
      if (now === undefined) return [];
      for (const p of tree) ever.set(p.pid, p.started);
      first ??= new Map([...now].map(([pid, p]) => [pid, p.started]));
      const out: Seen[] = [];
      for (const [pid, p] of now) {
        if (ever.has(pid) || first.get(pid) === p.started) continue;
        const parent = ever.get(p.ppid);
        if (parent === undefined || now.has(p.ppid)) continue;
        if (startedAfter(p.started, parent))
          out.push({ pid, started: p.started });
      }
      return out;
    },
  };
}

/** Every process with its parent, group, session, terminal, state, start and name. */
const KIN_ARGV = [
  "ps",
  "-axo",
  "pid=,ppid=,pgid=,sess=,tty=,stat=,lstart=,comm=",
];

/** A start as its machine words it, in milliseconds. */
function startMs(started: string, kind: "filetime" | "date" | "ticks"): number {
  if (kind === "date") return Date.parse(started);
  const n = Number(started);
  // FILETIME counts 100 ns steps; Linux counts clock ticks, 100 a second.
  return kind === "filetime" ? n / 10_000 : n * 10;
}

// ---------------------------------------------------------------------------
// This machine

function local(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    timeout: 15_000,
    windowsHide: true,
  });
  return r.stdout ?? "";
}

/** macOS and other systems with no /proc: one `ps` for all of them. */
function startedByPs(pids: number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (pids.length === 0) return out;
  const text = local("ps", ["-o", "pid=,stat=,lstart=", "-p", pids.join(",")]);
  for (const line of text.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    // `Z`: it has ended, and only its parent has not taken note.
    if (m === null || (m[2] as string).startsWith("Z")) continue;
    out.set(Number(m[1]), (m[3] as string).replace(/\s+/g, " "));
  }
  return out;
}

/** The `pid name` lines of `ps -o pid=,comm=`, each name without its folder. */
export function parseNames(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(line);
    if (m !== null) out.set(Number(m[1]), shortName(m[2] as string));
  }
  return out;
}

/** Windows and Linux are asked directly (a listing of every program takes half a minute on a busy Windows machine). */
function localNames(pids: number[], direct: boolean): Map<number, string> {
  if (pids.length === 0) return new Map();
  if (!direct)
    return parseNames(local("ps", ["-o", "pid=,comm=", "-p", pids.join(",")]));
  const out = new Map<number, string>();
  for (const pid of pids) {
    const name = processName(pid);
    if (name !== undefined) out.set(pid, name);
  }
  return out;
}

/**
 * What `sh` runs to watch over processes held still: it waits on its input, which the stopping
 * program holds open. The word `done` ends it. An input that closes without it (the stopping
 * program is gone, or could not tell them) makes it let `$@` go again (SIGCONT).
 */
export const HOLD_GUARD = `read -r said; [ "$said" = done ] || kill -CONT "$@" 2>/dev/null`;

/** A watcher over processes held still. */
export interface HoldGuard {
  pid: number | undefined;
  /** End the watching. `told` false: it lets them go again first. */
  over(told: boolean): void;
}

/**
 * Start the watcher for processes this program is about to hold still (macOS and Linux). A stop
 * that is ended half-way (its process killed, the machine's session closed) would otherwise
 * leave an agent's programs held still for ever: nothing else lets them go. The watcher is a
 * program of its own, in its own session, so it outlives this one.
 *
 * It holds on for as long as this program runs, however long the stop takes, and it ends by
 * itself: it is never ended by its number, which could be another program's by then.
 */
export function holdGuard(pids: number[]): HoldGuard | undefined {
  try {
    const p = spawn("sh", ["-c", HOLD_GUARD, "sh", ...pids.map(String)], {
      stdio: ["pipe", "ignore", "ignore"],
      detached: true,
      windowsHide: true,
    });
    p.on("error", () => {});
    p.stdin.on("error", () => {});
    p.unref();
    return {
      pid: p.pid,
      over: (told) => {
        p.stdin.end(told ? "done\n" : "");
      },
    };
  } catch {
    return undefined;
  }
}

/** The processes of the machine this program runs on. */
export function localTreeHost(): TreeHost {
  const windows = process.platform === "win32";
  const linux = process.platform === "linux";
  const guards: HoldGuard[] = [];
  const host: TreeHost = {
    parentsGoStale: windows,
    parents: async () => sampleParents(),
    started: async (pids) => {
      if (!windows && !linux) return startedByPs(pids);
      const out = new Map<number, string>();
      for (const pid of pids) {
        const at = processStarted(pid);
        if (at !== undefined) out.set(pid, at);
      }
      return out;
    },
    end: async (pids, force, seen) => {
      if (pids.length === 0) return;
      // Windows cannot ask a program without a window, and `taskkill` without /F took seconds to
      // say so for each: nothing is sent, and the wait that follows lets a short program finish.
      if (!force && windows) return;
      const at = new Map((seen ?? []).map((p) => [p.pid, p.started]));
      // Read once more right before: the look they come from may be long ago, on a slow machine.
      const now = windows ? undefined : await host.started(pids);
      for (const pid of pids) {
        const started = at.get(pid);
        if (now !== undefined && started !== undefined)
          if (now.get(pid) !== started) continue; // gone, or another program's number now
        // Windows: ended through the system directly and only while it is the one noted; each
        // alone, never with `/T`, which would follow parent numbers that may be another program's.
        if (force && windows && started !== undefined) {
          if (!processEndExact(pid, started)) processEnd(pid, { alone: true });
        } else if (force) processEnd(pid, { alone: true });
        // Asked, and let go again if it was held still: one with no handler ends at once,
        // before it runs another instruction; one with a handler finishes its work.
        else
          for (const signal of ["SIGTERM", "SIGCONT"] as const)
            try {
              process.kill(pid, signal);
            } catch {
              // already gone
            }
      }
    },
    ...(windows
      ? {}
      : {
          freeze: async (seen: readonly Seen[]) => {
            if (seen.length === 0) return;
            const pids = seen.map((p) => p.pid);
            // First what lets them go again, then the holding: never held with nothing watching.
            const guard = holdGuard(pids);
            if (guard?.pid === undefined) return;
            guards.push(guard);
            for (const pid of pids)
              try {
                process.kill(pid, "SIGSTOP");
              } catch {
                // already gone
              }
          },
          release: (told: boolean) => {
            for (const guard of guards.splice(0)) guard.over(told);
          },
        }),
    names: async (pids) => localNames(pids, windows || linux),
    ms: (started) =>
      startMs(started, windows ? "filetime" : linux ? "ticks" : "date"),
    spare: spareOf,
    // Windows counts a start in 100 ns steps from the year 1601.
    ...(windows
      ? {
          now: () =>
            String((BigInt(Date.now()) + 11_644_473_600_000n) * 10_000n),
        }
      : {}),
  };
  host.family = windows
    ? jobFamily
    : () =>
        kinFamily(async () => {
          const all = parseProcessList(
            local(KIN_ARGV[0] as string, KIN_ARGV.slice(1)),
            false,
          );
          return all.size > 0 ? all : undefined;
        }, host.started);
  return host;
}

/**
 * The `Family` of this Windows machine: job objects. At each look every process of the tree
 * that is not in one yet is put in a new job of its own (a new, empty job can always be added
 * under the jobs a process is in already; one job for all could not, because a program's
 * runtime keeps its children in a job of its own). A process is put in only while it is the
 * one noted. Whatever a process starts from then on is in its job, whoever its parent was
 * and whether that parent still runs. The jobs are made when the ending begins and not when
 * the agent starts: a job from the start would also hold what the agent once started on purpose
 * to outlive it (a core, a window), and a stop would end those.
 */
function jobFamily(): Family | undefined {
  const jobs = processJobs();
  if (jobs === undefined) return undefined;
  const held = new Set<number>();
  return {
    more: async (tree) => {
      for (const p of tree)
        if (!held.has(p.pid) && jobs.add(p.pid, p.started)) held.add(p.pid);
      const inTree = new Set(tree.map((p) => p.pid));
      const out: Seen[] = [];
      for (const pid of jobs.members()) {
        if (inTree.has(pid)) continue;
        const started = processStarted(pid);
        if (started !== undefined) out.push({ pid, started });
      }
      return out;
    },
    close: () => jobs.close(),
  };
}

/** This program and everything it runs under, by the parents given. */
export function spareOf(
  parents: Map<number, number>,
  self: number = process.pid,
): Set<number> {
  const out = new Set<number>();
  let at: number | undefined = self;
  while (at !== undefined && !out.has(at)) {
    out.add(at);
    at = parents.get(at);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Another machine, through the core (`machine.exec`), with the system's own tools only

type ExecClient = Pick<HcClient, "call">;

/** Every process as `pid parent start name`, the start in 100 ns steps. */
const WINDOWS_LIST =
  'Get-CimInstance Win32_Process | ForEach-Object { if ($_.CreationDate) { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToFileTimeUtc()) $($_.Name)" } }';

/**
 * How long another machine's watcher waits, in seconds, before it lets the held processes go. A
 * stop that still works says so every `HOLD_RENEW_MS`, and the wait begins again.
 */
export const HOLD_MAX_S = 60;
export const HOLD_RENEW_MS = 15_000;

/**
 * Shell: each process is named `<number> <start>`, as this file notes it, and `same` prints the
 * numbers of those that still are the process with that start. Every signal sent on another
 * machine goes through it, in the same command, so a number that has become another program's
 * since the last look is left alone.
 */
const REMOTE_SAME = `L='
'
line() { ps -o pid=,lstart= -p "$1" 2>/dev/null | tr -s ' ' | sed 's/^ //;s/ $//'; }
same() {
  list=; for p; do list="$list,\${p%% *}"; done
  now=$(line "\${list#,}")
  for p; do case "$L$now$L" in *"$L$p$L"*) echo "\${p%% *}";; esac; done
}
`;

/** The watcher on another machine: `$0` seconds after it was last told to go on (USR1), let `$@` go. */
export const REMOTE_WATCH = `n=0; trap n=0 USR1
while [ "$n" -lt "$0" ]; do sleep 1; n=$((n+1)); done
${REMOTE_SAME}kill -CONT $(same "$@")`;

/**
 * Hold `$@` still on another machine (`$1`, taken off first, is `REMOTE_WATCH`). First a watcher
 * is started there that lets them go after `$0` seconds, and its own `<number> <start>` is
 * printed. The core ends the process group of every command it has run, so the watcher needs a
 * session of its own: `setsid` (Linux), perl (macOS has no `setsid`), or else a process group of
 * its own through the shell's job control. On Linux the core also ends, wherever they went, the
 * programs that carry the environment it gave the command (herdr-core 0.1.22), so the watcher
 * starts with a clean one: `env` runs first, so one that leads its own group has it already.
 * `TZ` stays, because `ps` writes a start in that zone.
 * Nothing is held before the watcher is seen to lead its own group, and nothing at all when
 * there is no way to give it one: the tree is then ended without being held.
 */
export const REMOTE_HOLD = `${REMOTE_SAME}W=$1; shift
clean() { exec env -i PATH="$PATH" LC_ALL=C \${TZ+TZ="$TZ"} "$@" </dev/null >/dev/null 2>&1; }
apart() {
  i=0
  while [ "$i" -lt 40 ]; do
    [ "$(ps -o pgid= -p "$1" 2>/dev/null | tr -d ' ')" = "$1" ] && return 0
    kill -0 "$1" 2>/dev/null || return 1
    sleep 0.05; i=$((i+1))
  done
  kill "$1" 2>/dev/null; return 1
}
for how in setsid perl jobs; do
  case $how in
    setsid) command -v setsid >/dev/null 2>&1 || continue
      clean setsid sh -c "$W" "$0" "$@" & ;;
    perl) command -v perl >/dev/null 2>&1 || continue
      clean perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV' sh -c "$W" "$0" "$@" & ;;
    jobs) set -m 2>/dev/null
      clean sh -c "$W" "$0" "$@" & ;;
  esac
  w=$!
  if apart "$w"; then line "$w"; kill -STOP $(same "$@") 2>/dev/null; exit 0; fi
done
exit 1`;

/** Tell the watchers `$@` that the stop still works. */
export const REMOTE_RENEW = `${REMOTE_SAME}kill -USR1 $(same "$@") 2>/dev/null`;

/** The holding is over: let go the first `$0` of `$@` that still run, and end the watchers, the rest. */
export const REMOTE_RELEASE = `${REMOTE_SAME}kill -CONT $(same "$@") 2>/dev/null
shift "$0"; kill $(same "$@") 2>/dev/null`;

/** Ask `$@` to end, and let go again what was held still. */
export const REMOTE_ASK = `${REMOTE_SAME}p=$(same "$@"); kill -15 $p 2>/dev/null; kill -CONT $p 2>/dev/null`;
/** End `$@` outright. */
export const REMOTE_FORCE = `${REMOTE_SAME}kill -9 $(same "$@") 2>/dev/null`;

/** The processes of the machine `machine`, which runs Windows or not. */
export function remoteTreeHost(
  client: ExecClient,
  machine: string,
  windows: boolean,
  o: { holdS?: number; renewMs?: number } = {},
): TreeHost {
  let last = new Map<number, Listed>();
  const word = (p: Seen) => `${p.pid} ${p.started}`;
  // What is held still now, what watches over it there, and the timer that tells it to go on.
  let held: string[] = [];
  let guards: string[] = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let renewing: Promise<unknown> | undefined;
  const exec = async (argv: string[]) => {
    const r = await client.call("machine.exec", {
      argv,
      on: machine,
      timeout: 30,
      ...(windows ? {} : { env: { LC_ALL: "C" } }),
    });
    return {
      code: r.code ?? null,
      stdout: Buffer.from(r.stdout, "base64").toString("utf8"),
    };
  };
  return {
    parentsGoStale: windows,
    parents: async () => {
      const r = await exec(
        windows
          ? [
              "powershell",
              "-NoProfile",
              "-NonInteractive",
              "-Command",
              WINDOWS_LIST,
            ]
          : KIN_ARGV,
      );
      if (r.code !== 0) return undefined;
      last = parseProcessList(r.stdout, windows);
      if (last.size === 0) return undefined;
      return new Map([...last].map(([pid, p]) => [pid, p.ppid]));
    },
    // From the same look as `parents`, so a number and its start belong together.
    started: async (pids) => {
      const out = new Map<number, string>();
      for (const pid of pids) {
        const p = last.get(pid);
        if (p !== undefined) out.set(pid, p.started);
      }
      return out;
    },
    end: async (pids, force, seen) => {
      if (pids.length === 0) return;
      if (windows) {
        const each = pids.flatMap((p) => ["/PID", String(p)]);
        await exec(["taskkill", ...(force ? ["/F"] : []), ...each]);
        return;
      }
      const at = new Map((seen ?? []).map((p) => [p.pid, p.started]));
      const them = pids.flatMap((pid) => {
        const started = at.get(pid) ?? last.get(pid)?.started;
        return started === undefined ? [] : [word({ pid, started })];
      });
      await exec([
        "sh",
        "-c",
        force ? REMOTE_FORCE : REMOTE_ASK,
        "sh",
        ...them,
      ]);
    },
    ...(windows
      ? {}
      : {
          freeze: async (seen: readonly Seen[]) => {
            if (seen.length === 0) return;
            const them = seen.map(word);
            held.push(...them);
            // That machine lets them go by itself should this program be gone or cut off.
            const r = await exec([
              "sh",
              "-c",
              REMOTE_HOLD,
              String(o.holdS ?? HOLD_MAX_S),
              REMOTE_WATCH,
              ...them,
            ]);
            guards.push(
              ...r.stdout.split("\n").filter((l) => /^\d+ \S/.test(l)),
            );
            timer ??= setInterval(() => {
              if (renewing !== undefined || guards.length === 0) return;
              renewing = exec(["sh", "-c", REMOTE_RENEW, "sh", ...guards])
                .catch(() => undefined) // the next one may get through
                .finally(() => {
                  renewing = undefined;
                });
            }, o.renewMs ?? HOLD_RENEW_MS);
            timer.unref?.();
          },
          // The same whether they were told or not: what was asked is let go already, and what
          // was forced is gone.
          release: async () => {
            clearInterval(timer);
            timer = undefined;
            const [them, watchers] = [held, guards];
            held = [];
            guards = [];
            if (them.length === 0) return;
            await renewing;
            // Should this not get through, the watchers let them go when their time is over.
            await exec([
              "sh",
              "-c",
              REMOTE_RELEASE,
              String(them.length),
              ...them,
              ...watchers,
            ]).catch(() => undefined);
          },
        }),
    names: async (pids) => {
      const out = new Map<number, string>();
      for (const pid of pids) {
        const name = last.get(pid)?.name;
        if (name !== undefined) out.set(pid, name);
      }
      return out;
    },
    ms: (started) => startMs(started, windows ? "filetime" : "date"),
    // From the listing of the same look (`parents` has just read it).
    family: () =>
      windows
        ? staleFamily(async () => last)
        : kinFamily(
            async () => last,
            async (pids) =>
              new Map(
                pids.flatMap((pid) => {
                  const p = last.get(pid);
                  return p === undefined ? [] : [[pid, p.started] as const];
                }),
              ),
          ),
  };
}

// ---------------------------------------------------------------------------
// A terminal

/** Which machine's processes a terminal's program belongs to; undefined to end no tree. */
export type TreeHostFor = (
  client: ExecClient,
  terminal: Terminal,
) => TreeHost | undefined;

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

function realTreeHost(client: ExecClient, t: Terminal): TreeHost | undefined {
  const slash = t.address.indexOf("/");
  if (slash < 0) return localTreeHost();
  // A terminal on another machine says by its folder which system that is.
  if (typeof t.cwd !== "string" || t.cwd === "") return undefined;
  return remoteTreeHost(
    client,
    t.address.slice(0, slash),
    WINDOWS_PATH.test(t.cwd),
  );
}

let hostFor: TreeHostFor = realTreeHost;

/**
 * Replace how a terminal's machine is reached, and get the way back. The tests preload one that
 * reaches none, so a made-up terminal's process number never ends a real program.
 */
export function standInTreeHost(next: TreeHostFor): () => void {
  const before = hostFor;
  hostFor = next;
  return () => {
    hostFor = before;
  };
}

export interface StopOptions {
  /** How the terminal's machine is reached; default: this machine, or the core's `machine.exec`. */
  host?: TreeHostFor;
  /** Passed to `endTree`. */
  end?: EndTreeOptions;
  /** The terminal as the caller just read it, to save reading it again; null: it could not be read. */
  before?: Terminal | null;
}

export interface Stopped {
  /** The terminal as the core saw it after the kill, like `terminal.kill`. */
  terminal: Terminal;
  /**
   * True when the machine was looked at after the ending, so `left` is what is known. False
   * when its programs could not be read (before or after): what it started may still run.
   * A terminal that was not running has nothing to check and counts as checked.
   */
  checked: boolean;
  /** The programs of its tree that still run at the last look; empty when none does. */
  left: Left[];
}

/** Whether a stop did all it says: the terminal finished and none of its programs is seen running. */
export const stoppedClean = (s: Stopped): boolean =>
  s.terminal.state === "finished" && s.checked && s.left.length === 0;

/**
 * End a terminal's program and everything it started, and look at the machine afterwards.
 * Failing to see or end the tree never fails the stop (the terminal is ended either way), but
 * it is said: `checked` is then false, and a program that still runs is in `left`.
 */
export async function stopTerminal(
  client: ExecClient,
  address: string,
  o: StopOptions = {},
): Promise<Stopped> {
  const before =
    o.before !== undefined
      ? o.before
      : await client
          .call("terminal.get", { terminal: address })
          .catch(() => undefined);
  const root =
    before?.state === "live" && typeof before.pid === "number"
      ? before.pid
      : undefined;
  let e: Ending | undefined;
  if (before != null && root !== undefined) {
    try {
      const host = (o.host ?? hostFor)(client, before);
      const seen = host === undefined ? undefined : await seeTree(host, root);
      if (host !== undefined && seen !== undefined) {
        e = ending(host, seen, true);
        // The terminal still stands, so a `git commit` under it can finish and leave no `index.lock`.
        await ask(e, o.end ?? {}, new Set([root]));
        // The core ends the program next: if it still runs now, what it started up to now is its own.
        const at = (await host.started([root])).get(root);
        const noted = e.mine.get(root);
        if (at !== undefined && at === noted)
          stamp(e, [{ pid: root, started: at }]);
      }
    } catch {
      // The terminal is ended below all the same.
    }
  }
  // From here its tty may be given to another terminal.
  if (e !== undefined) e.stands = false;
  const terminal = await createTerminalOps(client).kill(address);
  // One that was not running has nothing left; a running one whose programs were not read is not checked.
  if (before != null && before.state !== "live")
    return { terminal, checked: true, left: [] };
  if (e === undefined) return { terminal, checked: false, left: [] };
  try {
    const r = await force(e, o.end ?? {});
    return { terminal, checked: r.looked, left: r.left };
  } catch {
    return { terminal, checked: false, left: [] };
  }
}

/** What a stop or close says in one line: `word` is "stopped" or "closed". */
export function stopLine(word: string, address: string, s: Stopped): string {
  if (s.terminal.state !== "finished")
    return `${address} is not ${word}: its terminal still runs`;
  if (s.left.length > 0)
    return `${address} is not ${word}: its terminal is ended, but ${s.left.length} of its programs still run: ${namesOf(s.left)}`;
  if (!s.checked)
    return `${address}: its terminal is ended, but its machine's programs could not be read, so what it started may still run`;
  return `${word} ${address}`;
}

// ---------------------------------------------------------------------------
// What an agent left running on purpose

/** A program that started this long after the agent's own is something the agent started, not part of it. */
export const JOB_AFTER_MS = 30_000;
/** Programs the system or the agent program starts beside it all session long; never a job. */
const NOT_A_JOB = /^(?:caffeinate|conhost(?:\.exe)?)$/i;

/**
 * The programs a running terminal's agent has started and left going (a dev server, a build):
 * everything under its program that started more than `JOB_AFTER_MS` after it. Undefined when
 * the machine cannot be looked at. Idle sleep asks this, and does not put such an agent to
 * sleep: closing it would end the job with it.
 */
export async function leftJobs(
  client: ExecClient,
  terminal: Terminal,
  o: { host?: TreeHostFor } = {},
): Promise<Left[] | undefined> {
  if (terminal.state !== "live" || typeof terminal.pid !== "number")
    return undefined;
  let host: TreeHost | undefined;
  try {
    host = (o.host ?? hostFor)(client, terminal);
  } catch {
    return undefined;
  }
  if (host === undefined || host.ms === undefined) return undefined;
  const ms = host.ms;
  try {
    const seen = await seeTree(host, terminal.pid);
    const root = seen?.find((p) => p.pid === terminal.pid);
    if (seen === undefined || root === undefined) return undefined;
    const from = ms(root.started);
    const late = seen.filter(
      (p) => p.pid !== root.pid && ms(p.started) - from > JOB_AFTER_MS,
    );
    if (late.length === 0) return [];
    const names = (await host.names?.(late.map((p) => p.pid))) ?? new Map();
    return late
      .map((p) => {
        const name = names.get(p.pid);
        return name === undefined ? p : { ...p, name };
      })
      .filter((p: Left) => p.name === undefined || !NOT_A_JOB.test(p.name));
  } catch {
    return undefined;
  }
}
