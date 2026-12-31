// Try-it steps must be runnable, or marked by eye with a picture (task P32.SS1.SH2.T2). At `fleetctl task add` every
// try-it step names a command the proof can run, or says "by eye in the window". A step marked by eye needs a picture
// of it on the commit that is reported done: `fleetctl proof run --picture <step>=<file>` keeps it beside the proof,
// and `fleetctl report done` is refused while a step has neither. A Task added before this rule carries no mark of it
// (`TRY_CHECKED_KEY`) and is only warned.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { runGitHidden } from "./git-run.ts";
import {
  type Judged,
  judgedSteps,
  type Proof,
  ProofError,
  type ProofPicture,
  proofFile,
  tryItCommands,
} from "./proof.ts";

const BY_EYE = /\bby eye in the window\b/i;
const pictureFlag = (step: number) => `--picture ${step}=<file>`;
const sha256Of = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** The steps marked by eye. */
export function byEyeSteps(by: Judged): number[] {
  return judgedSteps(by)
    .filter((s) => BY_EYE.test(s.text))
    .map((s) => s.step);
}

/** The steps that neither name a command the proof can run nor are marked by eye, each with why. */
export function unprovableSteps(
  by: Judged,
  task: string,
): { step: number; why: string }[] {
  const { commands, notRun } = tryItCommands(by, task);
  const ran = new Set(commands.map((c) => c.step));
  const eyes = new Set(byEyeSteps(by));
  return judgedSteps(by)
    .filter((s) => !ran.has(s.step) && !eyes.has(s.step))
    .map(({ step }) => ({
      step,
      why: notRun.find((n) => n.step === step)?.why ?? "it names no command",
    }));
}

const WRITE =
  'Write the command in backticks, as in `bun test test/x.test.ts` (only commands that read or test are run; a step that shows a refusal is `! <command>`), or, for a step only a person can see, write "by eye in the window" in it: it then needs a picture of that step';

/**
 * Why `task add` does not take this description, or `task prepare` and `plan tickets` these steps; or undefined.
 * With no `task` yet, any id stands in for `<task>` in a command.
 */
export function addRefusal(by: Judged, task = "T1"): string | undefined {
  const bad = unprovableSteps(by, task);
  if (bad.length === 0) return undefined;
  return [
    ...bad.map(
      (b) =>
        `step ${b.step} of the Try it steps names no command the proof can run (${b.why})`,
    ),
    WRITE,
  ].join("\n");
}

/** Why the steps of a done report are not all covered: a step with neither, or one by eye with no picture. */
export function doneFaults(by: Judged, proof: Proof, berth: string): string[] {
  const faults = unprovableSteps(by, proof.task).map(
    (b) =>
      `step ${b.step} of the try-it steps names no command the proof can run and is not marked "by eye in the window"`,
  );
  for (const step of byEyeSteps(by)) {
    const p = proof.pictures?.find((x) => x.step === step);
    const file = p === undefined ? undefined : join(berth, p.file);
    if (
      p === undefined ||
      file === undefined ||
      !existsSync(file) ||
      sha256Of(file) !== p.sha256
    )
      faults.push(
        `step ${step} is by eye in the window and the proof has no picture of it: run fleetctl proof run ${pictureFlag(step)}`,
      );
  }
  return faults;
}

/** The first bytes of a PNG, a JPEG, a GIF or a WebP. */
function isPicture(file: string): boolean {
  const head = readFileSync(file).subarray(0, 12).toString("latin1");
  return (
    head.startsWith("\x89PNG\r\n\x1a\n") ||
    head.startsWith("\xff\xd8\xff") ||
    /^GIF8[79]a/.test(head) ||
    /^RIFF[\s\S]{4}WEBP/.test(head)
  );
}

/**
 * The pictures named with `--picture <step>=<file>`, checked before anything runs: each is of a step marked by eye,
 * is a picture, and is no older than the commit it is to show. Returns what keeps them: copies them into the isolated
 * copy beside the proof.
 */
export function takePictures(
  by: Judged,
  task: string,
  berth: string,
  commit: string,
  named: readonly string[],
  cwd: string,
): () => ProofPicture[] {
  const eyes = new Set(byEyeSteps(by));
  const made = Number(
    runGitHidden(berth, ["show", "-s", "--format=%ct", commit]).out.trim(),
  );
  const taken = new Map<number, string>();
  for (const value of named) {
    const m = /^(\d{1,2})=(.+)$/.exec(value);
    if (m === null)
      throw new ProofError("--picture is <step>=<file>, as in 2=shot.png");
    const step = Number(m[1]);
    const from = resolve(cwd, m[2] as string);
    if (!eyes.has(step))
      throw new ProofError(
        `step ${step} is not marked by eye in the window, so it takes no picture`,
      );
    if (!existsSync(from) || !statSync(from).isFile())
      throw new ProofError(`there is no file ${from}`);
    if (!isPicture(from))
      throw new ProofError(`${from} is not a PNG, JPEG, GIF or WebP picture`);
    if (Math.floor(statSync(from).mtimeMs / 1000) < made)
      throw new ProofError(
        `${from} is older than the commit ${commit.slice(0, 7)}, so it does not show it: take it again`,
      );
    taken.set(step, from);
  }
  return () =>
    [...taken].map(([step, from]) => {
      const file = `${dirname(proofFile(task))}/${task}/step-${step}${extname(from).toLowerCase()}`;
      const to = join(berth, file);
      mkdirSync(dirname(to), { recursive: true });
      if (resolve(to) !== from) copyFileSync(from, to);
      return { step, file, sha256: sha256Of(to) };
    });
}

/** What `proof run` says of the steps by eye that have no picture yet. */
export function missingPictures(by: Judged, proof: Proof): string[] {
  return byEyeSteps(by)
    .filter((step) => !proof.pictures?.some((p) => p.step === step))
    .map(
      (step) =>
        `step ${step} is by eye in the window and has no picture: report done needs one, so run fleetctl proof run again with ${pictureFlag(step).replace("<file>", "<file of this commit>")}`,
    );
}
