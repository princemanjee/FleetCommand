// `fleetctl proof run [--task <id>] [--command "<command>"]...` and `fleetctl proof check <task>`, and the check every
// accept makes first (`acceptProof`, task P29.SS2.SH1.T1). The proof itself is src/proof.ts.
import { join } from "node:path";
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX } from "./berth.ts";
import { worktreeOf } from "./land-worker.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { findItem, PlanError, readPlan } from "./plan-store.ts";
import {
  copyState,
  isTestCommand,
  type NotRun,
  PROOF_ENV,
  PROOF_RUN_EVENT,
  type Proof,
  type ProofCommand,
  ProofError,
  proofFault,
  proofFile,
  proofHelp,
  readProof,
  recordedProof,
  runCommands,
  staleProof,
  TIMED_OUT,
  tryItCommands,
  whyNotRun,
  writeProof,
} from "./proof.ts";
import { REPORT_KIND, ReportError, resolveSpacedock } from "./report.ts";
import { redactSecrets } from "./secrets-check.ts";

export const PROOF_RUN_USAGE = [
  'Usage: fleetctl proof run [--task <id>] [--command "<command>"]...',
  "       fleetctl proof check <task>",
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

/** The Task's description now, or "" when it is not in the plan. */
function descOf(root: string, task: string, o: ProofIo): string {
  const plan = readPlan(root, { platform: o.platform, home: o.home });
  try {
    return plan === undefined ? "" : findItem(plan, task).desc;
  } catch (e) {
    if (e instanceof PlanError) return "";
    throw e;
  }
}

type Records = ReturnType<typeof readLedger>["records"];
const recordsOf = (root: string, o: ProofIo): Records =>
  readLedger(ledgerPath(root, { platform: o.platform, home: o.home })).records;

/** Run a proof's commands again, each in the state the isolated copy is in now, and record how it went. */
async function rerun(
  root: string,
  p: { proof: Proof; sha256: string },
  berth: string,
  each: (c: ProofCommand) => void,
  o: ProofIo,
): Promise<Mismatch[]> {
  const { proof, sha256 } = p;
  const at = copyState(berth);
  const now = await runCommands(proof.task, berth, proof.commands, {
    each,
    uncommitted: true,
  });
  const mismatches = proof.commands.flatMap((was, i) => {
    const c = now[i] as ProofCommand;
    return c.exit === was.exit ? [] : [{ was, now: c }];
  });
  await appendEvent(
    root,
    {
      kind: PROOF_CHECKED_EVENT,
      actor: "fleetctl",
      data: {
        task: proof.task,
        sha256,
        commit: at.head,
        held: mismatches.length === 0 && !at.dirty,
        failed: mismatches.map((m) => ({
          command: m.was.command,
          was: m.was.exit,
          now: m.now.exit,
        })),
      },
    },
    { platform: o.platform, home: o.home },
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
  const found = tryItCommands(descOf(root, task, o), task);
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
  const ran = await runCommands(task, berth, list, {
    each: (c) => o.out(ranLine(c)),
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
  const { proof, sha256 } = writeProof(berth, task, commands, notRun);
  await appendEvent(
    root,
    {
      kind: PROOF_RUN_EVENT,
      actor: `${BERTH_PREFIX}${task}`,
      data: { task, sha256, commit: proof.commit, commands: commands.length },
    },
    { platform: o.platform, home: o.home },
  );
  const bad = commands.filter((c) => c.exit !== 0);
  if (bad.length > 0) {
    for (const c of bad)
      for (const l of [`\`${c.command}\` ended with exit ${c.exit}:`, c.output])
        o.err(`fleetctl proof: ${l}`);
    throw new ProofError(
      "this proof does not pass, so report done will not take it. Put it right, or write a step that shows a refusal as `! <command>`",
    );
  }
  o.out(
    `wrote ${proofFile(task)}: ${commands.length} command${commands.length === 1 ? "" : "s"} on ${proof.commit.slice(0, 7)}, all with exit 0`,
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
  const p = readProof(join(berth, proofFile(task)), task);
  const { proof } = p;
  const fault =
    proofFault(
      p,
      descOf(root, task, o),
      recordedProof(recordsOf(root, o), task),
    ) ?? staleProof(proof, berth);
  const mismatches = await rerun(root, p, berth, (c) => o.out(ranLine(c)), o);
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

/** What the Task's latest done report says of its proof: the hash, or undefined with none. */
function reportedProof(records: Records, task: string): string | undefined {
  const done = records
    .filter(
      (r) =>
        r.kind === REPORT_KIND &&
        r.actor === `${BERTH_PREFIX}${task}` &&
        r.data?.state === "done",
    )
    .at(-1);
  const p = done?.data?.proof as { sha256?: unknown } | undefined;
  return typeof p?.sha256 === "string" ? p.sha256 : undefined;
}

/** What {@link acceptProof} found: whether the accept may go on, and what to say either way. */
export interface AcceptProof {
  ok: boolean;
  lines: string[];
}

/**
 * The one rule every accept follows, the owner's, the First Mate's and the automatic ones: the proof a Task was
 * reported done with is run again and must hold. Nothing here rejects a Task: a proof that does not hold is for the
 * First Mate to judge, who sends it back or passes it with a reason (`override`).
 *
 *   * `run: true` (`fleetctl task accept`) runs it now. The automatic accepts run while a page is read, so they pass
 *     `run: false`: they go on only when the same proof held on the same commit already, else the Task waits.
 *   * With no proof on record (a scout, a Task reported done before there were proofs), or no isolated copy on this
 *     machine, nothing can be run again. The accept goes on, and that is said and kept in the ledger.
 */
export async function acceptProof(
  root: string,
  task: string,
  o: ProofIo & { run: boolean; override?: string },
): Promise<AcceptProof> {
  const passOver = async (why: string): Promise<AcceptProof> => {
    await appendEvent(
      root,
      { kind: PROOF_PASSED_EVENT, actor: "fleetctl", data: { task, why } },
      { platform: o.platform, home: o.home },
    );
    return { ok: true, lines: [`warning: ${why}`] };
  };
  const records = recordsOf(root, o);
  const reported = reportedProof(records, task);
  if (reported === undefined)
    return await passOver(
      `${task} has no proof on record, so nothing was run again`,
    );
  const refuse = async (lines: string[]): Promise<AcceptProof> => {
    const why = lines.at(-1) as string;
    if (o.override !== undefined && o.override.trim() !== "") {
      const p = await passOver(
        `${why}; accepted all the same: "${o.override.trim()}"`,
      );
      return { ok: true, lines: [...lines.slice(0, -1), ...p.lines] };
    }
    return {
      ok: false,
      lines: [
        ...lines,
        `your decision: send it back with fleetctl task reject ${task} "<what is wrong>", or accept it all the same with --proof-override "<why>"`,
      ],
    };
  };
  const berth = berthOfTask(root, task);
  const checked = records
    .filter(
      (r) =>
        r.kind === PROOF_CHECKED_EVENT &&
        r.data?.task === task &&
        r.data?.sha256 === reported,
    )
    .at(-1);
  if (berth === undefined)
    return checked?.data?.held === true
      ? { ok: true, lines: [] }
      : await passOver(
          `the proof of ${task} was not run again: its isolated copy is not on this machine`,
        );
  let p: ReturnType<typeof readProof>;
  let fault: string | undefined;
  try {
    p = readProof(join(berth, proofFile(task)), task);
    fault =
      p.sha256 === reported
        ? proofFault(p, descOf(root, task, o), recordedProof(records, task))
        : "the proof is not the one it was reported done with";
    // A file nobody can vouch for is not run.
    if (fault !== undefined)
      return await refuse([`${fault}: ${proofHelp(task)}`]);
    fault = staleProof(p.proof, berth);
  } catch (e) {
    if (!(e instanceof ProofError)) throw e;
    return await refuse([e.message]);
  }
  if (!o.run) {
    if (fault !== undefined) return await refuse([fault]);
    return checked?.data?.held === true &&
      checked.data.commit === p.proof.commit
      ? { ok: true, lines: [] }
      : {
          ok: false,
          lines: [
            `its proof has not held in a second run yet: fleetctl task accept ${task} runs it`,
          ],
        };
  }
  const mismatches = await rerun(
    root,
    p,
    berth,
    (c) => o.out(`proof: ${ranLine(c)}`),
    o,
  );
  for (const n of p.proof.not_run) o.out(`proof: ${notRunLine(n)}`);
  if (!p.proof.commands.some((c) => c.step !== undefined))
    o.out(
      "proof: none of the try-it steps could be run; the agent named these commands itself",
    );
  if (mismatches.length === 0 && fault === undefined)
    return { ok: true, lines: [] };
  return await refuse([
    ...mismatchLines(p.proof, mismatches),
    fault ?? "the proof does not hold",
  ]);
}
