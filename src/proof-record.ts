// What a done report's proof leaves on its Task (task P29.SS2.SH1.T2). The ledger and the proof file stay on the machine
// the agent ran on; the plan travels. So a short record of the proof is a key of the Task's `detail`, and an accept on
// another machine reads it there and runs the same commands again on origin's branch (src/proof-cli.ts). Another machine
// wrote it, so it says only what to run: that the work is there, the run itself must show.
// This file reads and writes plan items only: no git, no ledger.
import type { PlanItem } from "./plan-store.ts";
import { type NotRun, type Proof, proofShows, type Shows } from "./proof.ts";
import { holdsSecret, redactSecrets } from "./secrets-check.ts";

/** `detail` of a Task: its proof's record, as JSON ({@link ProofRecord}), at most {@link MAX_PROOF_RECORD} bytes. */
export const PROOF_KEY = "proof";
export const MAX_PROOF_RECORD = 4 * 1024;

export interface ProofRecord {
  /** When it was reported done. First in the text, where a merge of two plans finds it (src/plan-merge.ts). */
  at: string;
  /** The commit it was reported done on. */
  commit: string;
  /** The hash of the proof file on the machine that made it. */
  sha256?: string;
  shows?: Shows;
  /** What to run again; never what it printed. */
  commands?: { step?: number; command: string }[];
  not_run?: NotRun[];
  /** The commands did not fit, so the try-it steps are run instead. */
  cut?: true;
  /** Reported done without a proof: a scout or a written report (`not-build`), or a loop's run that found nothing. */
  none?: "not-build" | "quiet";
  /** The Task is held to the two newer rules (src/task-tried.ts): an accept elsewhere has no dispatch record of it. */
  rules?: 1;
}

/** The record of a proof that was reported done at `at`. */
export function proofRecord(
  p: { proof: Proof; sha256: string },
  at: string,
): ProofRecord {
  const { commit, commands, not_run } = p.proof;
  const shows = proofShows(commands);
  const short: ProofRecord = {
    at,
    commit,
    sha256: p.sha256,
    ...(shows === undefined ? {} : { shows }),
    ...(p.proof.rules === undefined ? {} : { rules: p.proof.rules }),
  };
  const full: ProofRecord = {
    ...short,
    // Redacted, a command would be another command: one with a secret is left out whole.
    commands: commands
      .filter((c) => !holdsSecret(c.command))
      .map(({ step, command }) => ({
        ...(step === undefined ? {} : { step }),
        command,
      })),
    not_run: not_run.map((n) => ({
      ...n,
      ...(n.command === undefined ? {} : { command: redactSecrets(n.command) }),
      why: redactSecrets(n.why),
    })),
  };
  return Buffer.byteLength(JSON.stringify(full)) <= MAX_PROOF_RECORD
    ? full
    : { ...short, cut: true };
}

const isList = (v: unknown, text: "command" | "why"): boolean =>
  v === undefined ||
  (Array.isArray(v) &&
    v.every(
      (c) =>
        typeof c?.[text] === "string" &&
        (c.step === undefined || Number.isInteger(c.step)),
    ));

/** A Task's proof record, or undefined when it has none that can be read. */
export function proofRecordOf(
  item: PlanItem | undefined,
): ProofRecord | undefined {
  const v = item?.detail?.[PROOF_KEY];
  if (typeof v !== "string") return undefined;
  try {
    const r = JSON.parse(v) as ProofRecord | null;
    return typeof r?.at === "string" &&
      typeof r.commit === "string" &&
      (typeof r.sha256 === "string" ||
        r.none === "quiet" ||
        r.none === "not-build") &&
      isList(r.commands, "command") &&
      isList(r.not_run, "why")
      ? r
      : undefined;
  } catch {
    return undefined;
  }
}

export const withProofRecord = (
  item: PlanItem,
  record: ProofRecord,
): PlanItem => ({
  ...item,
  detail: { ...(item.detail ?? {}), [PROOF_KEY]: JSON.stringify(record) },
  detail_sources: { ...(item.detail_sources ?? {}), [PROOF_KEY]: "recorded" },
});
