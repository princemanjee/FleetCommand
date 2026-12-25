// `usage.tokens` ledger records (task P20.SS2.SH1.T1, ADR 0009): one per turn with a non-zero
// delta, { task, session, class, model, turn, input, cached, cacheWrite, output, source }.
// The watcher pass (mode "watch") and `fleetctl usage backfill` (mode "backfill") share one
// path. Both replay a session's whole transcript through `nextDelta` and append only the turns
// the ledger does not hold yet, so running either again writes nothing new. Dollars are not
// here: OmniRoute spend and shields stay the source of dollars.
import { statSync } from "node:fs";
import { setImmediate as breathe } from "node:timers/promises";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { SESSION_EVENT } from "./native-session.ts";
import {
  readClaudeLogFile,
  readCodexLogFile,
  type UsageRow,
} from "./session-logs.ts";
import { isZero, NEW_COUNTER, nextDelta, type Tokens } from "./token-count.ts";
import {
  claudeIds,
  countedLines,
  findTranscript,
  readClaude,
  readerFor,
  sourceOfClass,
  type TokenSource,
  type Transcript,
  type TurnReading,
} from "./token-readings.ts";

export const USAGE_TOKENS_KIND = "usage.tokens";
/** A session that started longer ago than this, with no records yet, is left to `usage backfill`. */
export const LIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface SessionRef {
  task: string;
  class: string;
  session: string;
  berth: string;
  ts: string;
  /** An earlier session of the same Task exists: this one was resumed, teleported or forked from it. */
  restored: boolean;
  /** Earlier sessions of the same Task, for the reply ids a Claude resume copies in. */
  earlier: string[];
}

/** Each distinct session of the ledger's `ship.session` records, oldest first. */
export function sessionsOf(records: readonly LedgerRecord[]): SessionRef[] {
  const out: SessionRef[] = [];
  const byTask = new Map<string, string[]>();
  for (const r of records) {
    if (r.kind !== SESSION_EVENT) continue;
    const d = r.data ?? {};
    if (
      typeof d.task !== "string" ||
      typeof d.class !== "string" ||
      typeof d.session !== "string"
    )
      continue;
    const seen = byTask.get(d.task) ?? [];
    if (seen.includes(d.session)) continue;
    // A fork (task P21.SS3.SH1.T1) is a new Task whose first session carries another Task's
    // conversation: `forkOf` names that session, so it counts as restored from it.
    const forkOf =
      typeof d.forkOf === "string" && d.forkOf !== "" ? [d.forkOf] : [];
    out.push({
      task: d.task,
      class: d.class,
      session: d.session,
      berth: typeof d.berth === "string" ? d.berth : "",
      ts: r.ts,
      restored: seen.length > 0 || forkOf.length > 0,
      earlier: [...forkOf, ...seen],
    });
    seen.push(d.session);
    byTask.set(d.task, seen);
  }
  return out;
}

/** The highest turn already recorded, per session. */
export function recordedTurns(
  records: readonly LedgerRecord[],
): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of records) {
    if (r.kind !== USAGE_TOKENS_KIND) continue;
    const d = r.data ?? {};
    if (typeof d.session !== "string") continue;
    const t = typeof d.turn === "number" ? d.turn : 0;
    m.set(d.session, Math.max(m.get(d.session) ?? 0, t));
  }
  return m;
}

export interface Turn {
  readonly reading: TurnReading;
  readonly delta: Tokens;
}

/** Every turn of a session with its delta (zero ones too). */
export function turnsOf(
  ref: Pick<SessionRef, "restored">,
  source: TokenSource,
  text: Transcript,
  skipIds: ReadonlySet<string> = new Set(),
): Turn[] {
  const readings =
    source === "claude-code"
      ? readClaude(text, skipIds)
      : readerFor(source)(text);
  // A Claude resume copies earlier replies in; they are skipped by id, so what is left is new.
  // Other programs keep a running total that carries the copied history: the first reading sets the base.
  const restored = ref.restored && source !== "claude-code";
  const out: Turn[] = [];
  let st = NEW_COUNTER;
  for (const reading of readings) {
    const n = nextDelta(
      st,
      reading.total,
      st.last === null ? { restored } : {},
    );
    st = n.state;
    out.push({ reading, delta: n.delta });
  }
  return out;
}

export interface TokenPassOptions {
  home: string;
  ledger?: LedgerOptions;
  mode: "watch" | "backfill";
  now?: number;
}

export interface TaskComparison {
  task: string;
  /** What the transcript reader (session-logs.ts, the source plan detail reads) totals. */
  before: number | null;
  /** What the new count totals for the Task. */
  after: number;
  /** after - before; null when no reader to compare with. */
  difference: number | null;
}

