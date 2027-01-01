// A stuck agent (task P10.SS1.SH1.T239): what the supervisor's Rule D needs to end what is stuck
// without ever ending something that still works. It looks at the agent program's own processes for
// the command it runs, when that command last wrote anything, and the limit the command was given;
// it ends the process tree; and it words the restart note and the one Decisions item.
//
// Progress is output: the screen, a file the command holds open for writing, or any file written in the
// isolated copy, ignored folders included. Output into a pipe cannot be read, so there the CPU use of
// the processes stands for it. CPU use with no pipe is not progress (the owner's order), but such an
// agent is not ended either: the First Mate is asked, as about anything that cannot be seen. The owner is
// asked only when the First Mate passes the question up (task P30.SS1.SH1.T82).
// Standard library only.
import { execFile, spawnSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  lstatSync,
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
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  type EndTreeOptions,
  endTree,
  localTreeHost,
  seeTree,
} from "./agent-tree.ts";
import { autocommitBerth } from "./berth-push.ts";
import { processStarted } from "./check-procs.ts";
import type { DecisionOption } from "./decision-options.ts";
import { readFleetSettings } from "./fleet-home.ts";
import { runGitFree } from "./git-run.ts";
import type { LedgerRecord } from "./ledger.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import { processAlive } from "./proc.ts";
import { descendantsOf, sampleParents } from "./process-tree.ts";
import { repoVisibility, type Visibility } from "./repo-visibility.ts";
import { windowsWhoami } from "./route-access.ts";
import { checkLine, redactSecrets } from "./secrets-check.ts";
import { testLockPath, waitsForLock } from "./test-lock.ts";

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
/** The limits of a copy of uncommitted work: what is over them is left out, and listed. */
const COPY_FILE_BYTES = 10 * 1024 * 1024;
const COPY_TOTAL_BYTES = 100 * 1024 * 1024;
const COPY_FILES = 5_000;
const COPY_MS = 60_000;
/** Programs that wait for work on another machine or in a container, where nothing of it can be seen here. */
const REMOTE =
  /^(?:ssh|scp|sftp|rsync|mosh|docker|docker-compose|podman|nerdctl|kubectl|container)(?:\.exe)?$/i;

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
  /** The program that waits for remote or container work: a quiet one is no hang. */
  remote?: string;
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
 * Whether one of them waits for the machine's one test suite (src/test-lock.ts). It says so beside the
 * lock; one from a branch without that is known by its runner, which starts its first process only once
 * it holds the lock. It gives up by itself after its own limit.
 */
function waitsForTestLock(work: Proc[]): boolean {
  const lock = testLockPath();
  if (lock !== null && work.some((p) => waitsForLock(lock, p.pid, p.started)))
    return true;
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
  // Only what a command runs: a server the agent program started with it may run in a container for good.
  const remote = work
    .filter((p) => under.has(p.pid) || marked.includes(p))
    .map((p) => program(p.command))
    .find((name) => REMOTE.test(name));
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
    ...(remote === undefined ? {} : { remote }),
    cpu,
  };
}

/**
 * End the commands and all they started, then whatever else of the agent's is still running.
 *
 * With the one function that ends an agent's tree (`seeTree` and `endTree`, src/agent-tree.ts;
 * task P30.SS2.SH5.T5): each process is ended alone and only while it is the one that was
 * noted, asked first and forced after a few seconds. `taskkill /T` is not used: on Windows it
 * follows parent numbers, and a number the system has given to another program since would
 * take that program's children with it.
 */
export async function endStuck(
  look: StuckLook,
  o: EndTreeOptions = {},
): Promise<void> {
  const host = localTreeHost();
  for (const group of [look.commands, look.all]) {
    const now = new Map((listAll() ?? []).map((p) => [p.pid, p.started]));
    const tree = new Map<number, string>();
    for (const p of group) {
      // Only the process that was seen: a pid the system gave to another one since is left alone.
      const started = now.get(p.pid);
      if (started === undefined || Math.abs(started - p.started) >= 1500)
        continue;
      for (const s of (await seeTree(host, p.pid)) ?? [])
        tree.set(s.pid, s.started);
    }
    if (tree.size > 0)
      await endTree(
        host,
        [...tree].map(([pid, started]) => ({ pid, started })),
        o,
      );
  }
}

// ---------------------------------------------------------------------------
// Secrets (task P30.SS1.SH1.T82). Each rule below finds where a secret stands, so the same rules clean a command
// line or a screen, see over the end of a wrapped screen line, and say whether a file may be copied. Where a text
// may be a secret or not, it is taken for one: the mark in its place says that something was left out.

const REMOVED = "[secret removed]";
/** Stands before the colon of a normal sentence (`Password: required`) while `redactSecrets` looks at it. */
const NORMAL = "\ue000";
type Span = [start: number, end: number];

/** Words that follow a secret's name in a sentence and are no secret themselves. */
const COMMON = new Set(
  (
    "a an the this that these those it its is are was were be been being to of in on at for from by with without as " +
    "and or not no nor but if then than so when while until before after because which who what where how why " +
    "you your we our they their he his she her i my must may might can cannot could should would will shall do does " +
    "did has have had use uses used using set sets see read reads keep keeps give gives take takes ask asks asked " +
    "make makes goes comes only also always never again now here there all any each every some one two both more " +
    "flag flags option options argument arguments value values field header parameter works worked fails failed " +
    "missing required optional wrong invalid expired unknown empty unset given found include omit same-origin"
  ).split(" "),
);
/** What a setting holds when it holds no secret. */
const NO_VALUE = new Set(
  (
    "true false null undefined none nil yes no ok string number boolean bool str int any unknown required optional " +
    "missing wrong invalid expired empty unset"
  ).split(" "),
);
/** What stands on a line before `at`. */
const lineTo = (text: string, at: number): string =>
  text.slice(Math.max(text.lastIndexOf("\n", at - 1) + 1, at - 2000), at);
const wordOf = (value: string): string =>
  value.replace(/[.,;:!?)}\]]+$/, "").toLowerCase();

/** Parts of a name after which it is about a secret and holds none (`token_count`, `key-file`). */
const ABOUT =
  /^(?:count|length|limit|size|type|types|name|names|usage|file|files|path|paths|stdin|prompt|policy|jar|format|code|board|ttl|kind|record|source|state|service|store)$/;
