// A stuck agent (task P10.SS1.SH1.T239): what the supervisor's Rule D needs to end what is stuck
// without ever ending something that still works. It looks at the agent program's own processes for
// the command it runs, when that command last wrote anything, and the limit the command was given;
// it ends the process tree; and it words the restart note and the one Decisions item.
//
// Progress is output: the screen, a file the command holds open for writing, or any file written in the
// isolated copy, ignored folders included. Output into a pipe cannot be read, so there the CPU use of
// the processes stands for it. CPU use with no pipe is not progress (the owner's order), but such an
// agent is not ended either: the owner is asked. So is he about anything that cannot be seen.
// Standard library only.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { autocommitBerth } from "./berth-push.ts";
import { processStarted } from "./check-procs.ts";
import type { DecisionOption } from "./decision-options.ts";
import { readFleetSettings } from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import type { LedgerRecord } from "./ledger.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import { processAlive, processTreeEnd } from "./proc.ts";
import { descendantsOf, sampleParents } from "./process-tree.ts";
import { repoVisibility, type Visibility } from "./repo-visibility.ts";

/** The supervisor's ledger record of each step taken on a stuck agent; `stage` names the step. */
export const SUPERVISOR_STUCK_KIND = "supervisor.stuck";
/** Prefix of `hold.source` for the one Decisions item of a stuck Task. */
const SOURCE_PREFIX = "stuck:";
/** A process that starts this long after its agent program is a command, not a helper started with it. */
const HELPER_START_MS = 30_000;
/** How much of the end of an agent's session file is read for the call it is waiting on. */
const TRANSCRIPT_TAIL = 1024 * 1024;
/** Processes that use at least this share of one core between two looks are busy. */
const BUSY_SHARE = 0.01;

// ---------------------------------------------------------------------------
// Settings

/** The stuck limits set in the fleet's `settings.json`, in ms; one that is not set is left out. */
export function stuckLimits(fleetHome: string): {
  stuckMs?: number;
  stuckTellMs?: number;
  stuckEndMs?: number;
} {
  const s = readFleetSettings(fleetHome);
  const ms = (m: number) => Math.round(m * 60_000);
  return {
    ...(s?.stuck_ask_minutes === undefined
      ? {}
      : { stuckMs: ms(s.stuck_ask_minutes) }),
    ...(s?.stuck_raise_minutes === undefined
      ? {}
      : { stuckTellMs: ms(s.stuck_raise_minutes) }),
    ...(s?.stuck_end_minutes === undefined
      ? {}
      : { stuckEndMs: ms(s.stuck_end_minutes) }),
  };
}

// ---------------------------------------------------------------------------
// The screen

const TIME =
  /\b\d+(?:[.:]\d+)*\s*(?:ms|s|m|h|d|secs?|seconds?|mins?|minutes?|hrs?|hours?|days?)\b|\b\d{1,2}:\d{2}(?::\d{2})?\b/gi;

/**
 * The screen without what moves while nothing happens: spinners, status lines, clocks and timers.
 * Counters in the output stay, so a test run that prints `test 41 ok`, `test 42 ok` is progress.
 */