export interface TokenPassResult {
  sessions: number;
  /** Sessions skipped: already have records (backfill) or too old for the live pass (watch). */
  skipped: number;
  /** Sessions whose transcript is not on this machine. */
  missing: number;
  written: number;
  comparisons: TaskComparison[];
}

const total = (t: Tokens): number =>
  t.input + t.cached + t.cacheWrite + t.output;

function readerTotal(source: TokenSource, file: string): number | null {
  let rows: UsageRow[];
  if (source === "claude-code") rows = readClaudeLogFile(file);
  else if (source === "codex") rows = readCodexLogFile(file);
  else return null;
  return rows.reduce(
    (a, r) => a + r.input + r.output + r.cacheRead + r.cacheWrite,
    0,
  );
}

/**
 * What the watcher last read of a session: the transcript, its size and time before that read, and the last turn the
 * ledger held after it. While all of it stands there is nothing new to count (task P30.SS1.SH1.T44).
 */
interface Mark {
  file: string;
  size: number;
  mtimeMs: number;
  turn: number;
}
const marks = new Map<string, Mark>();

function fileMark(file: string): Omit<Mark, "turn"> | undefined {
  try {
    const { size, mtimeMs } = statSync(file);
    return { file, size, mtimeMs };
  } catch {
    return undefined;
  }
}

/** Write the `usage.tokens` records one spacedock's ledger is missing. */
export async function writeTokenRecords(
  root: string,
  o: TokenPassOptions,
): Promise<TokenPassResult> {
  const result: TokenPassResult = {
    sessions: 0,
    skipped: 0,
    missing: 0,
    written: 0,
    comparisons: [],
  };
  const records = readLedger(ledgerPath(root, o.ledger)).records;
  const refs = sessionsOf(records);
  const have = recordedTurns(records);
  const now = o.now ?? Date.now();
  const taskNew = new Map<string, number>();
  const taskBefore = new Map<string, number | null>();
  for (const ref of refs) {
    const source = sourceOfClass(ref.class);
    if (source === undefined) continue;
    result.sessions++;
    const done = have.get(ref.session) ?? 0;
    if (o.mode === "backfill" && have.has(ref.session)) {
      result.skipped++;
      continue;
    }
    if (
      o.mode === "watch" &&
      !have.has(ref.session) &&
      now - Date.parse(ref.ts) > LIVE_WINDOW_MS
    ) {
      result.skipped++;
      continue;
    }
    const key = JSON.stringify([root, o.home, ref.task, ref.session]);
    const had = o.mode === "watch" ? marks.get(key) : undefined;
    if (had !== undefined && done >= had.turn) {
      const is = fileMark(had.file);
      if (is?.size === had.size && is.mtimeMs === had.mtimeMs) {
        result.skipped++;
        continue;
      }
    }
    marks.delete(key);
    const file = findTranscript(source, ref.session, {
      home: o.home,
      berth: ref.berth,
    });
    const mark = file === undefined ? undefined : fileMark(file);
    if (file === undefined || mark === undefined) {
      result.missing++;
      continue;
    }
    // A transcript can be 100 MB: the caller's timers run between two of them.
    await breathe();
    const skip = new Set<string>();
    if (source === "claude-code" && ref.restored)
      for (const e of ref.earlier) {
        const f = findTranscript(source, e, { home: o.home });
        if (f === undefined) continue;
        try {
          for (const id of claudeIds(countedLines(source, f))) skip.add(id);
        } catch {
          // gone since it was found
        }
      }
    let turns: Turn[];
    try {
      turns = turnsOf(ref, source, countedLines(source, file), skip);
    } catch {
      result.missing++;
      continue;
    }
    let last = done;
    for (const { reading, delta } of turns) {
      taskNew.set(ref.task, (taskNew.get(ref.task) ?? 0) + total(delta));
      if (reading.turn <= done || isZero(delta)) continue;
      await appendEvent(
        root,
        {
          kind: USAGE_TOKENS_KIND,
          data: {
            task: ref.task,
            session: ref.session,
            class: ref.class,
            model: reading.model,
            turn: reading.turn,
            input: delta.input,
            cached: delta.cached,
            cacheWrite: delta.cacheWrite,
            output: delta.output,
            source: o.mode === "backfill" ? "backfill" : source,
          },
        },
        o.ledger,
      );
      result.written++;
      last = reading.turn;
    }
    if (o.mode === "watch") marks.set(key, { ...mark, turn: last });
    if (o.mode === "backfill") {
      const b = readerTotal(source, file);
      const prev = taskBefore.get(ref.task);
      taskBefore.set(
        ref.task,
        b === null || prev === null ? null : (prev ?? 0) + b,
      );
    }
  }
  if (o.mode === "backfill")
    for (const [task, after] of taskNew) {
      const before = taskBefore.get(task) ?? null;
      result.comparisons.push({
        task,
        before,
        after,
        difference: before === null ? null : after - before,
      });
    }
  return result;
}
