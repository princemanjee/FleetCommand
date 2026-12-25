// The Director's review of blocked Tasks, on disk (task P10.SS1.SH1.T172): each pass reads every project's plan,
// checks what each blocked Task waits on (src/blocked-review.ts) and
//   - sets a Task whose reason is gone to todo, noting `supervisor.unblocked` with why;
//   - records the reason the plan shows for a block made with none;
//   - raises a block with no reason at all to the First Mate once (`supervisor.raised` and a wake), remembered in
//     `<fleet home>/director/blocked-raised.json` so a restart does not raise it again.
// Every note shows in the Ship's Log and FleetView's supervisor log beside the Director's starts.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { type BlockChecks, reviewBlocked } from "./blocked-review.ts";
import { type LedgerRecord, ledgerPath, readLedger } from "./ledger.ts";
import { waitsOnOpenReport } from "./outside-block.ts";
import { joinPath, type Platform } from "./paths.ts";
import { moveItem, readPlan, setItem } from "./plan-store.ts";
import { REPORT_KIND } from "./report.ts";
import {
  SUPERVISOR_RAISED_KIND,
  SUPERVISOR_UNBLOCKED_KIND,
} from "./supervisor-log.ts";
import { lastStatus, taskHistory } from "./teardown.ts";
import { refuseRealWrite } from "./test-guard.ts";

const PLAT = { platform: process.platform as Platform };

export interface Unblocked {
  spacedock: string;
  task: string;
  why: string;
}
export interface Raised {
  spacedock: string;
  task: string;
}

export interface UnblockDeps {
  /** Whether a class is signed in on a machine; undefined when not known. */
  signedIn: BlockChecks["signedIn"];
  /** Whether a machine is connected and not degraded; undefined when not known. */
  machineUp: BlockChecks["machineUp"];
  /** Writes one supervisor note to the project's ledger. */
  note: (
    root: string,
    kind: string,
    data: Record<string, unknown>,
  ) => Promise<void>;
  /** Tells the First Mate (a wake). */
  raise: (spacedock: string, task: string, line: string) => void;
  log?: (line: string) => void;
}

export const RAISED_LINE = (task: string, title: string) =>
  `${task}${title ? ` (${title})` : ""} is blocked with no recorded reason: record what it waits on (fleetctl plan block ${task} --reason "<decision id|after task|login machine class|machine name|owner key>") or unblock it`;

function raisedPath(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "director", "blocked-raised.json");
}

function readRaised(fleetHome: string): Set<string> {
  try {
    const v = JSON.parse(readFileSync(raisedPath(fleetHome), "utf8"));
    return new Set(Array.isArray(v?.raised) ? v.raised.map(String) : []);
  } catch {
    return new Set();
  }
}

function writeRaised(fleetHome: string, raised: Set<string>): void {
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  refuseRealWrite(raisedPath(fleetHome), "the real fleet home");
  writeFileSync(
    raisedPath(fleetHome),
    `${JSON.stringify({ raised: [...raised].sort() }, null, 1)}\n`,
  );
}

const sameName = (a: unknown, b: string) =>
  typeof a === "string" &&
  (PLAT.platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase());

/** The checks for one project: the Director's logins and machines, the project's own reports. */
function checksFor(
  records: readonly LedgerRecord[],
  d: UnblockDeps,
): BlockChecks {
  return {
    signedIn: d.signedIn,
    machineUp: d.machineUp,
    reportResolved: (task, key) => {
      const last = records
        .filter(
          (r) =>
            r.kind === REPORT_KIND &&
            sameName(r.actor, `cmd-${task}`) &&
            r.data?.key === key,
        )
        .at(-1);
      return last?.data?.state === "resolved";
    },
    openReportKey: (task) => {
      const { reports } = taskHistory(records, task, PLAT.platform);
      return waitsOnOpenReport(reports) ? lastStatus(reports)?.key : undefined;
    },
  };
}

/**
 * Review every blocked Task of the given projects. A dry run changes nothing and returns what it would do (a Task
 * already raised is not listed again).
 */
export async function reviewBlockedTasks(
  docks: readonly { name: string; root: string }[],
  fleetHome: string,
  d: UnblockDeps,
  o: { dryRun?: boolean } = {},
): Promise<{ unblocked: Unblocked[]; raised: Raised[] }> {
  const unblocked: Unblocked[] = [];
  const raised: Raised[] = [];
  const was = readRaised(fleetHome);
  const still = new Set<string>();
  const reviewed = new Set<string>();
  for (const dock of docks) {
    let plan: ReturnType<typeof readPlan>;
    try {
      plan = readPlan(dock.root);
    } catch {
      continue;
    }
    if (plan === undefined) continue;
    reviewed.add(dock.name);
    let records: LedgerRecord[] = [];
    try {
      records = readLedger(ledgerPath(dock.root)).records;
    } catch {
      // no ledger yet: no reports
    }
    const r = reviewBlocked(plan, checksFor(records, d));
    for (const u of r.unblock) {
      unblocked.push({ spacedock: dock.name, task: u.task, why: u.why });
      if (o.dryRun) continue;
      try {
        await setItem(dock.root, u.task, { status: "todo" });
      } catch (e) {
        d.log?.(
          `director: could not unblock ${u.task}: ${e instanceof Error ? e.message : String(e)}`,
        );
        continue;
      }
      await d.note(dock.root, SUPERVISOR_UNBLOCKED_KIND, {
        task: u.task,
        why: `unblocked: ${u.why}`.slice(0, 1000),
        reason: u.reason,
      });
      d.log?.(`director: unblocked ${u.task}: ${u.why}`);
    }
    if (!o.dryRun)
      for (const rec of r.record) {
        try {
          await moveItem(dock.root, rec.task, "block", { reason: rec.reason });
          d.log?.(`director: ${rec.task} is blocked on ${rec.reason}`);
        } catch {
          // it moved meanwhile; the next pass sees it
        }
      }
    for (const task of r.unrecorded) {
      const key = `${dock.name}#${task}`;
      still.add(key);
      if (was.has(key)) continue;
      raised.push({ spacedock: dock.name, task });
      if (o.dryRun) continue;
      const title = plan.items.find((i) => i.id === task)?.title ?? "";
      const line = RAISED_LINE(task, title);
      await d.note(dock.root, SUPERVISOR_RAISED_KIND, {
        task,
        why: `raised to the First Mate: ${line}`.slice(0, 1000),
      });
      d.raise(dock.name, task, line);
      d.log?.(`director: to the First Mate: ${line}`);
    }
  }
  if (!o.dryRun) {
    // Kept: what is still unrecorded, and anything of a project not read this pass.
    const keep = new Set(
      [...was].filter(
        (k) => still.has(k) || !reviewed.has(k.slice(0, k.indexOf("#"))),
      ),
    );
    for (const k of still) keep.add(k);
    const same = keep.size === was.size && [...keep].every((k) => was.has(k));
    if (!same) writeRaised(fleetHome, keep);
  }
  return { unblocked, raised };
}
