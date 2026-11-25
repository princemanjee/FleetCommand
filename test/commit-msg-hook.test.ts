// Runs the repo's .githooks/commit-msg against message files, as git runs it.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const hook = join(repoRoot, ".githooks", "commit-msg");
let scratch = "";

// On Windows `sh` is often not on the PATH of a PowerShell session; Git for Windows ships one.
function findSh(): string {
  if (process.platform !== "win32") return "sh";
  const onPath = spawnSync("where", ["sh"], { encoding: "utf8" });
  if (onPath.status === 0) return onPath.stdout.split(/\r?\n/)[0] as string;
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  const root = resolve(String(exec.stdout ?? "").trim(), "..", "..", "..");
  for (const rel of [
    ["bin", "sh.exe"],
    ["usr", "bin", "sh.exe"],
  ]) {
    const candidate = join(root, ...rel);
    if (existsSync(candidate)) return candidate;
  }
  return "sh";
}
const sh = findSh();

function run(message: string) {
  const file = join(scratch, "COMMIT_EDITMSG");
  writeFileSync(file, message);
  const r = spawnSync(sh, [hook, file], { encoding: "utf8" });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "fc-commitmsg-"));
});
afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("commit-msg hook", () => {
  it("lets a plain English message through", () => {
    expect(run("Add the thing\n\nIt does what it says.\n").code).toBe(0);
    expect(run("Fix: the subject may contain a colon\n").code).toBe(0);
  });

  it("refuses a Claude-Session trailer and says to remove it", () => {
    const r = run(
      "Add the thing\n\nClaude-Session: https://claude.ai/code/x\n",
    );
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("Claude-Session");
    expect(r.out.toLowerCase()).toContain("remove");
  });

  it("refuses Co-Authored-By and Signed-off-by", () => {
    expect(run("A\n\nbody\n\nCo-Authored-By: X <x@y.z>\n").code).not.toBe(0);
    expect(run("A\n\nSigned-off-by: X <x@y.z>\n").code).not.toBe(0);
  });

  it("refuses any other Key: value trailer block at the end", () => {
    expect(run("A\n\nbody\n\nIssue: 12\nSee-also: 13\n").code).not.toBe(0);
  });

  it("ignores git comment lines", () => {
    expect(run("A\n\nbody\n\n# Signed-off-by: in a comment\n").code).toBe(0);
  });
});
