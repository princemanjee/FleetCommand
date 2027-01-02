// `fleetctl proof run [--task <id>] [--refactor] [--command "<command>"]...` and `fleetctl proof check <task>`, and the check every
// accept makes first (`acceptProof`, task P29.SS2.SH1.T1). The proof itself is src/proof.ts.
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  BERTH_BRANCH_PREFIX,
  BERTH_PREFIX,
  fetchBase,
  newestBase,
} from "./berth.ts";
import { branchHead } from "./branch-head.ts";
import { isBuildTask, lastDispatch, quietLoopRun } from "./empty-done.ts";
import { changesNothing } from "./fork-point.ts";
import { runGitHidden } from "./git-run.ts";
import { worktreeOf } from "./land-worker.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import {
  type EverywhereOptions,
  newTestsEverywhere,
  ranKept,
  ranOn,
} from "./new-tests-everywhere.ts";
import { freshenOrigin, originBase, originUnreached } from "./origin-base.ts";
import type { Platform } from "./paths.ts";
import {
  findItem,
  type Plan,
  PlanError,
  type PlanItem,
  readPlan,
} from "./plan-store.ts";
import {
  copyState,
  isTestCommand,
  type Judged,
  type NewTest,
  NOTHING_SHOWN,
  type NotRun,
  newTestFaults,
  newTestsOnMain,
  OTHER_PROOFS,
  PROOF_ENV,
  PROOF_RUN_EVENT,
  type Proof,
  type ProofCommand,
  ProofError,
  proofFault,
  proofFile,
  proofHelp,
  proofShows,
  prove,
  readProof,
  recordedProof,
  runCommands,
  type Shows,
  skippedFaults,
  staleProof,
  TIMED_OUT,
  tryItCommands,
  whyNotRun,
  writeProof,
} from "./proof.ts";
import { type ProofRecord, proofRecordOf } from "./proof-record.ts";
import { REPORT_KIND, ReportError, resolveSpacedock } from "./report.ts";
import { redactSecrets } from "./secrets-check.ts";
import {
  recordTried,
  TRIED_USAGE,
  type TriedIo,
  triedFaults,
  underRules,
} from "./task-tried.ts";
import { missingPictures, takePictures } from "./try-it-steps.ts";

export const PROOF_RUN_USAGE = [
  'Usage: fleetctl proof run [--task <id>] [--refactor] [--command "<command>"]... [--picture <step>=<file>]...',
  "       fleetctl proof check <task>",
  `       ${TRIED_USAGE.replace("Usage: ", "")}`,
].join("\n");

/** The ledger kind of a proof run again: its hash, the commit it ran on, whether it held, and what ended otherwise. */
export const PROOF_CHECKED_EVENT = "task.proof_checked";
/** The ledger kind of an accept whose proof was not run again, or did not hold, with the reason. */
export const PROOF_PASSED_EVENT = "task.proof_passed_over";

export interface ProofIo {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  platform?: Platform;
  home?: string;
  /** Who calls `proof tried`: the environment and the terminal's labels; tests pass stand-ins. */
  env?: TriedIo["env"];
  callerLabels?: TriedIo["callerLabels"];
}

/** A command whose exit code is not the proof's any more. */
export interface Mismatch {
  was: ProofCommand;
  now: ProofCommand;
}

function berthOfTask(root: string, task: string): string | undefined {
  return worktreeOf(root, `${BERTH_BRANCH_PREFIX}${task}`);
}

function notRunLine(n: NotRun): string {
  const what = n.command === undefined ? `step ${n.step}` : `\`${n.command}\``;
  return `not run ${what}: ${n.why}`;
}

/** What the Task is judged by now, or "" when it is not in the plan. */
function judgedBy(
  root: string,
  task: string,
  o: Pick<ProofIo, "platform" | "home">,
): Judged {
  const plan = readPlan(root, { platform: o.platform, home: o.home });
  try {
    return plan === undefined ? "" : findItem(plan, task);
  } catch (e) {
    if (e instanceof PlanError) return "";
    throw e;
  }
}

type Records = ReturnType<typeof readLedger>["records"];
const recordsOf = (
  root: string,
  o: Pick<ProofIo, "platform" | "home">,
): Records =>
  readLedger(ledgerPath(root, { platform: o.platform, home: o.home })).records;

/** Where a Task's proof is run again: its isolated copy, or the repository itself on the branch's commit. */
interface Place {
  dir: string;
  head: string;
  dirty: boolean;
  /** The isolated copy is gone, so the branch's commit alone is run. */
  gone?: boolean;
}

/** Keep how a look at a proof went: whether it held, on which commit, and why not. */
async function recordChecked(
  root: string,
  data: {
    task: string;
    sha256?: string;
    commit: string;
    held: boolean;
    shows?: Shows;
    why?: string;
    failed?: { command: string; was: number; now: number }[];
  },
  o: ProofIo,
): Promise<void> {
  await appendEvent(
    root,
    { kind: PROOF_CHECKED_EVENT, actor: "fleetctl", data },
    { platform: o.platform, home: o.home },
  );
}

