// A stuck agent (task P10.SS1.SH1.T239): what the supervisor's Rule D needs to end what is stuck
// without ever ending something that still works. It looks at the agent program's own processes for
// the command it runs, when that command last wrote anything, and the limit the command was given;
// it ends the process tree; and it words the restart note and the one Decisions item.
//
// Progress is output: the screen, a file the command holds open for writing, or a change in the
// isolated copy. CPU use alone is not. Output into a pipe (`bun test | tail`) cannot be seen.
// Standard library only.
import { spawnSync } from "node:child_process";
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { processStarted } from "./check-procs.ts";
import type { DecisionOption } from "./decision-options.ts";
import { readFleetSettings } from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import type { LedgerRecord } from "./ledger.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import { processTreeEnd } from "./proc.ts";
import { descendantsOf, sampleParents } from "./process-tree.ts";

/** The supervisor's ledger record of each step taken on a stuck agent; `stage` names the step. */
export const SUPERVISOR_STUCK_KIND = "supervisor.stuck";
/** Prefix of `hold.source` for the one Decisions item of a stuck Task. */
const SOURCE_PREFIX = "stuck:";
/** A process that starts this long after its agent program is a command, not a helper started with it. */
const HELPER_START_MS = 30_000;
/** How much of the end of an agent's session file is read for the call it is waiting on. */
const TRANSCRIPT_TAIL = 1024 * 1024;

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
}

export interface LookInput {
  /** The agent program's process. */
  pid: number;
  screen: string;
  berth: string;
  /** The agent's session file, when its program keeps one. */
  transcript?: string;
  now: number;
}

function listMac(): Proc[] | undefined {
  const r = spawnSync("ps", ["-axww", "-o", "pid=,ppid=,lstart=,command="], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
  });
  if (r.error !== undefined || r.status !== 0) return undefined;
  const out: Proc[] = [];
  for (const line of r.stdout.split("\n")) {
    const m =
      /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.*)$/.exec(
        line,
      );
    // `<defunct>`: it has ended, and only its parent has not taken note.
    if (m === null || m[4] === "<defunct>") continue;
    out.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      started: Date.parse((m[3] as string).replace(/\s+/g, " ")),
      command: m[4] as string,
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
      out.push({
        pid,
        ppid,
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

/** The files a process has open for writing. */
function written(pids: number[]): string[] {
  if (process.platform === "win32" || pids.length === 0) return [];
  if (process.platform === "linux") {
    const out: string[] = [];
    for (const pid of pids) {
      const dir = `/proc/${pid}/fd`;
      try {
        // The link's own mode says how the file was opened.
        for (const fd of readdirSync(dir))
          if ((lstatSync(`${dir}/${fd}`).mode & 0o200) !== 0)
            out.push(`${dir}/${fd}`);
      } catch {
        // it ended meanwhile
      }
    }
    return out;
  }
  const r = spawnSync(
    "lsof",
    ["-nP", "-w", "-p", pids.join(","), "-F", "fatn"],
    { encoding: "utf8", timeout: 10_000, windowsHide: true },
  );
  const out: string[] = [];
  let access = "";
  let type = "";
  for (const line of (r.stdout ?? "").split("\n")) {
    const v = line.slice(1);
    if (line[0] === "f") access = type = "";
    else if (line[0] === "a") access = v;
    else if (line[0] === "t") type = v;
    else if (line[0] === "n" && type === "REG" && /[wu]/.test(access))
      out.push(v);
  }
  return out;
}

/** The changed files of the isolated copy that git does not ignore. */
function changedFiles(berth: string): string[] {
  const r = runGitHidden(
    berth,
    ["status", "--porcelain", "-z", "--untracked-files=all"],
    15_000,
    { GIT_OPTIONAL_LOCKS: "0" },
  );
  if (r.code !== 0) return [];
  return r.out
    .split("\0")
    .map((e) => e.replace(/^.{1,2} /, ""))
    .filter((f) => f !== "")
    .map((f) => join(berth, f));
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
  const outputs = [
    newest(written(work.map((p) => p.pid))),
    newest(changedFiles(o.berth)),
  ].filter((x): x is number => x !== null);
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
  sha: string | null;
}): string {
  return `You were stuck: ${o.what} showed no progress for ${o.minutes} min and you did not answer when asked, so it was ended and you were restarted.${o.sha === null ? "" : ` Your uncommitted work was saved in commit ${o.sha.slice(0, 10)} on your branch.`} If a command hung, do not run it again the same way: find out why it hangs, give it a time limit, or report blocked. If you get stuck again you are not restarted; the owner is asked.`;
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
  /** Why its uncommitted work is not on its branch. */
  notSaved?: string;
}): { prompt: string; options: DecisionOption[]; reasons: string } {
  const options: DecisionOption[] = [
    {
      text: "Stop it and start the Task again with a new agent",
      recommended: true,
      reason: o.again
        ? "The same agent got stuck twice, so a new one with a fresh start is the likelier way forward."
        : "It has done nothing for a long time, and a new agent carries on from the work on the branch.",
    },
    {
      text: "Stop it and set the Task aside",
      recommended: false,
      reason:
        "Nothing more runs or costs anything until you have looked at why it gets stuck.",
    },
    {
      text: "Leave it running",
      recommended: false,
      reason: "Right only if you know this step is slow and not stuck.",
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
    o.notSaved === undefined
      ? "Its work is saved on its branch."
      : `Its uncommitted work could not be saved on its branch (${oneLine(o.notSaved, 200)}); it is still in its isolated copy, so save it before anything is removed.`;
  return {
    prompt: `${o.task.id} (${oneLine(o.task.title, 120)}) is stuck${o.again ? " again" : ""}. What should happen to it?`,
    options,
    reasons: `Stuck: ${o.what}, with no progress for ${o.minutes} min. Tried: ${tried}. ${o.notEnded === undefined ? "" : `Not ended or restarted: ${oneLine(o.notEnded, 200)}. `}${saved} Nothing more is done to it until you answer. Recommended: ${options[0]?.text}. ${options[0]?.reason}`,
  };
}
