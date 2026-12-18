// `fleetctl ship report <state> <line>` (plan task 112): the commanding officer of a Ship (its
// Captain, or for a small Ship the Commander named in the bridge log) reports the status of the
// Ship as a whole. It is one `ship.status` record in the spacedock's ledger, kept apart from a
// Commander's own `ship.report` so the two never read as each other. The watcher classifies it
// with the same wake rules (src/wake.ts); the Vice Admiral monitors read the same records with
// {@link shipStatusRecords}. Standard library only.
import { listLoggedShips, readBridgeLog } from "./bridge-log.ts";
import {
  appendEvent,
  type AppendResult,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import {
  KEYED_OPEN,
  RESOLVED,
  resolveSpacedock,
  validateReport,
} from "./report.ts";

export const SHIP_STATUS_KIND = "ship.status";

export class ShipReportError extends Error {}

export interface ShipReportInput {
  state: string;
  line: string;
  key?: string;
  /** The Ship's id; when left out, the Ship the berth in `cwd` commands. */
  ship?: string;
}

export interface ShipReportOptions extends LedgerOptions {
  /** Folder to resolve the spacedock from. Default: the current folder. */
  cwd?: string;
}

export interface ShipReportResult extends AppendResult {
  root: string;
  ship: string;
  officer: "captain" | "commander";
}

const taskOfBerth = (berth: string): string =>
  berth.startsWith("cmd-") ? berth.slice(4) : berth;

/** Check the report, find the Ship and its commanding officer, and append one record. */
export async function shipReport(
  input: ShipReportInput,
  o: ShipReportOptions = {},
): Promise<ShipReportResult> {
  validateReport(input);
  const { root, berth } = resolveSpacedock(o.cwd ?? ".", o.platform, o.home);
  const popts = { platform: o.platform, home: o.home };
  const task = berth === undefined ? undefined : taskOfBerth(berth);
  let ship = input.ship;
  if (ship === undefined) {
    if (task === undefined)
      throw new ShipReportError(
        "name the Ship with --ship <sprint-id> (this folder is not a Commander's berth)",
      );
    const mine = listLoggedShips(root, popts).filter(
      (id) => readBridgeLog(root, id, popts)?.commanding_officer.task === task,
    );
    if (mine.length !== 1)
      throw new ShipReportError(
        mine.length === 0
          ? `Task ${task} commands no Ship; name the Ship with --ship`
          : `Task ${task} commands several Ships (${mine.join(", ")}); name one with --ship`,
      );
    ship = mine[0] as string;
  }
  const log = readBridgeLog(root, ship, popts);
  if (log === undefined)
    throw new ShipReportError(`Ship ${ship} is not launched`);
  const co = log.commanding_officer;
  if (co.rank === "commander" && (task === undefined || co.task !== task))
    throw new ShipReportError(
      `Ship ${ship} is commanded by the Commander of ${co.task ?? "no Task yet"}; only it reports the Ship's status (run this in its berth)`,
    );
  if (co.rank === "captain" && task !== undefined)
    throw new ShipReportError(
      `Ship ${ship} is commanded by its Captain; a Commander's berth cannot report for it`,
    );
  const data: Record<string, unknown> = {
    ship,
    officer: co.rank,
    state: input.state,
    line: input.line,
  };
  if (input.key !== undefined) data.key = input.key;
  if (input.state === RESOLVED) data.status = "resolved";
  else if (input.key !== undefined && KEYED_OPEN.includes(input.state))
    data.status = "open";
  const res = await appendEvent(
    root,
    { kind: SHIP_STATUS_KIND, actor: berth ?? `captain-${ship}`, data },
    o,
  );
  return { ...res, root, ship, officer: co.rank };
}

/** The Ship status records of a ledger, oldest first; `ship` narrows them to one Ship. */
export function shipStatusRecords(
  root: string,
  ship?: string,
  o: LedgerOptions = {},
): LedgerRecord[] {
  return readLedger(ledgerPath(root, o)).records.filter(
    (r) =>
      r.kind === SHIP_STATUS_KIND &&
      (ship === undefined || r.data?.ship === ship),
  );
}