/** Run a proof's commands again on the work as it is now, and record how it went. `fault` is what is wrong already. */
async function rerun(
  root: string,
  p: { proof: Proof; sha256: string },
  at: Place,
  fault: string | undefined,
  each: (c: ProofCommand) => void,
  o: ProofIo,
): Promise<Mismatch[]> {
  const { proof, sha256 } = p;
  const now = await runCommands(proof.task, at.dir, proof.commands, {
    each,
    ...(at.gone === true ? { commit: at.head } : { uncommitted: true }),
  });
  const mismatches = proof.commands.flatMap((was, i) => {
    const c = now[i] as ProofCommand;
    return c.exit === was.exit ? [] : [{ was, now: c }];
  });
  const shows = proofShows(proof.commands);
  if (shows === "text" || shows === "refactor") o.out(`proof: ${KINDS[shows]}`);
  const first = mismatches[0];
  const why =
    first === undefined
      ? fault
      : `\`${first.was.command}\` ended with exit ${first.now.exit}; the proof has exit ${first.was.exit}`;
  await recordChecked(
    root,
    {
      task: proof.task,
      sha256,
      commit: at.head,
      held: why === undefined && !at.dirty,
      ...(shows === undefined ? {} : { shows }),
      ...(why === undefined ? {} : { why }),
      failed: mismatches.map((m) => ({
        command: m.was.command,
        was: m.was.exit,
        now: m.now.exit,
      })),
    },
    o,
  );
  return mismatches;
}

/** Both outputs of each command that ended otherwise. */
function mismatchLines(proof: Proof, mismatches: Mismatch[]): string[] {
  const block = (s: string) =>
    (s === "" ? "(no output)" : s).split("\n").map((l) => `    ${l}`);
  return mismatches.flatMap(({ was, now }) => [
    `\`${was.command}\` ended with exit ${now.exit}; the proof has exit ${was.exit}`,
    `  the proof's output (exit ${was.exit}, ${proof.at}, commit ${proof.commit.slice(0, 7)}):`,
    ...block(was.output),
    `  the output now (exit ${now.exit}):`,
    ...block(now.output),
  ]);
}

const NO_STEP_RUN =
  "proof: none of the try-it steps could be run; the agent named these commands itself";
const ranLine = (c: ProofCommand) => `ran \`${c.command}\`: exit ${c.exit}`;
/** What a proof that is not of the usual kind shows, said wherever it is looked at. */
const KINDS = {
  text: "this is a proof of text: the branch changes only documents, and the words are there because of it",
  refactor:
    "this is a refactor's proof: tests that cover the change pass before and after it. It shows that nothing changed, not that the refactor is a good one",
};
const onMainLine = (c: ProofCommand, main: string) =>
  `on ${main} without this work, \`${c.command}\`: exit ${c.main}, ${
    c.shows === "refactor"
      ? "the same as with it, and it fails when the changed code does nothing, so it covers the refactor"
      : c.shows === "text"
        ? "so the text is there because of this work"
        : c.counts === true
          ? "so it shows the work"
          : c.main === 0
            ? "so it proves nothing of the work"
            : c.main === TIMED_OUT
              ? "as it ran out of time, which shows nothing"
              : "but it is no try-it step and no test file that asserts and covers the change, so it does not count"
  }`;

const newTestLine = (t: NewTest, main: string) =>
  t.main === "skipped"
    ? `new test "${t.name}" of ${t.file} is skipped on this system: report done asks for its pass on another machine`
    : t.main === "not-run"
      ? `new tests of ${t.file} were not run one by one on ${main}: it cannot be done for this file`
      : `on ${main} without this work, new test "${t.name}" of ${t.file} ${
          t.main === "unknown" ? "ran out of time" : t.main
        }${
          t.nothing === undefined
            ? ""
            : t.nothing === "failed"
              ? ", and failed once the changed code does nothing"
              : ", and did not fail once the changed code does nothing"
        }`;

