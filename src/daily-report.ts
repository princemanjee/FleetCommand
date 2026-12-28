// The daily report, `fleetctl report daily` (plan task 70): what happened in one local day,
// as one JSON object: the plan's tasks and their status, the Commanders' reports from the
// ledger, the decisions held or answered, and the day's usage.
import { homedir } from "node:os";
import { waitsForOwner } from "./hold-fields.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { findRepoRoot, readPlan } from "./plan-store.ts";
import { localDay } from "./session-logs.ts";
import { buildUsage, checkRealDate, type UsageReport } from "./usage.ts";

export interface DailyReport {
  date: string;
  spacedock: string | null;
  tasks: {
    total: number;
    byStatus: Record<string, number>;
    /** Tasks that reported something on the day, with their last state and line. */
    reported: { task: string; state: string; line: string; at: string }[];
    /** Tasks whose last report on the day was `done`. */
    done: string[];
  };
  events: { total: number; byKind: Record<string, number> };
  decisions: {
    open: { id: string; prompt: string }[];
    answered: { id: string; option: string; words: string; at: string }[];
  };
  usage: UsageReport;
}

export function todayLocal(): string {
  return localDay(new Date().toISOString()) as string;
}

export function buildDailyReport(o: {
  date?: string;
  repo?: string;
  home?: string;
}): DailyReport {
  const date = checkRealDate(o.date) ?? todayLocal();
  const home = o.home ?? homedir();
  let root: string | null = null;
  try {
    root = findRepoRoot(o.repo ?? ".");
  } catch {
    // Outside a repository the report holds the usage only.
  }
  const byStatus: Record<string, number> = {};
  const decisions: DailyReport["decisions"] = { open: [], answered: [] };
  let total = 0;
  let records: LedgerRecord[] = [];
  if (root !== null) {
    const plan = readPlan(root);
    for (const it of plan?.items ?? []) {
      if (it.level !== "task") continue;
      total++;
      byStatus[it.status] = (byStatus[it.status] ?? 0) + 1;
      if (it.hold?.state === "open" && waitsForOwner(it.hold))
        decisions.open.push({ id: it.id, prompt: it.hold.prompt });
      const a = it.hold?.answer;
      if (a !== undefined && localDay(a.at) === date)
        decisions.answered.push({
          id: it.id,
          option: a.option,
          words: a.words,
          at: a.at,
        });
    }
    records = readLedger(ledgerPath(root)).records.filter(
      (r) => localDay(r.ts) === date,
    );
  }
  const byKind: Record<string, number> = {};
  const last = new Map<string, DailyReport["tasks"]["reported"][number]>();
  for (const r of records) {
    byKind[r.kind] = (byKind[r.kind] ?? 0) + 1;
    if (r.kind === "ship.report" && r.actor !== undefined) {
      const d = r.data ?? {};
      last.set(r.actor, {
        task: r.actor,
        state: String(d.state ?? ""),
        line: String(d.line ?? ""),
        at: r.ts,
      });
    }
  }
  const reported = [...last.values()];
  return {
    date,
    spacedock: root,
    tasks: {
      total,
      byStatus,
      reported,
      done: reported.filter((r) => r.state === "done").map((r) => r.task),
    },
    events: { total: records.length, byKind },
    decisions,
    usage: buildUsage({ home, day: date, repo: root ?? undefined }),
  };
}

export function formatDaily(r: DailyReport): string[] {
  return [
    `Daily report for ${r.date}`,
    `tasks: ${r.tasks.total} in the plan, ${r.tasks.done.length} reported done, ${r.tasks.reported.length} reported on`,
    `events: ${r.events.total}`,
    `decisions: ${r.decisions.open.length} open, ${r.decisions.answered.length} answered`,
    `usage: ${r.usage.total.tokens} tokens, about $${r.usage.total.costUsd.toFixed(2)}`,
  ];
}
