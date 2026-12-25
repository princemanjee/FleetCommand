// `fleetctl say|thread|mailbox` (plan task 67): messages between agents. A message and an
// acknowledgement are ledger records (`message.say`, `message.ack`), so the ledger stays the
// one source of truth; a SQLite index at `.fleet/ledger/mailbox.sqlite` serves the reads and
// is rebuilt from the ledger whenever it is missing (or of another schema version). The
// index is the `bun:sqlite` module, bundled with the runtime on both systems (its statements
// can be finalized, which `node:sqlite` cannot; Windows will not delete a file still held open).

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { checkTaskName } from "./berth.ts";
import { SILO_DIR } from "./commission.ts";
import {
  appendEvent,
  LedgerError,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
  requireCommissioned,
} from "./ledger.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { findSpacedockRoot, PlanError } from "./plan-store.ts";
import { ownerSpeaker } from "./proof-source.ts";
import { MAX_LINE } from "./report.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const SAY_KIND = "message.say";
export const ACK_KIND = "message.ack";
export const INDEX_FILE = "mailbox.sqlite";
/** Bump when the index layout changes; an index of another version is rebuilt. */
export const INDEX_VERSION = 1;
/** The Fleet Admiral's own mailbox name. */
export const ADMIRAL = "admiral";

export class MailboxError extends Error {}

/** How a message already reached its reader (`say --delivered`): typed into its terminal. */
export const DELIVERED_HOW = new Set(["terminal"]);

export interface MailboxOptions extends LedgerOptions {
  platform?: Platform;
  home?: string;
}

export interface Message {
  id: string;
  ts: string;
  thread: string;
  from: string;
  to: string;
  text: string;
  /** When the recipient acknowledged it, if they did. */
  acked?: string;
}

