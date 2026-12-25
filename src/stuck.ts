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
  copyFile,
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

/** Whether a text file has a key in it, as the commit hook finds one. */
async function hasKey(file: string): Promise<boolean> {
  const text = await readFile(file, "utf8");
  return (
    !text.includes("\0") &&
    text
      .split("\n")
      .some((l) => checkLine(l, "", 0).some((v) => v.type !== "home_path"))
  );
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
  /** Why a file stays out of the copy; undefined when it goes in. */
  const refused = async (
    f: string,
    tracked = false,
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
      return undefined;
    }
    if (st.size > COPY_FILE_BYTES)
      return `it is ${Math.round(st.size / 1024 / 1024)} MB`;
    if (bytes + st.size > COPY_TOTAL_BYTES) return "the copy is full";
    if (Date.now() > until) return "the copy took too long";
    if (st.size <= 1024 * 1024 && (await hasKey(join(berth, f))))
      return "it has a key in it";
    bytes += st.size;
    return undefined;
  };

  await mkdir(dirname(dir), { recursive: true });
  // Only this user reads it.
  await mkdir(dir, { mode: 0o700 });
  await chmod(dir, 0o700);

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
    // Git names another repository inside this one as a folder.
    const why = f.endsWith("/")
      ? "it is a repository of its own"
      : copied >= COPY_FILES
        ? "the copy is full"
        : await refused(f);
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
      else await copyFile(from, to);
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
 * isolated copy left as it is. The copy leaves out ignored files, files with secrets, repositories inside
 * this one and what is over its limits, and names them. The caller's process never stands still for it.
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
  /** It was ended once already: the next time it is stuck it goes to the owner. */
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
// Words

const oneLine = (s: string, max: number): string => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 3)}...` : one;
};

/**
 * A command line, or a screen that shows some, without the secrets given on it: it goes into the ledger,
 * a note, a Decisions item and the saved screen text.
 */
export function withoutSecrets(text: string): string {
  return redactSecrets(
    text
      .replace(/(:\/\/[^\s/:@]*):[^\s/@]+@/g, "$1:[secret removed]@")
      .replace(
        /((?:^|[\s'"])(?:-{1,2}[\w-]*|\w*)(?:token|secret|passw(?:or)?d|api[_-]?key|credentials?|key(?![a-z]))[\w-]*(?:=|\s+(?!-)))(?:"[^"]*"|'[^']*'|[^\s'"]+)/gi,
        (all, lead: string) =>
          // A plain word before another one (`test token parser`) is no assignment.
          lead.endsWith("=") || /^[\s'"]*-/.test(lead)
            ? `${lead}[secret removed]`
            : all,
      )
      .replace(/(\s-u\s+['"]?[^\s:'"]+):[^\s'"]+/g, "$1:[secret removed]")
      .replace(/(\bsshpass\s+-p\s*)\S+/g, "$1[secret removed]")
      // `mysql -pX`: only joined to it, since `mysql -p shop` asks for the password and names a database.
      .replace(
        /(\b(?:mysql|mariadb)(?:\\\r?\n|[^\n])*?\s-p)(?:"[^"]*"|'[^']*'|[^\s'"]+)/g,
        "$1[secret removed]",
      )
      // `docker login -p X`, and the same of podman, helm and others.
      .replace(
        /(\blogin\b(?:\\\r?\n|[^\n])*?\s-p[\s=]*)(?:"[^"]*"|'[^']*'|[^\s'"]+)/g,
        "$1[secret removed]",
      )
      .replace(
        /(authorization:\s*(?:\w+\s+)?)[^\s'"]+/gi,
        "$1[secret removed]",
      ),
  );
}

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