export function screenProgress(screen: string | undefined): string {
  return String(screen ?? "")
    .split("\n")
    .filter((l) => !/interrupt|tokens|thinking|\besc\b/i.test(l))
    .join("\n")
    .replace(TIME, " ")
    .replace(/[^A-Za-z0-9\n ]+/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
}

/** The token counts on the screen: they grow while the model writes, and stand still while it hangs. */
export function screenTokens(screen: string | undefined): string {
  return [...String(screen ?? "").matchAll(/([\d.,]+\s*[kKM]?)\s+tokens\b/g)]
    .map((m) => m[1])
    .join(" ");
}

/** The words of the supervisor's question, which shows on the agent's own screen once it is asked. */
export const ASK_WORDS = "Supervisor: no visible progress";

/** Whether the question shows on the screen, however the terminal wrapped it. */
export function showsQuestion(screen: string | undefined): boolean {
  return String(screen ?? "")
    .replace(/[^A-Za-z]+/g, "")
    .includes(ASK_WORDS.replace(/[^A-Za-z]+/g, ""));
}

// ---------------------------------------------------------------------------
// The processes

export interface Proc {
  pid: number;
  ppid: number;
  /** When it started, ms since the epoch: with the pid it names one process for good. */
  started: number;
  /** Its command line; empty on Windows, where it is not read. */
  command: string;
  /** Processor time used so far, in ms; absent on Windows. */
  cpu?: number;
}

/** The processor time each process had used at one look, by pid and start. */
export interface CpuSample {
  at: number;
  used: Map<string, number>;
}

export interface StuckLook {
  /** The commands the agent program runs now, without its helpers (MCP servers and the like). */
  commands: Proc[];
  /** With no sure command: what else runs under the agent, which may be one (or a helper of an unknown kind). */
  others?: Proc[];
  /** Every process under the agent program. */
  all: Proc[];
  /** When a command, or the isolated copy, was last written to; null when nothing says. */
  outputAt: number | null;
  /** Until when a command may run by the limit it was given; null when it was given none. */
  limitUntil: number | null;
  /** The processes used the processor since the last look, and none writes into a pipe. */
  busy?: boolean;
  /** Why it cannot be known whether it still works; absent when everything was seen. */
  unseen?: string;
  /** For the next look's `before`. */
  cpu?: CpuSample;
}

export interface LookInput {
  /** The agent program's process. */
  pid: number;
  screen: string;
  berth: string;
  /** The agent's session file, when its program keeps one. */
  transcript?: string;
  /** Files written after this count as output of the isolated copy. */
  since: number;
  /** The last look's processor times. */
  before?: CpuSample;
  now: number;
}

function listMac(): Proc[] | undefined {
  const r = spawnSync(
    "ps",
    ["-axww", "-o", "pid=,ppid=,lstart=,time=,command="],
    {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
      maxBuffer: 64 * 1024 * 1024,
      timeout: 10_000,
      windowsHide: true,
    },
  );
  if (r.error !== undefined || r.status !== 0) return undefined;
  const out: Proc[] = [];
  for (const line of r.stdout.split("\n")) {
    const m =
      /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+([\d:.]+)\s+(.*)$/.exec(
        line,
      );
    // `<defunct>`: it has ended, and only its parent has not taken note.
    if (m === null || m[5] === "<defunct>") continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      started: Date.parse((m[3] as string).replace(/\s+/g, " ")),
      // `minutes:seconds.hundredths`
      cpu: (m[4] as string)
        .split(":")
        .reduce((sum, part) => sum * 60 + Number(part) * 1000, 0),
      command: m[5] as string,
    });
  }
  return out;
}

function listLinux(): Proc[] | undefined {
  const parents = sampleParents();
  const boot = /^btime (\d+)$/m.exec(readFileSync("/proc/stat", "utf8"))?.[1];
  if (parents === undefined || boot === undefined) return undefined;
  const out: Proc[] = [];
  for (const [pid, ppid] of parents) {
    const ticks = processStarted(pid);
    if (ticks === undefined) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const f = stat
        .slice(stat.lastIndexOf(")") + 1)
        .trim()
        .split(/\s+/);
      out.push({
        pid,
        ppid,
        cpu: (Number(f[11]) + Number(f[12])) * 10,
        started: Number(boot) * 1000 + Number(ticks) * 10, // 100 ticks a second
        command: readFileSync(`/proc/${pid}/cmdline`, "utf8")
          .replace(/\0+$/, "")
          .replaceAll("\0", " "),
      });
    } catch {
      // it ended meanwhile
    }
  }
  return out;
}

function listWindows(): Proc[] | undefined {
  const parents = sampleParents();
  if (parents === undefined) return undefined;
  const out: Proc[] = [];
  for (const [pid, ppid] of parents) {
    const at = processStarted(pid); // 100 ns steps since 1601
    if (at !== undefined)
      out.push({
        pid,
        ppid,
        started: Math.round(Number(at) / 10_000) - 11_644_473_600_000,
        command: "",
      });
  }
  return out;
}

