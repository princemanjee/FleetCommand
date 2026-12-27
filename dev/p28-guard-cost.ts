// Task P28.SS2.SH1.T2: what the level guard costs per tool call on this machine, and that it refuses when it
// runs into its time limit. It runs the real hook line of a Captain's launch through bash, as Claude Code does,
// on a throwaway repository with a fleet home of its own; no core, no model, nothing of the owner's is touched.
//   bun dev/p28-guard-cost.ts [--runs <n>] [--program <fleetctl>]   (default 12 runs; about half a minute)
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HOOK_LIMIT_S, levelHookSettings } from "../src/level-template.ts";

const args = process.argv.slice(2);
const value = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const runs = Number(value("--runs") ?? "12");
const named = value("--program");
const program =
  named === undefined
    ? [process.execPath, resolve(import.meta.dir, "..", "src", "cli.ts")]
    : [named];
const bash =
  process.platform === "win32"
    ? "C:\\Program Files\\Git\\bin\\bash.exe"
    : "/bin/bash";
if (!existsSync(bash)) throw new Error(`no bash at ${bash}`);

const base = mkdtempSync(join(tmpdir(), "fc-guard-cost-"));
try {
  const repo = join(base, "repo");
  const home = join(base, "home");
  mkdirSync(repo);
  mkdirSync(home);
  writeFileSync(join(home, "secrets.json"), "[]");
  writeFileSync(join(repo, "README.md"), "x\n");
  for (const a of [
    ["init", "-q", "-b", "main"],
    ["add", "-A"],
    [
      "-c",
      "user.email=t@example.com",
      "-c",
      "user.name=T",
      "commit",
      "-qm",
      "x",
    ],
  ])
    spawnSync("git", a, { cwd: repo });
  const line = (p: string[], limitS?: number): string =>
    JSON.parse(levelHookSettings("captain", repo, p, undefined, limitS)).hooks
      .PreToolUse[0].hooks[0].command as string;
  const time = (command: string, call: object) => {
    const from = performance.now();
    const r = spawnSync(bash, ["-c", command], {
      input: JSON.stringify({ cwd: repo, ...call }),
      encoding: "utf8",
      env: { ...process.env, FLEET_HOME: home },
      windowsHide: true,
    });
    return { ms: performance.now() - from, code: r.status, err: r.stderr };
  };
  const row = (name: string, command: string, call: object, code: number) => {
    time(command, call); // the first run fills the disk cache
    const all: number[] = [];
    for (let i = 0; i < runs; i++) {
      const r = time(command, call);
      if (r.code !== code)
        throw new Error(`${name}: ended in ${r.code}, not ${code}: ${r.err}`);
      all.push(r.ms);
    }
    all.sort((a, b) => a - b);
    const at = (q: number) =>
      Math.round(
        all[Math.min(all.length - 1, Math.floor(all.length * q))] as number,
      );
    console.log(
      `${name.padEnd(34)} median ${String(at(0.5)).padStart(5)} ms   slowest ${String(at(1)).padStart(5)} ms`,
    );
  };
  console.log(`${process.platform}, ${runs} runs each, ${program.join(" ")}`);
  const guard = line(program);
  const bare = `${program.map((w) => `"${w.replace(/\\/g, "/")}"`).join(" ")} guard level --level captain --repo "${repo.replace(/\\/g, "/")}"`;
  const read = { tool_name: "Read", tool_input: { file_path: "README.md" } };
  const sh = (command: string) => ({
    tool_name: "Bash",
    tool_input: { command },
  });
  row("bash alone", "exit 0", read, 0);
  row("Skill (list only)", guard, { tool_name: "Skill", tool_input: {} }, 0);
  row("Read a file", guard, read, 0);
  row("Read a file, without the clock", bare, read, 0);
  row(
    "Grep a folder",
    guard,
    { tool_name: "Grep", tool_input: { pattern: "x" } },
    0,
  );
  row("fleetctl status", guard, sh("fleetctl status"), 0);
  row("git log -1 | head -3", guard, sh("git log -1 | head -3"), 0);
  row("a refused command", guard, sh("rm -rf x"), 2);
  // The time limit: a guard that never answers.
  const stuck = time(
    line([process.execPath, "-e", "setInterval(()=>{},1000)"], 2),
    read,
  );
  console.log(
    `a stuck guard, limit 2 s (${HOOK_LIMIT_S} s in a launch): exit ${stuck.code} after ${Math.round(stuck.ms)} ms: ${stuck.err.trim().split("\n").at(-1)?.slice(0, 90)}`,
  );
  if (stuck.code !== 2) process.exitCode = 1;
} finally {
  rmSync(base, { recursive: true, force: true, maxRetries: 5 });
}