async function proofRun(args: string[], o: ProofIo): Promise<number> {
  const named: string[] = [];
  const pictured: string[] = [];
  let task: string | undefined;
  let refactor = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--refactor") {
      refactor = true;
      continue;
    }
    const m = /^--(task|command|picture)(?:=([\s\S]*))?$/.exec(
      args[i] as string,
    );
    const value = m === null ? undefined : (m[2] ?? args[++i]);
    if (m === null || value === undefined || value.trim() === "")
      throw new ProofError(PROOF_RUN_USAGE);
    if (m[1] === "task") task = value;
    else (m[1] === "picture" ? pictured : named).push(value.trim());
  }
  const { root, berth: here } = resolveSpacedock(
    o.cwd ?? ".",
    o.platform,
    o.home,
  );
  task ??= here?.startsWith(BERTH_PREFIX)
    ? here.slice(BERTH_PREFIX.length)
    : undefined;
  if (task === undefined)
    throw new ProofError(
      "this folder is not a Task's isolated copy; name the Task with --task <id>",
    );
  const berth = berthOfTask(root, task);
  if (berth === undefined)
    throw new ProofError(`${task} has no isolated copy on this machine`);
  for (const c of named) {
    const why = whyNotRun(c);
    if (why !== undefined)
      throw new ProofError(
        `\`${redactSecrets(c)}\` cannot be part of a proof: ${why}`,
      );
    if (!isTestCommand(c))
      throw new ProofError(
        `\`${c}\` cannot be part of a proof: it ends well whatever the work is; name one that tests it`,
      );
  }
  if (copyState(berth).dirty)
    throw new ProofError(
      "a proof is of a commit: commit your changes first, then run it again",
    );
  const by = judgedBy(root, task, o);
  const found = tryItCommands(by, task);
  const inSteps = new Set(found.commands.map((c) => c.command));
  const list = [
    ...found.commands,
    ...named.filter((c) => !inSteps.has(c)).map((command) => ({ command })),
  ];
  const notRun: NotRun[] = [...found.notRun];
  if (list.length === 0) {
    for (const n of notRun) o.err(`fleetctl proof: ${notRunLine(n)}`);
    throw new ProofError(
      `the try-it steps of ${task} name no command that can run here; name what proves it: fleetctl proof run --command "<command>"`,
    );
  }
  freshenOrigin(root);
  const unreached = originUnreached(root);
  if (unreached !== undefined) o.out(`note: ${unreached}`);
  const head = copyState(berth).head;
  const main = newestBase(root);
  // Refused before the commands run, which can take minutes.
  const keepPictures = takePictures(
    by,
    task,
    berth,
    head,
    pictured,
    o.cwd ?? ".",
  );
  const ran = await prove(task, berth, head, main, list, {
    each: (c) => o.out(ranLine(c)),
    onMain: (c) => o.out(onMainLine(c, main)),
    refactor,
  });
  // One too long for a proof says nothing about the work; it stays on the proof as not run.
  for (const { step, command } of ran.filter((c) => c.exit === TIMED_OUT))
    notRun.push({
      ...(step === undefined ? {} : { step }),
      command,
      why: "it ran past a proof's 5 minutes; the landing runs the whole check",
    });
  const commands = ran.filter((c) => c.exit !== TIMED_OUT);
  for (const n of notRun) o.out(notRunLine(n));
  if (commands.length === 0)
    throw new ProofError(
      'no command ended in time; name a shorter one: fleetctl proof run --command "<command>"',
    );
  // A proof that does not pass is put right first: its new tests are run once it does.
  let newTests: NewTest[] | undefined;
  const plan = readPlan(root, { platform: o.platform, home: o.home });
  if (underRules(recordsOf(root, o), plan, task)) {
    newTests =
      refactor || commands.some((c) => c.exit !== 0)
        ? []
        : await newTestsOnMain(task, berth, head, main);
    for (const t of newTests) o.out(newTestLine(t, main));
    for (const l of newTestFaults(newTests))
      o.out(`report done will refuse: ${l}`);
  }
  const { proof, sha256 } = writeProof(
    berth,
    task,
    commands,
    notRun,
    new Date(),
    keepPictures(),
    newTests,
  );
  // Kept beside the ledger too, so an accept can run it again once the isolated copy is closed.
  for (const file of [
    proofFile(task),
    ...(proof.pictures ?? []).map((p) => p.file),
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(berth, file), join(root, file));
  }
  const bad = commands.filter((c) => c.exit !== 0);
  const shows = proofShows(commands);
  const shown = shows !== undefined;
  await appendEvent(
    root,
    {
      kind: PROOF_RUN_EVENT,
      actor: `${BERTH_PREFIX}${task}`,
      data: {
        task,
        sha256,
        commit: proof.commit,
        commands: commands.length,
        passes: bad.length === 0 && shown,
        ...(shows === undefined ? {} : { shows }),
        ...(bad[0] !== undefined
          ? { why: `\`${bad[0].command}\` ended with exit ${bad[0].exit}` }
          : shown
            ? {}
            : { why: NOTHING_SHOWN }),
      },
    },
    { platform: o.platform, home: o.home },
  );
  if (bad.length > 0) {
    for (const c of bad)
      for (const l of [`\`${c.command}\` ended with exit ${c.exit}:`, c.output])
        o.err(`fleetctl proof: ${l}`);
    throw new ProofError(
      "this proof does not pass, so report done will not take it. Put it right, or write a step that shows a refusal as `! <command>`",
    );
  }
  if (!shown)
    throw new ProofError(
      `${NOTHING_SHOWN}. Write a test of the work and name its file: fleetctl proof run --command "bun test <file>". ${OTHER_PROOFS}. If nothing can show it, run fleetctl report unknown "<what>" --key <slug>`,
    );
  if (shows === "text" || shows === "refactor") o.out(KINDS[shows]);
  o.out(
    `wrote ${proofFile(task)}:${commands.length} command${commands.length === 1 ? "" : "s"} on ${proof.commit.slice(0, 7)}, all with exit 0`,
  );
  for (const l of missingPictures(by, proof)) o.out(l);
  o.out(
    `next: fleetctl report done "<what you delivered>" --proof ${proofFile(task)}`,
  );
  return 0;
}

async function proofCheck(args: string[], o: ProofIo): Promise<number> {
  const task = args[0];
  if (args.length !== 1 || task === undefined || task.startsWith("--"))
    throw new ProofError(PROOF_RUN_USAGE);
  const { root } = resolveSpacedock(o.cwd ?? ".", o.platform, o.home);
  const berth = berthOfTask(root, task);
  if (berth === undefined)
    throw new ProofError(`${task} has no isolated copy on this machine`);
  const p = readProof(join(berth, proofFile(task)), task);
  const { proof } = p;
  const fault =
    proofFault(
      p,
      judgedBy(root, task, o),
      recordedProof(recordsOf(root, o), task),
    ) ?? staleProof(proof, copyState(berth));
  const mismatches = await rerun(
    root,
    p,
    { dir: berth, ...copyState(berth) },
    fault,
    (c) => o.out(ranLine(c)),
    o,
  );
  if (mismatches.length === 0 && fault === undefined) {
    o.out(`the proof of ${task} holds`);
    return 0;
  }
  for (const l of mismatchLines(proof, mismatches))
    o.err(`fleetctl proof: ${l}`);
  o.err(
    `fleetctl proof: the proof of ${task} does not hold${fault === undefined ? "" : `: ${fault}`}`,
  );
  return 1;
}