/** Every process with its start time; undefined when the system cannot say. */
function listAll(): Proc[] | undefined {
  try {
    if (process.platform === "win32") return listWindows();
    return process.platform === "linux" ? listLinux() : listMac();
  } catch {
    return undefined;
  }
}

/** The processes under `root` and the root itself. */
function treeOf(root: number): Proc[] | undefined {
  const list = listAll();
  if (list === undefined) return undefined;
  const under = new Set(
    descendantsOf(new Map(list.map((p) => [p.pid, p.ppid])), root),
  );
  return list.filter((p) => under.has(p.pid));
}

const program = (command: string): string =>
  basename(command.trim().split(/\s+/)[0] ?? "").replace(/^-/, "");

/** Started with the agent program to serve it (an MCP server), or to keep the Mac awake: never what is stuck. */
function isHelper(p: Proc, agent: Proc): boolean {
  // Claude Code starts a new `caffeinate` every 5 min, all session long.
  if (program(p.command) === "caffeinate") return true;
  return (
    p.started - agent.started <= HELPER_START_MS && /\bmcp\b/i.test(p.command)
  );
}

/** Whether a process is surely a command the agent ran, so it can be named as what is stuck. */
function isCommand(p: Proc, agent: Proc): boolean {
  return /^(?:ba|z|da|k|fi)?sh$/.test(program(p.command))
    ? /\s-\w*c\s/.test(p.command)
    : p.started - agent.started > HELPER_START_MS;
}

/** The files the processes have open for writing, and whether one's output goes into a pipe; undefined when unknown. */
function written(
  pids: number[],
): { files: string[]; piped: boolean } | undefined {
  const files: string[] = [];
  let piped = false;
  if (pids.length === 0) return { files, piped };
  if (process.platform === "linux") {
    for (const pid of pids) {
      const dir = `/proc/${pid}/fd`;
      try {
        for (const fd of readdirSync(dir)) {
          // The link's own mode says how the file was opened.
          if ((lstatSync(`${dir}/${fd}`).mode & 0o200) !== 0)
            files.push(`${dir}/${fd}`);
          if (
            (fd === "1" || fd === "2") &&
            /^(?:pipe|socket):/.test(readlinkSync(`${dir}/${fd}`))
          )
            piped = true;
        }
      } catch {
        if (processAlive(pid)) return undefined;
      }
    }
    return { files, piped };
  }
  const r = spawnSync(
    "lsof",
    ["-nP", "-w", "-p", pids.join(","), "-F", "pfatn"],
    {
      encoding: "utf8",
      env: process.env,
      maxBuffer: 64 * 1024 * 1024,
      timeout: 10_000,
      windowsHide: true,
    },
  );
  if (r.error !== undefined || r.status === null) return undefined;
  const seen = new Set<number>();
  let fd = "";
  let access = "";
  let type = "";
  for (const line of r.stdout.split("\n")) {
    const v = line.slice(1);
    if (line[0] === "p") seen.add(Number(v));
    else if (line[0] === "f") {
      fd = v;
      access = type = "";
    } else if (line[0] === "a") access = v;
    else if (line[0] === "t") {
      type = v;
      if ((fd === "1" || fd === "2") && /^(?:PIPE|FIFO|unix)$/.test(v))
        piped = true;
    } else if (line[0] === "n" && type === "REG" && /[wu]/.test(access))
      files.push(v);
  }
  // lsof also exits 1 when a process ended meanwhile; one it did not list and that still runs is unknown.
  return pids.some((p) => !seen.has(p) && processAlive(p))
    ? undefined
    : { files, piped };
}

