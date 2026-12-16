// A task blocked on something outside the fleet (an offline machine, an owner action, an external service) is not
// the standing order's to unblock (task P10.SS1.SH1.T86). On 16 Dec P10.SS1.SH1.T70, blocked until the ROG was back
// online, was answered "Unblock it" and so set back to doing, and the supervisor then dispatched it again with
// nothing its worker could do.
import { type LedgerOptions, ledgerPath, readLedger } from "./ledger.ts";
import type { PlanItem } from "./plan-store.ts";
import { lastStatus, type TaskHistory, taskHistory } from "./teardown.ts";

/** The report states in which a worker says it waits for something. */
const WAITING = new Set(["blocked", "paused"]);

/** Whether the latest status report is `blocked` or `paused` and nothing has resolved that report's key. */
export function waitsOnOpenReport(reports: TaskHistory["reports"]): boolean {
  const last = lastStatus(reports);
  if (last === null || !WAITING.has(last.state)) return false;
  return !reports
    .slice(reports.indexOf(last) + 1)
    .some((r) => r.state === "resolved" && r.key === last.key);
}

/**
 * Whether `task` is blocked on a condition somebody stated: the plan gives a reason (`plan block --reason`), or its
 * worker's latest report is `blocked` or `paused` and nothing has resolved that report's key. Such a task stays
 * blocked until the reason is lifted: by the owner's or the First Mate's own move, or by the worker's `resolved`.
 */
export function blockedOutside(
  root: string,
  task: PlanItem | undefined,
  o: LedgerOptions = {},
): boolean {
  if (task === undefined || task.status !== "blocked") return false;
  if ((task.blocked_reason ?? "").trim() !== "") return true;
  const { reports } = taskHistory(
    readLedger(ledgerPath(root, o)).records,
    task.id,
    o.platform,
  );
  return waitsOnOpenReport(reports);
}
