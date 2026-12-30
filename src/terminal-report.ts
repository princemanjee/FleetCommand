// What each Commander last said with `fleetctl report`, on its terminal row (task P30.SS1.SH1.T70). `agent ls`
// shows the same newest `ship.report` in its REPORT column; FleetView reads it through the terminal list it
// already asks for, so its pages read no ledger of their own. Only this machine's ledgers can be read here: a
// row of another machine, one with no Task, and one whose ledger cannot be read stay as they are.
import { existsSync } from "node:fs";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import type { AgentTerminal, SpacedockPlace } from "./screen-terminals.ts";
import { taskOfActor } from "./status.ts";

export interface TerminalReport {
  state: string;
  line: string;
  at: string;
  /** A needs-decision report with options: the Decisions page holds it. */
  held?: true;
}

function newestReport(
  records: readonly LedgerRecord[],
  task: string,
): TerminalReport | undefined {
  let r: LedgerRecord | undefined;
  for (let i = records.length - 1; i >= 0 && r === undefined; i--) {
    const x = records[i] as LedgerRecord;
    if (x.kind === "ship.report" && taskOfActor(x.actor, [task]) !== undefined)
      r = x;
  }
  if (r === undefined) return undefined;
  const d = r.data ?? {};
  // `unknown` is recorded as needs-decision and marked (report.ts shownState).
  const state = d.unknown === true ? "unknown" : d.state;
  if (typeof state !== "string" || state === "") return undefined;
  return {
    state,
    line: typeof d.line === "string" ? d.line : "",
    at: r.ts,
    ...(Array.isArray(d.options) && d.options.length > 0 ? { held: true } : {}),
  };
}

/** The terminals, each with its Task's newest report when its spacedock's ledger holds one. */
export function withReports(
  terminals: AgentTerminal[],
  places: SpacedockPlace[],
): (AgentTerminal & { report?: TerminalReport })[] {
  const ledgers = new Map<string, readonly LedgerRecord[]>();
  return terminals.map((t) => {
    if (!t.task || t.fleet !== "local") return t;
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
      const report = newestReport(records, t.task);
      return report === undefined ? t : { ...t, report };
    } catch {
      return t;
    }
  });
}