/** Run one `proof` command; returns the exit code. */
export async function runProofCommand(
  args: string[],
  o: ProofIo,
): Promise<number> {
  try {
    const { berth } = resolveSpacedock(o.cwd ?? ".", o.platform, o.home);
    const running = process.env[PROOF_ENV];
    if (
      berth !== undefined &&
      running?.replaceAll("\\", "/").split("/").pop() === berth
    )
      throw new ProofError("a proof's own command cannot run a proof");
    if (args[0] === "run") return await proofRun(args.slice(1), o);
    if (args[0] === "check") return await proofCheck(args.slice(1), o);
    if (args[0] === "tried") return await recordTried(args.slice(1), o);
    throw new ProofError(PROOF_RUN_USAGE);
  } catch (e) {
    if (
      e instanceof ProofError ||
      e instanceof ReportError ||
      e instanceof PlanError
    ) {
      for (const l of e.message.split("\n"))
        o.err(e.message === PROOF_RUN_USAGE ? l : `fleetctl proof: ${l}`);
      return 1;
    }
    throw e;
  }
}

/** What a Task was reported done with. */
interface Done {
  line: string;
  sha256?: string;
  commit?: string;
  shows?: unknown;
  /** Set when the report was made on another machine: its record on the plan, which is all that is known here. */
  record?: ProofRecord;
}

/**
 * A Task's done report, or undefined when none is known: this machine's ledger, or the record another machine left on
 * the plan (task P29.SS2.SH1.T2) when the ledger has none or an older one, as after a first run here and a second there.
 */
function doneReport(
  records: Records,
  task: string,
  plan: Plan | undefined,
): Done | undefined {
  const here = doneHere(records, task);
  const record = proofRecordOf(plan?.items.find((i) => i.id === task));
  if (record === undefined || (here !== undefined && here.at >= record.at))
    return here;
  // A mark that there is no proof never takes the place of one.
  if (record.none !== undefined && here?.sha256 !== undefined) return here;
  const { sha256, commit, shows } = record;
  return {
    line: "",
    shows,
    record,
    commit,
    ...(sha256 === undefined ? {} : { sha256 }),
  };
}

/** The done report in this machine's ledger: the latest one that carries a proof, else the latest. */
function doneHere(
  records: Records,
  task: string,
): (Done & { at: string }) | undefined {
  const all = records.filter(
    (r) =>
      r.kind === REPORT_KIND &&
      r.actor === `${BERTH_PREFIX}${task}` &&
      r.data?.state === "done",
  );
  const proofOf = (r: Records[number]) =>
    r.data?.proof as
      | { sha256?: unknown; commit?: unknown; shows?: unknown }
      | undefined;
  const last =
    all.filter((r) => typeof proofOf(r)?.sha256 === "string").at(-1) ??
    all.at(-1);
  if (last === undefined) return undefined;
  const { sha256, commit, shows } = proofOf(last) ?? {};
  return {
    at: last.ts,
    line: String(last.data?.line ?? ""),
    shows,
    ...(typeof sha256 === "string" ? { sha256 } : {}),
    ...(typeof commit === "string" ? { commit } : {}),
  };
}

/** How long origin may take to send a Task's branch, which a person's accept waits for. */
const BRANCH_FETCH_MS = 60_000;

/**
 * A Task's branch as origin has it: its head, or why there is none, and whether origin itself said that it has none.
 * `ask`: fetch it now, and take no older copy when that fails; else what the watcher read of origin last.
 */
function originBranch(
  root: string,
  task: string,
  ask: boolean,
): { head?: string; why?: string; gone?: boolean } {
  const name = `${BERTH_BRANCH_PREFIX}${task}`;
  const none = {
    why: `origin has no branch of ${task}, so its proof cannot be run again here`,
    gone: true,
  };
  const failed = ask ? fetchBase(root, name, BRANCH_FETCH_MS) : undefined;
  if (failed !== undefined)
    return /couldn't find remote ref/i.test(failed)
      ? none
      : {
          why: `the branch of ${task} could not be fetched from origin (${failed}), so its proof cannot be run again here`,
        };
  const r = runGitHidden(root, [
    "rev-parse",
    "--verify",
    "--quiet",
    `refs/remotes/origin/${name}^{commit}`,
  ]);
  return r.code === 0 && r.out !== "" ? { head: r.out } : none;
}

const onOriginMain = (root: string, commit: string): boolean =>
  runGitHidden(root, ["merge-base", "--is-ancestor", commit, originBase(root)])
    .code === 0;

/** The build Tasks among `tasks` not known to be reported done with a proof: the First Mate's to look at. */
export function withoutProof(
  root: string,
  tasks: readonly string[],
  o: Pick<ProofIo, "platform" | "home"> = {},
): Set<string> {
  const popts = { platform: o.platform, home: o.home };
  const { records } = readLedger(ledgerPath(root, popts));
  const plan = tasks.length === 0 ? undefined : readPlan(root, popts);
  return new Set(
    tasks.filter((task) => {
      const done = doneReport(records, task, plan);
      return (
        done?.sha256 === undefined &&
        done?.record?.none === undefined &&
        isBuildTask(root, task, lastDispatch(records, task), popts) &&
        !(done !== undefined && quietLoopRun(root, task, records, done.line))
      );
    }),
  );
}

/** What {@link acceptProof} found: whether the accept may go on, and what to say either way. */
export interface AcceptProof {
  ok: boolean;
  lines: string[];
  /** The commit that was looked at: what the accept is given for. */
  commit?: string;
  /** Said in the accept's own line: the proof is not of the usual kind. */
  kind?: string;
  /** The done report is another machine's, so the branch was brought from origin for this. */
  elsewhere?: true;
}

/** A proof's kind in a few words, or undefined for the usual one. */
function kindWords(shows: unknown): string | undefined {
  return shows === "refactor"
    ? "on a refactor's proof: its tests pass before and after, so nothing shows new work"
    : shows === "text"
      ? "on a proof of text: the words are in the documents"
      : undefined;
}

