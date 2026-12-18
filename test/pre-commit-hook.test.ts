// Runs the repo's .githooks/pre-commit in a scratch repository in the temporary folder, with the
// repo's own checks (package.json, biome.json, tsconfig.json, src, node_modules) linked or copied in.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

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

// The repo's node_modules, found the way the hook and the merge guard find it: walk up from the
// repo (a berth or a merge-check worktree sits inside the primary checkout), then try the primary
// checkout named by `git rev-parse --git-common-dir`. A worktree has no node_modules of its own.
function findNodeModules(): string {
  let dir = repoRoot;
  for (;;) {
    const candidate = join(dir, "node_modules");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const common = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (common.status === 0) {
    const primary = dirname(resolve(repoRoot, common.stdout.trim()));
    const candidate = join(primary, "node_modules");
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`no node_modules found from ${repoRoot}`);
}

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
  // The hook runs the docs plain-word check first: it needs the contract test and the docs it reads.
  mkdirSync(join(scratch, "test"), { recursive: true });
  cpSync(
    join(repoRoot, "test", "agent-contract.test.ts"),
    join(scratch, "test", "agent-contract.test.ts"),
  );
  for (const f of ["CLAUDE.md", "AGENTS.md", "GLOSSARY.md"])
    cpSync(join(repoRoot, f), join(scratch, f));
  cpSync(join(repoRoot, "docs"), join(scratch, "docs"), { recursive: true });
  // Type declarations and tools are shared, not copied.
  symlinkSync(findNodeModules(), join(scratch, "node_modules"), "junction");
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

  it("skips cleanly with a clear message in a berth without node_modules", () => {
    const noModules = mkdtempSync(join(tmpdir(), "fc-precommit-nomod-"));
    try {
      const r = spawnSync(sh, [hook], {
        cwd: noModules,
        encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_COUNT: "0" },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toContain("no node_modules");
      expect(r.stdout).toContain("skipping");
    } finally {
      rmSync(noModules, { recursive: true, force: true });
    }
  });

  it("finds node_modules by walking up from a subfolder and runs checks", () => {
    const sub = join(scratch, ".fleet", "spacedock", "cmd-t1");
    mkdirSync(join(sub, "src"), { recursive: true });
    cpSync(
      join(repoRoot, "src", "secrets-check.ts"),
      join(sub, "src", "secrets-check.ts"),
    );
    mkdirSync(join(sub, "test"), { recursive: true });
    cpSync(
      join(repoRoot, "test", "agent-contract.test.ts"),
      join(sub, "test", "agent-contract.test.ts"),
    );
    for (const f of ["CLAUDE.md", "AGENTS.md", "GLOSSARY.md"])
      cpSync(join(repoRoot, f), join(sub, f));
    cpSync(join(repoRoot, "docs"), join(sub, "docs"), { recursive: true });
    for (const f of ["agents-lint.ts", "paths.ts"])
      cpSync(join(repoRoot, "src", f), join(sub, "src", f));
    cpSync(join(repoRoot, "package.json"), join(sub, "package.json"));
    cpSync(join(repoRoot, "biome.json"), join(sub, "biome.json"));
    cpSync(join(repoRoot, "tsconfig.json"), join(sub, "tsconfig.json"));
    writeFileSync(
      join(sub, "src", "bad.ts"),
      'export const n: number = "text";\n',
    );
    const r = spawnSync(sh, [hook], {
      cwd: sub,
      encoding: "utf8",
      env: { ...process.env, GIT_CONFIG_COUNT: "0" },
    });
    const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    expect(r.status).not.toBe(0);
    expect(out).toContain("bad.ts");
    rmSync(join(scratch, ".fleet"), { recursive: true, force: true });
  }, 60000);
});
