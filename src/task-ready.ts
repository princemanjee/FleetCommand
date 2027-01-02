// Everything `fleetctl task accept` asks of a finished version, all at once (task P32.SS1.SH2.T67). The accept stops at
// the first thing missing, so a version waited on steps nobody had started. Here each is looked at with the accept's own
// functions, other machines' results too: nothing is fetched, kept, run or written.

import type { LedgerRecord } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { PlanError, type PlanItem, readPlan } from "./plan-store.ts";
import { readyProof } from "./proof-cli.ts";
import { REPORT_KIND } from "./report.ts";
import { dueOf, retroRefusal } from "./retro-record.ts";
import type { WakeEntry } from "./wake-queue.ts";
import { type WholeGate, wholeTestGate } from "./whole-test-result.ts";
import {
  type FetchOptions,
  wholeTestGateAnywhere,
  windowGateAnywhere,
} from "./window-check-fetch.ts";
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

function windowLine(gate: GateResult | undefined): ReadyLine {
  const command = "bun src/cli.ts window check";
  if (gate === undefined || gate.state === "not-gated")
    return {
      there: true,
      what: "window check: not asked, no page is changed",
      how: "-",
    };
  const what = `window check of every changed page on ${short(gate.head)}`;
  // The gate's own words name the pages, and what other machines answered.
  return gate.state === "passed"
    ? { there: true, what, how: command }
    : { there: false, what, how: gate.message };
}

const wholeLine = (g: WholeGate): ReadyLine => ({
  there: g.refused === undefined,
  what: "a clean whole test of this commit",
  how: g.refused ?? g.lines[0] ?? "-",
});

/** The two gates of one Task, as `task ready` or the wake asked them. */
interface Gates {
  window: GateResult | undefined;
  whole: WholeGate;
}

/** From what this machine has alone. */
function gatesHere(root: string, task: string, o: Options): Gates {
  let subject = task;
  let window: GateResult | undefined;
  while (window === undefined) {
    try {
      window = windowGate(root, subject, { ...o, here: true });
    } catch (e) {
      const carrier = carrierAfter(root, task, subject, o, e, "pass");
      if (carrier === undefined) break;
      subject = carrier;
    }
  }
  return { window, whole: wholeTestGate(root, task, o) };
}

/** As the accept asks them, other machines' results too; nothing of theirs is kept. */
async function gatesAnywhere(
  root: string,
  task: string,
  o: FetchOptions,
): Promise<Gates> {
  const look = { ...o, look: true };
  const window = await carriedGate(
    root,
    task,
    o,
    (subject) => windowGateAnywhere(root, subject, look),
    "pass",
  );
  return {
    window: window?.gate,
    whole: await wholeTestGateAnywhere(root, task, look),
  };
}

/** The Task's window gate, or its carrier's when its work is built in another Task's branch; undefined with neither. */
export async function carriedGate(
  root: string,
  task: string,
  o: Options,
  gateOf: (subject: string) => Promise<GateResult>,
  missingBranch: "pass" | "refuse",
): Promise<{ subject: string; gate: GateResult } | undefined> {
  let subject = task;
  for (;;) {
    try {
      return { subject, gate: await gateOf(subject) };
    } catch (e) {
      const carrier = carrierAfter(root, task, subject, o, e, missingBranch);
      if (carrier === undefined) return undefined;
      subject = carrier;
    }
  }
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
  gates: Gates,
  reportedAt?: string,
): TaskReady {
  const task = item.id;
  const p = readyProof(root, task, o);
  const on = short(p.head);
  const report = `fleetctl proof run, then fleetctl report done "<what>" --proof .fleet/proof/${p.subject}.json`;
  const done: ReadyLine = p.passed
    ? { there: true, what: "done report: none needed", how: p.passed }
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
          there: p.rules.newTests === undefined,
          what: "every new test failed without the work, by the done report",
          how:
            p.rules.newTests === undefined
              ? report
              : `${p.rules.newTests}: ${report}`,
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
      windowLine(gates.window),
      wholeLine(gates.whole),
      retroLine(root, item, o, reportedAt),
      tests,
      tries,
    ],
  };
}

/** `task`, then every Task that lands with it: each closes only with its own tries and retro. */
function asked(root: string, task: string, o: Options): PlanItem[] {
  const plan = readPlan(root, o);
  const item = plan?.items.find((i) => i.id === task);
  if (plan === undefined || item === undefined)
    throw new PlanError(`no item ${task} in the plan`);
  if (item.level !== "task") throw new PlanError(`${task} is not a task`);
  return [
    item,
    ...plan.items.filter((i) => i.lands_with === task && i.status !== "done"),
  ];
}

/** The six things for each, from this machine alone: what the watcher's wake says. */
export function readyLines(
  root: string,
  task: string,
  o: Options = {},
  reportedAt?: string,
): TaskReady[] {
  return asked(root, task, o).map((i) =>
    linesOf(
      root,
      i,
      o,
      gatesHere(root, i.id, o),
      i.id === task ? reportedAt : undefined,
    ),
  );
}

/** The six things for each, asked as the accept asks them, other machines' results too. */
export async function readyLinesAnywhere(
  root: string,
  task: string,
  o: FetchOptions = {},
): Promise<TaskReady[]> {
  const all: TaskReady[] = [];
  for (const i of asked(root, task, o))
    all.push(linesOf(root, i, o, await gatesAnywhere(root, i.id, o)));
  return all;
}

const lineText = (l: ReadyLine, n: number): string =>
  `${l.there ? "there  " : "missing"}  ${n + 1}. ${l.what}${l.how === "-" ? "" : ` | ${l.how}`}`;

export function readyText(all: readonly TaskReady[]): string[] {
  return all.flatMap((t) => [
    `${t.task}${t.with === undefined ? "" : ` (lands with ${t.with})`} on ${short(t.head)}:`,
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
