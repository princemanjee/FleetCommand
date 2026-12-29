// The First Mate comes back by itself after a crash (task P30.SS1.SH1.T95).
//
// On 25 Dec 2026 the window crashed at 19:45 and came back at 19:52 with an empty PowerShell where the First Mate was.
// Nothing started it again and nothing said so. herdr-core puts a shell in the place of a kept program that was lost (a
// crash, a restart, a kill); a program that ended by itself, or was closed, is gone for good and is left that way.
//
// The watcher looks every few seconds (src/watcher.ts), and `fleetctl hq` when it is run: a First Mate's terminal on this
// machine that holds only a shell is closed and the First Mate is started in the same folder, with the same labels, into
// its last conversation. What happened is kept in `<fleet home>/watcher/first-mate.json`, which FleetView reads
// (mods/fleet-view/watcherdown.js), and which lets a start that failed be tried again once the shell is gone.
import {
  closeSync,
  openSync,
  readdirSync,
  readSync,
  realpathSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  agentMissingHere,
  CLASS_LABEL,
  closeAgent,
  findShipClass,
  type LaunchDeps,
  launchAgent,
  type ShipClass,
} from "./adapters.ts";
import { onlyShellIn } from "./agent-here.ts";
import type { HcClient } from "./herdr/client.ts";
import type { Terminal } from "./herdr/types.ts";
import { waitForSession } from "./native-session.ts";
import { childNames } from "./process-tree.ts";
import { FIRST_MATE_ROLE, ROLE_LABEL } from "./wake-queue.ts";
import { readJson, writeJson } from "./watch-outage.ts";

/** The terminal's name: `first-mate`. */
export const FIRST_MATE_NAME = "first-mate";
/** How often the watcher looks. */
export const FIRST_MATE_EVERY_MS = 5_000;
/** At most this many starts in this time; then it waits, and the window says why. */
export const MAX_STARTS = 3;
export const STARTS_WITHIN_MS = 30 * 60_000;
/** A long conversation takes a while to load. */
const READY_MS = 3 * 60_000;
const FILE = "first-mate.json";

/** What is on record of the last loss; FleetView reads it. */
export interface MateRecord {
  /**
   * `starting`: lost, and being started; `back`: started again; `failed`: could not be started, with `why`; `held`:
   * another program runs in its shell, so it is left alone; `running`: seen running since, nothing to say.
   */
  state: "starting" | "back" | "failed" | "held" | "running";
  /** When it was found lost, and when it was back. */
  lost: string;
  back?: string;
  /** `resume`: in its last conversation; `fresh`: a new one, because there was none to go on with. */
  how?: "resume" | "fresh";
  session?: string;
  why?: string;
  /** When it was started again (ms), the recent ones. */
  starts: number[];
  /** What it is started with. */
  cwd: string;
  class: string;
  labels: Record<string, string>;
}

export type BackResult =
  | { did: "nothing" }
  | { did: "held"; why: string; terminal: Terminal }
  | { did: "failed"; why: string }
  | {
      did: "started";
      how: "resume" | "fresh";
      session: string | null;
      terminal: Terminal;
      warnings: string[];
    };

/** Which agent is brought back; default the First Mate. */
export interface Who {
  role: string;
  name: string;
  /** Its record in the watcher's folder. */
  file: string;
  contract: () => string;
  back: (lost: string) => string;
  /**
   * Also back when its program ended by itself: the terminal then holds only a shell and still says it runs. Only
   * its programs tell (task P30.SS2.SH1.T18).
   */
  endedToo?: boolean;
}

export interface BackDeps {
  who?: Who;
  home?: string;
  now?: () => number;
  /** A program to run in place of the class's own (tests use a stand-in harness). */
  harness?: { program: string; args: string[] };
  /** The names of the programs a process started; tests pass a fake. */
  children?: (pid: number) => string[] | undefined;
  launch?: typeof launchAgent;
  launchDeps?: LaunchDeps;
  /** `fleetctl hq`: a person asked for it, so the limit on starts does not hold it. */
  asked?: boolean;
  /**
   * How long a program in the shell is given to end when asked: a shell that just opened runs a helper for its prompt
   * for a moment. The watcher only looks again on its next pass. Default 3 s.
   */
  settleMs?: number;
}

/** The instruction that loads the contract, for a First Mate in a new conversation. */
export function contractMessage(): string {
  return "You are the First Mate. Read AGENTS.md in this folder now: it is your whole job description and you follow it exactly. Then run `fleetctl recover` and `fleetctl bearings` and report to the Fleet Admiral in plain words.";
}

/** What a First Mate that is back in its conversation is told, so that it goes on without a hand. */
export function backMessage(lost: string): string {
  return `FleetCommand started you again in this same conversation: your program was lost (a crash or a restart), found at ${lost}. The Fleet Admiral did not write this. Run \`fleetctl recover\` and \`fleetctl bearings\`, read your mailbox, then go on with what you were doing. Check whether your last step was done before you do it again.`;
}

