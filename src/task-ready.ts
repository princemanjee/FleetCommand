// Everything `fleetctl task accept` asks of a finished version, all at once (task P32.SS1.SH2.T67). The accept stops at
// the first thing missing, so a version waited on steps nobody had started. Here each is looked at with the accept's own
// functions, on this machine's copy: nothing is fetched, asked of another machine, run or written.

import type { LedgerRecord } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { PlanError, type PlanItem, readPlan } from "./plan-store.ts";
import { readyProof } from "./proof-cli.ts";
import { REPORT_KIND } from "./report.ts";
import { dueOf, retroRefusal } from "./retro-record.ts";
import type { WakeEntry } from "./wake-queue.ts";
import { wholeTestGate } from "./whole-test-result.ts";
import {
  type GateResult,
  WindowProofError,
  windowGate,
} from "./window-proof.ts";

interface Options {
  platform?: Platform;
  home?: string;
}

/**
 * After a window gate that threw: the Task that carries this one's work (`task lands-with`), which is looked at next.
 * Undefined when there is nothing to look at; throws `e` when the missing branch is not to be passed over.
 */
export function carrierAfter(
  root: string,
  task: string,
  subject: string,
  o: Options,
  e: unknown,
  missingBranch: "pass" | "refuse",
): string | undefined {
  if (
    missingBranch !== "pass" ||
    !(e instanceof WindowProofError) ||
    !e.message.startsWith("the branch ")
  )
    throw e;
  if (subject !== task) return undefined;
  try {
    return readPlan(root, o)?.items.find((i) => i.id === task)?.lands_with;
  } catch {
    return undefined;
  }
}

export interface ReadyLine {
  there: boolean;
  what: string;
  /** What gives it; "-" when nothing is asked. */
  how: string;
}

export interface TaskReady {
  task: string;
  /** The Task whose merge carries this one. */
  with?: string;
  head?: string;
  lines: ReadyLine[];
}

const short = (sha: string | undefined): string =>
  sha === undefined ? "its head commit" : sha.slice(0, 7);

function windowLine(root: string, task: string, o: Options): ReadyLine {
  let subject = task;
  let gate: GateResult | undefined;
  while (gate === undefined) {
    try {
      gate = windowGate(root, subject, { ...o, here: true });
    } catch (e) {
      const carrier = carrierAfter(root, task, subject, o, e, "pass");
      if (carrier === undefined) break;
      subject = carrier;
    }
  }
  const command = "bun src/cli.ts window check";
  if (gate === undefined || gate.state === "not-gated")
    return {
      there: true,
      what: "window check: not asked, no page is changed",
      how: "-",
    };
  const what = `window check of every changed page on ${short(gate.head)}`;
  // The gate's own words name the pages, and a machine that already has a result.
  return gate.state === "passed"
    ? { there: true, what, how: command }
    : { there: false, what, how: gate.message };
}

function wholeLine(root: string, task: string, o: Options): ReadyLine {
  const g = wholeTestGate(root, task, o);
  return {
    there: g.refused === undefined,
    what: "a clean whole test of this commit",
    how: g.refused ?? g.lines[0] ?? "-",
  };
}

function retroLine(
  root: string,
  item: PlanItem,
  o: Options,
  reportedAt: string | undefined,
): ReadyLine {
  const what = "every defect of the retro settled";
  const run = `fleetctl retro run ${item.id}`;
  // The report that is waking the First Mate may not have marked its retro due yet.
  if (reportedAt !== undefined && dueOf(item)?.report !== reportedAt)
    return { there: false, what, how: run };
  const refused = retroRefusal(readPlan(root, o), item.id);
  return refused === undefined
    ? { there: true, what, how: run }
    : { there: false, what, how: refused.join("; ") };
}