/** The kind of the proof `task` was last reported done with, in a few words; undefined for the usual one. */
export function doneKind(
  root: string,
  task: string,
  o: Pick<ProofIo, "platform" | "home"> = {},
): string | undefined {
  const { records } = readLedger(ledgerPath(root, o));
  return kindWords(doneReport(records, task, readPlan(root, o))?.shows);
}

/**
 * The one rule every accept follows, the First Mate's and the automatic ones: a build Task was reported done with a
 * proof, and that proof is run again on the work as it is now and holds. Nothing here rejects a Task: a proof that does
 * not hold is for the First Mate to judge, who sends it back or passes it with a reason (`override`). The owner's own
 * accept by hand (`owner`) goes on whatever the proof says, with a plain warning.
 *
 *   * `run: true` (`fleetctl task accept`) runs it now. The automatic accepts run while a page is read, so they pass
 *     `run: false`: they go on only when the same proof held on the same commit already, else the Task waits.
 *   * With the isolated copy closed, the branch's own commit is run in a fresh copy: the kept proof's commands, or the
 *     try-it steps when no proof was kept here. When that cannot be done either, the accept is refused.
 *   * Reported done on another machine, the plan's record of the proof is read (task P29.SS2.SH1.T2): origin's branch is
 *     fetched and must be on the proven commit, and the proof is made anew from the record's commands (`fromRecord`).
 *   * A Task that is no build work (a scout, a grilling, a loop's run that found nothing) has no proof: that is said.
 */
export async function acceptProof(
  root: string,
  task: string,
  o: AcceptOptions,
): Promise<AcceptProof> {
  const rules = await rulesGate(root, task, o);
  if (!rules.ok) return rules;
  const p = await acceptOnProof(root, task, o);
  return { ...p, lines: [...rules.lines, ...p.lines] };
}

type AcceptOptions = ProofIo & {
  run: boolean;
  override?: string;
  owner?: boolean;
  /** Another machine that holds the Task's done report. */
  reportedOn?: string;
  /** How the fleet is reached for a skipped test's pass elsewhere; a test puts a stand-in here. */
  fleet?: EverywhereOptions["open"];
  /** The work is proven to be on the default branch (`mergedProof`): a squash, or a branch that is not here, too. */
  merged?: boolean;
};

/** What the accept holds `task` to under the two rules, or undefined when it does not ask them of it. */
function rulesAsked(
  root: string,
  task: string,
  o: Pick<ProofIo, "platform" | "home">,
) {
  const popts = { platform: o.platform, home: o.home };
  const records = recordsOf(root, o);
  const plan = readPlan(root, popts);
  const item = plan?.items.find((i) => i.id === task);
  const done = doneReport(records, task, plan);
  const record = done?.record;
  if (
    item === undefined ||
    !(record?.rules !== undefined || underRules(records, plan, task)) ||
    record?.none !== undefined ||
    !isBuildTask(root, task, lastDispatch(records, task), popts) ||
    (done !== undefined && quietLoopRun(root, task, records, done.line))
  )
    return undefined;
  return { records, item, done, record };
}

/** The commit a Task's tries are held against: its branch, its carrier's, or the one that was reported, once those are gone. */
function triedHead(
  root: string,
  item: PlanItem,
  plan: Plan | undefined,
): string | undefined {
  const ids = [item.id, item.lands_with].filter((t) => t !== undefined);
  return (
    ids.map((t) => branchHead(root, t)).find((h) => h !== undefined) ??
    ids
      .map((t) => proofRecordOf(plan?.items.find((i) => i.id === t))?.commit)
      .find((c) => c !== undefined && c !== "")
  );
}

/**
 * The try-it steps of `task` that no agent but its builder has passed on its head commit; undefined when none are asked.
 */
export function untriedSteps(
  root: string,
  task: string,
  o: Pick<ProofIo, "platform" | "home"> = {},
): { steps: number[]; head?: string } | undefined {
  const asked = rulesAsked(root, task, o);
  if (asked === undefined) return undefined;
  const plan = readPlan(root, { platform: o.platform, home: o.home });
  const head = triedHead(root, asked.item, plan);
  return {
    steps: triedFaults(asked.records, asked.item, head ?? "").missing,
    ...(head === undefined ? {} : { head }),
  };
}

/** How the done report of a Task is judged, for the accept and for `task ready` alike. */
type Verdict =
  /** It goes on, for this reason, with no proof to run. */
  | { passed: string }
  | { refused: string }
  /** There is a proof to hold the work to. `fault` is what is wrong with it already. */
  | {
      stands: Done & { sha256: string };
      p?: ReturnType<typeof readProof>;
      fault?: string;
    };

interface DoneJudged {
  records: Records;
  done?: Done;
  at?: Place;
  onOrigin?: ReturnType<typeof originBranch>;
  verdict: Verdict;
}

