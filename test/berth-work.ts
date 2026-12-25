// A test's stand-in for a Commander's build (task P10.SS1.SH1.T189): a build Task's done report is refused
// while its berth branch changes no file, so a fixture that reports done commits one file first.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { proofFile, writeProof } from "../src/proof.ts";

/** Write the proof a build Task's done report needs (task P29.SS2.SH1.T1); returns what `--proof` takes. */
export function proveBerth(berth: string): string {
  const task = basename(berth).replace(/^cmd-/, "");
  writeProof(
    berth,
    task,
    [{ command: "git --version", exit: 0, output: "" }],
    [],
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
