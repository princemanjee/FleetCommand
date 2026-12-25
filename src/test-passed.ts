// No run twice for the same code (task P30.SS1.SH1.T71). Seen on the Mac on 25 Dec: each finished
// Task was tested whole by its agent and then again, whole, by its landing, while twelve runs
// waited for the machine.
//
// A run of the whole suite that passed is recorded with the git tree hash, the platform and the
// tool versions (`bun run test`, scripts/test-all.ts). A landing whose merged tree has such a
// record from this machine does not run the suite again and says so; any difference (one byte of
// one file, another Bun, another machine) has no record and runs. A run of some files only
// (names, `--slice`), or from a folder with changes git has not committed, is never recorded.
//
// The records are files beside the machine's test lock, `<lock>.passed/<tree>.json`, so they never
// leave the machine. Standard library only.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, hostname, platform, release } from "node:os";
import { join } from "node:path";

/** Set by a landing for the suite it runs: a tree with a pass on record is not run again. */
export const SKIP_PASSED_ENV = "FLEET_TEST_SKIP_PASSED";
/** The first word of the line a suite prints when it did not run because of a record. */
export const SKIPPED_WORD = "SKIPPED:";
/** A record older than this is removed when another is written. */
export const PASSED_KEEP_DAYS = 14;

/** Where a run ran and with what: any difference makes it another run. */
export interface RunTools {
  host: string;
  platform: string;
  arch: string;
  /** The system's release, as `os.release()` gives it. */
  os: string;
  bun: string;
  git: string;
}

export interface PassedRun extends RunTools {
  /** The git tree hash of what was tested. */
  tree: string;
  /** When it passed (ISO 8601). */
  at: string;
  /** The folder it ran in. */
  cwd: string;
  pass: number;
  skip: number;
}

/** The folder of pass records of the lock at `lockPath`. */
export function passedDir(lockPath: string): string {
  return `${lockPath}.passed`;
}

function firstLine(
  cmd: string,
  args: string[],
  cwd?: string,
  env?: NodeJS.ProcessEnv,
): string {
  const r = spawnSync(cmd, args, {
    cwd,
    ...(env === undefined ? {} : { env }),
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  return r.status === 0
    ? (String(r.stdout).trim().split(/\r?\n/)[0] ?? "")
    : "";
}

/** This machine, its system and the versions of the tools a run uses. `bun` is the program the tests run with. */
export function runTools(
  bun: string = process.execPath,
  env?: NodeJS.ProcessEnv,
): RunTools {
  return {
    host: hostname(),
    platform: platform(),
    arch: arch(),
    os: release(),
    bun: firstLine(bun, ["--version"], undefined, env),
    git: firstLine("git", ["--version"], undefined, env),
  };
}

/**
 * The git tree of the folder's checked-out commit, and whether the folder is exactly that tree:
 * no changed, staged or new file (ignored files do not count). Undefined outside git.
 */
export function treeOfFolder(
  cwd: string,
): { tree: string; clean: boolean } | undefined {
  const tree = firstLine("git", ["rev-parse", "HEAD^{tree}"], cwd);
  if (!/^[0-9a-f]{40,64}$/.test(tree)) return undefined;
  const status = spawnSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd, encoding: "utf8", windowsHide: true, timeout: 120_000 },
  );
  return {
    tree,
    clean: status.status === 0 && String(status.stdout).trim() === "",
  };
}

/** The git tree of `commit` in the repository at `root`, or undefined. */
export function treeOfCommit(root: string, commit: string): string | undefined {
  const tree = firstLine("git", ["rev-parse", `${commit}^{tree}`], root);
  return /^[0-9a-f]{40,64}$/.test(tree) ? tree : undefined;
}

const TOOL_KEYS = ["host", "platform", "arch", "os", "bun", "git"] as const;

/**
 * The record of a whole passing run of `tree` on this machine with these tools, or undefined. A
 * record with any tool unknown (an empty version) never counts.
 */
export function findPassedRun(
  lockPath: string,
  tree: string,
  tools: RunTools,
): PassedRun | undefined {
  let v: PassedRun;
  try {
    v = JSON.parse(
      readFileSync(join(passedDir(lockPath), `${tree}.json`), "utf8"),
    ) as PassedRun;
  } catch {
    return undefined;
  }
  if (v === null || typeof v !== "object" || v.tree !== tree) return undefined;
  for (const k of TOOL_KEYS)
    if (typeof v[k] !== "string" || v[k] === "" || v[k] !== tools[k])
      return undefined;
  return v;
}

/** Record a whole passing run, and drop records older than PASSED_KEEP_DAYS. */
export function recordPassedRun(lockPath: string, run: PassedRun): void {
  const dir = passedDir(lockPath);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${run.tree}.json`);
  const part = `${file}.${process.pid}.part`;
  writeFileSync(part, `${JSON.stringify(run, null, 2)}\n`);
  renameSync(part, file);
  const oldest = Date.now() - PASSED_KEEP_DAYS * 24 * 3600_000;
  for (const name of readdirSync(dir)) {
    try {
      if (statSync(join(dir, name)).mtimeMs < oldest)
        rmSync(join(dir, name), { force: true });
    } catch {
      // Another run removed it first.
    }
  }
}

/** Why a suite did not run again, for the run's output and the landing's report. */
export function skippedWords(run: PassedRun): string {
  return `the tests were not run again: this exact tree (${run.tree.slice(0, 12)}) passed whole on this machine at ${run.at} in ${run.cwd} (${run.pass} pass, ${run.skip} skip), on the same system with the same Bun ${run.bun} and ${run.git}`;
}