const STRONG =
  /^(?:pw|creds?|jwt|cookies?|passin|passout)$|(?:token|secret|password|passwd|passphrase|passcode|pwd|credential|apikey|secretkey|accesskey|privatekey)s?$|^password|^token(?!iz)|^secret(?!ar)|^(?:pg|db|my|user|root|admin)pass$/;

/**
 * Whether a setting, a flag or a field of this name holds a secret. `key` alone is also a word like any other, and
 * code names many things a key of some kind (`some`).
 */
function secretName(name: string): "yes" | "some" | "key" | undefined {
  if (name === "_auth") return "yes";
  const parts = name
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split(/[_.$-]+/)
    .map((x) => x.replace(/\d+$/, ""))
    .filter((x) => x !== "");
  if (/^(?:no|skip|without)$/.test(parts[0] ?? "")) return undefined;
  if (parts.slice(1).some((x) => ABOUT.test(x))) return undefined;
  if (parts.some((x) => STRONG.test(x)) || parts.at(-1) === "pass")
    return "yes";
  const key = parts.indexOf("key");
  // `--authkey`, but not `hotkey`.
  if (key === -1)
    return parts.some(
      (x) =>
        x.endsWith("key") &&
        !/^(?:hot|mon|tur|don|joc|hoc|whis|primary|foreign|sort|public)key$/.test(
          x,
        ),
    )
      ? "some"
      : undefined;
  if (/^(?:primary|foreign|sort|public|partition)$/.test(parts[key - 1] ?? ""))
    return undefined;
  if (parts.length === 1) return "key";
  return /^(?:api|secret|access|private|encryption|signing|master|admin|client|auth)$/.test(
    parts[key - 1] ?? "",
  )
    ? "yes"
    : "some";
}

const sticky = (re: RegExp, text: string, at: number): string | undefined => {
  re.lastIndex = at;
  return re.exec(text)?.[0];
};

/** The value that starts at `at`, without its quotes: a shell word, a quoted text or a JSON string. */
function valueAt(
  text: string,
  at: number,
  inAddress = false,
): { span: Span; quoted: boolean } | undefined {
  if (text.startsWith(REMOVED, at)) return undefined;
  const escaped = sticky(/\\(["'])[^\n]*?\\\1/y, text, at);
  if (escaped !== undefined)
    return { span: [at + 2, at + escaped.length - 2], quoted: true };
  const quote = text[at];
  if (quote === '"' || quote === "'") {
    const whole = sticky(
      /"(?:\\[\s\S]|[^"\\]){0,400}"|'[^']{0,400}'/y,
      text,
      at,
    );
    const span: Span =
      whole === undefined
        ? // It never closes: the screen cut it.
          [at + 1, at + (sticky(/[^\n]*/y, text, at) as string).length]
        : [at + 1, at + whole.length - 1];
    return text.startsWith(REMOVED, span[0])
      ? undefined
      : { span, quoted: true };
  }
  const bare = sticky(
    inAddress ? /[^\s'"&#]+/y : /[^\s'"]+(?:(?:'[^'\s]*'|"[^"\s]*")[^\s'"]*)*/y,
    text,
    at,
  );
  return bare === undefined
    ? undefined
    : { span: [at, at + bare.length], quoted: false };
}

/** Whether a run of letters and digits looks like chance and not like words: base64, a key, a hash. */
function looksRandom(s: string): boolean {
  const padded = s.endsWith("=");
  const body = s.replace(/=+$/, "");
  if (padded && s.length >= 12 && s.length % 4 === 0)
    return /[a-z]/.test(body) && /[A-Z]/.test(body);
  if (body.length < 24 || /^[0-9a-f]{40}$/.test(body)) return false;
  if (body.includes("var/folders/")) return false;
  let marks = 0;
  let changes = 0;
  let before = "";
  for (const c of body) {
    const kind = /[a-z]/.test(c)
      ? "a"
      : /[A-Z]/.test(c)
        ? "A"
        : /\d/.test(c)
          ? "0"
          : "";
    if (kind === "") {
      marks++;
      continue;
    }
    // A capital before a small letter starts a word.
    if (before !== "" && kind !== before && !(before === "A" && kind === "a"))
      changes++;
    before = kind;
  }
  return marks <= body.length / 10 && changes / body.length >= 0.24;
}

/** The rest of a command from `at` on: to the end of its line, or to what ends or closes it. */
const commandFrom = (text: string, at: number): string =>
  sticky(
    /(?:\\\r?\n|\\[^\n]|"(?:\\[^\n]|[^"\\\n])*"|'[^'\n]*'|[^\n;|&'"\\]){0,4000}/y,
    text,
    at,
  ) ?? "";

/** Where a command stops reading like one (`after login the app runs with`). */
function proseAt(command: string): number {
  let flag = false;
  for (const m of command.matchAll(/[^\s,]+/g)) {
    // `-u a`: what a flag is given is no word of a sentence.
    if (!flag && (m[0] === "run" || COMMON.has(m[0].toLowerCase())))
      return m.index;
    flag = m[0].startsWith("-") && !m[0].includes("=");
  }
  return command.length;
}

/** Programs that take a password with a flag of one letter; `joined`: only when it stands right behind the flag. */
const PROGRAMS: Array<{ name: RegExp; flag: string; joined?: boolean }> = [
  { name: /(?<![\w.-])sshpass\b/g, flag: "p" },
  // `mysql -p shop` asks for the password and names a database.
  {
    name: /(?<![\w.-])(?:(?:mysql|mariadb)[\w-]*|mycli)/g,
    flag: "p",
    joined: true,
  },
  { name: /(?<![\w.-])mongo(?:sh|dump|restore|export|import)?\b/g, flag: "p" },
  // `docker login -p X`, and the same of podman, helm and others.
  { name: /\blogin\b/g, flag: "p" },
  { name: /(?<![\w.-])redis-cli\b/g, flag: "a" },
  // `7z x -p a.7z` asks for it.
  { name: /(?<![\w.-])7z[azr]?\b/g, flag: "p", joined: true },
  { name: /(?<![\w.-])(?:un)?zip\b/g, flag: "P" },
  { name: /(?<![\w.-])curl\b/g, flag: "b" },
];

