// Task P10.SS1.SH1.T142: the landing's machine update never touches a checkout that is not on main
// or has uncommitted changes. These run the real guard scripts against fake checkouts in a temp
// folder (never a real machine's checkout): one on main, one on another branch, one dirty, and a
// clean copy to fall back to.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  CLEAN_COPY_ENV,
  cleanCopyAllowed,
  cleanCopyProblem,
  failureText,
  readUpdateRun,
  UPDATE_COPY_MARK,
  UPDATE_SKIP_EXIT,
  UPDATE_SKIP_MARK,
  updateArgv,
} from "../src/land-update-guard.ts";

const base = mkdtempSync(join(tmpdir(), "t142-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;

function git(dir: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd: dir, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A checkout with one commit on main; `branch` checks out another branch, `dirty` leaves a change. */
function checkout(o: { branch?: string; dirty?: boolean } = {}): string {
  const dir = join(base, `c${n++}`).replaceAll("\\", "/");
  spawnSync("git", ["init", "-q", "-b", "main", dir]);
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  if (o.branch !== undefined) git(dir, "checkout", "-q", "-b", o.branch);
  if (o.dirty === true) writeFileSync(join(dir, "a.txt"), "the owner's work\n");
  return dir;
}

/** The state of a checkout the guard must leave as it was. */
function state(dir: string) {
  return {
    head: git(dir, "rev-parse", "HEAD"),
    branch: git(dir, "symbolic-ref", "--short", "HEAD"),
    status: git(dir, "status", "--porcelain"),
    a: readFileSync(join(dir, "a.txt"), "utf8"),
  };
}

/** Git for Windows' bash on Windows (never WSL's), plain bash elsewhere. */
function posixShell(): string {
  if (process.platform !== "win32") return "bash";
  const exec = spawnSync("git", ["--exec-path"], { encoding: "utf8" }).stdout;
  return join(dirname(dirname(dirname(exec.trim()))), "bin", "bash.exe");
}

// The update stands in for `git pull --ff-only && bun run upgrade`: it leaves a mark where it ran
// and records whether the clean-copy permission was set.
const command = `echo "ran $${CLEAN_COPY_ENV}" > ran.txt && echo updated`;
const psCommand = `Set-Content -Path ran.txt -Value "ran $env:${CLEAN_COPY_ENV}" && Write-Output updated`;

function runPosix(dir: string, copies: string[], cmd = command) {
  const [, flag, script] = updateArgv("linux", dir, cmd, copies) as [
    string,
    string,
    string,
  ];
  const r = spawnSync(posixShell(), [flag.replace("l", ""), script], {
    encoding: "utf8",
    env: { ...process.env, [CLEAN_COPY_ENV]: "" },
  });
  return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
}

function runWindows(dir: string, copies: string[], cmd = psCommand) {
  const [program, ...args] = updateArgv("windows", dir, cmd, copies) as [
    string,
    ...string[],
  ];
  const r = spawnSync(program, args, {
    encoding: "utf8",
    env: { ...process.env, [CLEAN_COPY_ENV]: "" },
  });
  return { code: r.status ?? 1, output: `${r.stdout}${r.stderr}` };
}

const shells = [
  { name: "POSIX shell (Mac, Linux)", run: runPosix, on: true, fail: "exit 7" },
  {
    name: "Windows PowerShell",
    run: runWindows,
    on: process.platform === "win32",
    fail: "cmd /c exit 7",
  },
];

for (const sh of shells)
  describe.if(sh.on)(`the guarded machine update in ${sh.name}`, () => {
    test("a checkout on main with nothing uncommitted is updated in place", () => {
      const dir = checkout();
      const r = sh.run(dir, []);
      expect(r.code).toBe(0);
      expect(r.output).toContain("updated");
      expect(readFileSync(join(dir, "ran.txt"), "utf8").trim()).toBe("ran");
    });

    test("a checkout on another branch is never touched; the clean copy is updated instead", () => {
      const owner = checkout({ branch: "feat/kali-desktop" });
      const before = state(owner);
      const copy = checkout();
      const r = sh.run(owner, [copy]);
      expect(r.code).toBe(0);
      expect(r.output).toContain(`${UPDATE_COPY_MARK} ${copy}`);
      expect(r.output).toContain("is on feat/kali-desktop, not main");
      expect(state(owner)).toEqual(before);
      expect(existsSync(join(owner, "ran.txt"))).toBe(false);
      // The copy ran it, with the permission `bun run upgrade` needs there.
      expect(readFileSync(join(copy, "ran.txt"), "utf8").trim()).toBe("ran 1");
    });

    test("a dirty checkout on main is never touched; with no clean copy the machine is skipped and said degraded", () => {
      const owner = checkout({ dirty: true });
      const before = state(owner);
      const r = sh.run(owner, [
        join(base, "no-such-copy").replaceAll("\\", "/"),
      ]);
      expect(r.code).toBe(UPDATE_SKIP_EXIT);
      expect(r.output).toContain(UPDATE_SKIP_MARK);
      expect(state(owner)).toEqual(before);
      expect(existsSync(join(owner, "ran.txt"))).toBe(false);
      const run = readUpdateRun("macos", r.code, r.output);
      expect(run.skipped).toBe(true);
      expect(run.output).toContain("degraded, not updated:");
      expect(run.output).toContain(`${owner} has uncommitted changes`);
      expect(run.output).toContain("no-such-copy is not there");
    });

    test("a clean copy that is itself on another branch or dirty is not used either", () => {
      const owner = checkout({ branch: "feat/x" });
      const stale = checkout({ branch: "release" });
      const dirty = checkout({ dirty: true });
      const r = sh.run(owner, [stale, dirty]);
      expect(r.code).toBe(UPDATE_SKIP_EXIT);
      expect(existsSync(join(stale, "ran.txt"))).toBe(false);
      expect(existsSync(join(dirty, "ran.txt"))).toBe(false);
      const why = readUpdateRun("macos", r.code, r.output).output;
      expect(why).toContain(`${stale} is on release, not main`);
      expect(why).toContain(`${dirty} has uncommitted changes`);
    });

    test("an update that fails silently still says where and how it failed", () => {
      const dir = checkout();
      const r = sh.run(dir, [], sh.fail);
      expect(r.code).toBe(7);
      expect(r.output).toContain(`fleet-update: the update exited 7 in ${dir}`);
    });
  });

describe("reading a machine's run", () => {
  test("a skip is degraded with its reason; anything else is passed on as it came", () => {
    expect(
      readUpdateRun(
        "macos",
        UPDATE_SKIP_EXIT,
        `${UPDATE_SKIP_MARK} ~/Code/GitHub/FleetCommand is on feat/kali-desktop, not main; nothing was updated\n`,
      ),
    ).toEqual({
      sector: "macos",
      code: 0,
      output:
        "degraded, not updated: ~/Code/GitHub/FleetCommand is on feat/kali-desktop, not main; nothing was updated",
      skipped: true,
    });
    // Exit 75 from the update itself, without the guard's line, is a failure, not a skip.
    expect(readUpdateRun("macos", UPDATE_SKIP_EXIT, "boom")).toEqual({
      sector: "macos",
      code: UPDATE_SKIP_EXIT,
      output: "boom",
    });
  });

  test("a failure's message is never empty", () => {
    expect(failureText("", 1)).toContain("it printed nothing (exit 1)");
    expect(failureText(" \n\n", 3)).toContain("exit 3");
    expect(failureText("a\nb\n", 1)).toBe("a\nb");
  });
});

describe("bun run upgrade from a clean copy", () => {
  test("allowed only with FLEETCTL_CLEAN_COPY=1 and the copy clean on main", () => {
    const clean = checkout();
    const branch = checkout({ branch: "feat/x" });
    const dirty = checkout({ dirty: true });
    const on = { [CLEAN_COPY_ENV]: "1" };
    expect(cleanCopyProblem(clean)).toBeNull();
    expect(cleanCopyAllowed(clean, on)).toBe(true);
    expect(cleanCopyAllowed(clean, {})).toBe(false);
    expect(cleanCopyProblem(branch)).toContain("is on feat/x, not main");
    expect(cleanCopyAllowed(branch, on)).toBe(false);
    expect(cleanCopyProblem(dirty)).toContain("has uncommitted changes");
    expect(cleanCopyAllowed(dirty, on)).toBe(false);
  });
});
