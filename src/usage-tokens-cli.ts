// `fleetctl usage --task <id>` and the per-day totals in `fleetctl usage --json` (task P20.SS2.SH1.T2):
// both read the `usage.tokens` records (ADR 0009), not the transcripts.
import { listSpacedocks } from "./fleet-home.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { findRepoRoot } from "./plan-store.ts";
import {
  TOKENS_SOURCE,
  taskTokens,
  tokensPerDay,
  USAGE_TOKENS_RECORD,
} from "./token-views.ts";

interface Io {
  out: (line: string) => void;
  home: string;
}

const localDay = (ts: string): string => {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** The `usage.tokens` records of one repository, or of this machine's registered spacedocks. */
export function tokenRecordsOf(
  home: string,
  repo?: string,
  cwd?: string,
): LedgerRecord[] {
  return recordsOfKinds(home, [USAGE_TOKENS_RECORD], repo, cwd);
}

/** The records of the given kinds of one repository, or of this machine's registered spacedocks. */
export function recordsOfKinds(
  home: string,
  kinds: readonly string[],
  repo?: string,
  cwd?: string,
): LedgerRecord[] {
  const roots = new Set<string>();
  if (repo !== undefined) roots.add(findRepoRoot(repo, { home }));
  else {
    if (cwd !== undefined)
      try {
        roots.add(findRepoRoot(cwd, { home }));
      } catch {
        // not inside a repository: the registered spacedocks follow
      }
    for (const s of listSpacedocks({ home })) if (s.exists) roots.add(s.path);
  }
  const out: LedgerRecord[] = [];
  for (const root of roots)
    try {
      for (const r of readLedger(ledgerPath(root, { home })).records)
        if (kinds.includes(r.kind)) out.push(r);
    } catch {
      // a spacedock with no ledger yet has no records
    }
  return out;
}

/** Tokens per day and ship class from the records, for the Dashboard's tokens panel. */
export const tokenDays = (
  records: readonly LedgerRecord[],
): Record<string, Record<string, number>> => tokensPerDay(records, localDay);

/** `fleetctl usage --task <id> [--repo <path>] [--json]`. Exit code 1 when the Task has no records. */
export function runUsageTask(
  task: string,
  o: { repo?: string; json: boolean; cwd?: string },
  io: Io,
): number {
  const records = tokenRecordsOf(io.home, o.repo, o.cwd);
  const t = taskTokens(records, task);
  if (o.json) {
    io.out(
      JSON.stringify(
        t === undefined
          ? { task, source: TOKENS_SOURCE, records: 0, tokens: 0 }
          : {
              task,
              source: TOKENS_SOURCE,
              records: t.turns,
              sessions: t.sessions,
              classes: t.classes,
              byClass: t.byClass,
              input: t.input,
              cached: t.cached,
              cacheWrite: t.cacheWrite,
              output: t.output,
              tokens: t.total,
            },
        null,
        2,
      ),
    );
    return t === undefined ? 1 : 0;
  }
  if (t === undefined) {
    io.out(`${task}: no usage.tokens records`);
    return 1;
  }
  io.out(
    `${task}  ${t.total} tokens (input ${t.input}, output ${t.output}, cache read ${t.cached}, cache write ${t.cacheWrite}) in ${t.turns} turn(s), ${t.sessions} session(s); ${t.classes.join(", ")}; source ${TOKENS_SOURCE}`,
  );
  return 0;
}