const words = (e: unknown): string =>
  (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").trim();

/** The text of a file in pieces, so a conversation of hundreds of megabytes is never held at once. */
function* pieces(file: string, size = 1024 * 1024): Generator<string> {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(size);
    for (;;) {
      const n = readSync(fd, buf, 0, size, null);
      if (n <= 0) return;
      yield buf.toString("latin1", 0, n);
    }
  } finally {
    closeSync(fd);
  }
}

/**
 * Whether a Claude Code session file is a conversation a person could go on with: it holds an answer, and it was not made
 * by `claude -p`, which a First Mate may run in its own folder.
 */
function isConversation(file: string): boolean {
  let tail = "";
  let cli = false;
  try {
    for (const p of pieces(file)) {
      const text = tail + p;
      if (!cli) {
        const by = /"entrypoint":"([^"]*)"/.exec(text)?.[1];
        if (by !== undefined && by !== "cli") return false;
        cli = by !== undefined;
      }
      if (text.includes('"type":"assistant"')) return true;
      tail = text.slice(-200);
    }
  } catch {
    // gone or unreadable: not one to go on with
  }
  return false;
}

/** The last conversation the class's program had in `cwd`, or null. */
export async function lastSession(
  cls: ShipClass,
  cwd: string,
  home: string = homedir(),
): Promise<string | null> {
  if (cls.resume === undefined) return null;
  if (cls.resume.find !== undefined)
    return waitForSession(
      cls.resume.find,
      { cwd, since: 0, home },
      { waitMs: 0 },
    );
  // Claude Code names the folder of its session files after the real path.
  const folders = new Set([cwd]);
  try {
    folders.add(realpathSync.native(cwd));
  } catch {
    // the folder as it was given
  }
  const files: { id: string; file: string; at: number }[] = [];
  for (const f of folders) {
    const dir = cls.transcripts?.({ home, cwd: f }).dir;
    if (dir === undefined) continue;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      // no conversation under this spelling
    }
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const file = join(dir, n);
      try {
        files.push({ id: n.slice(0, -6), file, at: statSync(file).mtimeMs });
      } catch {
        // removed meanwhile
      }
    }
  }
  files.sort((a, b) => b.at - a.at);
  return files.find((f) => isConversation(f.file))?.id ?? null;
}

const FIRST_MATE: Who = {
  role: FIRST_MATE_ROLE,
  name: FIRST_MATE_NAME,
  file: FILE,
  contract: contractMessage,
  back: backMessage,
};

export function readMateRecord(
  watcherDir: string,
  file: string = FILE,
): MateRecord | undefined {
  const r = readJson(join(watcherDir, file)) as Partial<MateRecord> | undefined;
  return typeof r?.state === "string" &&
    typeof r.lost === "string" &&
    typeof r.cwd === "string" &&
    typeof r.class === "string" &&
    Array.isArray(r.starts) &&
    typeof r.labels === "object" &&
    r.labels !== null
    ? (r as MateRecord)
    : undefined;
}

/** Claude Code offers a summary of a long, old conversation in place of the conversation: it goes on whole. */
function resuming(cls: ShipClass): ShipClass {
  if (cls.name !== "claude-code") return cls;
  const whole = "Resume full session as-is";
  return {
    ...cls,
    trustPrompts: [
      ...cls.trustPrompts,
      { text: whole, keys: ["enter"], select: { choice: whole, key: "down" } },
    ],
  };
}

/**
 * What keeps the shell from being closed, or undefined when nothing runs in it. On Windows the core can name the shell
 * while a program a person started in it runs, so the system is asked; where it cannot tell, the shell stays.
 */
function runsIn(
  shell: Terminal,
  children: NonNullable<BackDeps["children"]>,
): string | undefined {
  const pid = shell.foreground?.pid ?? shell.pid;
  const names = typeof pid === "number" ? children(pid) : undefined;
  if (names === undefined)
    return "it cannot be told whether a program runs in the shell in its terminal";
  if (names.length === 0) return undefined;
  return `${names.join(" and ")} ${names.length === 1 ? "runs" : "run"} in the shell in its terminal`;
}

/**
 * Start this machine's First Mate again when its program was lost. Does nothing while one runs here, and nothing when its
 * terminal is gone with no start pending: then it ended by itself or was closed.
 */