/** A file in the isolated copy written after `since`, ignored folders (a build) included; undefined when unknown. */
function writtenIn(berth: string, since: number): string[] | undefined {
  const dir = mkdtempSync(join(tmpdir(), "fc-since-"));
  try {
    const ref = join(dir, "ref");
    writeFileSync(ref, "");
    utimesSync(ref, new Date(since), new Date(since));
    const r = spawnSync(
      "find",
      [
        ...[berth, "-name", ".git", "-prune", "-o"],
        ...["-type", "f", "-newer", ref, "-print", "-quit"],
      ],
      { encoding: "utf8", timeout: 10_000, windowsHide: true },
    );
    const hits = (r.stdout ?? "").split("\n").filter((l) => l !== "");
    if (hits.length > 0) return hits;
    return r.error === undefined && r.status === 0 ? [] : undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Whether the processes used the processor since the last look. */
function wasBusy(work: Proc[], now: CpuSample, before?: CpuSample): boolean {
  if (before === undefined || now.at <= before.at) return false;
  let used = 0;
  for (const p of work) {
    const k = `${p.pid}:${p.started}`;
    used += Math.max(0, (now.used.get(k) ?? 0) - (before.used.get(k) ?? 0));
  }
  return used >= (now.at - before.at) * BUSY_SHARE;
}

/**
 * Whether one of them waits for the machine's one test suite (src/test-lock.ts): the suite's runner
 * starts its first process only once it holds the lock. It gives up by itself after its own limit.
 */
function waitsForTestLock(work: Proc[]): boolean {
  return work.some(
    (p) =>
      /^bun\b/.test(program(p.command)) &&
      /\btest-all\.ts\b/.test(p.command) &&
      !work.some((c) => c.ppid === p.pid),
  );
}

function newest(files: string[]): number | null {
  let at: number | null = null;
  for (const f of files) {
    try {
      const s = statSync(f);
      if (s.isFile() && (at === null || s.mtimeMs > at)) at = s.mtimeMs;
    } catch {
      // gone, or not ours to read
    }
  }
  return at;
}

const UNIT: Record<string, number> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** The limit in `timeout 2h bun test`, in ms; 0 (none) for any other command. */
function timeoutOf(command: string): number {
  const words = command.trim().split(/\s+/);
  if (!/^g?timeout$/.test(basename(words[0] ?? ""))) return 0;
  for (let i = 1; i < words.length; i++) {
    const w = words[i] as string;
    if (w === "-s" || w === "-k" || w === "--signal" || w === "--kill-after")
      i++;
    else if (!w.startsWith("-")) {
      const m = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(w);
      return m === null ? 0 : Number(m[1]) * (UNIT[m[2] || "s"] as number);
    }
  }
  return 0;
}

/** `1h 5m 2s` in ms. */
function span(s: string): number {
  let ms = 0;
  for (const m of s.matchAll(/(\d+(?:\.\d+)?)\s*([smhd])/g))
    ms += Number(m[1]) * (UNIT[m[2] as string] as number);
  return ms;
}

/** The limit Claude Code shows beside a running command: `(5m 2s · timeout 10m)`. */
function screenLimit(screen: string, now: number): number {
  const m = /\(([\dhms. ]+)·\s*timeout\s+([\dhms. ]+)\)/.exec(screen);
  return m === null ? 0 : now - span(m[1] as string) + span(m[2] as string);
}

/** The latest end, by its own `timeout`, of a call in the session file that has no result yet. */
function transcriptLimit(file: string): number {
  let text: string;
  try {
    const fd = openSync(file, "r");
    try {
      const size = fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(size, TRANSCRIPT_TAIL));
      readSync(fd, buf, 0, buf.length, size - buf.length);
      text = buf.toString("utf8");
    } finally {
      closeSync(fd);
    }
  } catch {
    return 0;
  }
  const open = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (!line.includes('"tool_')) continue;
    try {
      const r = JSON.parse(line) as {
        timestamp?: string;
        message?: { content?: unknown };
      };
      if (!Array.isArray(r.message?.content)) continue;
      for (const c of r.message.content as Array<{
        type?: string;
        id?: string;
        tool_use_id?: string;
        input?: { timeout?: unknown };
      }>) {
        if (c.type === "tool_result") open.delete(String(c.tool_use_id));
        else if (c.type === "tool_use" && typeof c.input?.timeout === "number")
          open.set(
            String(c.id),
            Date.parse(String(r.timestamp)) + c.input.timeout,
          );
      }
    } catch {
      // the first line of the tail is cut
    }
  }
  return Math.max(0, ...[...open.values()].filter(Number.isFinite));
}

