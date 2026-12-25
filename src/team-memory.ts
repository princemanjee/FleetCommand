// `fleetctl decide|remember|recall|search` (plan task 69): the team's memory. The commands
// talk to a `MemoryBackend`, so Memory Alpha can replace the first backend later. The first
// backend keeps entries as ledger records (`memory.remember`, `memory.decide`), so the ledger
// stays the one source of truth, and serves reads from a SQLite index at
// `.fleet/ledger/memory.sqlite` that is rebuilt from the ledger whenever it is missing (or of
// another schema version). The index is `bun:sqlite`, bundled with the runtime on both systems.

import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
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
import { findRepoRoot, PlanError } from "./plan-store.ts";
import { MAX_LINE } from "./report.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const REMEMBER_KIND = "memory.remember";
export const DECIDE_KIND = "memory.decide";
export const INDEX_FILE = "memory.sqlite";
/** Bump when the index layout changes; an index of another version is rebuilt. */
export const INDEX_VERSION = 1;

export class TeamMemoryError extends Error {}

export type EntryKind = "note" | "decision";

export interface MemoryEntry {
  id: string;
  ts: string;
  kind: EntryKind;
  actor?: string;
  /** The remembered line, or the decision taken. */
  text: string;
  /** Decisions only: why it was taken. */
  why?: string;
  tags: string[];
}

export interface NewEntry {
  kind: EntryKind;
  text: string;
  why?: string;
  tags?: string[];
  actor?: string;
}

/**
 * What the team memory offers. The ledger-index backend below is the first; Memory Alpha can
 * implement the same three calls later and replace it.
 */
export interface MemoryBackend {
  /** Keep an entry and return it as stored. */
  store(entry: NewEntry): Promise<MemoryEntry>;
  /** Entries holding every word of `words` (a word is matched whole, case-insensitively). */
  recall(words: string): Promise<MemoryEntry[]>;
  /** Entries matching any term of `phrase` (a term matches the start of a word), best first. */
  search(phrase: string, limit?: number): Promise<MemoryEntry[]>;
}

/** The words of a text: lower-cased runs of letters and digits. */
export function tokenize(text: string): string[] {
  return [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])];
}

function checkLine(what: string, v: string): void {
  if (v.trim() === "") throw new TeamMemoryError(`${what} is empty`);
  if (/[\r\n]/.test(v))
    throw new TeamMemoryError(`${what} must be a single line`);
  if (v.length > MAX_LINE)
    throw new TeamMemoryError(`${what} is longer than ${MAX_LINE} characters`);
}

export interface TeamMemoryOptions extends LedgerOptions {
  platform?: Platform;
  home?: string;
}

