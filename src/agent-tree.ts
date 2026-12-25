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
// One function for every caller: `stopTerminal` (close, teardown, sleep and the Stop button all
// reach it through `closeAgent` or `fleetctl agent stop`), and `seeTree` + `endTree` for a
// caller that ends a tree without a terminal.
import { spawnSync } from "node:child_process";
import { processStarted } from "./check-procs.ts";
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
  /** End exactly these processes, each alone. */
  end(pids: number[]): Promise<void>;
  /** Processes never ended: the program doing the closing and what it runs under. */
  spare?(parents: Map<number, number>): Set<number>;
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
  /** How many times the machine is looked at again for what is left; default 4. */
  passes?: number;
  /** The pause between two looks, in ms; default 250. */
  waitMs?: number;
}

/**
 * End what still runs of a noted tree, and all it started since. Returns the numbers of the
 * processes it ended. A noted process that is gone, or whose number now belongs to another
 * program, is left alone.
 */
export async function endTree(
  host: TreeHost,
  seen: Seen[],
  o: EndTreeOptions = {},
): Promise<number[]> {
  const mine = new Map(seen.map((s) => [s.pid, s.started]));
  const ended = new Set<number>();
  const passes = o.passes ?? 4;
  for (let pass = 0; pass < passes; pass++) {
    const parents = await host.parents();
    if (parents === undefined) break;
    const left = await under(
      host,
      parents,
      [...mine].map(([pid, started]) => ({ pid, started })),
    );
    const spare = host.spare?.(parents) ?? new Set<number>();
    const targets = left.filter((p) => !spare.has(p.pid));
    if (targets.length === 0) break;
    // What was started since is followed on the next look too.
    for (const p of targets) mine.set(p.pid, p.started);
    await host.end(targets.map((p) => p.pid));
    for (const p of targets) ended.add(p.pid);
    if (pass + 1 < passes) await sleep(o.waitMs ?? 250);
  }
  return [...ended];
}

// ---------------------------------------------------------------------------
// This machine

/** macOS and other systems with no /proc: one `ps` for all of them. */
function startedByPs(pids: number[]): Map<number, string> {
  const out = new Map<number, string>();
  if (pids.length === 0) return out;
  const r = spawnSync(
    "ps",
    ["-o", "pid=,stat=,lstart=", "-p", pids.join(",")],
    {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      timeout: 10_000,
      windowsHide: true,
    },
  );
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    // `Z`: it has ended, and only its parent has not taken note.
    if (m === null || (m[2] as string).startsWith("Z")) continue;
    out.set(Number(m[1]), (m[3] as string).replace(/\s+/g, " "));
  }
  return out;
}

/** The processes of the machine this program runs on. */
export function localTreeHost(): TreeHost {
  const windows = process.platform === "win32";
  return {
    parentsGoStale: windows,
    parents: async () => sampleParents(),
    started: async (pids) => {
      if (!windows && process.platform !== "linux") return startedByPs(pids);
      const out = new Map<number, string>();
      for (const pid of pids) {
        const at = processStarted(pid);
        if (at !== undefined) out.set(pid, at);
      }
      return out;
    },
    end: async (pids) => {
      for (const pid of pids) processEnd(pid, { alone: true });
    },
    spare: (parents) => {
      const out = new Set<number>();
      let at: number | undefined = process.pid;
      while (at !== undefined && !out.has(at)) {
        out.add(at);
        at = parents.get(at);
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Another machine, through the core (`machine.exec`), with the system's own tools only

type ExecClient = Pick<HcClient, "call">;

const PS_ARGV = ["ps", "-axo", "pid=,ppid=,stat=,lstart="];
/** Every process as `pid parent start`, the start in 100 ns steps. */
const WINDOWS_LIST =
  'Get-CimInstance Win32_Process | ForEach-Object { if ($_.CreationDate) { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToFileTimeUtc())" } }';

/** Read `pid parent start` lines (Windows) or `ps` lines (elsewhere). */
export function parseProcessList(
  text: string,
  windows: boolean,
): Map<number, { ppid: number; started: string }> {
  const out = new Map<number, { ppid: number; started: string }>();
  for (const line of text.split(/\r?\n/)) {
    if (windows) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/.exec(line);
      if (m !== null)
        out.set(Number(m[1]), { ppid: Number(m[2]), started: m[3] as string });
      continue;
    }
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (m === null || (m[3] as string).startsWith("Z")) continue;
    out.set(Number(m[1]), {
      ppid: Number(m[2]),
      started: (m[4] as string).replace(/\s+/g, " "),
    });
  }
  return out;
}

/** The processes of the machine `machine`, which runs Windows or not. */
export function remoteTreeHost(
  client: ExecClient,
  machine: string,
  windows: boolean,
): TreeHost {
  let last = new Map<number, { ppid: number; started: string }>();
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
          : PS_ARGV,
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
    end: async (pids) => {
      if (pids.length === 0) return;
      await exec(
        windows
          ? ["taskkill", "/F", ...pids.flatMap((p) => ["/PID", String(p)])]
          : ["kill", "-9", ...pids.map(String)],
      );
    },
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

/**
 * End a terminal's program and everything it started. Returns the terminal as the core saw it
 * after the kill, like `terminal.kill`. Failing to see or end the tree never fails the stop:
 * the terminal is ended either way.
 */
export async function stopTerminal(
  client: ExecClient,
  address: string,
  o: StopOptions = {},
): Promise<Terminal> {
  const before =
    o.before !== undefined
      ? o.before
      : await client
          .call("terminal.get", { terminal: address })
          .catch(() => undefined);
  let host: TreeHost | undefined;
  let seen: Seen[] | undefined;
  if (before?.state === "live" && typeof before.pid === "number") {
    try {
      host = (o.host ?? hostFor)(client, before);
      if (host !== undefined) seen = await seeTree(host, before.pid);
    } catch {
      seen = undefined;
    }
  }
  const after = await createTerminalOps(client).kill(address);
  if (host !== undefined && seen !== undefined && seen.length > 0) {
    try {
      await endTree(host, seen, o.end);
    } catch {
      // The terminal is ended; what could not be looked at is left as it was before this task.
    }
  }
  return after;
}