function judgeDone(
  root: string,
  task: string,
  o: Pick<AcceptOptions, "platform" | "home" | "merged" | "reportedOn" | "run">,
): DoneJudged {
  const popts = { platform: o.platform, home: o.home };
  const records = recordsOf(root, o);
  const done = doneReport(records, task, readPlan(root, popts));
  const record = done?.record;
  // Another machine's work is what origin has of it: a branch or an isolated copy left here is of an earlier run.
  const berth = record === undefined ? berthOfTask(root, task) : undefined;
  const onOrigin =
    record === undefined ? undefined : originBranch(root, task, o.run);
  const branch = record === undefined ? branchHead(root, task) : onOrigin?.head;
  const at: Place | undefined =
    berth !== undefined
      ? { dir: berth, ...copyState(berth) }
      : branch !== undefined
        ? { dir: root, head: branch, dirty: false, gone: true }
        : undefined;
  return {
    records,
    ...(done === undefined ? {} : { done }),
    ...(at === undefined ? {} : { at }),
    ...(onOrigin === undefined ? {} : { onOrigin }),
    verdict: verdict(),
  };

  function verdict(): Verdict {
    const noBuild = `${task} is no build work, so it has no proof and nothing was run again`;
    if (record?.none !== undefined) {
      if (record.none === "quiet" && (at !== undefined || !onOrigin?.gone)) {
        if (at === undefined) return { refused: onOrigin?.why as string };
        if (!changesNothing(root, newestBase(root), at.head))
          return {
            refused: `${task} was reported done as a run that found nothing, and its branch changes files`,
          };
      }
      return { passed: noBuild };
    }
    if (done?.sha256 === undefined) {
      if (
        !isBuildTask(root, task, lastDispatch(records, task), popts) ||
        (done !== undefined && quietLoopRun(root, task, records, done.line))
      )
        return { passed: noBuild };
      // Reported done before a proof was asked for, and landed: only the owner or the First Mate puts work on
      // origin's default branch, so it was accepted then. A done report without a proof cannot be made any more.
      const landed =
        o.merged === true || (at !== undefined && onOriginMain(root, at.head));
      if (done !== undefined && landed)
        return {
          passed: `${task} was reported done before proofs were asked for, and its work is on ${originBase(root)} already`,
        };
      if (o.reportedOn !== undefined && landed)
        return {
          passed: `${task} was reported done on ${o.reportedOn}, and its work is on ${originBase(root)} already`,
        };
      return {
        refused:
          done === undefined
            ? `${task} is a build Task with no done report on this machine, so nothing shows that it works`
            : `${task} is a build Task that was reported done without a proof, so nothing shows that it works`,
      };
    }
    // Proven, and landed from the machine that has it, which only the owner or the First Mate does.
    if (record !== undefined && o.merged === true)
      return {
        passed: `${task} was reported done on another machine, and its work is on ${originBase(root)} already`,
      };
    if (at === undefined)
      return {
        refused:
          onOrigin?.why ??
          `the branch of ${task} is not on this machine, so its proof cannot be run again here`,
      };
    const stands = { ...done, sha256: done.sha256 };
    let p: ReturnType<typeof readProof> | undefined;
    if (record === undefined)
      try {
        p = readProof(join(at.dir, proofFile(task)), task);
        const fault =
          p.sha256 === done.sha256
            ? proofFault(
                p,
                judgedBy(root, task, o),
                recordedProof(records, task),
              )
            : "the proof is not the one it was reported done with";
        // A file nobody can vouch for is not run.
        if (fault !== undefined && at.gone !== true)
          return { refused: `${fault}: ${proofHelp(task)}` };
        if (fault !== undefined) p = undefined;
      } catch (e) {
        if (!(e instanceof ProofError)) throw e;
        if (at.gone !== true) return { refused: e.message };
      }
    const fault =
      done.commit !== undefined && done.commit !== at.head
        ? `the proof is of commit ${done.commit.slice(0, 7)}, and the branch is on ${at.head.slice(0, 7)}`
        : p === undefined
          ? undefined
          : staleProof(p.proof, at);
    return {
      stands,
      ...(p === undefined ? {} : { p }),
      ...(fault === undefined ? {} : { fault }),
    };
  }
}

/** What an accept would look at of one Task, read from what this machine has: nothing is fetched or run. */
export interface ReadyProof {
  /** Why no done report stands for the head commit; undefined when one does, or none is asked. */
  done?: string;
  /** Why no done report is asked of it. */
  passed?: string;
  /** The Task whose done report and branch stand for this one: its own, or its carrier's. */
  subject: string;
  /** The commit the Task's work is on here. */
  head?: string;
  /** Set when the new tests and the try-it steps are asked: the steps with no pass by another agent. */
  rules?: { untried: number[]; newTests?: string };
}

export function readyProof(
  root: string,
  task: string,
  o: Pick<ProofIo, "platform" | "home"> = {},
): ReadyProof {
  const popts = { platform: o.platform, home: o.home };
  const records = recordsOf(root, o);
  const plan = readPlan(root, popts);
  const carrier = plan?.items.find((i) => i.id === task)?.lands_with;
  // A rider never reported done itself is closed on its carrier's report and branch.
  const subject =
    doneReport(records, task, plan) === undefined && carrier !== undefined
      ? carrier
      : task;
  const j = judgeDone(root, subject, { ...popts, run: false });
  const v = j.verdict;
  const why = "refused" in v ? v.refused : "stands" in v ? v.fault : undefined;
  const untried = untriedSteps(root, task, o);
  const head = j.at?.head ?? untried?.head;
  const newTests =
    untried === undefined ? undefined : newTestsLack(root, subject, j);
  return {
    subject,
    ...(head === undefined ? {} : { head }),
    ...("passed" in v ? { passed: v.passed } : {}),
    ...(why === undefined
      ? {}
      : { done: subject === task ? why : `${why} (it carries ${task})` }),
    ...(untried === undefined
      ? {}
      : {
          rules: {
            untried: untried.steps,
            ...(newTests === undefined ? {} : { newTests }),
          },
        }),
  };
}

/**
 * Why the record the done report was made with does not show that every new test failed without the work: the proof's
 * own list, which the report was held to. Undefined when it does, or when the proof is a refactor's.
 */
