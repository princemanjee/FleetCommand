// Codex at its usage limit (task P10.SS1.SH1.T147). When the account behind Codex 0.172 is out
// of quota, a turn's model request fails with `rate_limit_exceeded` and Codex schedules its retry
// for when the limit resets, often hours or days away. Meanwhile it keeps reporting `working` to
// herdr-core and its screen shows only the last output and the composer, so a watcher waiting for
// idle would wait until then. The one sign is a row in Codex's own log database,
// `<CODEX_HOME>/logs_2.sqlite`, table `logs`, for the session's thread:
//
//   ... retrying response stream turn_id=<turn> request=Sampling retries=1 max_retries=5
//   delay=222756.999737916s error_kind="rate_limit_exceeded"
//
// (seen on the Mac, 18 Dec 2026, in every stalled run of the resume proof P16.SS1.SH1.T4). The
// thread id is the Commander's native session id, as dispatch records it in `ship.session`.
// The database is opened read-only and never changed.
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** Codex's log database inside its home folder. */
export const CODEX_LOG_FILE = "logs_2.sqlite";

/** Error kinds that mean the account is out of quota (not a passing network fault). */
const LIMIT_KINDS = new Set(["rate_limit_exceeded", "usage_limit_exceeded"]);

/** A retry shorter than this is an ordinary backoff, not a usage-limit wait. */
export const MIN_LIMIT_DELAY_S = 5 * 60;

export interface CodexRetry {
  turn: string;
  delaySeconds: number;
  kind: string;
}

/** The turn, delay and error kind of Codex's "retrying response stream" log line; null for any other line. */
export function parseCodexRetry(body: string): CodexRetry | null {
  const m =
    /retrying response stream turn_id=(\S+)[^\n]*?\bdelay=([0-9.]+)s\b[^\n]*?\berror_kind="?([A-Za-z_]+)"?/.exec(
      body,
    );
  if (m === null) return null;
  const delaySeconds = Number(m[2]);
  if (!Number.isFinite(delaySeconds)) return null;
  return { turn: m[1] as string, delaySeconds, kind: m[3] as string };
}

/** The Codex home a Commander uses: `CODEX_HOME`, else `~/.codex`. */
export function defaultCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.CODEX_HOME !== undefined && env.CODEX_HOME !== ""
    ? env.CODEX_HOME
    : join(homedir(), ".codex");
}

export interface CodexLimitHit {
  /** Plain words for the hold record. */
  line: string;
  /** UTC ISO 8601 time Codex will retry, the limit's reset. */
  resets_at: string;
}

/**
 * Whether the Codex session `thread` is waiting out a usage limit now: its newest retry line is a
 * limit kind with a long delay, its retry time is still ahead, and no later turn has started on
 * the thread. Null when not, or when there is no log to read.
 */
export function codexUsageLimit(o: {
  thread: string;
  codexHome?: string;
  now?: Date;
}): CodexLimitHit | null {
  const file = join(o.codexHome ?? defaultCodexHome(), CODEX_LOG_FILE);
  if (!existsSync(file)) return null;
  const now = (o.now ?? new Date()).getTime();
  let db: Database | undefined;
  try {
    db = new Database(file, { readonly: true });
    const retry = db
      .query(
        "SELECT id, ts, ts_nanos, feedback_log_body AS body FROM logs WHERE thread_id = ? AND feedback_log_body LIKE '%retrying response stream%' ORDER BY ts DESC, ts_nanos DESC, id DESC LIMIT 1",
      )
      .get(o.thread) as {
      id: number;
      ts: number;
      ts_nanos: number;
      body: string;
    } | null;
    if (retry === null) return null;
    const r = parseCodexRetry(retry.body);
    if (r === null || !LIMIT_KINDS.has(r.kind)) return null;
    if (r.delaySeconds < MIN_LIMIT_DELAY_S) return null;
    const at = (retry.ts + retry.ts_nanos / 1e9 + r.delaySeconds) * 1000;
    if (at <= now) return null;
    // A turn started after the retry line means this one ended (stopped by hand, or replaced).
    const later = db
      .query(
        "SELECT feedback_log_body AS body FROM logs WHERE thread_id = ? AND (ts > ? OR (ts = ? AND id > ?)) AND feedback_log_body LIKE '%turn%id=%'",
      )
      .all(o.thread, retry.ts, retry.ts, retry.id) as { body: string }[];
    for (const row of later) {
      for (const m of row.body.matchAll(/turn[._]id="?([0-9a-f-]{36})"?/g))
        if (m[1] !== r.turn) return null;
    }
    const resets = new Date(at).toISOString();
    return {
      line: `Codex is out of quota (${r.kind}); its turn waits for a retry at ${resets}`,
      resets_at: resets,
    };
  } catch {
    return null; // a locked or unfamiliar database: no claim either way
  } finally {
    db?.close();
  }
}