/** What the agent program runs, when it last wrote anything and until when it may; undefined when unknown. */
export function lookAtStuck(o: LookInput): StuckLook | undefined {
  const tree = treeOf(o.pid);
  const agent = tree?.find((p) => p.pid === o.pid);
  if (tree === undefined || agent === undefined) return undefined;
  const all = tree.filter((p) => p !== agent);
  // The topmost ones: what a command started itself belongs to it.
  const parents = new Map(all.map((p) => [p.pid, p.ppid]));
  const helpers = new Set(
    all
      .filter((p) => isHelper(p, agent))
      .flatMap((p) => descendantsOf(parents, p.pid)),
  );
  // Whatever is not surely a helper may be a command, so its output and its limit count.
  const work = all.filter((p) => !helpers.has(p.pid));
  const marked = work.filter((p) => isCommand(p, agent));
  const under = new Set(
    marked.flatMap((p) =>
      descendantsOf(parents, p.pid).filter((d) => d !== p.pid),
    ),
  );
  const commands = marked.filter((p) => !under.has(p.pid));
  const cpu: CpuSample = {
    at: o.now,
    used: new Map(work.map((p) => [`${p.pid}:${p.started}`, p.cpu ?? 0])),
  };
  const windows = process.platform === "win32";
  const open = windows ? undefined : written(work.map((p) => p.pid));
  const inCopy = windows ? undefined : writtenIn(o.berth, o.since);
  const busy = wasBusy(work, cpu, o.before);
  const outputs = [
    newest(open?.files ?? []),
    newest(inCopy ?? []),
    // Written into a pipe, which nothing can read along: only its work shows.
    (busy && open?.piped === true) || waitsForTestLock(work) ? o.now : null,
  ].filter((x): x is number => x !== null);
  const unseen = windows
    ? "what a command writes cannot be seen on Windows"
    : open === undefined
      ? "the files its commands write to could not be read"
      : inCopy === undefined
        ? "its isolated copy could not be searched"
        : undefined;
  const limit = Math.max(
    work.length === 0 ? 0 : screenLimit(o.screen, o.now),
    work.length === 0 || o.transcript === undefined
      ? 0
      : transcriptLimit(o.transcript),
    ...work.map((p) => {
      const t = timeoutOf(p.command);
      return t === 0 ? 0 : p.started + t;
    }),
  );
  return {
    commands,
    ...(commands.length > 0
      ? {}
      : { others: work.filter((p) => !work.some((w) => w.pid === p.ppid)) }),
    all,
    outputAt: outputs.length === 0 ? null : Math.max(...outputs),
    limitUntil: limit === 0 ? null : limit,
    busy: busy && open?.piped !== true,
    ...(unseen === undefined ? {} : { unseen }),
    cpu,
  };
}

/** End the commands and all they started, then whatever else of the agent's is still running. */
export function endStuck(look: StuckLook): void {
  for (const group of [look.commands, look.all]) {
    const now = new Map((listAll() ?? []).map((p) => [p.pid, p.started]));
    for (const p of group) {
      // Only the process that was seen: a pid the system gave to another one since is left alone.
      const started = now.get(p.pid);
      if (started !== undefined && Math.abs(started - p.started) < 1500)
        processTreeEnd(p.pid);
    }
  }
}

// ---------------------------------------------------------------------------
// Saving its work

export type Saved =
  | { how: "commit"; sha: string; branch: string; files: number }
  | { how: "folder"; dir: string; files: number }
  | { how: "none" }
  | { how: "failed"; why: string };

const UNFINISHED: Array<[string, string]> = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
];

const exists = (file: string): boolean => {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
};

/**
 * Save an agent's uncommitted work: a commit on its Task branch in a repository known to be private;
 * anywhere else, or when that commit is refused, a copy in `dir` (the fleet home, never git), with the
 * isolated copy left as it is. Nothing is saved, and so nothing may be ended, during an unfinished merge.
 */
