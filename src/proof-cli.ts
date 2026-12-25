// `fleetctl proof run [--task <id>] [--command "<command>"]...` and `fleetctl proof check <task>`, and the check
// `fleetctl task accept` makes first (task P29.SS2.SH1.T1). The proof itself is src/proof.ts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
import { sendInbox } from "./inbox.ts";
import { worktreeOf } from "./land-worker.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { findItem, PlanError, readPlan, rejectItem } from "./plan-store.ts";
import {
  type NotRun,
  ownTaskCommand,
  PROOF_ENV,
  type Proof,
  type ProofCommand,
  ProofError,
  proofFile,
  readProof,
  runCommands,
  tryItCommands,
  writeProof,
} from "./proof.ts";
import {
  MAX_LINE,
  REPORT_KIND,
  ReportError,
  resolveSpacedock,
} from "./report.ts";

export const PROOF_RUN_USAGE = [
  'Usage: fleetctl proof run [--task <id>] [--command "<command>"]...',
  "       fleetctl proof check <task>",
].join("\n");

/** The ledger kind of a proof that did not hold when `task accept` ran it again. */
export const PROOF_FAILED_EVENT = "task.proof_failed";

export interface ProofIo {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  platform?: Platform;
  home?: string;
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

/** Run a proof's commands again in the isolated copy. */
async function rerun(
  proof: Proof,
  berth: string,
  each: (c: ProofCommand) => void,
): Promise<Mismatch[]> {
  const now = await runCommands(proof.task, berth, proof.commands, each);
  return proof.commands.flatMap((was, i) => {
    const c = now[i] as ProofCommand;
    return c.exit === was.exit ? [] : [{ was, now: c }];
  });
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

const ranLine = (c: ProofCommand) => `ran \`${c.command}\`: exit ${c.exit}`;

async function proofRun(args: string[], o: ProofIo): Promise<number> {
  const named: string[] = [];
  let task: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const m = /^--(task|command)(?:=([\s\S]*))?$/.exec(args[i] as string);
    const value = m === null ? undefined : (m[2] ?? args[++i]);
    if (m === null || value === undefined || value.trim() === "")
      throw new ProofError(PROOF_RUN_USAGE);
    if (m[1] === "task") task = value;
    else named.push(value.trim());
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
    const why = ownTaskCommand(c);
    if (why !== undefined)
      throw new ProofError(`\`${c}\` cannot be part of a proof: ${why}`);
  }
  const plan = readPlan(root, { platform: o.platform, home: o.home });
  let desc = "";
  try {
    if (plan !== undefined) desc = findItem(plan, task).desc;
  } catch (e) {
    // Not in the plan: only --command can say what proves it.
    if (!(e instanceof PlanError)) throw e;
  }
  const found = tryItCommands(desc, task);
  const list =
    named.length > 0 ? named.map((command) => ({ command })) : found.commands;
  const notRun: NotRun[] = [
    ...(named.length > 0
      ? found.commands
          .filter((c) => !named.includes(c.command))
          .map((c) => ({ ...c, why: "--command named what to run instead" }))
      : []),
    ...found.notRun,
  ];
  if (list.length === 0) {
    for (const n of notRun) o.err(`fleetctl proof: ${notRunLine(n)}`);
    throw new ProofError(
      `the try-it steps of ${task} name no command that can run here; name what proves it: fleetctl proof run --command "<command>"`,
    );
  }
  const commands = await runCommands(task, berth, list, (c) =>
    o.out(ranLine(c)),
  );
  for (const n of notRun) o.out(notRunLine(n));
  writeProof(berth, task, commands, notRun);
  const bad = commands.filter((c) => c.exit !== 0).length;
  o.out(
    `wrote ${proofFile(task)}: ${commands.length} command${commands.length === 1 ? "" : "s"}, ${bad === 0 ? "all with exit 0" : `${bad} with an exit code other than 0; go on only if the steps say so`}`,
  );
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
  const proof = readProof(join(berth, proofFile(task)), task);
  const mismatches = await rerun(proof, berth, (c) => o.out(ranLine(c)));
  if (mismatches.length === 0) {
    o.out(`the proof of ${task} holds`);
    return 0;
  }
  for (const l of mismatchLines(proof, mismatches))
    o.err(`fleetctl proof: ${l}`);
  o.err(`fleetctl proof: the proof of ${task} does not hold`);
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

/** Whether the Task's latest done report came with a proof. */
function reportedWithProof(root: string, task: string, o: ProofIo): boolean {
  const { records } = readLedger(
    ledgerPath(root, { platform: o.platform, home: o.home }),
  );
  const done = records.filter(
    (r) =>
      r.kind === REPORT_KIND &&
      r.actor === `${BERTH_PREFIX}${task}` &&
      r.data?.state === "done",
  );
  return done.at(-1)?.data?.proof !== undefined;
}

/**
 * What `fleetctl task accept` does first: run the Task's proof again. True when the accept may go on. A command
 * that ends otherwise refuses the accept and rejects the Task, both outputs shown. A Task reported done before
 * there were proofs (or with none to give, a scout) passes; so does one whose isolated copy is not on this machine,
 * and that is said, since nothing here could run it.
 */
export async function proofHolds(
  root: string,
  task: string,
  o: ProofIo,
): Promise<boolean> {
  const popts = { platform: o.platform, home: o.home };
  const say = (l: string) => o.err(`fleetctl task: ${l}`);
  const berth = berthOfTask(root, task);
  const expected = reportedWithProof(root, task, o);
  if (berth === undefined) {
    if (expected)
      say(
        `warning: the proof of ${task} was not run again: its isolated copy is not on this machine`,
      );
    return true;
  }
  const file = join(berth, proofFile(task));
  if (!expected && !existsSync(file)) return true;
  let proof: Proof;
  try {
    proof = readProof(file, task);
  } catch (e) {
    if (!(e instanceof ProofError)) throw e;
    say(`not accepted: ${e.message}`);
    return false;
  }
  const mismatches = await rerun(proof, berth, (c) =>
    o.out(`proof: ${ranLine(c)}`),
  );
  for (const n of proof.not_run) o.out(`proof: ${notRunLine(n)}`);
  const first = mismatches[0];
  if (first === undefined) return true;
  for (const l of mismatchLines(proof, mismatches)) say(l);
  const words =
    `rejected by fleetctl task accept: your proof does not hold. \`${first.was.command}\` ended with exit ${first.now.exit}, not ${first.was.exit}${mismatches.length > 1 ? `, and ${mismatches.length - 1} more` : ""}. See both outputs with fleetctl proof check ${task}; put it right, run fleetctl proof run and report done again.`.replace(
      /\s+/g,
      " ",
    );
  await rejectItem(root, task, popts);
  try {
    await sendInbox(root, task, words.slice(0, MAX_LINE), popts);
  } catch (e) {
    say(`warning: the agent was not told: ${(e as Error).message}`);
  }
  try {
    await appendEvent(
      root,
      {
        kind: PROOF_FAILED_EVENT,
        actor: "fleetctl",
        data: {
          task,
          commands: mismatches.map((m) => ({
            command: m.was.command,
            was: m.was.exit,
            now: m.now.exit,
          })),
        },
      },
      popts,
    );
  } catch {
    // The rejection stands without its ledger record.
  }
  say(`not accepted: the proof does not hold; rejected ${task}`);
  return false;
}
