// No run twice for the same code (task P30.SS1.SH1.T71). Seen on the Mac on 25 Dec: each finished
// Task was tested whole by its agent and then again, whole, by its landing, while twelve runs
// waited for the machine.
//
// A landing's run of the whole suite that passed is recorded with the git tree hash, the platform
// and the tool versions (scripts/test-all.ts, told to by the landing check, src/merge-guard.ts). A
// landing whose merged tree has such a record from this machine does not run the suite again and
// says so; any difference (one byte of one file, another Bun, another machine) has no record and
// runs. A run of some files only (names, `--slice`), or from a folder with changes git has not
// committed, is never recorded.
//
// What the independent review of 25 Dec found, and what closes each:
//   - A run in an agent's own folder was recorded, and that folder holds what git does not see
//     (`node_modules`, `dist`, `.env`). Now only the landing's run records: it runs in a folder
//     FleetCommand made new from the commit. And the record keeps a mark of every file git
//     ignores in the folder (`ignoredMark`); a folder with any other such file runs.
//   - Settings: the record keeps a mark of the check's steps and of the settings that change a
//     run (`checkSettings`); another check or another setting runs.
//   - Age: a record older than PASSED_MAX_AGE_HOURS never counts.
//   - Any agent could write one. A run started by hand or by an agent records nothing now. The
//     files still sit in the user's temporary folder, and every agent on the machine runs as
//     that user, so one that set out to forge a record could: nothing on one user account stops
//     that. What is closed is a record made by accident or by an agent's ordinary run.
//
// The records are files beside the machine's test lock, `<lock>.passed/<tree>.json`, so they never
// leave the machine. Standard library only.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  type Dirent,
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
/**
 * Set by a landing for the suite it runs, to the mark of its check's settings (`checkSettings`):
 * only then is a whole pass recorded, and only a record with the same mark stands in for a run.
 */
export const RECORD_ENV = "FLEET_TEST_RECORD";
/** The first word of the line a suite prints when it did not run because of a record. */
export const SKIPPED_WORD = "SKIPPED:";
/** A record older than this is removed when another is written. */
export const PASSED_KEEP_DAYS = 14;
/** A record older than this never stands in for a run. */
export const PASSED_MAX_AGE_HOURS = 24;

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
  /** The mark of the check's steps and settings (`checkSettings`). */
  settings: string;
  /** The mark of the files git ignores in the folder, as the run began (`ignoredMark`). */
  ignored: string;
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

const mark = (lines: string[]): string =>
  createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 32);

/** Settings that change what a run does. The queue's own (lock, place, Task) do not. */
const SETTING =
  /^(?:CI|TZ|LANG|LC_ALL|NODE_ENV|NODE_OPTIONS|BUN_.*|FLEET_UI_TESTS|FLEET_TEST_PARALLEL|FLEET_TEST_GROUP_.*|FLEET_TEST_FILE_.*)$/;

/**
 * The mark of a landing check: its steps, in order, and the settings that change a run. Values
 * are only ever kept as this mark, never in words.
 */
export function checkSettings(
  steps: readonly string[],
  env: Record<string, string | undefined>,
): string {
  const set = Object.keys(env)
    .filter((k) => SETTING.test(k) && env[k] !== undefined)
    .sort()
    .map((k) => `${k}=${env[k]}`);
  return mark([...steps.map((s) => `step ${s}`), ...set]);
}

/** Every file under `dir`, with its size; `out` gets one line for each. */
function listFiles(dir: string, name: string, out: string[]): void {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    out.push(`${name} unreadable`);
    return;
  }
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const at = join(dir, e.name);
    if (e.isDirectory()) listFiles(at, `${name}/${e.name}`, out);
    else {
      let size = -1;
      try {
        size = statSync(at).size;
      } catch {
        // gone while it was read
      }
      out.push(`${name}/${e.name} ${size}`);
    }
  }
}

/** The packages in a `node_modules` folder, each with its version; `out` gets one line for each. */
function listPackages(dir: string, name: string, out: string[]): void {
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    out.push(`${name} unreadable`);
    return;
  }
  for (const n of names) {
    if (n.startsWith(".")) continue;
    if (n.startsWith("@")) {
      listPackages(join(dir, n), `${name}/${n}`, out);
      continue;
    }
    let version = "";
    try {
      const pkg = JSON.parse(
        readFileSync(join(dir, n, "package.json"), "utf8"),
      ) as { version?: unknown };
      version = String(pkg.version ?? "");
    } catch {
      // not a package
    }
    out.push(`${name}/${n}@${version}`);
  }
}

/**
 * The mark of everything in the folder that git ignores, which the tree hash says nothing about:
 * the packages installed and their versions, the content of each ignored file (a `.env`), and
 * the names and sizes of the files in each other ignored folder (a `dist`). Undefined when git
 * cannot say.
 */
export function ignoredMark(cwd: string): string | undefined {
  const r = spawnSync(
    "git",
    ["status", "--porcelain", "-z", "--ignored", "--untracked-files=normal"],
    {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (r.status !== 0) return undefined;
  const lines: string[] = [];
  const names = String(r.stdout)
    .split("\0")
    .filter((l) => l.startsWith("!! "))
    .map((l) => l.slice(3))
    .sort();
  for (const name of names) {
    const at = join(cwd, name);
    if (!name.endsWith("/")) {
      let sum = "unreadable";
      try {
        sum = createHash("sha256").update(readFileSync(at)).digest("hex");
      } catch {
        // gone while it was read
      }
      lines.push(`${name} ${sum}`);
    } else if (/(?:^|\/)node_modules\/$/.test(name))
      listPackages(at, name.slice(0, -1), lines);
    else listFiles(at, name.slice(0, -1), lines);
  }
  return mark(lines);
}

const TOOL_KEYS = ["host", "platform", "arch", "os", "bun", "git"] as const;

/**
 * The record of a landing's whole passing run of `tree` on this machine with these tools and the
 * check settings `want.settings`, or undefined. A record with any tool unknown (an empty
 * version), with another settings mark, older than PASSED_MAX_AGE_HOURS or dated ahead of now
 * never counts; nor does one whose folder held other ignored files, when `want.ignored` is given.
 */
export function findPassedRun(
  lockPath: string,
  tree: string,
  tools: RunTools,
  want: { settings: string; ignored?: string; now?: number },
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
  if (want.settings === "" || v.settings !== want.settings) return undefined;
  if (typeof v.ignored !== "string" || v.ignored === "") return undefined;
  if (want.ignored !== undefined && v.ignored !== want.ignored)
    return undefined;
  const age = (want.now ?? Date.now()) - Date.parse(String(v.at));
  if (
    !Number.isFinite(age) ||
    age < -5 * 60_000 ||
    age > PASSED_MAX_AGE_HOURS * 3600_000
  )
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
  return `the tests were not run again: this exact tree (${run.tree.slice(0, 12)}) passed whole in a landing's check on this machine at ${run.at} in ${run.cwd} (${run.pass} pass, ${run.skip} skip), on the same system with the same Bun ${run.bun} and ${run.git}, the same check and settings and the same installed packages`;
}