function newTestsLack(
  root: string,
  task: string,
  j: DoneJudged,
): string | undefined {
  const v = j.verdict;
  if ("passed" in v) return undefined;
  if ("refused" in v || v.fault !== undefined)
    return "no done report on this commit, so no record of the new tests";
  if (v.stands.shows === "refactor") return undefined;
  if (v.stands.record !== undefined)
    return v.stands.record.rules === undefined
      ? "the report made on another machine keeps no record of the new tests"
      : undefined;
  const dir = j.at?.dir ?? root;
  if (v.p === undefined) return "the record of the new tests is not here";
  const tests = v.p.proof.new_tests;
  if (tests === undefined)
    return "the proof does not say how the new tests end without the work";
  const faults = [
    ...newTestFaults(tests),
    ...skippedFaults(tests, ranKept(dir, v.p.proof.commit)),
  ];
  return faults.length === 0 ? undefined : faults.join("; ");
}

/**
 * The two rules a build Task dispatched with them is held to (src/task-tried.ts): every new test failed without the
 * work, and another agent than its builder tried every step on the head commit. Looked at before the proof, and apart
 * from it: `--proof-override` does not reach it, only the owner's own accept does.
 */
async function rulesGate(
  root: string,
  task: string,
  o: AcceptOptions,
): Promise<AcceptProof> {
  const popts = { platform: o.platform, home: o.home };
  const asked = rulesAsked(root, task, o);
  if (asked === undefined) return { ok: true, lines: [] };
  const { records, item, done, record } = asked;

  const berth = record === undefined ? berthOfTask(root, task) : undefined;
  const head =
    record !== undefined
      ? originBranch(root, task, o.run).head
      : berth !== undefined
        ? copyState(berth).head
        : triedHead(root, item, readPlan(root, popts));
  const faults: string[] = [];
  // Run now, on the commit that is accepted: a test added since the done report is run too.
  if (o.run && head !== undefined && done?.shows !== "refactor")
    try {
      const tests = await newTestsOnMain(
        task,
        berth ?? root,
        head,
        newestBase(root),
      );
      faults.push(...newTestFaults(tests));
      if (tests.some((t) => t.main === "skipped")) {
        // Each machine is asked for its own pass; what has none for this commit is run now.
        const r = await newTestsEverywhere(berth ?? root, {
          commit: head,
          open: o.fleet,
          push: false,
          again: true,
        });
        const skipped = skippedFaults(tests, ranOn(berth ?? root, r));
        if (skipped.length > 0) faults.push(...skipped, ...(r?.lines ?? []));
      }
    } catch (e) {
      if (!(e instanceof ProofError)) throw e;
      faults.push(`the new tests could not be run: ${e.message}`);
    }
  const { missing, notes } = triedFaults(records, item, head ?? "");
  for (const step of missing)
    faults.push(
      `step ${step} of the try-it steps of ${task} has no pass on ${head?.slice(0, 7) ?? "its branch, which is not here"} by an agent other than its builder`,
    );
  if (missing.length > 0)
    faults.push(
      `another agent tries it on real data and records it: fleetctl proof tried ${task} --step <n> --result pass|fail|cannot --on <machine> "<what was seen>"`,
    );
  const given = head === undefined ? {} : { commit: head };
  if (faults.length === 0) return { ok: true, lines: notes, ...given };
  if (o.owner !== true) return { ok: false, lines: faults, ...given };
  await appendEvent(
    root,
    {
      kind: PROOF_PASSED_EVENT,
      actor: "fleetctl",
      data: {
        task,
        why: `${faults.join("; ")}; accepted all the same, by the owner's own hand`,
        ...given,
      },
    },
    popts,
  );
  return {
    ok: true,
    lines: [...notes, ...faults.map((f) => `warning: ${f}`)],
    ...given,
  };
}