function linesOf(
  root: string,
  item: PlanItem,
  o: Options,
  reportedAt?: string,
): TaskReady {
  const task = item.id;
  const p = readyProof(root, task, o);
  const on = short(p.head);
  const report = `fleetctl proof run, then fleetctl report done "<what>" --proof .fleet/proof/${p.subject}.json`;
  const done: ReadyLine = p.noBuild
    ? { there: true, what: "done report: none asked, no build work", how: "-" }
    : {
        there: p.done === undefined,
        what: `done report on ${on}`,
        how: p.done === undefined ? report : `${p.done}: ${report}`,
      };
  const tests: ReadyLine =
    p.rules === undefined
      ? {
          there: true,
          what: "new tests failing without the work: not asked of this Task",
          how: "-",
        }
      : {
          there: done.there,
          what: "every new test failed without the work, by the done report",
          how: report,
        };
  const untried = p.rules?.untried ?? [];
  const steps = `${untried.length === 1 ? "step" : "steps"} ${untried.join(", ")}`;
  const tries: ReadyLine =
    p.rules === undefined
      ? {
          there: true,
          what: "tries by another agent: not asked of this Task",
          how: "-",
        }
      : {
          there: untried.length === 0,
          what:
            untried.length === 0
              ? "every try-it step tried by another agent than the builder"
              : `try-it ${steps} of ${task} tried by another agent than the builder`,
          how: `fleetctl proof tried ${task} --step ${untried.length === 1 ? untried[0] : "<n>"} --result pass|fail|cannot --on <machine> "<what was seen>"`,
        };
  return {
    task,
    ...(item.lands_with === undefined ? {} : { with: item.lands_with }),
    ...(p.head === undefined ? {} : { head: p.head }),
    lines: [
      done,
      windowLine(root, task, o),
      wholeLine(root, task, o),
      retroLine(root, item, o, reportedAt),
      tests,
      tries,
    ],
  };
}

/** The six things for `task`, then for every Task that lands with it: each closes only with its own tries and retro. */
export function readyLines(
  root: string,
  task: string,
  o: Options = {},
  reportedAt?: string,
): TaskReady[] {
  const plan = readPlan(root, o);
  const item = plan?.items.find((i) => i.id === task);
  if (plan === undefined || item === undefined)
    throw new PlanError(`no item ${task} in the plan`);
  if (item.level !== "task") throw new PlanError(`${task} is not a task`);
  const riders = plan.items.filter(
    (i) => i.lands_with === task && i.status !== "done",
  );
  return [item, ...riders].map((i) =>
    linesOf(root, i, o, i === item ? reportedAt : undefined),
  );
}

const lineText = (l: ReadyLine, n: number): string =>
  `${l.there ? "there  " : "missing"}  ${n + 1}. ${l.what}${l.how === "-" ? "" : ` | ${l.how}`}`;

export function readyText(all: readonly TaskReady[]): string[] {
  return all.flatMap((t) => [
    `${t.task}${t.with === undefined ? "" : ` (lands with ${t.with})`} on ${short(t.head)}, as this machine has it:`,
    ...t.lines.map(lineText),
  ]);
}

/** A build Task's done wake, with what its accept still lacks, so the long steps start side by side. */
export function withMissing(
  wake: WakeEntry | undefined,
  record: LedgerRecord,
  rootOf: () => string | undefined,
): WakeEntry | undefined {
  const actor = String(record.actor ?? "");
  if (
    wake === undefined ||
    record.kind !== REPORT_KIND ||
    record.data?.state !== "done" ||
    record.data?.proof === undefined ||
    !actor.startsWith("cmd-")
  )
    return wake;
  try {
    const root = rootOf();
    if (root === undefined) return wake;
    const missing = readyLines(root, actor.slice(4), {}, record.ts).flatMap(
      (t) =>
        t.lines.flatMap((l, n) =>
          l.there ? [] : [`${t.task}: ${lineText(l, n)}`],
        ),
    );
    return missing.length === 0
      ? wake
      : {
          ...wake,
          line: `${wake.line} || before accept: ${missing.join(" || ")}`,
        };
  } catch {
    // The report's wake goes without the list.
    return wake;
  }
}
