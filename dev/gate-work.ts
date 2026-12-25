// The stand-in work a gate's Commander commits before it reports done (task P10.SS1.SH1.T189): a build
// Task's done report is refused while its branch changes no file, so a gate run builds one file first.
// Standard library only.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The commands a gate's Commander ends with: its proof, then the done report that needs it (task P29.SS2.SH1.T1). */
export function gateDone(task: string, line: string): [string[], string[]] {
  return [
    ["proof", "run", "--command", `bun test ./gate-work/${task}.test.ts`],
    ["report", "done", line, "--proof", `.fleet/proof/${task}.json`],
  ];
}

/**
 * Write and commit one file in the berth, as a Commander's build would, and keep that commit on a branch of its
 * own (`gate-kept/<task>`), so the gate's teardown, which refuses to drop unmerged work, finds it kept.
 * Throws when git refuses.
 */
export function commitGateWork(berth: string, task: string): void {
  mkdirSync(join(berth, "gate-work"), { recursive: true });
  const file = join("gate-work", `${task}.txt`);
  writeFileSync(join(berth, file), `stand-in work for ${task}\n`);
  // And a test of it, which its proof runs: it fails without the work (task P29.SS2.SH1.T1).
  const check = join("gate-work", `${task}.test.ts`);
  writeFileSync(
    join(berth, check),
    `import { expect, test } from "bun:test";\nimport { existsSync } from "node:fs";\ntest("the stand-in work is there", () =>\n  expect(existsSync(\`\${import.meta.dir}/${task}.txt\`)).toBe(true));\n`,
  );
  for (const args of [
    ["add", file, check],
    [
      "-c",
      "user.name=gate",
      "-c",
      "user.email=gate@example.invalid",
      "commit",
      "-q",
      "--no-gpg-sign",
      "-m",
      `Stand-in work for ${task}`,
    ],
    ["branch", "-f", `gate-kept/${task}`, "HEAD"],
  ]) {
    const r = spawnSync("git", args, {
      cwd: berth,
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.status !== 0)
      throw new Error(`git ${args.join(" ")} in ${berth}: ${r.stderr}`);
  }
}
