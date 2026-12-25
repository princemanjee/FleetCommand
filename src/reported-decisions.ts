// A worker's needs-decision report is a decision on the Decisions page (task P10.SS1.SH1.T121). On 18 Dec a
// worker in PRMLLMLibrary (P1.SS1.SH1.T13) sent twelve `fleetctl report needs-decision` lines, each with its
// options and a key, and none reached the page: the report went into the ledger only, and nothing ever made a
// hold, so `fleetctl hold sync` wrote no file, `hold list` and bearings showed nothing, and the First Mate held all
// twelve by hand. Now each needs-decision report with options becomes a hold on the worker's own Task, made the
// same way `fleetctl hold` makes one (its file in `.fleet-decisions/` is written at once, on the machine where the
// ledger is), both when the report is made and, for reports already in a ledger, in `fleetctl hold sync` and
// `fleetctl bearings` (which the page reads).
//
//   * One report is held once. The hold keeps the report's place in `source` (`report:<berth>#<key>`, or
//     `report:<record id>` for a report with no key), and a decision already held by hand on the same Task with
//     the same question (the First Mate's P1.SS1.SH1.T13.D1-D12) is not held again.
//   * The report and its decision close together. An answer on the page appends the `resolved` record for the
//     report's key to the ledger (so the worker's open item closes), and a worker's own `resolved` report closes
//     the decision, recorded as the worker's words, not the owner's.
//   * A `report unknown` is held for the First Mate, not the owner (task P29.SS2.SH1.T1): its `source` starts with
//     `report:unknown:`, and a line in the First Mate's mailbox names the decision and how to answer it.
//   * A report whose Task is not in the plan, is not a Task, or is done already is left alone: there is nothing
//     for the decision to gate.

import { AsyncLocalStorage } from "node:async_hooks";
import type { DecisionFileOptions } from "./decision-files.ts";
import {
  type DecisionOption,
  normalizeOptions,
  recommendedReasons,
} from "./decision-options.ts";
import { DOCS_PROMPT, openDocsQuestion } from "./docs-publish.ts";
import { answerHold, CUSTOM_OPTION, holdTask } from "./hold.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { say } from "./mailbox.ts";
import {
  forFirstMate,
  type Hold,
  type Plan,
  type PlanItem,
  readPlan,
  UNKNOWN_SOURCE,
} from "./plan-store.ts";
import {
  ASKING_STATES,
  MAX_LINE,
  REPORT_KIND,
  RESOLVED,
  shownState,
} from "./report.ts";

/** The start of the `source` of a hold made from a worker's report. */
export const REPORT_SOURCE = "report:";
/** The words a decision closed by its worker's own `resolved` report is answered with. */
export const WORKER_CLOSED = "closed by the worker's resolved report";

/** A worker's needs-decision report, as the ledger holds it, with how it ended. */
export interface ReportedDecision {
  /** The report's ledger record id. */
  record: string;
  /** Whether it is a `report unknown`: something the agent could not establish. */
  unknown: boolean;
  /** Its berth (`cmd-<task>`). */
  actor: string;
  /** The Task id the berth belongs to. */
  task: string;
  key?: string;
  line: string;
  options: DecisionOption[];
  multi: boolean;
  at: string;
  /** The `resolved` record that closed its key after it, if one did. */
  resolved?: { line: string; at: string };
  /** Where the hold made from it keeps it. */
  source: string;
}

const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The Task a berth's actor names (`cmd-P1.SS1.SH1.T13` is P1.SS1.SH1.T13). */
export function taskOfBerth(actor: string | undefined): string | undefined {
  if (actor === undefined) return undefined;
  const m = /^cmd-(.+)$/i.exec(actor);
  return m === null ? undefined : m[1];
}

/**
 * Every needs-decision report with options in a ledger, latest per key (a key asked again after it closed is a new
 * question), each with the `resolved` record that closed it, if any.
 */