/** The words of a Windows command from `at` to its end, each without the quotes round the whole of it. */
function windowsWords(
  text: string,
  at: number,
): Array<{ span: Span; word: string; quoted: boolean }> {
  const out: Array<{ span: Span; word: string; quoted: boolean }> = [];
  for (let from = at; ; ) {
    // A line that ends with ` or ^ goes on in the next.
    from += (sticky(/(?:[ \t]|[`^]\r?\n)*/y, text, from) ?? "").length;
    if (text.startsWith(REMOVED, from) || /[&|;]/.test(text[from] ?? ""))
      return out;
    const all =
      sticky(/(?:"[^"\n]*"|'[^'\n]*'|'(?=\S)|[^\s"'])+/y, text, from) ??
      // A quote that never closes: the screen cut it.
      sticky(/["'][^\n]+/y, text, from);
    if (all === undefined) return out;
    const open = /^["']/.test(all) ? (all[0] as string) : "";
    const quoted = open !== "" && !all.slice(1, -1).includes(open);
    const span: Span = quoted
      ? [from + 1, from + all.length - (all.endsWith(open) ? 1 : 0)]
      : [from, from + all.length];
    out.push({ span, word: text.slice(...span), quoted });
    from += all.length;
  }
}

/** A command that reads a secret from what is piped into it. */
const READS_SECRET =
  /^(?:\s|[\\`^]\r?\n)*(?:ConvertTo-SecureString\b|chpasswd\b|sudo\b.*\s-S\b)|\s(?:--[\w-]*-?stdin|--with-token|--passphrase-fd[ =]0|-pass(?:in|out)?\s+stdin)(?![\w-])|\bsecrets?\s+(?:set|put|create|add)\b/is;
/** A variable or a call: it shows nothing. */
const NO_LITERAL = /^["']?(?:\$\{?[\w:.]+\}?["']?$|\$\(|`)/;

/** The secrets piped into a command: `echo value | docker login --password-stdin`, `"value" | ConvertTo-SecureString`. */
function pipedSpans(text: string): Span[] {
  const out: Span[] = [];
  const add = (start: number, value: string) => {
    if (value === "" || value.includes(REMOVED) || NO_LITERAL.test(value))
      return;
    const q = value[0] as string;
    const whole =
      /["']/.test(q) &&
      value.length > 1 &&
      value.indexOf(q, 1) === value.length - 1;
    out.push(
      whole
        ? [start + 1, start + value.length - 1]
        : [start, start + value.length],
    );
  };
  for (const m of text.matchAll(/(?<!\|)\|(?!\|)/g)) {
    // A line that ends with the pipe goes on in the next.
    const from =
      m.index +
      1 +
      (sticky(/(?:\s|[\\`^]\r?\n)*/y, text, m.index + 1) ?? "").length;
    if (!READS_SECRET.test(` ${commandFrom(text, from)}`)) continue;
    const before = lineTo(text, m.index);
    const start = m.index - before.length;
    // The last one that prints, and what it is given; other commands may stand between (`| tr -d '\n' |`).
    const prints = [
      ...before.matchAll(
        /(?<![\w.-])(?:echo|printf|Write-Output|Write-Host)(?:[ \t]+(?:-[neE]+|--|-NoNewline|-InputObject)(?=[ \t]))*[ \t]+/gi,
      ),
    ].at(-1);
    if (prints !== undefined) {
      const at = prints.index + prints[0].length;
      const given = (
        sticky(
          /(?:"(?:\\[^\n]|[^"\\\n])*"|'[^'\n]*'|\\[^\n]|[^\n|;&])*/y,
          before,
          at,
        ) ?? ""
      ).trimEnd();
      const rest = before.slice(at + given.length);
      if (/^\s*(?:\||$)/.test(rest) && !/;|&&/.test(rest)) {
        // `printf '%s' value`: the pattern stays.
        const pattern = /^printf/i.test(prints[0])
          ? (/^(?:"[^"]*%[^"]*"|'[^']*%[^']*'|[^\s"']*%\S*)\s+(?=\S)/.exec(
              given,
            )?.[0].length ?? 0)
          : 0;
        add(start + at + pattern, given.slice(pattern));
        continue;
      }
    }
    // A quoted text that is the whole command, not a file's name behind a program.
    const text1 =
      /(?:^|[(;=>$#%❯{}&|,│])\s*((["'])(?:(?!\2)[^\n]|\2\2|[\\`]\2)*\2)\s*$/.exec(
        before,
      );
    if (text1 !== null)
      add(
        start + before.trimEnd().length - (text1[1] as string).length,
        text1[1] as string,
      );
  }
  // `docker login --password-stdin <<< value`.
  for (const m of text.matchAll(/<<<[ \t]*/g)) {
    if (!READS_SECRET.test(` ${lineTo(text, m.index)}`)) continue;
    const v = valueAt(text, m.index + m[0].length);
    if (v !== undefined && !NO_LITERAL.test(text.slice(...v.span)))
      out.push(v.span);
  }
  return out;
}

/** The passwords that stand in Windows commands by their place alone. */
function windowsSpans(text: string): Span[] {
  const out: Span[] = [];
  type Word = ReturnType<typeof windowsWords>[number];
  const add = (w: Word | undefined) => {
    if (w !== undefined && (w.quoted || !COMMON.has(wordOf(w.word))))
      out.push(w.span);
  };
  // `setx NAME value`, `setx /M NAME value`.
  for (const m of text.matchAll(
    /\bsetx(?:\.exe)?(?:[ \t]+\/(?:m|[sup][ \t]+\S+))*(?=[ \t])/gi,
  )) {
    const [name, value] = windowsWords(text, m.index + m[0].length);
    if (name !== undefined && secretName(name.word) !== undefined) add(value);
  }
  // `net use z: \\host\share password /user:me`, the password before or after the user; `*` asks for it.
  for (const m of text.matchAll(
    /\bnet(?:\.exe)?[ \t]+(use|users?)(?=[ \t])/gi,
  )) {
    const plain = windowsWords(text, m.index + m[0].length).filter(
      (w) => w.quoted || !w.word.startsWith("/"),
    );
    if (/^user/i.test(m[1] as string)) {
      if (plain[1]?.word !== "*") add(plain[1]);
      continue;
    }
    const place = (w: Word) => /^(?:[a-z]:|lpt\d:?|\\\\.*)$/i.test(w.word);
    if (plain.some(place)) add(plain.find((w) => w.word !== "*" && !place(w)));
  }
  // `ConvertTo-SecureString "value" -AsPlainText`, `-String "value"`.
  for (const m of text.matchAll(/\bConvertTo-SecureString(?=[ \t`])/gi)) {
    const words = windowsWords(text, m.index + m[0].length);
    for (let i = 0; i < words.length; i++) {
      const w = words[i] as Word;
      const flag = w.quoted ? null : /^-([a-z]+)(:?)/i.exec(w.word);
      if (flag !== null) {
        const joined = flag[2] === ":" && w.word.length > flag[0].length;
        if (/^st/i.test(flag[1] as string) && joined)
          out.push([w.span[0] + flag[0].length, w.span[1]]);
        // A key has a value of its own.
        if (/^(?:k|se)/i.test(flag[1] as string) && !joined) i++;
        continue;
      }
      // A variable or a call shows nothing.
      if (w.quoted || !/^[$(]/.test(w.word)) add(w);
      break;
    }
  }
  return out;
}

interface RuleOptions {
  /** Told where the colon or equals sign of a normal text stands. */
  normal?: (at: number) => void;
  /** The text is a file's: a value there may be a name or a call, and a place for a secret (`$TOKEN`) is none. */
  file?: "code" | "text";
}

/** Where the secrets of a text stand. */
function secretSpans(text: string, o: RuleOptions = {}): Span[] {
  const out: Span[] = [];
  const add = (start: number, end: number) => {
    if (end <= start) return;
    if (
      o.file !== undefined &&
      /^(?:\$[A-Z_{(]|<|%[sd(]|\*{3}|\.{3}|…|\[|\{\{)/.test(
        text.slice(start, end),
      )
    )
      return;
    out.push([start, end]);
  };

  // `NAME=value`, `name: value`, `"name": "value"`, `--name=value`, `?name=value`.
  for (const m of text.matchAll(
    /(?<![\w.$-])(?:--?)?([A-Za-z_][\w.$-]*)(\\?["'])?([ \t]*)(:?=(?![=>~])|:(?!\/\/|[:=]))([ \t]*)/g,
  )) {
    const name = m[1] as string;
    const kind = secretName(name);
    if (kind === undefined) continue;
    // `ok ? "pass" : "fail"`.
    if (
      m[2] !== undefined &&
      /\?\s*["']$/.test(text.slice(0, m.index).slice(-9))
    )
      continue;
    const at = m.index + m[0].length;
    const colon = m[4] === ":";
    const v = valueAt(text, at, /[?&#]/.test(text[m.index - 1] ?? ""));
    if (v === undefined) continue;
    const value = text.slice(...v.span);
    const eol = text.indexOf("\n", v.span[1]);
    const after = text.slice(v.span[1], eol === -1 ? undefined : eol);
    const word = wordOf(value);
    const line = lineTo(text, v.span[0]);
    const normal = v.quoted
      ? false
      : NO_VALUE.has(word) ||
        (colon && COMMON.has(word) && /^\s+[A-Za-z]/.test(after)) ||
        (/tokens$/i.test(name) && /^\d+(?:\.\d+)?%?$/.test(word)) ||
        (name === "pass" &&
          /^\d+$/.test(word) &&
          /\bfail/.test(line + after)) ||
        (/^(?:OLD)?PWD$/.test(name) && /^(?:[/~]|[A-Za-z]:\\)/.test(value)) ||
        (o.file === "code" &&
          (colon || m[3] !== "" || m[5] !== "" || name !== name.toUpperCase()));
    if (
      normal ||
      (((kind === "key" && colon) || (kind !== "yes" && o.file === "code")) &&
        !(/\d/.test(value) && /[a-z]/i.test(value) && value.length >= 8))
    ) {
      o.normal?.(m.index + m[0].length - `${m[4]}${m[5]}`.length);
      continue;
    }
    // A passphrase of several words.
    const more =
      colon && !v.quoted && /pass(?:word|phrase)$/i.test(name)
        ? (/^(?:[ \t]+[\w-]+)+[ \t]*$/.exec(after)?.[0].trimEnd().length ?? 0)
        : 0;
    add(v.span[0], v.span[1] + more);
  }

  // `--name value`.
  for (const m of text.matchAll(
    /(?<![\w-])--?([A-Za-z][\w.-]*)(?:[ \t]*\\?\r?\n[ \t]*|[ \t]+)(?=[^\s-])/g,
  )) {
    if (secretName(m[1] as string) === undefined) continue;
    const v = valueAt(text, m.index + m[0].length);
    // `--key <slug>` in a usage line.
    if (v === undefined || /^<[\w-]/.test(text.slice(...v.span))) continue;
    // A report's key is its name.
    if (m[1] === "key" && /\bfleetctl\b[^\n]*$/.test(lineTo(text, m.index)))
      continue;
    const word = wordOf(text.slice(...v.span));
    if (!v.quoted && (COMMON.has(word) || NO_VALUE.has(word))) continue;
    if (/tokens$/i.test(m[1] as string) && /^\d+$/.test(word)) continue;
    add(...v.span);
  }

  // `://name:password@`, to the last @ of the word: a password may hold one.
  for (const m of text.matchAll(/:\/\/[^\s/:@'"]{0,200}:/g)) {
    const at = m.index + m[0].length;
    const all = sticky(/[^\s'"]{0,400}@/y, text, at);
    if (all !== undefined && !/^\d{1,5}[/?#]/.test(all))
      add(at, at + all.length - 1);
  }
  for (const m of text.matchAll(/(https?:\/\/)[^\s/:@'"[\]]{8,200}(?=@)/g))
    add(m.index + (m[1] as string).length, m.index + m[0].length);

  // `-u name:password`, `--user name:password`.
  for (const m of text.matchAll(
    /(?<![\w-])(?:--(?:proxy-)?user(?:[ \t]*=[ \t]*|[ \t]+)|-[A-Za-z]{0,6}u(?:[ \t]*=[ \t]*|[ \t]+|(?=[^\s=-])))/g,
  )) {
    const v = valueAt(text, m.index + m[0].length);
    if (v === undefined) continue;
    const value = text.slice(...v.span);
    const colon = value.indexOf(":");
    if (colon === -1 || value.startsWith(REMOVED, colon + 1)) continue;
    if (/^\w+:\/\/|^\d+:\d+$/.test(value)) continue;
    add(v.span[0] + colon + 1, v.span[1]);
  }

  for (const span of [...windowsSpans(text), ...pipedSpans(text)]) add(...span);

  for (const p of PROGRAMS)
    for (const m of text.matchAll(p.name)) {
      const from = m.index + m[0].length;
      const command = commandFrom(text, from);
      const prose = m[0] === "login" ? proseAt(command) : command.length;
      for (const f of command.matchAll(
        new RegExp(`(?<=\\s)-${p.flag}(=|(?:\\\\\\r?\\n|[ \\t])*)`, "g"),
      )) {
        const spaced = /\s/.test(f[1] as string);
        if (spaced && p.joined === true) continue;
        const at = from + f.index + f[0].length;
        if (spaced && text[at] === "-") continue;
        const v = valueAt(text, at);
        if (v === undefined) continue;
        const value = text.slice(...v.span);
        if (!v.quoted && spaced && COMMON.has(wordOf(value))) continue;
        // Without a `=` it names a file of cookies.
        if (p.flag === "b" && !value.includes("=")) continue;
        if (f.index > prose) continue;
        add(...v.span);
      }
    }

  for (const m of text.matchAll(
    /\bauthorization(?:\\?["'])?\s*[:=]\s*(?:\\?["'`])?((?:bearer|basic|token|negotiate|apikey|key|digest|aws4-hmac-sha256)[ \t]+)?/gi,
  )) {
    const at = m.index + m[0].length;
    const v = valueAt(text, at);
    if (v === undefined) continue;
    const word = wordOf(text.slice(...v.span));
    if (m[1] === undefined && (COMMON.has(word) || NO_VALUE.has(word)))
      continue;
    // These two are a list of fields.
    const list = /^(?:digest|aws4)/i.test(m[1] ?? "");
    if (list) add(at, at + (sticky(/[^\n]*/y, text, at) ?? "").length);
    else {
      add(...v.span);
      // A scheme of another name, and what it is given.
      if (m[1] === undefined && !v.quoted && text[v.span[1]] === " ") {
        const next = valueAt(text, v.span[1] + 1);
        if (next !== undefined) add(...next.span);
      }
    }
  }
  for (const m of text.matchAll(/\bbearer[ \t]+([^\s'"\\]{8,})/gi)) {
    const value = m[1] as string;
    if (value.length < 20 && !/\d/.test(value)) continue;
    add(m.index + m[0].length - value.length, m.index + m[0].length);
  }

  for (const m of text.matchAll(/\bcookie(?:\\?["'])?[ \t]*:[ \t]*/gi)) {
    const at = m.index + m[0].length;
    const all = sticky(/[^\s=;'"]+=[^\n'"]*(?:"[^"\n]*"[^\n'"]*)*/y, text, at);
    if (all !== undefined) add(at, at + all.trimEnd().length);
  }

  for (const m of text.matchAll(/(?<![A-Za-z0-9])eyJ[\w-]{5,}(?:\.[\w-]+)*/g))
    add(m.index, m.index + m[0].length);
  for (const m of text.matchAll(/[A-Za-z0-9+/_-]{8,}={0,2}(?![\w=])/g)) {
    // The hash of a file or an image is public.
    if (/\bsha\d{1,3}[-:]$/i.test(text.slice(m.index - 8, m.index))) continue;
    if (/^sha\d{1,3}-/.test(m[0]) || !looksRandom(m[0])) continue;
    add(m.index, m.index + m[0].length);
  }

  // The lines of a private key whose head is not there any more.
  for (const m of text.matchAll(/-----END [A-Z0-9 ]*PRIVATE KEY/g)) {
    let end = text.lastIndexOf("\n", m.index);
    while (end > 0) {
      const start = text.lastIndexOf("\n", end - 1) + 1;
      const l = /^([\s│┃║]*)([A-Za-z0-9+/=]+)[\s│┃║]*$/.exec(
        text.slice(start, end),
      );
      if (l === null) break;
      const at = start + (l[1] as string).length;
      add(at, at + (l[2] as string).length);
      end = start - 1;
    }
  }
  return out;
}

/** How far a full screen line may end before the widest one: the frame of a box, a mark or an indent. */
const EDGE = 8;

/** The lines of a screen without their frames and indents, and which of them the terminal may have wrapped. */
function screenLines(text: string) {
  const lines: Array<{ start: number; end: number; width: number }> = [];
  let at = 0;
  for (const raw of text.split("\n")) {
    const left = (/^[\s│┃║]*/.exec(raw) as RegExpExecArray)[0].length;
    const body = raw.slice(left).replace(/[\s│┃║]+$/, "");
    lines.push({
      start: at + left,
      end: at + left + body.length,
      width: body === "" ? 0 : left + body.length,
    });
    at += raw.length + 1;
  }
  const widest = lines.reduce((w, l) => Math.max(w, l.width), 0);
  const firstWord = (i: number): number => {
    const l = lines[i];
    return l === undefined
      ? 0
      : (sticky(/[^\s]*/y, text.slice(l.start, l.end), 0) ?? "").length;
  };
  return {
    lines,
    firstWord,
    /** Broken in the middle of a word. */
    cut: (i: number): boolean =>
      widest >= 40 &&
      firstWord(i + 1) > 0 &&
      (lines[i]?.width ?? 0) >= widest - EDGE,
    /** Broken there or between two words, the next of which had no room. */
    full: (i: number): boolean =>
      widest >= 40 &&
      firstWord(i + 1) > 0 &&
      (lines[i]?.width ?? 0) + 1 + firstWord(i + 1) > widest - EDGE,
  };
}

/** The secrets that stand over the end of a screen line, as spans of the text itself. */
function wrappedSpans(text: string, found: readonly Span[]): Span[] {
  const s = screenLines(text);
  const out: Span[] = [];
  for (const [joint, joins] of [
    ["", s.cut],
    [" ", s.full],
  ] as const) {
    if (!s.lines.some((_, i) => joins(i))) continue;
    let joined = "";
    const places: number[] = [];
    s.lines.forEach((l, i) => {
      for (let at = l.start; at < l.end; at++) places.push(at);
      const between = joins(i) ? joint : "\n";
      joined += text.slice(l.start, l.end) + between;
      if (between !== "") places.push(-1);
    });
    for (const [start, end] of secretSpans(joined)) {
      // One piece for each line it stands on, so the lines stay.
      let from = -1;
      let to = -1;
      for (const at of [...places.slice(start, end), -1]) {
        if (at !== -1 && at === to) {
          to++;
          continue;
        }
        if (from !== -1) out.push([from, to]);
        from = at;
        to = at === -1 ? -1 : at + 1;
      }
    }
  }
  // One that ends where a full line ends may go on in the next.
  const ends = new Set([...found, ...out].map((x) => x[1]));
  s.lines.forEach((l, i) => {
    const next = s.lines[i + 1];
    if (next === undefined || !ends.has(l.end) || !s.cut(i)) return;
    const end = next.start + s.firstWord(i + 1);
    out.push([next.start, end]);
    ends.add(end);
  });
  return out;
}

/**
 * A command line, or a screen that shows some, without the secrets given on it: it goes into the ledger,
 * a note, a Decisions item and the saved screen text.
 */
export function withoutSecrets(text: string): string {
  const normal: number[] = [];
  const own = secretSpans(text, { normal: (at) => normal.push(at) });
  const spans = [
    ...own,
    ...(text.includes("\n") ? wrappedSpans(text, own) : []),
  ]
    // A mark left by an earlier pass stays as it is.
    .filter(([a, b]) => !/^\[?secret$|^removed\]?/.test(text.slice(a, b)))
    .sort((a, b) => a[0] - b[0]);
  let out = "";
  let at = 0;
  const copy = (to: number) => {
    let from = at;
    for (const n of normal)
      if (n >= from && n < to) {
        out += text.slice(from, n) + NORMAL;
        from = n;
      }
    out += text.slice(from, to);
  };
  for (let i = 0; i < spans.length; ) {
    const start = (spans[i] as Span)[0];
    let end = start;
    // Only those that share text are one: two pieces that touch over a line's end stay two.
    do end = Math.max(end, (spans[i++] as Span)[1]);
    while (i < spans.length && (spans[i] as Span)[0] < end);
    copy(start);
    // The ends of the lines a value stands on stay.
    out += REMOVED + (text.slice(start, end).match(/\n/g) ?? []).join("");
    at = end;
  }
  copy(text.length);
  return redactSecrets(out).replaceAll(NORMAL, "");
}

const CODE_FILE =
  /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php|gd|lua|sql|vue|svelte|html?|css|scss)$/i;
/** How much of a file is looked at before others get their turn. */
const LOOK_CHARS = 64 * 1024;

/** Why a file's content stays out of a copy; undefined when it is text for certain and shows no secret. */
async function contentRefused(
  name: string,
  data: Buffer | string,
  until: number,
): Promise<string | undefined> {
  let text: string;
  try {
    text =
      typeof data === "string"
        ? data
        : new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return "it cannot be read as text";
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: what no text file holds
  if (/[\0-\x08\x0e-\x1a\x1c-\x1f\ufffd]/.test(text))
    return "it cannot be read as text";
  const file = CODE_FILE.test(name) ? "code" : "text";
  for (let at = 0; at < text.length; ) {
    let end = Math.min(text.length, at + LOOK_CHARS);
    const eol = text.lastIndexOf("\n", end - 1) + 1;
    if (end < text.length && eol > at) end = eol;
    // A line longer than that is looked at with a piece of what stood before.
    const part = text.slice(
      text[at - 1] === "\n" ? at : Math.max(0, at - 500),
      end,
    );
    if (
      secretSpans(part, { file }).length > 0 ||
      part
        .split("\n")
        .some((l) => checkLine(l, "", 0).some((v) => v.type !== "home_path"))
    )
      return "it may hold a secret";
    at = end;
    if (Date.now() > until) return "the copy took too long";
    await new Promise((r) => setImmediate(r));
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Saving its work

export type Saved =
  | { how: "commit"; sha: string; branch: string; files: number }
  | { how: "folder"; dir: string; files: number; leftOut: string[] }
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

const SECRET_NAMES = [
  /^\.env(?:\..+)?$|\.env$|^\.dev\.vars$/i,
  /^\.(?:netrc|npmrc|pypirc|pgpass|git-credentials)$/i,
  /^(?:.*[-_.])?(?:credentials?|secrets?|service[-_]?account.*|client_secret.*)(?:\.(?:json|ya?ml|toml|ini|txt|csv))?$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ppk)$/i,
];

/** Whether a file is one that keeps secrets, by its name or its folder's. */
export function isSecretFile(path: string): boolean {
  const parts = path.split("/");
  const name = parts.at(-1) as string;
  if (/^\.env\.(?:example|sample|template)$/i.test(name)) return false;
  return (
    SECRET_NAMES.some((re) => re.test(name)) ||
    parts.slice(0, -1).some((d) => /^\.(?:ssh|aws|gnupg)$/i.test(d))
  );
}

/** A program of Windows itself, run without holding up the caller; its output. */
function runWindows(program: string, args: string[]): Promise<string> {
  return new Promise((res, rej) => {
    execFile(
      program,
      args,
      { encoding: "utf8", windowsHide: true, timeout: 30_000 },
      (e, out, err) =>
        e === null
          ? res(out)
          : rej(
              new Error(
                `${basename(program)} failed: ${err.trim() || out.trim() || e.message}`,
              ),
            ),
    );
  });
}

/** Make a new, empty folder, and all that comes into it, readable by this user only; throws when that fails. */
export async function ownerOnly(
  dir: string,
  run: typeof runWindows = runWindows,
  platform: string = process.platform,
): Promise<void> {
  if (platform !== "win32") {
    await chmod(dir, 0o700);
    return;
  }
  // By number: over OpenSSH the names in the environment may name no account (task P30.SS1.SH1.T79).
  const whoami = windowsWhoami();
  const said = await run(whoami, ["/user", "/fo", "csv", "/nh"]);
  const sid = /S-1-[\d-]+/.exec(said)?.[0];
  if (sid === undefined) throw new Error("this user's number is not known");
  const icacls = join(dirname(whoami), "icacls.exe");
  await run(icacls, [dir, "/inheritance:r", "/grant:r", `*${sid}:(OI)(CI)(F)`]);
  // On some machines an administrator's session keeps SYSTEM and Administrators as the folder's own entries
  // after that (task P32.SS1.SH2.T42), so they are taken out by name; one that is this user stays.
  const others = ["S-1-5-18", "S-1-5-32-544"].filter((s) => s !== sid);
  await run(icacls, [dir, "/remove:g", ...others.map((s) => `*${s}`)]);
}

/** Copy the uncommitted work to `dir`: a patch of the tracked files, and the untracked ones, within the limits. */
async function copyWork(
  berth: string,
  dir: string,
  changed: string[],
  untracked: string[],
  git: (...args: string[]) => ReturnType<typeof runGitFree>,
): Promise<string[]> {
  const until = Date.now() + COPY_MS;
  const leftOut: string[] = [];
  let bytes = 0;
  let sizes: Map<string, number> | undefined;
  /** How big a tracked file was in the last commit; 0 when it was not in it. */
  const sizeBefore = async (f: string): Promise<number> => {
    if (sizes === undefined) {
      const r = await git("ls-tree", "-r", "-l", "-z", "--full-tree", "HEAD");
      if (r.code !== 0) throw new Error(r.err);
      sizes = new Map();
      // `<mode> <type> <sha> <size>\t<path>`; the size of a submodule is `-`.
      for (const line of r.out.split("\0")) {
        const tab = line.indexOf("\t");
        const size = Number(line.slice(0, tab).split(/\s+/)[3]);
        if (size > 0) sizes.set(line.slice(tab + 1), size);
      }
    }
    return sizes.get(f) ?? 0;
  };
  /** Why what the last commit has of a tracked file stays out: the patch shows the lines that were removed. */
  const oldRefused = async (f: string): Promise<string | undefined> => {
    const size = await sizeBefore(f);
    if (size === 0) return undefined;
    if (size > COPY_FILE_BYTES)
      return `it was ${Math.round(size / 1024 / 1024)} MB`;
    if (Date.now() > until) return "the copy took too long";
    const old = await git("cat-file", "blob", `HEAD:${f}`);
    if (old.code !== 0) throw new Error(old.err);
    return contentRefused(f, old.out, until);
  };
  /** Why a file stays out of the copy; undefined when it goes in. `read` gets what was looked at. */
  const refused = async (
    f: string,
    tracked = false,
    read?: (data: Buffer) => void,
  ): Promise<string | undefined> => {
    if (isSecretFile(f)) return "it may hold a secret";
    const st = await lstat(join(berth, f)).catch(() => undefined);
    if (st === undefined || !st.isFile()) {
      // The patch holds the whole of a tracked file that is gone.
      const size = tracked ? await sizeBefore(f) : 0;
      if (size > COPY_FILE_BYTES)
        return `it was deleted, and was ${Math.round(size / 1024 / 1024)} MB`;
      if (bytes + size > COPY_TOTAL_BYTES) return "the copy is full";
      bytes += size;
      return tracked ? await oldRefused(f) : undefined;
    }
    if (st.size > COPY_FILE_BYTES)
      return `it is ${Math.round(st.size / 1024 / 1024)} MB`;
    if (bytes + st.size > COPY_TOTAL_BYTES) return "the copy is full";
    if (Date.now() > until) return "the copy took too long";
    const data = await readFile(join(berth, f));
    const why =
      (await contentRefused(f, data, until)) ??
      (tracked ? await oldRefused(f) : undefined);
    if (why !== undefined) return why;
    read?.(data);
    bytes += st.size;
    return undefined;
  };

  await mkdir(dirname(dir), { recursive: true });
  // Only this user reads it.
  await mkdir(dir, { mode: 0o700 });
  await ownerOnly(dir);

  const without: string[] = [];
  for (const f of changed) {
    const why = await refused(f, true);
    if (why === undefined) continue;
    leftOut.push(`${f} (${why})`);
    without.push(`:(exclude,top,literal)${f}`);
  }
  const file = join(dir, "changes.patch");
  const patch = await git(
    ...["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv"],
    ...["--no-renames", `--output=${file}`, "HEAD", "--", ":(top)", ...without],
  );
  if (patch.code !== 0) throw new Error(patch.err);
  // The old side of a big file that was shortened is in it too.
  if ((await lstat(file)).size > 2 * COPY_TOTAL_BYTES)
    throw new Error("its changes are too big to copy");

  let copied = 0;
  for (const f of untracked) {
    let data: Buffer | undefined;
    // Git names another repository inside this one as a folder.
    const why = f.endsWith("/")
      ? "it is a repository of its own"
      : copied >= COPY_FILES
        ? "the copy is full"
        : await refused(f, false, (d) => {
            data = d;
          });
    if (why !== undefined) {
      leftOut.push(`${f} (${why})`);
      continue;
    }
    const from = join(berth, f);
    const to = join(dir, "untracked", f);
    try {
      const st = await lstat(from);
      await mkdir(dirname(to), { recursive: true });
      if (st.isSymbolicLink()) await symlink(await readlink(from), to);
      // What was looked at, not what the file may hold by now.
      else if (data !== undefined)
        await writeFile(to, data, { mode: st.mode & 0o777 });
      else {
        leftOut.push(`${f} (it changed meanwhile)`);
        continue;
      }
      copied++;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      // Gone meanwhile, or a link this user may not make (Windows): the rest is still worth keeping.
      if (code !== "ENOENT" && code !== "EPERM") throw e;
      leftOut.push(`${f} (it could not be copied: ${code})`);
    }
  }
  if (leftOut.length > 0)
    await writeFile(join(dir, "left-out.txt"), `${leftOut.join("\n")}\n`);
  return leftOut;
}

/**
 * Save an agent's uncommitted work: a commit on its Task branch in a repository known to be private;
 * anywhere else, or when that commit is refused, a copy in `dir` (the fleet home, never git), with the
 * isolated copy left as it is. The copy leaves out ignored files, files that may hold a secret or are no text
 * for certain, repositories inside this one and what is over its limits, and names all but the ignored ones. The caller's process never stands still for it.
 * Nothing is saved, and so nothing may be ended, during an unfinished merge.
 */
export async function saveWork(o: {
  berth: string;
  task: string;
  dir: string;
  visibility?: (root: string) => Visibility;
}): Promise<Saved> {
  const git = (...args: string[]) =>
    runGitFree(o.berth, args, 60_000, { GIT_OPTIONAL_LOCKS: "0" });
  const failed = (why: string): Saved => ({ how: "failed", why });
  const gitDir = await git("rev-parse", "--absolute-git-dir");
  if (gitDir.code !== 0) return failed(gitDir.err);
  const open = UNFINISHED.find(([f]) => exists(join(gitDir.out, f)));
  if (open !== undefined) return failed(`a ${open[1]} is not finished in it`);
  const unmerged = await git("ls-files", "--unmerged");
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

  const changed = await git(
    ...["diff", "--name-only", "--no-renames", "-z", "HEAD"],
  );
  const others = await git(
    ...["ls-files", "--others", "--exclude-standard", "-z"],
  );
  if (changed.code !== 0) return failed(changed.err);
  if (others.code !== 0) return failed(others.err);
  const list = (out: string) => out.split("\0").filter((f) => f !== "");
  const tracked = list(changed.out);
  const untracked = list(others.out);
  const all = tracked.length + untracked.length;
  if (all === 0) return { how: "none" };
  if (exists(o.dir)) return failed("its folder is there already");
  try {
    const leftOut = await copyWork(o.berth, o.dir, tracked, untracked, git);
    return { how: "folder", dir: o.dir, files: all - leftOut.length, leftOut };
  } catch (e) {
    await rm(o.dir, { recursive: true, force: true }).catch(() => {});
    return failed(e instanceof Error ? e.message : String(e));
  }
}

/** What a copy does not have, in words; empty when it has everything. */
function leftOutWords(s: Saved): string {
  if (s.how !== "folder" || s.leftOut.length === 0) return "";
  const n = s.leftOut.length;
  const more = n > 3 ? ` and ${n - 3} more, listed in its left-out.txt` : "";
  return ` Not in that copy: ${s.leftOut
    .slice(0, 3)
    .map((f) => oneLine(f, 120))
    .join(", ")}${more}.`;
}

/** How long the owner is advised to keep the saved copies. */
const KEEP_DAYS = 30;

/** Every saved copy of a Task's work: the folder they are in, and how many. */
export interface SavedCopies {
  dir: string;
  count: number;
}

/** The copies in a Task's folder of saved work; undefined when there is none. */
export function savedCopies(dir: string): SavedCopies | undefined {
  try {
    const count = readdirSync(dir, { withFileTypes: true }).filter((e) =>
      e.isDirectory(),
    ).length;
    return count === 0 ? undefined : { dir, count };
  } catch {
    return undefined;
  }
}

/** Where the copies stay and how long to keep them, in words for the owner: none is ever deleted here. */
function copiesWords(c: SavedCopies): string {
  const many = c.count > 1;
  return `${c.count} saved ${many ? "copies" : "copy"} of its work ${many ? "are" : "is"} in ${c.dir}. Nothing deletes ${many ? "them" : "it"}; proposed: keep that folder until ${KEEP_DAYS} days after the Task is accepted, then delete it by hand.`;
}

/** Where the work is, in words for the owner. */
export function savedWords(s: Saved): string {
  if (s.how === "commit")
    return `Its work is saved on its branch, in commit ${s.sha.slice(0, 10)}.`;
  if (s.how === "folder")
    return `A copy of its uncommitted work is in ${s.dir}; the work itself is still in its isolated copy.${leftOutWords(s)}`;
  if (s.how === "none") return "It had no uncommitted work.";
  return `Its uncommitted work could not be saved (${oneLine(s.why, 200)}); it is still in its isolated copy, so save it before anything is removed.`;
}

// ---------------------------------------------------------------------------
// What was done before, from the ledger and the plan

export interface StuckHistory {
  /** It was ended once already: the next time it is stuck the First Mate is asked. */
  ended: boolean;
  /** Why it could not be ended, when that was tried. */
  endFailed: string | null;
  /** The note of an end with no restart after it yet. */
  note: string | null;
  /** The id of its Decisions item: there is never a second one. */
  decision: string | null;
}

/** What was done about `task`, in the records since its latest dispatch: a new dispatch starts afresh. */
export function stuckHistory(
  records: readonly LedgerRecord[],
  task: string,
): StuckHistory {
  let ended = false;
  let endFailed: string | null = null;
  let note: string | null = null;
  let decision: string | null = null;
  for (const r of records) {
    if (r.kind !== SUPERVISOR_STUCK_KIND || r.data?.task !== task) continue;
    if (r.data.stage === "ended") ended = true;
    if (r.data.stage === "end_failed") endFailed = String(r.data.line);
    if (r.data.stage === "ended" && typeof r.data.note === "string")
      note = r.data.note;
    if (r.data.stage === "restarted") note = null;
    if (r.data.stage === "decision") decision = String(r.data.decision);
  }
  return { ended, endFailed, note, decision };
}

export const stuckSource = (task: string): string => `${SOURCE_PREFIX}${task}`;

/** The Decisions item of a stuck Task that waits for its answer: there is never a second one beside it. */
export function openStuckHold(plan: Plan | undefined, task: string) {
  return plan?.items.find(
    (i) => i.hold?.source === stuckSource(task) && i.hold.state !== "answered",
  );
}

// ---------------------------------------------------------------------------
// Authorized Tasks that wait (task P30.SS2.SH1.T18)

/** A span of time in whole minutes: "45 min", "1 h", "2 h 15 min". */
export function waitSpan(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest === 0 ? "" : ` ${rest} min`}`;
}

/** What an authorized Task that has not started waits for, and for how long as of `now`. */
export function waitingWords(i: PlanItem, now: number): string {
  const a = i.authorized;
  const waits =
    a?.waits?.replace(/\s*\(waiting [^)]*\)$/, "") ??
    "the Director, which has not started it yet";
  const since = Date.parse(a?.since ?? a?.checked ?? a?.at ?? "");
  const long = Number.isNaN(since) ? "" : ` (waiting ${waitSpan(now - since)})`;
  return `waits for ${waits}${long}`;
}

/** One line for each authorized Task of the plan that has not started, for `fleetctl recover`. */
export function waitingLines(plan: Plan | undefined, now: number): string[] {
  return (plan?.items ?? [])
    .filter(
      (i) =>
        i.level === "task" &&
        i.authorized !== undefined &&
        i.authorized.off !== true &&
        ["backlog", "todo", "blocked"].includes(i.status),
    )
    .map((i) => `${i.id} "${i.title}": ${waitingWords(i, now)}`);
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
  return oneLine(withoutSecrets(text), 160) || `process ${p.pid}`;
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
        ? ` Your uncommitted work is still in your isolated copy, and a copy of it is in ${s.dir}.${leftOutWords(s)}`
        : "";
  return `You were stuck: ${o.what} showed no progress for ${o.minutes} min and you did not answer when asked, so it was ended and you were restarted.${where} If a command hung, do not run it again the same way: find out why it hangs, give it a time limit, or report blocked. If you get stuck again you are not restarted; the First Mate is asked what to do.`;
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
  /** The copies of its work in the fleet home, those of earlier times too. */
  copies?: SavedCopies;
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
    reasons: `Stuck: ${o.what}, with no progress for ${o.minutes} min. Tried: ${tried}. ${o.notEnded === undefined ? "" : `Not ended or restarted: ${oneLine(o.notEnded, 200)}. `}${saved}${o.copies === undefined ? "" : ` ${copiesWords(o.copies)}`} Nothing more is done to it until you answer. Recommended: ${advice?.text}. ${advice?.reason}`,
  };
}
