// The whole test's result, kept per commit (task P31.SS1.SH1.T28): a branch is accepted only with a clean whole
// test on its exact commit. `scripts/test-all.ts` records every run of every file; `wholeTestGate` is what
// `fleetctl task accept` and `fleetctl land retry` ask.
//
//   * A result is of one commit. A checkout with uncommitted work, or whose commit changed during the run, gives none.
//   * The record is `<repo>/.fleet/whole-test-results/<commit>/<run>.json`, its hash in the ledger, so a file written
//     by hand is no result. A copy goes onto the Task in the plan, which every machine of the fleet reads.
//   * A test that also fails on the default branch, on the same machine, is named and does not refuse.
//   * Only a repository whose default branch tests with test-all is asked, and only for a branch that changes more
//     than notes.
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { mains } from "./accepted-commit.ts";
import { runGitHidden } from "./git-run.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { readPlan, updatePlan } from "./plan-store.ts";
import { copyState } from "./proof.ts";
import { branchChange, WindowProofError } from "./window-proof.ts";

export const WHOLE_TEST_EVENT = "task.whole_test";
export const WHOLE_TEST_OVERRIDE_EVENT = "task.whole_test_override";
/** `detail` of a Task: the last whole test of its branch, as JSON ({@link WholeResult}). */
export const WHOLE_TEST_KEY = "whole_test";
/** The command that makes a result. */
export const WHOLE_TEST_COMMAND = "bun run test";

const TASK_BRANCH = "fleet/cmd/";
/** More names than this are not kept on the plan; a run with more is never excused. */
const KEPT = 50;
const short = (sha: string): string => sha.slice(0, 7);
const sha256Of = (s: string): string =>
  createHash("sha256").update(s).digest("hex");

export interface Outcome {
  /** `file > test`. */
  failures: string[];
  /** Failures nobody can put a name to; they are never excused. */
  unnamed: string[];
}

export interface WholeResult extends Outcome {
  /** When the run ended. First in the text, where a merge of two plans finds it (src/plan-merge.ts). */
  at: string;
  commit: string;
  machine: string;
  /** What failed on the default branch on that machine, as far as it knew when the run ended. */
  main: string[];
}

/**
 * What is read of a group's result (`GroupResult`, scripts/test-all.ts). Named here, as `src` imports nothing from
 * `scripts`: a copy of the repository without that folder must still type check.
 */
interface RunGroup {
  exitCode: number | null;
  crashedFiles?: string[];
  timedOut?: boolean;
  failures?: { file: string; tests: string[] }[];
  passedAfter?: { file: string }[];
}

interface Options {
  platform?: Platform;
  home?: string;
  machine?: string;
}

