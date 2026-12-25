// A test's stand-in for a Commander's build (task P10.SS1.SH1.T189): a build Task's done report is refused
// while its berth branch changes no file, so a fixture that reports done commits one file first.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { appendEvent } from "../src/ledger.ts";
import {
  PROOF_RUN_EVENT,
  type ProofCommand,
  proofFile,
  writeProof,
} from "../src/proof.ts";
import { resolveSpacedock } from "../src/report.ts";

/**
 * Write the proof a build Task's done report needs (task P29.SS2.SH1.T1), as `fleetctl proof run` leaves it, without
 * running anything: for tests that are not about the proof. Returns what `--proof` takes.
 */
export async function proveBerth(berth: string): Promise<string> {
  const task = basename(berth).replace(/^cmd-/, "");
  const ran: ProofCommand = {
    command: "git cat-file -e HEAD",
    exit: 0,
    output: "",
    main: 1,
    counts: true,
  };
  const { proof, sha256 } = writeProof(berth, task, [ran], []);
  await appendEvent(
    resolveSpacedock(berth).root,
    {
      kind: PROOF_RUN_EVENT,
      data: { task, sha256, commit: proof.commit, commands: 1, passes: true },
    },
    { mirrorDir: null },
  );
  return proofFile(task);
}

/** Write and commit one file in the berth. Throws when git refuses. */
export function commitBerthWork(berth: string, name = "work.txt"): void {
  writeFileSync(join(berth, name), "built\n");
  for (const args of [
    ["add", name],
    [
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "--no-gpg-sign",
      "-m",
      "work",
    ],
  ]) {
    const r = spawnSync("git", args, {
      cwd: berth,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_COUNT: "0" },
    });
    if (r.status !== 0)
      throw new Error(`git ${args.join(" ")} in ${berth}: ${r.stderr}`);
  }
}