export async function saveWork(o: {
  berth: string;
  task: string;
  dir: string;
  visibility?: (root: string) => Visibility;
}): Promise<Saved> {
  const git = (...args: string[]) =>
    runGitHidden(o.berth, args, 60_000, { GIT_OPTIONAL_LOCKS: "0" });
  const failed = (why: string): Saved => ({ how: "failed", why });
  const gitDir = git("rev-parse", "--absolute-git-dir");
  if (gitDir.code !== 0) return failed(gitDir.err);
  const open = UNFINISHED.find(([f]) => exists(join(gitDir.out, f)));
  if (open !== undefined) return failed(`a ${open[1]} is not finished in it`);
  const unmerged = git("ls-files", "--unmerged");
  if (unmerged.code !== 0) return failed(unmerged.err);
  if (unmerged.out !== "") return failed("it has unresolved conflicts");

  const visibility = (o.visibility ?? repoVisibility)(o.berth);
  if (visibility === "private") {
    const c = await autocommitBerth(o.berth, o.task, () => visibility);
    if ("sha" in c)
      return {
        how: "commit",
        sha: c.sha,
        branch: c.branch,
        files: c.files.length,
      };
    if (c.error === "nothing to commit") return { how: "none" };
  }

  const changed = git("diff", "--name-only", "-z", "HEAD");
  const others = git("ls-files", "--others", "--exclude-standard", "-z");
  if (changed.code !== 0) return failed(changed.err);
  if (others.code !== 0) return failed(others.err);
  const list = (out: string) => out.split("\0").filter((f) => f !== "");
  const untracked = list(others.out);
  const files = list(changed.out).length + untracked.length;
  if (files === 0) return { how: "none" };
  try {
    // It may hold secrets: only this user reads it.
    mkdirSync(dirname(o.dir), { recursive: true });
    mkdirSync(o.dir, { mode: 0o700 });
  } catch (e) {
    return failed(e instanceof Error ? e.message : String(e));
  }
  try {
    chmodSync(o.dir, 0o700);
    const patch = git(
      ...["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv"],
      ...[`--output=${join(o.dir, "changes.patch")}`, "HEAD"],
    );
    if (patch.code !== 0) throw new Error(patch.err);
    for (const f of untracked)
      cpSync(join(o.berth, f), join(o.dir, "untracked", f), {
        recursive: true,
        verbatimSymlinks: true,
        preserveTimestamps: true,
      });
    return { how: "folder", dir: o.dir, files };
  } catch (e) {
    rmSync(o.dir, { recursive: true, force: true });
    return failed(e instanceof Error ? e.message : String(e));
  }
}

/** Where the work is, in words for the owner. */
export function savedWords(s: Saved): string {
  if (s.how === "commit")
    return `Its work is saved on its branch, in commit ${s.sha.slice(0, 10)}.`;
  if (s.how === "folder")
    return `A copy of its uncommitted work is in ${s.dir}; the work itself is still in its isolated copy.`;
  if (s.how === "none") return "It had no uncommitted work.";
  return `Its uncommitted work could not be saved (${oneLine(s.why, 200)}); it is still in its isolated copy, so save it before anything is removed.`;
}

// ---------------------------------------------------------------------------
// What was done before, from the ledger and the plan

export interface StuckHistory {
  /** It was ended once already: the next time it is stuck it goes to the owner. */
  ended: boolean;
  /** Why it could not be ended, when that was tried. */
  endFailed: string | null;
  /** The note of an end with no restart after it yet. */
  note: string | null;
}

export function stuckHistory(
  records: readonly LedgerRecord[],
  task: string,
): StuckHistory {
  let ended = false;
  let endFailed: string | null = null;
  let note: string | null = null;
  for (const r of records) {
    if (r.kind !== SUPERVISOR_STUCK_KIND || r.data?.task !== task) continue;
    if (r.data.stage === "ended") ended = true;
    if (r.data.stage === "end_failed") endFailed = String(r.data.line);
    if (r.data.stage === "ended" && typeof r.data.note === "string")
      note = r.data.note;
    if (r.data.stage === "restarted") note = null;
  }
  return { ended, endFailed, note };
}

export const stuckSource = (task: string): string => `${SOURCE_PREFIX}${task}`;