export function reportedDecisions(
  records: readonly LedgerRecord[],
): ReportedDecision[] {
  const out: ReportedDecision[] = [];
  const byKey = new Map<string, ReportedDecision>();
  for (const r of records) {
    if (r.kind !== REPORT_KIND) continue;
    const task = taskOfBerth(r.actor);
    if (task === undefined) continue;
    const actor = r.actor as string;
    const state = text(r.data?.state);
    const key = text(r.data?.key);
    const slot = `${actor}#${key}`;
    if (state === RESOLVED) {
      const open = key === "" ? undefined : byKey.get(slot);
      if (open !== undefined && open.resolved === undefined)
        open.resolved = { line: text(r.data?.line), at: r.ts };
      continue;
    }
    if (!ASKING_STATES.includes(state)) continue;
    const raw = r.data?.options;
    if (!Array.isArray(raw) || raw.length === 0) continue;
    const line = text(r.data?.line);
    if (line.trim() === "") continue;
    const unknown = shownState(r.data) === "unknown";
    const from = unknown ? UNKNOWN_SOURCE : REPORT_SOURCE;
    const d: ReportedDecision = {
      record: r.id,
      unknown,
      actor,
      task,
      ...(key === "" ? {} : { key }),
      line,
      options: normalizeOptions(raw),
      multi: r.data?.multi === true,
      at: r.ts,
      source: key === "" ? `${from}${r.id}` : `${from}${actor}#${key}`,
    };
    out.push(d);
    if (key !== "") byKey.set(slot, d);
  }
  // A key asked again replaces the earlier question: only the latest per key stands.
  return out.filter(
    (d) => d.key === undefined || byKey.get(`${d.actor}#${d.key}`) === d,
  );
}

/** The hold made from a report: by its source, or held by hand on the same Task with the same question. */
export function holdOfReport(
  plan: Plan,
  d: Pick<ReportedDecision, "task" | "line" | "source">,
): PlanItem | undefined {
  // A decision closed as a copy of another (T160) is not the report's hold: the one it copies is.
  const holds = plan.items.filter(
    (i) => i.hold !== undefined && i.hold.copyOf === undefined,
  );
  return (
    holds.find(
      (i) => i.hold?.source === d.source && i.hold.prompt === d.line,
    ) ??
    holds.find((i) => i.hold?.origin === d.task && i.hold.prompt === d.line)
  );
}

export interface ReportedResult {
  /** Decision ids held from reports. */
  held: string[];
  /** Decision ids closed by their worker's resolved report. */
  closed: string[];
  /** Report keys whose `resolved` record was written because their decision was answered. */
  resolved: string[];
}

export type ReportedOptions = DecisionFileOptions & LedgerOptions;

function short(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > MAX_LINE ? `${one.slice(0, MAX_LINE - 3)}...` : one;
}

/**
 * Bring a repository's needs-decision reports and its decisions together: hold each report not held yet, close
 * the decision of a report its worker resolved, and resolve the report of a decision that was answered. A
 * repository with no plan or no ledger does nothing.
 */
export async function holdReportedDecisions(
  root: string,
  o: ReportedOptions = {},
): Promise<ReportedResult> {
  const result: ReportedResult = { held: [], closed: [], resolved: [] };
  // Closing a decision answers it, and an answer runs this pass again: the inner run has nothing to add.
  if (inPass.getStore()?.has(root) === true) return result;
  // Task P10.SS1.SH1.T160: passes in one process run one after another, never side by side, so a pass that
  // started before a later report was written cannot skip it; passes in other processes meet in the plan's lock.
  const before = queues.get(root) ?? Promise.resolve();
  const mine = before
    .catch(() => {})
    .then(() =>
      inPass.run(new Set([...(inPass.getStore() ?? []), root]), () =>
        pass(root, o, result),
      ),
    );
  queues.set(root, mine);
  try {
    await mine;
  } finally {
    if (queues.get(root) === mine) queues.delete(root);
  }
  return result;
}

const inPass = new AsyncLocalStorage<Set<string>>();
const queues = new Map<string, Promise<void>>();

