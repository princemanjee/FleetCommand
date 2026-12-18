// `fleetctl inbox send|list|ack` (plan task 42): the steering inbox, durable
// supervisor-to-Commander messages, one file per message, numbered in order, at
// `.fleet/ledger/inbox/<task>/` next to the ledger. The body is a single line; a message is
// a small header (`from`, `sent`) and the body. Acknowledge moves the file to the task's
// `handled/` folder; a second acknowledge of the same message succeeds and does nothing.
// Messages are files, so they survive restarts. Standard library only.
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { checkTaskName } from "./berth.ts";
import { loadCharter } from "./charter.ts";
import {
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { connectHc } from "./herdr/transport.ts";
import { SILO_DIR } from "./commission.ts";
import { LedgerError, type LedgerOptions, withLedgerLock } from "./ledger.ts";
import {
  isFirstMateSender,
  readLastNudge,
  readStopFingerprint,
  refuseRepeatNudge,
  sameStopFingerprint,
  writeLastNudge,
} from "./nudge-limits.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { findSpacedockRoot, PlanError } from "./plan-store.ts";
import { MAX_LINE } from "./report.ts";

export const INBOX_DIR = "inbox";
/** The subfolder a message moves to when acknowledged. */
export const HANDLED_DIR = "handled";
export const MESSAGE_SUFFIX = ".msg";
/** The ledger-lock anchor inside a task's inbox; the lock file is `<anchor>.lock`. */
const LOCK_ANCHOR = "0000.msg";

const MESSAGE_RE = /^(\d+)\.msg$/;

export class InboxError extends Error {}

export interface InboxOptions
  extends Pick<LedgerOptions, "lockTimeoutMs" | "staleMs"> {
  platform?: Platform;
  home?: string;
}

function plat(o: InboxOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

/** `<repo>/.fleet/ledger/inbox/<task>` for a repository root. */
export function inboxPath(
  root: string,
  task: string,
  o: InboxOptions = {},
): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(
    p,
    normalizePath(root, p),
    SILO_DIR,
    "ledger",
    INBOX_DIR,
    task,
  );
}

/** The task must name a Commander task; the rules are the berth's. */
export function checkInboxTask(task: string): void {
  try {
    checkTaskName(task);
  } catch (e) {
    throw new InboxError(e instanceof Error ? e.message : String(e));
  }
}

/** The body is one line, like a report's status line. */
export function checkInboxLine(line: string): void {
  if (line.trim() === "") throw new InboxError("the message line is empty");
  if (/[\r\n]/.test(line))
    throw new InboxError("the message line must be a single line");
  if (line.length > MAX_LINE)
    throw new InboxError(
      `the message line is longer than ${MAX_LINE} characters`,
    );
}

/** The repository must hold the `.fleet/` silo the inbox lives in. */
function requireSilo(root: string, o: InboxOptions): void {
  const p = { platform: plat(o), home: o.home };
  if (!existsSync(joinPath(p, normalizePath(root, p), SILO_DIR)))
    throw new InboxError(
      `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
    );
}

/** The git repository root containing `start`; git's refusals become inbox refusals. */
function repoRootOf(start: string, o: InboxOptions): string {
  try {
    return findSpacedockRoot(start, o);
  } catch (e) {
    if (e instanceof PlanError) throw new InboxError(e.message);
    throw e;
  }
}

/** The text of one message file: the header, a blank line, the body. */
function messageText(
  line: string,
  now: Date = new Date(),
  from = "supervisor",
): string {
  return `from: ${from}\nsent: ${now.toISOString()}\n\n${line}\n`;
}

/** The sender and send time in a message file's header; "supervisor" and "" when absent. */
export function parseMessageHeader(text: string): {
  from: string;
  sent: string;
} {
  const i = text.indexOf("\n\n");
  const head = i === -1 ? text : text.slice(0, i);
  const get = (k: string) =>
    new RegExp(`^${k}: *(.*)$`, "m").exec(head)?.[1]?.trim() ?? "";
  return { from: get("from") || "supervisor", sent: get("sent") };
}

/** Read the body back out of a message file; a bad shape is an error, not a guess. */
function parseMessageBody(text: string, file: string): string {
  const i = text.indexOf("\n\n");
  if (i === -1)
    throw new InboxError(`malformed message (missing body): ${file}`);
  let body = text.slice(i + 2);
  if (body.endsWith("\n")) body = body.slice(0, -1);
  if (body.trim() === "" || /[\r\n]/.test(body))
    throw new InboxError(`malformed message (bad body): ${file}`);
  return body;
}

/** Every message number present as a file in one folder, pending or handled. */
function numbersIn(dir: string): number[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => MESSAGE_RE.exec(e.name))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => Number(m[1]))
    .filter((n) => Number.isInteger(n) && n >= 1);
}

/** The next free number: the highest in use, pending or handled, plus one. */
function nextNumber(dir: string, o: InboxOptions): number {
  const p = { platform: plat(o), home: o.home };
  const used = [...numbersIn(dir), ...numbersIn(joinPath(p, dir, HANDLED_DIR))];
  return (used.length === 0 ? 0 : Math.max(...used)) + 1;
}

export function formatNumber(n: number): string {
  return String(n).padStart(4, "0");
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(joinPath({ platform: process.platform as Platform }, file, ".."), {
    recursive: true,
  });
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
}

export interface InboxMessage {
  /** The message number; the file name is its zero-padded form. */
  num: number;
  /** The body of the message. */
  line: string;
  /** The message file, native path. */
  file: string;
}

/**
 * Send one message to the inbox of `task` in the repository at `root`. The number is
 * chosen under the inbox's ledger lock and the file is written by an atomic rename, so
 * concurrent sends get distinct numbers.
 */
export async function sendInbox(
  root: string,
  task: string,
  line: string,
  o: InboxOptions & { from?: string } = {},
): Promise<{ num: number; file: string }> {
  checkInboxTask(task);
  checkInboxLine(line);
  requireSilo(root, o);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  return withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    const num = nextNumber(dir, o);
    const file = joinPath(p, dir, `${formatNumber(num)}${MESSAGE_SUFFIX}`);
    writeAtomic(file, messageText(line, new Date(), o.from));
    return { num, file };
  });
}

/** Every pending message of `task`, in number order; an empty or missing inbox is none. */
export function listInbox(
  root: string,
  task: string,
  o: InboxOptions = {},
): InboxMessage[] {
  checkInboxTask(task);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  if (!existsSync(dir)) return [];
  const out: InboxMessage[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile()) continue;
    const m = MESSAGE_RE.exec(e.name);
    if (m === null) continue;
    const file = joinPath(p, dir, e.name);
    out.push({
      num: Number(m[1]),
      line: parseMessageBody(readFileSync(file, "utf8"), file),
      file,
    });
  }
  return out.sort((a, b) => a.num - b.num);
}

export interface InboxHistoryEntry extends InboxMessage {
  from: string;
  sent: string;
  handled: boolean;
}

/** Every message of `task`, pending and handled, with its sender and send time; for the log. */
export function inboxHistory(
  root: string,
  task: string,
  o: InboxOptions = {},
): InboxHistoryEntry[] {
  checkInboxTask(task);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const out: InboxHistoryEntry[] = [];
  const read = (folder: string, handled: boolean) => {
    if (!existsSync(folder)) return;
    for (const e of readdirSync(folder, { withFileTypes: true })) {
      if (!e.isFile()) continue;
      const m = MESSAGE_RE.exec(e.name);
      if (m === null) continue;
      const file = joinPath(p, folder, e.name);
      const text = readFileSync(file, "utf8");
      const head = parseMessageHeader(text);
      out.push({
        num: Number(m[1]),
        line: parseMessageBody(text, file),
        from: head.from,
        sent: head.sent,
        handled,
        file,
      });
    }
  };
  read(dir, false);
  read(joinPath(p, dir, HANDLED_DIR), true);
  return out.sort((a, b) => a.num - b.num);
}

/** Every task that has an inbox folder here. */
export function inboxTasks(root: string, o: InboxOptions = {}): string[] {
  const p = { platform: plat(o), home: o.home };
  const dir = joinPath(
    p,
    normalizePath(root, p),
    SILO_DIR,
    "ledger",
    INBOX_DIR,
  );
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);
}

export interface AckResult {
  num: number;
  /** True when the file moved to handled/ on this call; false when it was already there. */
  moved: boolean;
  /** The message file, in the folder it is in now. */
  file: string;
}

/**
 * Acknowledge one message: move it from the inbox to the task's `handled/` folder under the
 * inbox's ledger lock. A message that is already handled is a no-op; a number that is in
 * neither folder is an error.
 */
export async function ackInbox(
  root: string,
  task: string,
  num: number,
  o: InboxOptions = {},
): Promise<AckResult> {
  checkInboxTask(task);
  if (!Number.isInteger(num) || num < 1)
    throw new InboxError(`invalid message number "${num}"`);
  requireSilo(root, o);
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  return withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    const name = `${formatNumber(num)}${MESSAGE_SUFFIX}`;
    const pending = joinPath(p, dir, name);
    const handledDir = joinPath(p, dir, HANDLED_DIR);
    const handled = joinPath(p, handledDir, name);
    if (existsSync(pending)) {
      mkdirSync(handledDir, { recursive: true });
      renameSync(pending, handled);
      return { num, moved: true, file: handled };
    }
    if (existsSync(handled)) return { num, moved: false, file: handled };
    throw new InboxError(
      `no message ${formatNumber(num)} in the inbox for ${task}`,
    );
  });
}

// ---------------------------------------------------------------------------
// Command line

export const INBOX_USAGE = [
  "Usage: fleetctl inbox send <task> <line> [--from <sender>] [--root <path>]",
  "       fleetctl inbox list <task> [--root <path>]",
  "       fleetctl inbox ack <task> <number> [--root <path>]",
];

/** A connection to herdr-core, enough to find a terminal and type into it. */
export interface InboxCore {
  client: Pick<HcClient, "call">;
  close(): void;
}

export interface InboxCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  home?: string;
  platform?: Platform;
  /** How `send` reaches herdr-core to tell the agent; tests pass a stand-in. */
  core?: () => Promise<InboxCore>;
  /** Mirror folder for ledger appends (tests pass null to skip mirroring). */
  mirrorDir?: string | null;
  /** Machine name recorded on held decisions created by repeat-nudge refusals (tests). */
  machine?: string;
}

export async function defaultCore(): Promise<InboxCore> {
  const session = await connectHc();
  const client = createHcClient(session);
  await client.hello();
  return { client, close: () => session.close() };
}

/** The text typed into an agent for message `num`: the message itself and how to clear it. */
export function messageForAgent(
  task: string,
  num: number,
  line: string,
  from = "supervisor",
): string {
  return `Message ${formatNumber(num)} from ${from === "supervisor" ? "the supervisor" : `the ${from}`}: ${line} (when it is handled, run: fleetctl inbox ack ${task} ${num})`;
}

/**
 * Tell the running agent (the Commander, never a Fighter in its berth) of `task` in the
 * repository at `repo` about message `num`, by typing it into the agent's terminal: Herdr
 * pastes it and presses Enter. A blocked agent (a dialog open) is not typed into. Returns
 * what to say after "sent NNNN".
 */
export async function tellAgent(
  repo: string,
  task: string,
  num: number,
  line: string,
  core: () => Promise<InboxCore>,
  platform: Platform,
  from = "supervisor",
): Promise<string> {
  const later = "so it reads the message when it next checks its inbox";
  let spacedock: string;
  try {
    spacedock = spacedockNameOf(
      loadCharter(repo, { platform }).charter,
      repo,
      platform,
    );
  } catch (e) {
    return `could not tell the agent (${e instanceof Error ? e.message : String(e)}), ${later}`;
  }
  let c: InboxCore | undefined;
  try {
    c = await core();
    const { terminals } = await c.client.call("terminal.list", {
      labels: {
        [LABEL_TASK]: task,
        [LABEL_SPACEDOCK]: spacedock,
        [LABEL_ROLE]: "commander",
      },
    });
    const agent = terminals.find((t) => t.state !== "finished");
    if (agent === undefined)
      return `no running agent for task ${task} here, ${later}`;
    await createTerminalOps(c.client as HcClient).send(
      agent.address,
      messageForAgent(task, num, line, from),
    );
    return `told the agent in ${agent.address}`;
  } catch (e) {
    return `could not tell the agent (${e instanceof Error ? e.message : String(e)}), ${later}`;
  } finally {
    c?.close();
  }
}

function parseInboxArgs(rest: string[]): {
  positional: string[];
  root: string;
  from?: string;
} {
  const positional: string[] = [];
  let root = ".";
  let from: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a === "--root") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new InboxError("--root needs a value");
      root = v;
    } else if (a.startsWith("--root=")) root = a.slice(7);
    else if (a === "--from") {
      const v = rest[++i];
      if (v === undefined || v.startsWith("--"))
        throw new InboxError("--from needs a value");
      from = v;
    } else if (a.startsWith("--from=")) from = a.slice(7);
    else if (a.startsWith("--")) throw new InboxError(`unknown option ${a}`);
    else positional.push(a);
  }
  return { positional, root, ...(from === undefined ? {} : { from }) };
}

function checkInboxFrom(from: string): string {
  const trimmed = from.trim();
  if (trimmed === "") throw new InboxError("--from must not be empty");
  if (/[\r\n]/.test(from))
    throw new InboxError("--from must be a single line");
  return trimmed;
}

function parseMessageNumber(s: string): number {
  if (!/^\d+$/.test(s) || Number(s) < 1)
    throw new InboxError(`invalid message number "${s}"`);
  return Number(s);
}

/** Run one `inbox` command; returns the exit code. */
export async function runInboxCommand(
  args: string[],
  o: InboxCommandOptions,
): Promise<number> {
  const verb = args[0];
  const usageIndex =
    verb === "send" ? 0 : verb === "list" ? 1 : verb === "ack" ? 2 : -1;
  if (usageIndex === -1) {
    for (const l of INBOX_USAGE) o.err(l);
    return 1;
  }
  try {
    const { positional, root, from: rawFrom } = parseInboxArgs(args.slice(1));
    if (rawFrom !== undefined && verb !== "send")
      throw new InboxError("--from is only valid for inbox send");
    const want = verb === "list" ? 1 : 2;
    if (positional.length !== want)
      throw new InboxError(INBOX_USAGE[usageIndex] as string);
    const platform = o.platform ?? (process.platform as Platform);
    const opts: InboxOptions = { platform, home: o.home };
    const repo = repoRootOf(root, opts);
    const task = positional[0] as string;
    if (verb === "send") {
      const line = positional[1] as string;
      const from =
        rawFrom === undefined ? "supervisor" : checkInboxFrom(rawFrom);
      checkInboxTask(task);
      checkInboxLine(line);
      requireSilo(repo, opts);
      const core = o.core ?? defaultCore;
      const firstMate = isFirstMateSender(from);
      const fingerprint = firstMate
        ? await readStopFingerprint(repo, task, core, opts)
        : null;
      if (firstMate && fingerprint !== null) {
        const prev = readLastNudge(repo, task, opts);
        if (prev !== null && sameStopFingerprint(fingerprint, prev.fingerprint)) {
          const refused = await refuseRepeatNudge(
            repo,
            { task, line, prev, fingerprint },
            {
              ...opts,
              ...(o.mirrorDir === undefined ? {} : { mirrorDir: o.mirrorDir }),
              ...(o.machine === undefined ? {} : { machine: o.machine }),
            },
          );
          if (refused.decisionId !== undefined) {
            o.err(
              `fleetctl inbox send: refused repeat nudge for ${task}: Commander stopped the same way as last nudge; held decision ${refused.decisionId} for the owner (recorded supervisor.left_for_owner ${refused.eventId})`,
            );
          } else {
            o.err(
              `fleetctl inbox send: refused repeat nudge for ${task}: Commander stopped the same way as last nudge (recorded supervisor.left_for_owner ${refused.eventId}; could not hold decision: ${refused.holdError})`,
            );
          }
          if (refused.mirrorError) {
            o.err(
              `fleetctl inbox send: mirror not updated: ${refused.mirrorError}`,
            );
          }
          return 1;
        }
      }
      const r = await sendInbox(repo, task, line, { ...opts, from });
      if (firstMate && fingerprint !== null) {
        await writeLastNudge(
          repo,
          task,
          {
            task,
            at: new Date().toISOString(),
            num: r.num,
            line,
            from,
            fingerprint,
          },
          opts,
        );
      }
      const told = await tellAgent(repo, task, r.num, line, core, platform, from);
      o.out(`sent ${formatNumber(r.num)}; ${told}`);
      return 0;
    }
    if (verb === "list") {
      const msgs = listInbox(repo, task, opts);
      if (msgs.length === 0) o.out("no messages");
      else for (const m of msgs) o.out(`${formatNumber(m.num)}  ${m.line}`);
      return 0;
    }
    const num = parseMessageNumber(positional[1] as string);
    const r = await ackInbox(repo, task, num, opts);
    o.out(
      r.moved
        ? `handled ${formatNumber(num)}`
        : `already handled ${formatNumber(num)}`,
    );
    return 0;
  } catch (e) {
    if (e instanceof InboxError || e instanceof LedgerError) {
      o.err(`fleetctl inbox ${verb}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
