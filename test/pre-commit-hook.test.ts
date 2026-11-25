// Runs the repo's .githooks/pre-commit in a scratch repository in the temporary folder, with the
// repo's own checks (package.json, biome.json, tsconfig.json, src, node_modules) linked or copied in.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const repoRoot = resolve(import.meta.dir, "..");
const hook = join(repoRoot, ".githooks", "pre-commit");
let scratch = "";

// The shell git itself runs hooks with. On Windows, `sh` is often not on the PATH of a PowerShell
// session, but Git for Windows ships one beside git, so find it through git.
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

function git(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("git", args, {
    cwd: scratch,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_COUNT: "0", ...env },
  });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

// Runs the hook itself, as git runs it, from the scratch repository.
function runHook() {
  const r = spawnSync(sh, [hook], {
    cwd: scratch,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_COUNT: "0" },
  });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}` };
}

function stage(file: string, text: string) {
  writeFileSync(join(scratch, file), text);
  git(["add", file]);
}

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "fc-precommit-"));
  for (const f of ["package.json", "biome.json", "tsconfig.json"]) {
    cpSync(join(repoRoot, f), join(scratch, f));
  }
  for (const d of ["src", "spikes/secret-store", "spikes/hc-rpc"]) {
    cpSync(join(repoRoot, d), join(scratch, d), { recursive: true });
  }
  // Type declarations and tools are shared, not copied.
  symlinkSync(
    join(repoRoot, "node_modules"),
    join(scratch, "node_modules"),
    "junction",
  );
  git(["init", "-q"]);
  git(["config", "user.email", "t@example.com"]);
  git(["config", "user.name", "t"]);
  git(["config", "core.autocrlf", "false"]);
  writeFileSync(join(scratch, ".gitignore"), "node_modules\n");
  git(["add", ".gitignore"]);
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("pre-commit hook", () => {
  it("refuses a commit with a type error and shows the error", () => {
    stage("src/bad-types.ts", 'export const n: number = "text";\n');
    const r = runHook();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("bad-types.ts");
    expect(r.out).toContain("TS2322");
    git(["rm", "-q", "--cached", "-f", "src/bad-types.ts"]);
    rmSync(join(scratch, "src", "bad-types.ts"));
  }, 60000);

  it("refuses a commit with bad formatting", () => {
    stage("src/bad-format.ts", "export const   x =    1\n");
    const r = runHook();
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("bad-format.ts");
    git(["rm", "-q", "--cached", "-f", "src/bad-format.ts"]);
    rmSync(join(scratch, "src", "bad-format.ts"));
  }, 60000);

  it("lets a clean commit through in under a minute", () => {
    stage("src/good.ts", "export const good: number = 1;\n");
    const start = Date.now();
    const r = runHook();
    expect(r.code).toBe(0);
    expect(Date.now() - start).toBeLessThan(60000);
  }, 60000);
});