/** The Decisions item of a stuck Task, answered or not: there is never a second one. */
export function stuckHold(plan: Plan | undefined, task: string) {
  return plan?.items.find((i) => i.hold?.source === stuckSource(task));
}

// ---------------------------------------------------------------------------
// Words

const oneLine = (s: string, max: number): string => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 3)}...` : one;
};

/** The command as its writer typed it, out of the wrapper an agent program puts round it. */
export function commandText(p: Proc): string {
  const m = /\beval '((?:[^']|'\\''|'"'"')*)'/.exec(p.command);
  const text = (m?.[1] ?? p.command).replace(/'\\''|'"'"'/g, "'");
  return oneLine(text, 160) || `process ${p.pid}`;
}

/** What is stuck, in words. */
export function whatIsStuck(look: StuckLook | undefined): string {
  const c = look?.commands ?? [];
  if (c.length === 0) {
    const others = (look?.others ?? []).map((p) => `"${commandText(p)}"`);
    return others.length === 0
      ? "the agent itself (no command running)"
      : `the agent itself (running under it: ${others.join(", ")})`;
  }
  return `the command${c.length > 1 ? "s" : ""} ${c.map((p) => `"${commandText(p)}"`).join(" and ")}`;
}

/** What the restarted agent is told. */
export function restartNote(o: {
  what: string;
  minutes: number;
  saved: Saved;
}): string {
  const s = o.saved;
  const where =
    s.how === "commit"
      ? ` Your uncommitted work was saved in commit ${s.sha.slice(0, 10)} on your branch.`
      : s.how === "folder"
        ? ` Your uncommitted work is still in your isolated copy, and a copy of it is in ${s.dir}.`
        : "";
  return `You were stuck: ${o.what} showed no progress for ${o.minutes} min and you did not answer when asked, so it was ended and you were restarted.${where} If a command hung, do not run it again the same way: find out why it hangs, give it a time limit, or report blocked. If you get stuck again you are not restarted; the owner is asked.`;
}

/** The one Decisions item of a stuck Task. */
export function stuckDecision(o: {
  task: PlanItem;
  what: string;
  minutes: number;
  /** It was restarted once already. */
  again: boolean;
  /** Why it was not ended and restarted this first time. */
  notEnded?: string;
  /** How its work was saved; absent when it was left alone. */
  saved?: Saved;
  /** It may still be working: leaving it is the advice. */
  busy?: boolean;
}): { prompt: string; options: DecisionOption[]; reasons: string } {
  const options: DecisionOption[] = [
    {
      text: "Stop it and start the Task again with a new agent",
      recommended: o.busy !== true,
      reason: o.again
        ? "The same agent got stuck twice, so a new one with a fresh start is the likelier way forward."
        : "It has shown nothing for a long time, and a new agent carries on from the work so far.",
    },
    {
      text: "Stop it and set the Task aside",
      recommended: false,
      reason:
        "Nothing more runs or costs anything until you have looked at why it gets stuck.",
    },
    {
      text: "Leave it running",
      recommended: o.busy === true,
      reason:
        o.busy === true
          ? "It still uses the processor, so it may be a slow step and not a stuck one."
          : "Right only if you know this step is slow and not stuck.",
    },
  ];
  const tried = [
    "it was asked if it was stuck",
    "the First Mate was told",
    ...(o.again
      ? ["it was ended and restarted once with a note, and got stuck again"]
      : []),
  ].join(", ");
  const saved =
    o.saved === undefined
      ? "Its uncommitted work, if any, is still in its isolated copy."
      : savedWords(o.saved);
  const advice = options.find((x) => x.recommended);
  return {
    prompt: `${o.task.id} (${oneLine(o.task.title, 120)}) is stuck${o.again ? " again" : ""}. What should happen to it?`,
    options,
    reasons: `Stuck: ${o.what}, with no progress for ${o.minutes} min. Tried: ${tried}. ${o.notEnded === undefined ? "" : `Not ended or restarted: ${oneLine(o.notEnded, 200)}. `}${saved} Nothing more is done to it until you answer. Recommended: ${advice?.text}. ${advice?.reason}`,
  };
}