function plat(o: TeamMemoryOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

export function indexPath(root: string, o: TeamMemoryOptions = {}): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(p, normalizePath(root, p), SILO_DIR, "ledger", INDEX_FILE);
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS entries (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE, ts TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT,
  text TEXT NOT NULL, why TEXT, tags TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS words (
  entry_id TEXT NOT NULL, word TEXT NOT NULL, PRIMARY KEY (entry_id, word));
CREATE INDEX IF NOT EXISTS words_word ON words (word);
`;

type Stmt = ReturnType<Database["prepare"]>;

/** Finalize each statement: Windows refuses to delete a database file a statement holds open. */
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
  if (r.kind !== REMEMBER_KIND && r.kind !== DECIDE_KIND) return;
  const d = r.data ?? {};
  const text = str(d.text);
  if (text === undefined) return;
  const why = str(d.why);
  const tags = Array.isArray(d.tags)
    ? d.tags.filter((t): t is string => typeof t === "string")
    : [];
  withStmt(
    db,
    "INSERT OR IGNORE INTO entries (id, ts, kind, actor, text, why, tags) VALUES (?,?,?,?,?,?,?)",
    (st) =>
      st.run(
        r.id,
        r.ts,
        r.kind === DECIDE_KIND ? "decision" : "note",
        r.actor ?? null,
        text,
        why ?? null,
        JSON.stringify(tags),
      ),
  );
  withStmt(
    db,
    "INSERT OR IGNORE INTO words (entry_id, word) VALUES (?, ?)",
    (st) => {
      for (const w of tokenize([text, why ?? "", ...tags].join(" ")))
        st.run(r.id, w);
    },
  );
}

/**
 * Open the index and bring it up to date with the ledger. A missing file is created and
 * filled; an index of another version, or one that has seen more records than the ledger now
 * holds, is emptied and refilled. Records are applied with insert-or-ignore, so two processes
 * catching up at once cannot double an entry.
 */
export function openIndex(root: string, o: TeamMemoryOptions = {}): Database {
  requireCommissioned(root, o);
  const file = indexPath(root, o);
  refuseRealWrite(file, "a real project's team memory index");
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
        db.exec("DELETE FROM entries; DELETE FROM words; DELETE FROM meta");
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
  kind: EntryKind;
  actor: string | null;
  text: string;
  why: string | null;
  tags: string;
}

function toEntry(r: Row): MemoryEntry {
  const e: MemoryEntry = {
    id: r.id,
    ts: r.ts,
    kind: r.kind,
    text: r.text,
    tags: JSON.parse(r.tags) as string[],
  };
  if (r.actor !== null) e.actor = r.actor;
  if (r.why !== null) e.why = r.why;
  return e;
}

const COLUMNS = "e.id, e.ts, e.kind, e.actor, e.text, e.why, e.tags";

/** The first backend: ledger records, read through the SQLite index. */
export class LedgerMemory implements MemoryBackend {
  constructor(
    private readonly root: string,
    private readonly o: TeamMemoryOptions = {},
  ) {}

  async store(entry: NewEntry): Promise<MemoryEntry> {
    checkLine(
      entry.kind === "decision" ? "the decision" : "the entry",
      entry.text,
    );
    if (entry.why !== undefined) checkLine("the reason", entry.why);
    const tags = (entry.tags ?? [])
      .map((t) => t.trim())
      .filter((t) => t !== "");
    for (const t of tags) checkLine("a tag", t);
    const data: Record<string, unknown> = { text: entry.text, tags };
    if (entry.why !== undefined) data.why = entry.why;
    const input: {
      kind: string;
      actor?: string;
      data: Record<string, unknown>;
    } = {
      kind: entry.kind === "decision" ? DECIDE_KIND : REMEMBER_KIND,
      data,
    };
    if (entry.actor !== undefined) input.actor = entry.actor;
    const { record } = await appendEvent(this.root, input, this.o);
    const e: MemoryEntry = {
      id: record.id,
      ts: record.ts,
      kind: entry.kind,
      text: entry.text,
      tags,
    };
    if (entry.actor !== undefined) e.actor = entry.actor;
    if (entry.why !== undefined) e.why = entry.why;
    return e;
  }

  async recall(words: string): Promise<MemoryEntry[]> {
    const ws = tokenize(words);
    if (ws.length === 0)
      throw new TeamMemoryError("a word to recall is needed");
    const db = openIndex(this.root, this.o);
    try {
      const sql = `SELECT ${COLUMNS} FROM entries e WHERE ${ws
        .map(
          () =>
            "EXISTS (SELECT 1 FROM words w WHERE w.entry_id = e.id AND w.word = ?)",
        )
        .join(" AND ")} ORDER BY e.seq DESC`;
      return (withStmt(db, sql, (st) => st.all(...ws)) as unknown as Row[]).map(
        toEntry,
      );
    } finally {
      db.close();
    }
  }

  async search(phrase: string, limit = 20): Promise<MemoryEntry[]> {
    const ts = tokenize(phrase);
    if (ts.length === 0)
      throw new TeamMemoryError("a phrase to search for is needed");
    const db = openIndex(this.root, this.o);
    try {
      // A term matches a word that starts with it; an entry scores one per term matched.
      const score = ts
        .map(
          () =>
            "(EXISTS (SELECT 1 FROM words w WHERE w.entry_id = e.id AND substr(w.word, 1, ?) = ?))",
        )
        .join(" + ");
      const args = ts.flatMap((t) => [[...t].length, t]);
      const sql = `SELECT ${COLUMNS}, (${score}) AS score FROM entries e WHERE score > 0 ORDER BY score DESC, e.seq DESC LIMIT ?`;
      return (
        withStmt(db, sql, (st) => st.all(...args, limit)) as unknown as Row[]
      ).map(toEntry);
    } finally {
      db.close();
    }
  }
}

// ---------------------------------------------------------------------------
// Command line

export const MEMORY_COMMANDS = [
  "decide",
  "remember",
  "recall",
  "search",
] as const;
export type MemoryCommand = (typeof MEMORY_COMMANDS)[number];

export const TEAM_MEMORY_USAGE = [
  "Usage: fleetctl decide <decision> [--why <reason>] [--tag <tag>]... [--from <agent>] [--root <path>]",
  "       fleetctl remember <text> [--tag <tag>]... [--from <agent>] [--root <path>]",
  "       fleetctl recall <word>... [--json] [--root <path>]",
  "       fleetctl search <phrase> [--limit N] [--json] [--root <path>]",
  "(the author defaults to the FLEET_AGENT environment variable, when set)",
];

export interface TeamMemoryCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  platform?: Platform;
  env?: Record<string, string | undefined>;
  /** Tests and Memory Alpha pass another backend. */
  backend?: MemoryBackend;
}

const short = (id: string) => id.slice(0, 8);

function render(e: MemoryEntry): string {
  const tags = e.tags.length > 0 ? `  [${e.tags.join(", ")}]` : "";
  const why = e.why !== undefined ? `  (why: ${e.why})` : "";
  return `${short(e.id)}  ${e.ts.slice(0, 10)}  ${e.kind}${e.actor ? ` by ${e.actor}` : ""}: ${e.text}${why}${tags}`;
}

/** Run `decide`, `remember`, `recall` or `search`; returns the exit code. */
export async function runTeamMemoryCommand(
  cmd: MemoryCommand,
  args: string[],
  o: TeamMemoryCommandOptions,
): Promise<number> {
  const flags = new Map<string, string>();
  const tags: string[] = [];
  let json = false;
  const pos: string[] = [];
  try {
    for (let i = 0; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--json") json = true;
      else if (["--root", "--from", "--why", "--tag", "--limit"].includes(a)) {
        const v = args[++i];
        if (v === undefined || v.startsWith("--"))
          throw new TeamMemoryError(`${a} needs a value`);
        if (a === "--tag") tags.push(v);
        else flags.set(a, v);
      } else if (a.startsWith("--"))
        throw new TeamMemoryError(`unknown option ${a}`);
      else pos.push(a);
    }
    const platform = o.platform ?? (process.platform as Platform);
    const opts: TeamMemoryOptions = { platform, home: o.home };
    let backend = o.backend;
    if (backend === undefined) {
      let repo: string;
      try {
        repo = findRepoRoot(flags.get("--root") ?? ".", opts);
      } catch (e) {
        if (e instanceof PlanError) throw new TeamMemoryError(e.message);
        throw e;
      }
      backend = new LedgerMemory(repo, opts);
    }
    const show = (list: MemoryEntry[]) => {
      if (json) o.out(JSON.stringify(list, null, 2));
      else if (list.length === 0) o.out("nothing found");
      else for (const e of list) o.out(render(e));
    };
    const author = flags.get("--from") ?? (o.env ?? process.env).FLEET_AGENT;
    const actor = author === undefined || author === "" ? undefined : author;
    if (cmd === "decide" || cmd === "remember") {
      if (pos.length !== 1 || (cmd === "remember" && flags.has("--why")))
        throw new TeamMemoryError(
          TEAM_MEMORY_USAGE[cmd === "decide" ? 0 : 1] as string,
        );
      const entry: NewEntry = {
        kind: cmd === "decide" ? "decision" : "note",
        text: pos[0] as string,
        tags,
      };
      const why = flags.get("--why");
      if (why !== undefined) entry.why = why;
      if (actor !== undefined) entry.actor = actor;
      const e = await backend.store(entry);
      o.out(`${cmd === "decide" ? "decided" : "remembered"} ${short(e.id)}`);
      return 0;
    }
    if (cmd === "recall") {
      if (pos.length < 1)
        throw new TeamMemoryError(TEAM_MEMORY_USAGE[2] as string);
      show(await backend.recall(pos.join(" ")));
      return 0;
    }
    if (pos.length < 1)
      throw new TeamMemoryError(TEAM_MEMORY_USAGE[3] as string);
    const limit = flags.has("--limit")
      ? Number(flags.get("--limit"))
      : undefined;
    if (limit !== undefined && !(Number.isInteger(limit) && limit > 0))
      throw new TeamMemoryError("--limit needs a positive whole number");
    show(await backend.search(pos.join(" "), limit));
    return 0;
  } catch (e) {
    if (e instanceof TeamMemoryError || e instanceof LedgerError) {
      o.err(`fleetctl ${cmd}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
