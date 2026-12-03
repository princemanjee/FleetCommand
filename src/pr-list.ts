// `fleetctl pr list`: the open pull requests of one spacedock with each one's verification
// result, Fleet Admiral approval, Ship commanding officer sign-off and merge state from the
// ledger (plan tasks 97 and 98). Nothing is read from GitHub: a pull request is a task or Ship
// with a stored `pr`, and its verification is the latest `pr.verify` record for each machine at
// the head commit. The FleetView pull request screens read `--json`.
// Standard library only; every path goes through ./paths.ts.

import { existsSync } from "node:fs";
import {
  type BridgeLog,
  type OfficerRank,
  readBridgeLog,
} from "./bridge-log.ts";
import { CharterError } from "./charter.ts";
import { shipOf } from "./dispatch.ts";
import { ledgerPath } from "./ledger.ts";
import {
  findRepoRoot,
  type Plan,
  PlanError,
  type PlanItem,
  readPlan,
} from "./plan-store.ts";
import {
  branchOf,
  headCommit,
  itemsWithPullRequests,
  type PrOptions,
  PrVerifyError,
  readFacts,
  guardSectors,
  type Verdict,
} from "./pr-verify.ts";
import { RESOLVED } from "./report.ts";
import { shipStatusRecords } from "./ship-report.ts";

/** A machine's result for the head commit: a recorded verdict, or `none` when nothing is recorded. */
export type ListedVerdict = Verdict | "none";

/** Recorded sign-off state of the Ship's commanding officer (its Captain or its Commander). */
export interface OfficerSignoff {
  /** The Ship id this pull request belongs to, or null when the item has no Ship. */
  ship: string | null;
  /** The commanding officer's rank (`captain` or `commander`), or null when unknown. */
  officer: OfficerRank | null;
  /** For a small Ship commanded by a Commander: the Task id that Commander holds. */
  task?: string;
  /** True when the commanding officer's latest non-resolved `ship.status` record is `done`. */
  signed_off: boolean;
  /** The officer's recorded sign-off line, when signed off. */
  line?: string;
  /** The ledger actor that recorded the sign-off (`captain-<ship>` or `cmd-<task>`). */
  actor?: string;
  /** UTC timestamp of the sign-off record. */
  ts?: string;
}

export interface ListedPr {
  item: string;
  level: string;
  title: string;
  status: string;
  url: string;
  branch: string;
  /** The branch tip, or null when the branch does not exist. */
  head: string | null;
  approved: boolean;
  merged: boolean;
  signoff: OfficerSignoff;
  /** One verdict for each paired Sector (ADR 0003), in the fleet's order; default windows and macos. */
  verification: Record<string, ListedVerdict>;
}

/** Read the Ship commanding officer's recorded sign-off for a pull request item. */
export function readOfficerSignoff(
  root: string,
  plan: Plan | undefined,
  item: PlanItem,
  o: PrOptions = {},
): OfficerSignoff {
  const ship =
    item.level === "sprint"
      ? item.id
      : plan === undefined
        ? null
        : shipOf(plan, item);
  if (ship === null) return { ship: null, officer: null, signed_off: false };
  let log: BridgeLog | undefined;
  try {
    log = readBridgeLog(root, ship, o);
  } catch {
    log = undefined;
  }
  let officer: OfficerRank | null = log?.commanding_officer.rank ?? null;
  const task = log?.commanding_officer.task;
  const file = ledgerPath(root, o);
  if (!existsSync(file)) {
    return {
      ship,
      officer,
      ...(task === undefined ? {} : { task }),
      signed_off: false,
    };
  }
  const records = shipStatusRecords(root, ship, o).filter(
    (r) => r.data?.state !== RESOLVED,
  );
  const latest = records[records.length - 1];
  if (latest !== undefined) {
    const recOfficer = latest.data?.officer;
    if (
      officer === null &&
      (recOfficer === "captain" || recOfficer === "commander")
    )
      officer = recOfficer;
    if (latest.data?.state === "done") {
      return {
        ship,
        officer,
        ...(task === undefined ? {} : { task }),
        signed_off: true,
        ...(typeof latest.data?.line === "string"
          ? { line: latest.data.line }
          : {}),
        ...(typeof latest.actor === "string" ? { actor: latest.actor } : {}),
        ts: latest.ts,
      };
    }
  }
  return {
    ship,
    officer,
    ...(task === undefined ? {} : { task }),
    signed_off: false,
  };
}

/** The open pull requests of the spacedock at `root`, in plan order. */
export function listPullRequests(root: string, o: PrOptions = {}): ListedPr[] {
  const plan = readPlan(root, o);
  const sectors = guardSectors(o);
  return itemsWithPullRequests(root, o).map((item) => {
    let head: string | null = null;
    try {
      head = headCommit(root, item);
    } catch {
      head = null;
    }
    const facts = readFacts(root, item.pr as string, head ?? "", o);
    const verification: Record<string, ListedVerdict> = {};
    for (const s of sectors)
      verification[s] = (facts.verdicts[s] ?? "none") as ListedVerdict;
    return {
      item: item.id,
      level: item.level,
      title: item.title,
      status: item.status,
      url: item.pr as string,
      branch: branchOf(item),
      head,
      approved: facts.approved,
      merged: facts.merged === true,
      signoff: readOfficerSignoff(root, plan, item, o),
      verification,
    };
  });
}

export const PR_LIST_USAGE = "Usage: fleetctl pr list [--json] [--root <path>]";

/** `pr list`; returns the exit code. */
export function runPrListCommand(
  args: string[],
  o: PrOptions & { out: (line: string) => void; err: (line: string) => void },
): number {
  try {
    let json = false;
    let root: string | undefined;
    for (let i = 0; i < args.length; i++) {
      const a = args[i] as string;
      if (a === "--json") json = true;
      else if (a === "--root" || a.startsWith("--root=")) {
        const v = a === "--root" ? args[++i] : a.slice("--root=".length);
        if (v === undefined) throw new PrVerifyError("--root needs a value");
        root = v;
      } else throw new PrVerifyError(`unexpected argument ${a}`);
    }
    const rows = listPullRequests(findRepoRoot(root ?? ".", o), o);
    if (json) o.out(JSON.stringify(rows, null, 2));
    else if (rows.length === 0) o.out("no open pull requests");
    else
      for (const r of rows)
        o.out(
          `${r.item}  ${Object.entries(r.verification)
            .map(([s, v]) => `${s}:${v}`)
            .join(
              "  ",
            )}${r.signoff.signed_off ? `  ${r.signoff.officer ?? "officer"}:signed-off` : ""}${r.approved ? "  approved" : ""}${r.merged ? "  merged" : ""}  ${r.url}  ${r.title}`,
        );
    return 0;
  } catch (e) {
    if (
      e instanceof PrVerifyError ||
      e instanceof CharterError ||
      e instanceof PlanError
    ) {
      o.err(`fleetctl pr list: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