/** What failed in a run of every file, from the runner's own results. */
export function outcomeOf(
  results: readonly RunGroup[],
  strays: readonly string[],
): Outcome {
  const failures: string[] = [];
  const unnamed: string[] = [...strays];
  const plain = (f: string) => f.replace(/^\.\//, "");
  for (const [i, r] of results.entries()) {
    const group = `group ${i + 1}`;
    for (const f of r.crashedFiles ?? [])
      failures.push(`${plain(f)} > crashed Bun`);
    if (r.timedOut) unnamed.push(`${group} ran past its time limit`);
    if (r.exitCode === 0) continue;
    const passed = new Set((r.passedAfter ?? []).map((f) => f.file));
    const bad = (r.failures ?? []).filter((f) => !passed.has(f.file));
    for (const f of bad)
      for (const t of f.tests) failures.push(`${plain(f.file)} > ${t}`);
    if (bad.length === 0 && !r.timedOut && !r.crashedFiles?.length)
      unnamed.push(
        `${group} failed and its failing tests are not known (exit code ${r.exitCode})`,
      );
  }
  return { failures, unnamed };
}

const resultsDir = (root: string, commit: string): string =>
  join(root, ".fleet", "whole-test-results", commit);

/** The main copy of the repository of `checkout`, or undefined outside git. */
function mainCopy(checkout: string): string | undefined {
  const r = runGitHidden(checkout, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  return r.code === 0 ? dirname(r.out) : undefined;
}

/** The results of `commit` this machine recorded itself. */
function localResults(root: string, commit: string, o: Options): WholeResult[] {
  const dir = resultsDir(root, commit);
  if (!existsSync(dir)) return [];
  const sealed = new Set(
    readLedger(ledgerPath(root, o))
      .records.filter((r) => r.kind === WHOLE_TEST_EVENT)
      .map((r) => r.data?.sha256),
  );
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .flatMap((n) => {
      try {
        const text = readFileSync(join(dir, n), "utf8");
        const r = JSON.parse(text) as WholeResult;
        return r.commit === commit && sealed.has(sha256Of(text)) ? [r] : [];
      } catch {
        return [];
      }
    });
}

const newest = (all: WholeResult[]): WholeResult | undefined =>
  [...all].sort((a, b) => a.at.localeCompare(b.at)).at(-1);

/** The tests failing in the last run, on `machine`, of each commit of the default branch that `commit` is held against. */
function mainFailures(
  root: string,
  commit: string,
  machine: string,
  o: Options,
): string[] {
  const commits = new Set(mains(root));
  for (const m of mains(root)) {
    const fork = runGitHidden(root, ["merge-base", m, commit]);
    if (fork.code === 0) commits.add(fork.out);
  }
  commits.delete(commit);
  return [...commits].flatMap(
    (c) =>
      newest(localResults(root, c, o).filter((r) => r.machine === machine))
        ?.failures ?? [],
  );
}

/**
 * Note the commit before a run of every file; the returned function records the run's outcome, and says what it
 * did. Undefined outside git and in a repository the gate does not ask. Nothing here ever fails a test run.
 */
export function startWholeRun(
  checkout: string,
  o: Options = {},
): ((outcome: Outcome) => Promise<string>) | undefined {
  let root: string;
  let start: { head: string; dirty: boolean };
  try {
    const main = mainCopy(checkout);
    if (main === undefined || !records(main)) return undefined;
    root = main;
    start = copyState(checkout);
  } catch {
    return undefined;
  }
  return async (outcome) => {
    try {
      const end = copyState(checkout);
      if (start.dirty || end.dirty || end.head !== start.head)
        return "this run does not count for landing: the checkout had changes that were not committed, or moved during the run";
      const machine = o.machine ?? hostname();
      const result: WholeResult = {
        at: new Date().toISOString(),
        commit: start.head,
        machine,
        failures: outcome.failures,
        unnamed: outcome.unnamed,
        main: [],
      };
      result.main = mainFailures(root, start.head, machine, o).filter((f) =>
        outcome.failures.includes(f),
      );
      const text = `${JSON.stringify(result, null, 1)}\n`;
      const dir = resultsDir(root, start.head);
      mkdirSync(dir, { recursive: true });
      const file = join(
        dir,
        `${result.at.replace(/[:.]/g, "-")}-${process.pid}.json`,
      );
      writeFileSync(file, text);
      await appendEvent(
        root,
        {
          kind: WHOLE_TEST_EVENT,
          actor: "fleetctl",
          data: {
            commit: start.head,
            machine,
            file,
            sha256: sha256Of(text),
            failed: result.failures.length + result.unnamed.length,
          },
        },
        o,
      );
      await putOnTasks(root, result, o);
      return `recorded for landing: commit ${short(start.head)} on ${machine}, ${result.failures.length + result.unnamed.length} failure(s); ${file}`;
    } catch (e) {
      return `the result was not recorded: ${(e as Error).message}`;
    }
  };
}

/** Put the result on every Task whose branch is at its commit. */
async function putOnTasks(
  root: string,
  result: WholeResult,
  o: Options,
): Promise<void> {
  const r = runGitHidden(root, [
    "for-each-ref",
    "--points-at",
    result.commit,
    "--format=%(refname:short)",
    `refs/heads/${TASK_BRANCH}`,
  ]);
  if (r.code !== 0 || r.out === "") return;
  const tasks = new Set(
    r.out.split(/\r?\n/).map((b) => b.slice(TASK_BRANCH.length)),
  );
  if (readPlan(root, o) === undefined) return;
  const cut = result.failures.length > KEPT;
  const value = JSON.stringify(
    cut
      ? {
          ...result,
          failures: result.failures.slice(0, KEPT),
          unnamed: [
            ...result.unnamed,
            `${result.failures.length - KEPT} more failing tests`,
          ],
        }
      : result,
  );
  await updatePlan(root, o, (current) => ({
    plan:
      current === undefined
        ? undefined
        : {
            ...current,
            items: current.items.map((i) =>
              tasks.has(i.id)
                ? {
                    ...i,
                    detail: { ...(i.detail ?? {}), [WHOLE_TEST_KEY]: value },
                    detail_sources: {
                      ...(i.detail_sources ?? {}),
                      [WHOLE_TEST_KEY]: "recorded",
                    },
                  }
                : i,
            ),
          },
    result: undefined,
  }));
}

/** The result on a Task in the plan, when it can be read. */
function planResult(
  root: string,
  task: string,
  o: Options,
): WholeResult | undefined {
  try {
    const v = readPlan(root, o)?.items.find((i) => i.id === task)?.detail?.[
      WHOLE_TEST_KEY
    ];
    if (typeof v !== "string") return undefined;
    const r = JSON.parse(v) as WholeResult;
    return typeof r.commit === "string" &&
      typeof r.at === "string" &&
      Array.isArray(r.failures) &&
      Array.isArray(r.unnamed) &&
      Array.isArray(r.main)
      ? r
      : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the default branch of `root` tests with test-all, the runner that records. */
function records(root: string): boolean {
  return mains(root).some((m) => {
    const r = runGitHidden(root, ["show", `${m}:package.json`]);
    if (r.code !== 0) return false;
    try {
      const test = (JSON.parse(r.out) as { scripts?: { test?: unknown } })
        .scripts?.test;
      return typeof test === "string" && test.includes("test-all.ts");
    } catch {
      return false;
    }
  });
}

/** Notes, as in src/land.ts: a branch of nothing else is no build branch. */
const NOTE_FILE =
  /^(\.scratch|\.fleet-plan|\.fleet-decisions)\/|(^|\/)\.scratch\/|\.(md|markdown)$/i;

/** The head of the build branch that carries `task`'s work, or undefined when there is none to ask about. */
function buildHead(
  root: string,
  task: string,
  o: Options,
): { task: string; head: string } | undefined {
  let subject = task;
  for (;;) {
    try {
      const c = branchChange(root, subject);
      return c.files.every((f) => NOTE_FILE.test(f))
        ? undefined
        : { task: subject, head: c.head };
    } catch (e) {
      if (!(e instanceof WindowProofError)) throw e;
      // Built in another Task's branch (`task lands-with`).
      const carrier =
        subject === task
          ? readPlan(root, o)?.items.find((i) => i.id === task)?.lands_with
          : undefined;
      if (carrier === undefined) return undefined;
      subject = carrier;
    }
  }
}

export interface WholeGate {
  /** Why the branch may not go on; undefined when it may. */
  refused?: string;
  /** What to say when it goes on. */
  lines: string[];
}

const list = (all: string[]): string =>
  all.length > 10
    ? `${all.slice(0, 10).join("; ")} and ${all.length - 10} more`
    : all.join("; ");

export function wholeTestGate(
  root: string,
  task: string,
  o: Options = {},
): WholeGate {
  if (!records(root)) return { lines: [] };
  const at = buildHead(root, task, o);
  if (at === undefined) return { lines: [] };
  const { head } = at;
  const word = readLedger(ledgerPath(root, o)).records.find(
    (r) => r.kind === WHOLE_TEST_OVERRIDE_EVENT && r.data?.commit === head,
  );
  if (word !== undefined)
    return {
      lines: [
        `whole test: passed on the owner's word on ${short(head)}: "${word.data?.words}"`,
      ],
    };
  const carried = planResult(root, at.task, o);
  const last = newest([
    ...localResults(root, head, o),
    ...(carried?.commit === head ? [carried] : []),
  ]);
  const how = `Run it on that commit, in the Task's isolated copy with everything committed: ${WHOLE_TEST_COMMAND}`;
  if (last === undefined)
    return {
      refused: `no clean whole test stands on record for ${task} on its commit ${short(head)}. ${how}`,
      lines: [],
    };
  const onMain = new Set([
    ...last.main,
    ...mainFailures(root, head, last.machine, o),
  ]);
  const own = [...last.failures.filter((f) => !onMain.has(f)), ...last.unnamed];
  const shared = last.failures.filter((f) => onMain.has(f));
  const also =
    shared.length === 0
      ? ""
      : `failing on the default branch too, on ${last.machine}: ${list(shared)}`;
  if (own.length > 0)
    return {
      refused: `no clean whole test stands on record for ${task} on its commit ${short(head)}: the last one, on ${last.machine}, was red: ${list(own)}. ${also === "" ? "" : `Not counted, ${also}. `}${how} (a test that fails on the default branch too is not counted once the same command has run there on ${last.machine})`,
      lines: [],
    };
  return {
    lines: [
      `whole test: ${short(head)} on ${last.machine}${also === "" ? " passed" : `; ${also}`}`,
    ],
  };
}

/** Keep the owner's word to pass the gate for the branch head as it is now. */
export async function recordOwnerWord(
  root: string,
  task: string,
  words: string,
  o: Options = {},
): Promise<void> {
  const at = buildHead(root, task, o);
  if (at === undefined) return;
  await appendEvent(
    root,
    {
      kind: WHOLE_TEST_OVERRIDE_EVENT,
      actor: "fleetctl",
      data: { task, commit: at.head, words: words.trim() },
    },
    o,
  );
}