async function pass(
  root: string,
  o: ReportedOptions,
  result: ReportedResult,
): Promise<void> {
  const found = reportedDecisions(readLedger(ledgerPath(root, o)).records);
  if (found.length === 0) return;
  if (readPlan(root, o) === undefined) return;
  for (const d of found) {
    // Read again each time: a hold made just before changes the plan.
    const plan = readPlan(root, o) as Plan;
    const had = holdOfReport(plan, d);
    if (had === undefined) {
      if (d.resolved !== undefined) continue; // closed before it was ever held: nothing to show
      const origin = plan.items.find((i) => i.id === d.task);
      if (origin?.level !== "task" || origin.status === "done") continue;
      // Task P10.SS1.SH1.T143: a report on a decision's own id is not held again; the decision is the question.
      if (origin.hold !== undefined) continue;
      // ...and the docs update question already open anywhere in the plan is not asked again.
      if (d.line === DOCS_PROMPT && openDocsQuestion(plan) !== undefined)
        continue;
      // The check is made again inside the plan's lock: another pass (a report's own hold, a hold sync, bearings)
      // may have held it since the plan was read above (task P10.SS1.SH1.T160).
      let reused = false;
      const item = await holdTask(
        root,
        {
          origin: d.task,
          prompt: d.line,
          options: d.options,
          ...(d.multi ? { multi: true } : {}),
          reasons: recommendedReasons(d.options),
          source: d.source,
          reuse: (p) => {
            const h = holdOfReport(p, d);
            if (h !== undefined) reused = true;
            return h;
          },
        },
        o,
      );
      if (reused) continue;
      result.held.push(item.id);
      if (forFirstMate(item.hold)) await tellFirstMate(root, d, item.id, o);
      // The standing order may have answered it at once (a fallback-only decision): close the report too.
      if (item.hold?.state === "answered" && d.key !== undefined) {
        await resolveReport(root, d, item.hold, o);
        result.resolved.push(d.key);
      }
      continue;
    }
    const hold = had.hold as Hold;
    if (d.resolved !== undefined && hold.state !== "answered") {
      await answerHold(
        root,
        {
          id: had.id,
          option: CUSTOM_OPTION,
          words: short(`${WORKER_CLOSED}: ${d.resolved.line}`),
          by: "first-mate",
        },
        o,
      );
      result.closed.push(had.id);
    } else if (
      d.resolved === undefined &&
      d.key !== undefined &&
      hold.state === "answered"
    ) {
      await resolveReport(root, d, hold, o);
      result.resolved.push(d.key);
    }
  }
}

/** The line in the First Mate's mailbox for what an agent could not establish. The hold stands when it fails. */
async function tellFirstMate(
  root: string,
  d: ReportedDecision,
  id: string,
  o: LedgerOptions,
): Promise<void> {
  const what = d.line.replace(/\s+/g, " ").trim();
  await say(
    root,
    d.actor,
    "first-mate",
    `I don't know: ${what.length > 200 ? `${what.slice(0, 197)}...` : what}. Answer it with: fleetctl answer ${id} --option <1 look further, 2 stop here> or --words "<what you know>". Only when nobody but the owner can answer it: fleetctl hold up ${id} "<why>".`,
    { ...o, task: d.task },
  ).catch(() => {});
}

/** Append the `resolved` record that closes a report whose decision was answered. */
async function resolveReport(
  root: string,
  d: ReportedDecision,
  hold: Hold,
  o: LedgerOptions,
): Promise<void> {
  const chosen = hold.answer?.option ?? "";
  await appendEvent(
    root,
    {
      kind: REPORT_KIND,
      actor: d.actor,
      data: {
        state: RESOLVED,
        line: short(
          `answered ${forFirstMate(hold) ? "by the First Mate" : "on the Decisions page"}: ${chosen === CUSTOM_OPTION ? (hold.answer?.words ?? "") : chosen}`,
        ),
        key: d.key,
        status: "resolved",
        by: "decision",
      },
    },
    o,
  );
  if (!d.unknown) return;
  // The agent waits on this answer, so it goes to its inbox at once, whoever gave it (task P29.SS2.SH1.T1).
  const words = hold.answer?.words ?? "";
  const said =
    chosen === CUSTOM_OPTION
      ? words
      : `${chosen}${words === "" || words === chosen ? "" : `: ${words}`}`;
  try {
    const { sendInbox } = await import("./inbox.ts");
    await sendInbox(
      root,
      d.task,
      short(`Answer to what you did not know (${d.key}): ${said}`),
      o,
    );
  } catch {
    // the answer stands in the plan and the key is closed
  }
}