function plat(o: MailboxOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

/** An agent name follows the task-name rules (and `admiral` is one). */
export function checkAgent(name: string, what = "agent"): void {
  try {
    checkTaskName(name);
  } catch {
    // The recipient is an agent, not a task; the refusal says so (B24r).
    throw new MailboxError(`${what} "${name}" is not a task or agent name`);
  }
}

/**
 * Files attached in the team chat (task P4.SS1.SH1.T21) follow the words on the same line, one
 * `[attached] <name> (<size>): <path>` each. The words keep the line limit; the files have room of their own.
 */
export const MAX_ATTACHED_CHARS = 10 * 400;
const ATTACHED_AT = /(^| )\[attached\] /;

export function checkText(text: string): void {
  if (text.trim() === "") throw new MailboxError("the message text is empty");
  if (/[\r\n]/.test(text))
    throw new MailboxError("the message text must be a single line");
  const at = ATTACHED_AT.exec(text);
  const words = at === null ? text : text.slice(0, at.index);
  if (words.length > MAX_LINE)
    throw new MailboxError(
      `the message text is longer than ${MAX_LINE} characters`,
    );
  if (text.length - words.length > MAX_ATTACHED_CHARS)
    throw new MailboxError(
      `the attached files' paths are longer than ${MAX_ATTACHED_CHARS} characters`,
    );
}

export function indexPath(root: string, o: MailboxOptions = {}): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(p, normalizePath(root, p), SILO_DIR, "ledger", INDEX_FILE);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE, ts TEXT NOT NULL, thread TEXT NOT NULL,
  sender TEXT NOT NULL, recipient TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS acks (
  message_id TEXT NOT NULL, agent TEXT NOT NULL, ts TEXT NOT NULL,
  PRIMARY KEY (message_id, agent));
CREATE INDEX IF NOT EXISTS messages_to ON messages (recipient);
CREATE INDEX IF NOT EXISTS messages_thread ON messages (thread);
`;

type Stmt = ReturnType<Database["prepare"]>;

/**
 * Run `use` with a prepared statement, then finalize it. A statement left to the garbage
 * collector keeps the database file open after `close()`, and Windows then refuses to delete
 * the file (EBUSY).
 */
function withStmt<T>(db: Database, sql: string, use: (s: Stmt) => T): T {
  const s = db.prepare(sql);
  try {
    return use(s);
  } finally {
    s.finalize();
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function applyRecord(db: Database, r: LedgerRecord): void {
  const d = r.data ?? {};
  if (r.kind === SAY_KIND) {
    const to = str(d.to);
    const text = str(d.text);
    const from = str(d.from) ?? r.actor;
    if (to === undefined || text === undefined || from === undefined) return;
    withStmt(
      db,
      "INSERT OR IGNORE INTO messages (id, ts, thread, sender, recipient, text) VALUES (?,?,?,?,?,?)",
      (st) => st.run(r.id, r.ts, str(d.thread) ?? r.id, from, to, text),
    );
  } else if (r.kind === ACK_KIND) {
    const m = str(d.message);
    const agent = str(d.agent) ?? r.actor;
    if (m === undefined || agent === undefined) return;
    withStmt(
      db,
      "INSERT OR IGNORE INTO acks (message_id, agent, ts) VALUES (?,?,?)",
      (st) => st.run(m, agent, r.ts),
    );
  }
}

/**
 * Open the index and bring it up to date with the ledger. A missing file is created and
 * filled from the first ledger line; an index of another version, or one that has seen more
 * records than the ledger now holds, is emptied and refilled. Records are applied with
 * insert-or-ignore, so two processes catching up at once cannot double a message.
 */
export function openIndex(root: string, o: MailboxOptions = {}): Database {
  requireCommissioned(root, o);
  const file = indexPath(root, o);
  refuseRealWrite(file, "a real project's mailbox index");
  mkdirSync(joinPath({ platform: process.platform as Platform }, file, ".."), {
    recursive: true,
  });
  const db = new Database(file);
  try {
    db.exec("PRAGMA busy_timeout = 30000");
    db.exec(SCHEMA);
    const records = readLedger(ledgerPath(root, o)).records;
    db.exec("BEGIN IMMEDIATE");
    try {
      const get = (k: string) =>
        (
          withStmt(db, "SELECT value FROM meta WHERE key = ?", (st) =>
            st.get(k),
          ) as { value: string } | undefined
        )?.value;
      let seen = Number(get("seen") ?? 0);
      if (get("version") !== String(INDEX_VERSION) || seen > records.length) {
        db.exec("DELETE FROM messages; DELETE FROM acks; DELETE FROM meta");
        seen = 0;
      }
      for (const r of records.slice(seen)) applyRecord(db, r);
      withStmt(
        db,
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)",
        (set) => {
          set.run("version", String(INDEX_VERSION));
          set.run("seen", String(records.length));
        },
      );
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
    return db;
  } catch (e) {
    db.close();
    throw e;
  }
}

interface Row {
  id: string;
  ts: string;
  thread: string;
  sender: string;
  recipient: string;
  text: string;
  acked: string | null;
}

const SELECT = `SELECT m.id, m.ts, m.thread, m.sender, m.recipient, m.text, a.ts AS acked
  FROM messages m LEFT JOIN acks a ON a.message_id = m.id AND a.agent = m.recipient`;

function toMessage(r: Row): Message {
  const m: Message = {
    id: r.id,
    ts: r.ts,
    thread: r.thread,
    from: r.sender,
    to: r.recipient,
    text: r.text,
  };
  if (r.acked !== null) m.acked = r.acked;
  return m;
}

function query(
  root: string,
  where: string,
  args: string[],
  o: MailboxOptions,
): Message[] {
  const db = openIndex(root, o);
  try {
    return (
      withStmt(db, `${SELECT} ${where} ORDER BY m.seq`, (st) =>
        st.all(...args),
      ) as unknown as Row[]
    ).map(toMessage);
  } finally {
    db.close();
  }
}

/** Resolve a full message id or a unique prefix of one. */
function resolveMessage(root: string, id: string, o: MailboxOptions): Message {
  if (id === "") throw new MailboxError("a message id is needed");
  const all = query(root, "", [], o);
  const hits = all.filter((m) => m.id === id);
  const found = hits.length > 0 ? hits : all.filter((m) => m.id.startsWith(id));
  if (found.length === 0) throw new MailboxError(`no message ${id}`);
  if (found.length > 1)
    throw new MailboxError(`message id ${id} is ambiguous; give more of it`);
  return found[0] as Message;
}

/** The message already written for owner input `input`, if one was (by its id alone, never its words). */
export function sentForInput(
  root: string,
  input: string,
  o: MailboxOptions = {},
): Message | undefined {
  const file = ledgerPath(root, o);
  let records: LedgerRecord[] = [];
  try {
    records = readLedger(file).records;
  } catch {
    return undefined;
  }
  const r = records.find((x) => x.kind === SAY_KIND && x.data?.input === input);
  if (r === undefined) return undefined;
  const d = r.data ?? {};
  return {
    id: r.id,
    ts: r.ts,
    thread: str(d.thread) ?? r.id,
    from: str(d.from) ?? r.actor ?? "",
    to: str(d.to) ?? "",
    text: str(d.text) ?? "",
  };
}

/** Send one message; a message with no `thread` starts a new thread named by its own id. */
export async function say(
  root: string,
  from: string,
  to: string,
  text: string,
  o: MailboxOptions & {
    thread?: string;
    task?: string;
    delivered?: string;
    /** The owner input this line carries (task P10.SS1.SH1.T234): sent again after a restart, it is written once. */
    input?: string;
  } = {},
): Promise<Message> {
  checkAgent(from, "sender");
  checkAgent(to, "recipient");
  checkText(text);
  if (o.input !== undefined && o.input !== "") {
    const had = sentForInput(root, o.input, o);
    if (had !== undefined) return had;
  }
  let thread = o.thread;
  if (thread !== undefined) {
    const t = query(root, "WHERE m.thread = ?", [thread], o);
    const byId = t.length === 0 ? resolveMessage(root, thread, o) : undefined;
    thread = byId !== undefined ? byId.thread : thread;
  }
  const data: Record<string, unknown> = { from, to, text };
  if (thread !== undefined) data.thread = thread;
  if (o.task !== undefined && o.task !== "") data.task = o.task;
  if (o.input !== undefined && o.input !== "") data.input = o.input;
  // Already in the reader's hands (task P10.SS1.SH1.T132): a line the chat typed into the First Mate's terminal,
  // or its answer read from there, kept so the chat history holds it. The watcher does not nudge for it.
  if (o.delivered !== undefined && o.delivered !== "") {
    if (!DELIVERED_HOW.has(o.delivered))
      throw new MailboxError(
        `--delivered takes ${[...DELIVERED_HOW].join(" or ")}, not "${o.delivered}"`,
      );
    data.delivered = o.delivered;
  }
  const { record } = await appendEvent(
    root,
    { kind: SAY_KIND, actor: from, data },
    o,
  );
  // The owner's correcting words to the First Mate become a proposed lesson (P15.SS3.SH1.T1).
  try {
    const { proposeFromOwnerWords } = await import("./lesson-corrections.ts");
    await proposeFromOwnerWords(root, { id: record.id, from, to, text }, o);
  } catch {
    // the message stands without the proposal
  }
  return {
    id: record.id,
    ts: record.ts,
    thread: thread ?? record.id,
    from,
    to,
    text,
  };
}

/** Every message of one thread, oldest first. */
export function thread(
  root: string,
  id: string,
  o: MailboxOptions = {},
): Message[] {
  let msgs = query(root, "WHERE m.thread = ?", [id], o);
  if (msgs.length === 0) {
    const m = resolveMessage(root, id, o);
    msgs = query(root, "WHERE m.thread = ?", [m.thread], o);
  }
  return msgs;
}

/**
 * What `from` already said to `to` in a thread, oldest first (task P10.SS1.SH1.T164): the First Mate's answer to a
 * chat line is written by its Stop hook and, as a fallback, by FleetView reading its terminal; `say --once` writes
 * nothing when the thread already holds one, so the chat shows the answer once.
 */
export function saidIn(
  root: string,
  threadId: string,
  from: string,
  to: string,
  o: MailboxOptions = {},
): Message[] {
  return thread(root, threadId, o).filter(
    (m) => m.from === from && m.to === to,
  );
}

/** What an agent has been sent, oldest first, each with its read state. */
export function inbox(
  root: string,
  agent: string,
  o: MailboxOptions & { unread?: boolean } = {},
): Message[] {
  checkAgent(agent);
  const all = query(root, "WHERE m.recipient = ?", [agent], o);
  return o.unread ? all.filter((m) => m.acked === undefined) : all;
}

/**
 * Acknowledge messages for their recipient. The ack is a ledger record; a message already
 * acknowledged records nothing, so a second acknowledge succeeds and changes nothing.
 */
export async function acknowledge(
  root: string,
  agent: string,
  ids: string[],
  o: MailboxOptions = {},
): Promise<{ id: string; newly: boolean }[]> {
  checkAgent(agent);
  if (ids.length === 0) throw new MailboxError("a message id is needed");
  const out: { id: string; newly: boolean }[] = [];
  for (const given of ids) {
    const m = resolveMessage(root, given, o);
    if (m.to !== agent)
      throw new MailboxError(`message ${m.id} was not sent to ${agent}`);
    if (m.acked !== undefined) {
      out.push({ id: m.id, newly: false });
      continue;
    }
    await appendEvent(
      root,
      { kind: ACK_KIND, actor: agent, data: { message: m.id, agent } },
      o,
    );
    out.push({ id: m.id, newly: true });
  }
  return out;
}

export interface MailboxRow {
  agent: string;
  total: number;
  unread: number;
}

/** The Fleet Admiral's view: the admiral's own unread mail and every agent's counts. */
export function mailboxView(
  root: string,
  o: MailboxOptions = {},
): { admiral: Message[]; agents: MailboxRow[] } {
  const all = query(root, "", [], o);
  const rows = new Map<string, MailboxRow>();
  for (const m of all) {
    const r = rows.get(m.to) ?? { agent: m.to, total: 0, unread: 0 };
    r.total++;
    if (m.acked === undefined) r.unread++;
    rows.set(m.to, r);
  }
  return {
    admiral: all.filter((m) => m.to === ADMIRAL && m.acked === undefined),
    agents: [...rows.values()].sort((a, b) => a.agent.localeCompare(b.agent)),
  };
}

// ---------------------------------------------------------------------------
// Command line

export const MAILBOX_USAGE = [
  "Usage: fleetctl say <to> <text> [--from <agent>] [--thread <id>] [--task <id>] [--delivered terminal] [--once] [--input <owner input id>] [--root <path>]",
  "       fleetctl thread <id> [--json] [--root <path>]",
  "       fleetctl mailbox inbox <agent> [--unread] [--json] [--root <path>]",
  "       fleetctl mailbox ack <agent> <message-id>... [--root <path>]",
  "       fleetctl mailbox view [--json] [--root <path>]",
  "       fleetctl mailbox marks [--json]",
  "       fleetctl mailbox mark <id>... (--done | --open | --snooze <ISO time> | --unsnooze)",
  "(the sender defaults to the FLEET_AGENT environment variable)",
];

export interface MailboxCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  platform?: Platform;
  env?: Record<string, string | undefined>;
}

const short = (id: string) => id.slice(0, 8);

function line(m: Message): string {
  const state = m.acked === undefined ? "new" : "acknowledged";
  return `${short(m.id)}  ${m.from} -> ${m.to}  [${state}]  ${m.text}`;
}

/** Run `say`, `thread` or `mailbox`; returns the exit code. */
export async function runMailboxCommand(
  cmd: "say" | "thread" | "mailbox",
  args: string[],
  o: MailboxCommandOptions,
): Promise<number> {
  const flags = new Map<string, string>();
  const bools = new Set<string>();
  const pos: string[] = [];
  try {
    for (let i = 0; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--unread" || a === "--json" || a === "--once") bools.add(a);
      else if (
        [
          "--root",
          "--from",
          "--thread",
          "--task",
          "--delivered",
          "--input",
        ].includes(a)
      ) {
        const v = args[++i];
        if (v === undefined || v.startsWith("--"))
          throw new MailboxError(`${a} needs a value`);
        flags.set(a, v);
      } else if (a.startsWith("--"))
        throw new MailboxError(`unknown option ${a}`);
      else pos.push(a);
    }
    const platform = o.platform ?? (process.platform as Platform);
    const opts: MailboxOptions = { platform, home: o.home };
    let repo: string;
    try {
      repo = findSpacedockRoot(flags.get("--root") ?? ".", opts);
    } catch (e) {
      if (e instanceof PlanError) throw new MailboxError(e.message);
      throw e;
    }
    const json = bools.has("--json");
    const dump = (v: unknown) => o.out(JSON.stringify(v, null, 2));
    if (cmd === "say") {
      if (pos.length !== 2) throw new MailboxError(MAILBOX_USAGE[0] as string);
      const env = o.env ?? process.env;
      const given = flags.get("--from") ?? env.FLEET_AGENT;
      if (given === undefined || given === "")
        throw new MailboxError(
          "who is speaking? give --from or set FLEET_AGENT",
        );
      const from = ownerSpeaker(given, repo, env);
      const t = flags.get("--thread");
      if (bools.has("--once")) {
        if (t === undefined) throw new MailboxError("--once needs --thread");
        const had = saidIn(repo, t, from, pos[0] as string, opts);
        if (had.length > 0) {
          o.out(
            `already said ${had.map((m) => short(m.id)).join(",")} in thread ${short(had[0]?.thread ?? t)}`,
          );
          return 0;
        }
      }
      const m = await say(repo, from, pos[0] as string, pos[1] as string, {
        ...opts,
        thread: flags.get("--thread"),
        task: flags.get("--task"),
        delivered: flags.get("--delivered"),
        input: flags.get("--input"),
      });
      o.out(`said ${short(m.id)} in thread ${short(m.thread)}`);
      return 0;
    }
    if (cmd === "thread") {
      if (pos.length !== 1) throw new MailboxError(MAILBOX_USAGE[1] as string);
      const msgs = thread(repo, pos[0] as string, opts);
      if (json) dump(msgs);
      else for (const m of msgs) o.out(line(m));
      return 0;
    }
    const verb = pos[0];
    if (verb === "inbox") {
      if (pos.length !== 2) throw new MailboxError(MAILBOX_USAGE[2] as string);
      const msgs = inbox(repo, pos[1] as string, {
        ...opts,
        unread: bools.has("--unread"),
      });
      if (json) dump(msgs);
      else if (msgs.length === 0) o.out("no messages");
      else for (const m of msgs) o.out(line(m));
      return 0;
    }
    if (verb === "ack") {
      if (pos.length < 3) throw new MailboxError(MAILBOX_USAGE[3] as string);
      for (const r of await acknowledge(
        repo,
        pos[1] as string,
        pos.slice(2),
        opts,
      ))
        o.out(
          `${r.newly ? "acknowledged" : "already acknowledged"} ${short(r.id)}`,
        );
      return 0;
    }
    if (verb === "view" && pos.length === 1) {
      const v = mailboxView(repo, opts);
      if (json) dump(v);
      else {
        if (v.admiral.length === 0)
          o.out("no unread mail for the Fleet Admiral");
        for (const m of v.admiral) o.out(line(m));
        for (const r of v.agents)
          o.out(`${r.agent}: ${r.unread} unread of ${r.total}`);
      }
      return 0;
    }
    for (const l of MAILBOX_USAGE) o.err(l);
    return 1;
  } catch (e) {
    if (e instanceof MailboxError || e instanceof LedgerError) {
      o.err(`fleetctl ${cmd}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
