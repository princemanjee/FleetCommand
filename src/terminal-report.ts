// The reported state of each Commander terminal, for FleetView (task P20.SS3.SH1.T2).
// `fleetctl report` writes a `ship.report` to the spacedock's ledger; `agent ls` shows the newest one
// in its REPORT column. FleetView reads the same thing through the terminal list it already polls, so a
// Commander that reported blocked shows its state and line on the agents view and the dashboard within
// one refresh. A terminal with no Task, or whose ledger cannot be read, keeps its row as it is.
import { existsSync } from "node:fs";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import type { AgentTerminal, SpacedockPlace } from "./screen-terminals.ts";
import { ago, taskOfActor } from "./status.ts";

export interface TerminalReport {
  state: string;
  line: string;
  at: string;
  age: string;
}

/** The Task's newest `ship.report` (from a berth named `cmd-<task>`), as state, line and age. */
export function latestTaskReport(
  records: readonly LedgerRecord[],
  task: string,
  now: Date = new Date(),
): TerminalReport | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (r.kind !== "ship.report") continue;
    if (taskOfActor(r.actor, [task]) === undefined) continue;
    return {
      state: typeof r.data?.state === "string" ? r.data.state : "",
      line: typeof r.data?.line === "string" ? r.data.line : "",
      at: r.ts,
      age: ago(r.ts, now),
    };
  }
  return undefined;
}

/** The terminals, each with its Task's newest report when its spacedock's ledger holds one. */
export function withReports(
  terminals: AgentTerminal[],
  places: SpacedockPlace[],
  now: Date = new Date(),
): AgentTerminal[] {
  const ledgers = new Map<string, readonly LedgerRecord[]>();
  return terminals.map((t) => {
    if (!t.task || !t.spacedock || !t.fleet) return t;
    const root = places
      .find((p) => p.fleet === t.fleet)
      ?.spacedocks.find((s) => s.name === t.spacedock)?.path;
    if (!root) return t;
    try {
      let records = ledgers.get(root);
      if (records === undefined) {
        const file = ledgerPath(root);
        records = existsSync(file) ? readLedger(file).records : [];
        ledgers.set(root, records);
      }
      const report = latestTaskReport(records, t.task, now);
      return report === undefined ? t : { ...t, report };
    } catch {
      return t;
    }
  });
}