async function acceptOnProof(
  root: string,
  task: string,
  o: AcceptOptions,
): Promise<AcceptProof> {
  const popts = { platform: o.platform, home: o.home };
  const { records, done, at, onOrigin, verdict } = judgeDone(root, task, o);
  const record = done?.record;
  const given = {
    ...(at === undefined ? {} : { commit: at.head }),
    ...(record === undefined ? {} : { elsewhere: true as const }),
  };
  const passOver = async (why: string): Promise<AcceptProof> => {
    await appendEvent(
      root,
      {
        kind: PROOF_PASSED_EVENT,
        actor: "fleetctl",
        data: { task, why, ...(at === undefined ? {} : { commit: at.head }) },
      },
      popts,
    );
    return { ok: true, lines: [`warning: ${why}`], ...given };
  };
  /** `kept`: the ledger has it already. */
  const refuse = async (
    lines: string[],
    kept = false,
  ): Promise<AcceptProof> => {
    const why = lines.at(-1) as string;
    const word =
      o.override !== undefined && o.override.trim() !== ""
        ? `accepted all the same: "${o.override.trim()}"`
        : o.owner === true
          ? "accepted all the same, by the owner's own hand"
          : undefined;
    if (word !== undefined) {
      const p = await passOver(`${why}; ${word}`);
      return { ...p, lines: [...lines.slice(0, -1), ...p.lines] };
    }
    if (o.run && !kept && at !== undefined)
      await recordChecked(
        root,
        {
          task,
          ...(done?.sha256 === undefined ? {} : { sha256: done.sha256 }),
          commit: at.head,
          held: false,
          why,
        },
        o,
      );
    return {
      ok: false,
      lines: [
        ...lines,
        `your decision: send it back with fleetctl task reject ${task} "<what is wrong>", or accept it all the same with --proof-override "<why>"`,
      ],
    };
  };

  if ("passed" in verdict) return await passOver(verdict.passed);
  if ("refused" in verdict) return await refuse([verdict.refused]);
  // A proof stands only with a commit to run it on.
  const place = at as Place;
  const proven = verdict.stands;
  let { p, fault } = verdict;

  if (!o.run) {
    if (fault !== undefined) return await refuse([fault]);
    // Nobody but the agent says that it is a refactor, so somebody looks at it.
    if (
      (p === undefined ? proven.shows : proofShows(p.proof.commands)) ===
      "refactor"
    )
      return {
        ok: false,
        lines: [
          `its proof is a refactor's, which the First Mate looks at: fleetctl task accept ${task}`,
        ],
      };
    const checked = records
      .filter(
        (r) =>
          r.kind === PROOF_CHECKED_EVENT &&
          r.data?.task === task &&
          r.data?.sha256 === proven.sha256,
      )
      .at(-1);
    return checked?.data?.held === true && checked.data.commit === place.head
      ? { ok: true, lines: [], ...given }
      : {
          ok: false,
          lines: [
            `its proof has not held in a second run yet: fleetctl task accept ${task} runs it`,
          ],
        };
  }

  const each = (c: ProofCommand) => o.out(`proof: ${ranLine(c)}`);
  try {
    if (record !== undefined) return await fromRecord(record);
    if (p === undefined) return await fromSteps();
    const mismatches = await rerun(root, p, place, fault, each, o);
    for (const n of p.proof.not_run) o.out(`proof: ${notRunLine(n)}`);
    if (!p.proof.commands.some((c) => c.step !== undefined)) o.out(NO_STEP_RUN);
    if (mismatches.length === 0 && fault === undefined) {
      const kind = kindWords(proofShows(p.proof.commands));
      return {
        ok: true,
        lines: [],
        ...given,
        ...(kind === undefined ? {} : { kind }),
      };
    }
    return await refuse(
      [
        ...mismatchLines(p.proof, mismatches),
        fault ?? "the proof does not hold",
      ],
      true,
    );
  } catch (e) {
    if (!(e instanceof ProofError)) throw e;
    return await refuse([
      `the proof of ${task} could not be run again: ${e.message}`,
    ]);
  }

  /** The isolated copy is closed and no proof was kept here: the try-it steps say whether the branch works. */
  async function fromSteps(): Promise<AcceptProof> {
    const { commands } = tryItCommands(judgedBy(root, task, o), task);
    if (commands.length === 0)
      return await refuse([
        `the isolated copy of ${task} is closed, its proof is not on this machine, and its try-it steps name no command that can run here, so nothing can show that it works`,
      ]);
    return await madeAnew(commands);
  }

  /**
   * The proof was made on another machine. Its commands come from the plan, which any machine writes, so they are taken
   * as `fleetctl proof run` takes them: a step only when the Task's try-it steps name it, any other only when it tests
   * something, and all of them only when they read or test. Then the proof is made anew, the default branch included.
   */
  async function fromRecord(r: ProofRecord): Promise<AcceptProof> {
    if (fault !== undefined) return await refuse([fault]);
    freshenOrigin(root);
    if (r.commands === undefined) {
      o.out(
        "proof: its commands did not fit in the plan, so the try-it steps are run",
      );
      return await fromSteps();
    }
    const steps = tryItCommands(judgedBy(root, task, o), task).commands;
    const list = r.commands.map(({ command }) => ({
      ...steps.find((s) => s.command === command),
      command,
    }));
    for (const c of list) {
      const why =
        whyNotRun(c.command) ??
        (c.step === undefined && !isTestCommand(c.command)
          ? "it is no try-it step, and it ends well whatever the work is"
          : undefined);
      if (why !== undefined)
        return await refuse([
          `\`${redactSecrets(c.command)}\` of the proof cannot be run here: ${why}`,
        ]);
    }
    const told = new Set([...list, ...(r.not_run ?? [])].map((c) => c.command));
    const left = steps.find((s) => !told.has(s.command));
    if (left !== undefined)
      return await refuse([
        `the proof leaves out step ${left.step} of the try-it steps, \`${left.command}\``,
      ]);
    const made = await madeAnew(list);
    for (const x of r.not_run ?? []) o.out(`proof: ${notRunLine(x)}`);
    if (!list.some((c) => c.step !== undefined)) o.out(NO_STEP_RUN);
    return made;
  }

  /** Make the proof again on the branch's commit, the run on the default branch included, and accept what it shows. */
  async function madeAnew(
    commands: { step?: number; command: string }[],
  ): Promise<AcceptProof> {
    const head = (at as Place).head;
    const ran = await prove(task, root, head, newestBase(root), commands, {
      each,
      refactor: record !== undefined && done?.shows === "refactor",
    });
    const bad = ran.filter((c) => c.exit !== 0);
    const why =
      bad[0] !== undefined
        ? `\`${bad[0].command}\` ended with exit ${bad[0].exit} on ${head.slice(0, 7)}`
        : (fault ??
          (ran.some((c) => c.counts === true) ? undefined : NOTHING_SHOWN));
    if (why !== undefined)
      return await refuse([
        ...bad.flatMap((c) => [
          `\`${c.command}\` ended with exit ${c.exit}:`,
          ...c.output.split("\n").map((l) => `    ${l}`),
        ]),
        why,
      ]);
    const shows = proofShows(ran);
    if (shows === "text" || shows === "refactor")
      o.out(`proof: ${KINDS[shows]}`);
    await recordChecked(
      root,
      {
        task,
        sha256: done?.sha256,
        commit: head,
        held: true,
        ...(shows === undefined ? {} : { shows }),
      },
      o,
    );
    const kind = kindWords(shows);
    return {
      ok: true,
      lines: [],
      ...given,
      ...(kind === undefined ? {} : { kind }),
    };
  }
}