export async function bringFirstMateBack(
  client: Pick<HcClient, "call">,
  watcherDir: string,
  deps: BackDeps = {},
): Promise<BackResult> {
  const now = deps.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const who = deps.who ?? FIRST_MATE;
  const save = (r: MateRecord) => writeJson(watcherDir, who.file, r);
  const listHere = async (): Promise<Terminal[]> =>
    (
      await client.call("terminal.list", {
        labels: { [ROLE_LABEL]: who.role },
      })
    ).terminals.filter(
      (t) => t.state !== "finished" && !t.address.includes("/"),
    );

  /**
   * No First Mate in it. A shell in which one ended by itself still shows its status: only a person's `fleetctl hq`
   * starts it again there (task P30.SS1.SH1.T96), the watcher leaves it as it was left.
   */
  const missing = (t: Terminal): boolean =>
    !t.address.includes("/") &&
    (deps.asked === true || who.endedToo === true
      ? onlyShellIn(t, deps.children)
      : agentMissingHere(t));

  const here = await listHere();
  const was = readMateRecord(watcherDir, who.file);
  /** The record of a loss that is not over yet. */
  const open =
    was !== undefined && ["starting", "failed", "held"].includes(was.state)
      ? was
      : undefined;
  if (here.some((t) => !missing(t))) {
    if (open !== undefined) save({ ...open, state: "running" });
    return { did: "nothing" };
  }
  const shell = here[0];
  // With no shell there is only a start that failed after the shell was closed.
  if (shell === undefined && (open === undefined || open.state === "held"))
    return { did: "nothing" };

  const recent = (was?.starts ?? []).filter(
    (t) => now() - t < STARTS_WITHIN_MS,
  );
  const { "herdr.seen": _seen, ...labels } =
    shell?.labels ?? open?.labels ?? {};
  const rec: MateRecord = {
    state: "starting",
    lost: open?.lost ?? iso(),
    starts: recent,
    // A shell can be moved to another folder; the one first found is the First Mate's own.
    cwd: open?.cwd ?? (shell?.cwd as string),
    class: labels[CLASS_LABEL] ?? "claude-code",
    labels,
  };

  // Asked or not: a shell with a program in it is never closed.
  const heldBy = async (t: Terminal): Promise<BackResult | undefined> => {
    const look = () => runsIn(t, deps.children ?? childNames);
    let why = look();
    const until = Date.now() + (deps.settleMs ?? 3000);
    while (why !== undefined && deps.asked === true && Date.now() < until) {
      await sleep(100);
      why = look();
    }
    if (why === undefined) return undefined;
    if (open?.state !== "held" || open.why !== why)
      save({ ...rec, starts: recent, state: "held", why });
    return { did: "held", why, terminal: t };
  };
  const held = shell === undefined ? undefined : await heldBy(shell);
  if (held !== undefined) return held;
  if (deps.asked !== true && recent.length >= MAX_STARTS) {
    const last =
      open?.state === "failed" ? open.why : "it was lost again each time";
    const why = `${last} (${MAX_STARTS} starts in ${STARTS_WITHIN_MS / 60_000} min)`;
    if (open?.state !== "failed") save({ ...rec, state: "failed", why });
    return { did: "failed", why };
  }

  rec.starts = [...recent, now()];
  let session: string | null = null;
  const isBack = async (address: string): Promise<Terminal> => {
    save({
      ...rec,
      state: "back",
      back: iso(),
      how: session === null ? "fresh" : "resume",
      ...(session === null ? {} : { session }),
    });
    return client.call("terminal.keep", { terminal: address, keep: true });
  };
  try {
    const cls = findShipClass(rec.class);
    session = await lastSession(cls, rec.cwd, deps.home);
    const how = session === null ? "fresh" : "resume";
    save({ ...rec, how, ...(session === null ? {} : { session }) });
    if (shell !== undefined) {
      // Looking for the conversation took a moment: a person may have started something meanwhile.
      const last = await client.call("terminal.get", {
        terminal: shell.address,
      });
      if (missing(last)) {
        const now = await heldBy(last);
        if (now !== undefined) return now;
        await closeAgent(client, shell.address);
      }
    }
    const { [CLASS_LABEL]: _class, ...own } = labels;
    const l = await (deps.launch ?? launchAgent)(
      client,
      session === null ? cls : resuming(cls),
      {
        cwd: rec.cwd,
        name: who.name,
        labels: own,
        readyTimeoutMs: READY_MS,
        message: session === null ? who.contract() : who.back(rec.lost),
        ...(deps.harness === undefined
          ? {}
          : { program: deps.harness.program }),
        // Claude Code goes on with the model and the permission mode the conversation had.
        extraArgs: [
          ...(deps.harness?.args ?? []),
          ...(session === null ? [] : (cls.resume?.resumeArgs(session) ?? [])),
        ],
      },
      deps.launchDeps,
    );
    const terminal = await isBack(l.address);
    return { did: "started", how, session, terminal, warnings: [] };
  } catch (e) {
    const why = words(e);
    // Another start at the same moment may have won, or only the first message was not taken.
    const live = (await listHere().catch(() => [])).find((t) => !missing(t));
    if (live === undefined) {
      save({ ...rec, state: "failed", why });
      return { did: "failed", why };
    }
    return {
      did: "started",
      how: session === null ? "fresh" : "resume",
      session,
      terminal: await isBack(live.address).catch(() => live),
      warnings: [why],
    };
  }
}
