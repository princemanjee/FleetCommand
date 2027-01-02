// `fleetctl doctor [path] [--fix]` (plan task 37): check a commissioned spacedock and repair
// what the fleet home can. The checks: the exclude entry that keeps `git clean` from taking
// `.fleet/`, orphan berths (worktrees whose folders are gone), a missing or invalid charter,
// a missing ledger, and an unsupported git version. `--fix` re-adds the exclude entry, prunes
// the orphan worktree records, and restores the charter and the ledger from the spacedock's
// mirror in the fleet home. The command prints the machine essentials first, from any folder
// (./doctor-essentials.ts). Standard library only; every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { dirname } from "node:path";
import { readStore as readAssimilations } from "./assimilation.ts";
import {
  type BaseBranch,
  berthRootOf,
  berthTaskOfWorktree,
  describeBase,
  findStrayBerths,
  listWorktrees,
} from "./berth.ts";
import { findBerthWrites } from "./berth-writes.ts";
import { CharterError, parseCharter } from "./charter.ts";
import { forgetChat } from "./chat-log.ts";
import {
  findStrayClones,
  homeElsewhere,
  recordStrays,
  registeredCopyElsewhere,
  remoteOf,
  sameFolder,
  strayLine,
} from "./clones.ts";
import {
  commission,
  ensureExcludeEntry,
  excludeFileOf,
  SILO_DIR,
} from "./commission.ts";
import { commitDecisions } from "./decision-files.ts";
import {
  notCaughtUp,
  pushDecisions,
  unsyncedAnswers,
  unsyncedLine,
} from "./decision-push.ts";
import {
  checkEssentials,
  checkGitVersion,
  type Essentials,
  type EssentialsProbe,
  machineProbe,
} from "./doctor-essentials.ts";
import {
  assertRegistryReadable,
  getFleetHome,
  listSpacedocks,
  spacedockMirrorDir,
} from "./fleet-home.ts";
import { charterBaseBranch } from "./git-refs.ts";
import { herdrHomeDir } from "./install.ts";
import { LEDGER_FILE, readLedger } from "./ledger.ts";
import {
  doctorLine,
  notJoinedLine,
  type SelfHealth,
} from "./livestore-health.ts";
import { fleetHealth } from "./livestore-members.ts";
import { adhocLine, type CodeSignature, readSignature } from "./mac-signing.ts";
import {
  checkPagesSource,
  ghPagesProbe,
  type PagesProbe,
} from "./pages-source.ts";
import { joinPath, normalizePath, type Platform, stripBom } from "./paths.ts";
import { oldPlanPath } from "./plan-old.ts";
import { planTextProblem, sharedPlanPath } from "./plan-share.ts";
import { readUnreadable, unreadableLine } from "./plan-unreadable.ts";
import { type PlanState, planState } from "./plan-gate.ts";
import { readPlan } from "./plan-store.ts";
import { makeRunner, type Runner, reaLines, reaStatus } from "./rea.ts";
import { isReleaseInstall } from "./release-install.ts";
import { enclosingRepo } from "./scratch.ts";
import { installedFleetctl } from "./upgrade.ts";

export type { EssentialsProbe } from "./doctor-essentials.ts";
export {
  checkGitVersion,
  MIN_GIT_MAJOR,
  MIN_GIT_MINOR,
  parseGitVersion,
} from "./doctor-essentials.ts";

export class DoctorError extends Error {}

/** The folder is not inside a git repository, so it holds no Spacedock to check. */
export class NotASpacedockError extends DoctorError {}

export type DoctorKind =
  | "git-version"
  | "exclude"
  | "charter"
  | "base-branch"
  | "ledger"
  | "orphan-berths"
  | "berths-outside-repo"
  | "nested-spacedock"
  | "stray-clones"
  | "not-registered-copy"
  | "hooks-path"
  | "unsynced-answers"
  | "plan-not-caught-up"
  | "plan-unreadable"
  | "adhoc-fleetctl"
  | "berth-write";

/** A line for each copy of `root`'s plan that exists but cannot be read (task P30.SS1.SH1.T73). */
export function unreadablePlanLines(root: string): string[] {
  const out: string[] = [];
  // Until the first start of this build the plan is still in the file older builds know (src/plan-old.ts).
  const file = existsSync(sharedPlanPath(root))
    ? sharedPlanPath(root)
    : oldPlanPath(root);
  let text: string | undefined;
  try {
    text = stripBom(readFileSync(file, "utf8"));
  } catch {
    text = undefined;
  }
  const why = planTextProblem(text);
  if (why !== undefined)
    out.push(unreadableLine({ where: "here", file, why, at: "" }));
  for (const r of readUnreadable(root))
    if (r.where !== "here") out.push(unreadableLine(r));
  return out;
}

export interface DoctorFinding {
  kind: DoctorKind;
  /** The line doctor reports for it. */
  line: string;
  /** Whether `--fix` can repair it. */
  fixable: boolean;
}

export interface DoctorOptions {
  platform?: Platform;
  home?: string;
  fleetHome?: string;
  env?: Record<string, string | undefined>;
  /**
   * The Mac signature check: the installed fleetctl programs and how each one's signature is
   * read. The command passes it on macOS; without it the check does not run.
   */
  signing?: {
    programs: string[];
    read: (program: string) => CodeSignature | undefined;
    /** A release install: no source checkout, so `bun run upgrade` is not the advice (D24). */
    release?: boolean;
  };
}

export interface DoctorResult {
  /** The spacedock (main worktree) that was checked, native path. */
  root: string;
  /** Every problem found, before any repair. */
  findings: DoctorFinding[];
  /** What this run repaired; empty without `--fix`. */
  fixed: string[];
  /** Problems left after the repair; the command exits non-zero when this is not empty. */
  remaining: DoctorFinding[];
  /** The branch berths start from and Ship merge lands on, and where it comes from; absent when it cannot be told. */
  base?: BaseBranch;
  /** What the project has of an approved spec and a real breakdown (task P30.SS1.SH1.T40); absent when its plan cannot be read. */
  plan?: PlanState;
}

/** The plan's state; information, never a fault: a project just commissioned has no plan yet. */
function planOf(
  root: string,
  p: { platform: Platform; home?: string },
): PlanState | undefined {
  try {
    return planState(root, readPlan(root, p));
  } catch {
    return undefined;
  }
}

/** The spacedock's base branch, or undefined when it cannot be told (no commits, a charter fault). */
function baseOf(root: string): BaseBranch | undefined {
  try {
    return describeBase(root);
  } catch {
    return undefined;
  }
}

/** The line doctor prints for the base branch. */
export function baseLine(base: BaseBranch | undefined): string {
  if (base === undefined) return "base branch: cannot be told";
  return base.from === "charter"
    ? `base branch: ${base.branch} (charter [spacedock] base_branch)`
    : `base branch: ${base.branch} (the repository's default branch)`;
}

interface Ctx {
  platform: Platform;
  home?: string;
  fleetHome?: string;
  /** The spacedock: the main worktree, native path. */
  root: string;
  /** The spacedock's mirror folder in the fleet home. */
  mirrorDir: string;
}

// ---------------------------------------------------------------------------
// git version

/** The `git --version` output, or "" when git cannot be run at all. */
function gitVersionText(cwd: string): string {
  const r = spawnSync("git", ["--version"], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error) return "";
  return r.stdout.trim();
}

/** Read a git config setting from a repository; null when unset. */
export function gitConfigGet(cwd: string, key: string): string | null {
  const r = spawnSync("git", ["config", "--get", key], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return null;
  const val = r.stdout.trim();
  return val === "" ? null : val;
}

/** Set a git config setting in a repository. */
export function gitConfigSet(cwd: string, key: string, value: string): void {
  const r = spawnSync("git", ["config", key, value], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0) {
    throw new DoctorError(
      `git config ${key} ${value} failed: ${r.stderr?.trim() || r.error?.message || "no output"}`,
    );
  }
}

// ---------------------------------------------------------------------------
// locating the spacedock

/**
 * Resolve what the user typed to the spacedock it contains: the main worktree of the
 * repository, because the ledger mirror in the fleet home is keyed by it.
 */
function spacedockOf(
  target: string,
  p: { platform: Platform; home?: string },
): string {
  const start = normalizePath(target, p);
  if (!existsSync(start) || !statSync(start).isDirectory())
    throw new DoctorError(`not a folder: ${target}`);
  const r = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: start,
    encoding: "utf8",
    windowsHide: true,
  });
  const top = r.status === 0 ? r.stdout.trim() : "";
  if (top === "") {
    if (r.error !== undefined)
      throw new DoctorError(`git failed: ${r.error.message}`);
    throw new NotASpacedockError(`not inside a git repository: ${target}`);
  }
  // The worktree listing is only needed to find the main worktree; without it, the top level stands.
  let main: { path: string } | undefined;
  try {
    main = listWorktrees(top, p)[0];
  } catch {
    main = undefined;
  }
  return main !== undefined ? main.path : normalizePath(top, p);
}

// ---------------------------------------------------------------------------
// the checks

/** Every problem in the spacedock, in report order. */
export function findDoctorFindings(
  target: string,
  o: DoctorOptions = {},
): DoctorFinding[] {
  const platform = o.platform ?? (process.platform as Platform);
  const findings: DoctorFinding[] = [];
  const p = { platform, home: o.home };

  // The version check needs only git itself, so it runs before the repository is resolved;
  // without git at all there is nothing more to look at.
  const version = gitVersionText(target);
  const versionProblem = checkGitVersion(version);
  if (versionProblem !== null) {
    findings.push({
      kind: "git-version",
      line: versionProblem,
      fixable: false,
    });
    if (version === "") return findings;
  }

  const root = spacedockOf(target, p);
  const c: Ctx = {
    platform,
    home: o.home,
    fleetHome: o.fleetHome,
    root,
    mirrorDir: spacedockMirrorDir(root, {
      platform,
      home: o.home,
      fleetHome: o.fleetHome,
    }),
  };
  const silo = joinPath(p, root, SILO_DIR);

  // Charter: missing, or present but invalid. The fleet home mirror is the only repair.
  const ops = joinPath(p, silo, "ops.toml");
  const hasCharterMirror = existsSync(joinPath(p, c.mirrorDir, "ops.toml"));
  if (!existsSync(ops)) {
    findings.push({
      kind: "charter",
      line: `missing charter ${SILO_DIR}/ops.toml${
        hasCharterMirror
          ? ""
          : " (no mirror in the fleet home; run fleetctl commission)"
      }`,
      fixable: hasCharterMirror,
    });
  } else {
    try {
      parseCharter(readFileSync(ops, "utf8"));
    } catch (e) {
      const first =
        e instanceof CharterError && e.problems.length > 0
          ? (e.problems[0] as string)
          : e instanceof Error
            ? e.message
            : String(e);
      findings.push({
        kind: "charter",
        line: `invalid charter ${SILO_DIR}/ops.toml: ${first}`,
        fixable: hasCharterMirror,
      });
    }
  }

  // The charter's [spacedock] base_branch: named but unusable means dispatch and Ship merge refuse.
  try {
    if (charterBaseBranch(root) !== undefined) describeBase(root);
  } catch (e) {
    findings.push({
      kind: "base-branch",
      line: `base branch: ${(e as Error).message}`,
      fixable: false,
    });
  }

  // The exclude entry: without it, `git clean` takes the whole silo with it.
  const exclude = excludeFileOf(root, p);
  if (exclude === null) {
    findings.push({
      kind: "exclude",
      line: "git did not report an exclude file path",
      fixable: false,
    });
  } else {
    const text = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (
      !text
        .split("\n")
        .some((l) => l.trim() === "/.fleet/" || l.trim() === SILO_DIR)
    )
      findings.push({
        kind: "exclude",
        line: "missing exclude entry /.fleet/ (git clean can remove .fleet/)",
        fixable: true,
      });
  }

  // core.hooksPath: when .githooks exists, core.hooksPath must point to it so hooks run.
  const githooks = joinPath(p, root, ".githooks");
  if (existsSync(githooks)) {
    const hooks = gitConfigGet(root, "core.hooksPath");
    if (!hooks) {
      findings.push({
        kind: "hooks-path",
        line: "unset core.hooksPath (.githooks/pre-commit never runs)",
        fixable: true,
      });
    } else if (hooks !== ".githooks") {
      findings.push({
        kind: "hooks-path",
        line: `core.hooksPath is "${hooks}" (not .githooks; .githooks/pre-commit never runs)`,
        fixable: true,
      });
    }
  }

  // Ledger: only a problem when the fleet home mirror holds records the repository lost.
  const ledger = joinPath(p, root, SILO_DIR, "ledger", LEDGER_FILE);
  const ledgerMirror = joinPath(p, c.mirrorDir, LEDGER_FILE);
  if (!existsSync(ledger) && existsSync(ledgerMirror)) {
    const records = readLedger(ledgerMirror).records.length;
    if (records > 0)
      findings.push({
        kind: "ledger",
        line: `missing ledger ${SILO_DIR}/ledger/${LEDGER_FILE} (the fleet home mirror holds ${records} record${records === 1 ? "" : "s"})`,
        fixable: true,
      });
  }

  // Orphan berths: git still lists a worktree whose folder is gone.
  try {
    const berthRoot = berthRootOf(root, platform, o.home);
    const orphans = listWorktrees(root, p)
      .filter((w) => !existsSync(w.path))
      .map((w) => berthTaskOfWorktree(w.path, berthRoot, platform))
      .filter((t): t is string => t !== null);
    if (orphans.length > 0)
      findings.push({
        kind: "orphan-berths",
        line: `orphan berths: ${orphans.join(", ")} (worktree folders gone)`,
        fixable: true,
      });
  } catch {
    // the worktree listing needs a working repository; its absence is reported above
  }

  // Berths outside their repository (task P10.SS1.SH1.T67): reported, never moved here, because a
  // live terminal may hold the folder; `fleetctl berth relocate` moves them.
  try {
    const strays = findStrayBerths(root, { platform, home: o.home });
    if (strays.length > 0)
      findings.push({
        kind: "berths-outside-repo",
        line: `berths outside their repository: ${strays.map((b) => `${b.task} at ${b.path}`).join(", ")}; berths live in ${SILO_DIR}/spacedock: run fleetctl berth relocate (close each terminal first)`,
        fixable: false,
      });
  } catch {
    // the worktree listing needs a working repository; its absence is reported above
  }

  // An installed mod file that holds a berth's unaccepted copy (task P30.SS1.SH1.T17): reported,
  // never changed here; installing the accepted UI again puts it right.
  try {
    for (const w of findBerthWrites(root, {
      platform,
      home: o.home,
      ...(o.env === undefined ? {} : { env: o.env }),
    }))
      findings.push({
        kind: "berth-write",
        line: `berth write outside: the installed ${w.installed} holds ${w.task}'s unaccepted copy (main never had it); run fleetctl install ui --force from main`,
        fixable: false,
      });
  } catch {
    // the worktree listing needs a working repository; its absence is reported above
  }

  // A spacedock inside another repository: its agents would load the parent's contract.
  const parentRepo = enclosingRepo(dirname(root));
  if (parentRepo !== null)
    findings.push({
      kind: "nested-spacedock",
      line: `this spacedock sits inside the repository ${parentRepo}, whose contract an agent here would load; move it out to its own folder (not inside any repository)`,
      fixable: false,
    });

  // Duplicate clones: this checkout is a stray itself, or it is the registered one and has strays.
  // Both are only reported; removing a clone needs the owner's word.
  try {
    const copyOpts = { platform, home: o.home, fleetHome: o.fleetHome };
    const elsewhere = registeredCopyElsewhere(root, copyOpts);
    if (elsewhere !== null) {
      const home = homeElsewhere(elsewhere.path, elsewhere.name, copyOpts);
      const isHome = home !== null && sameFolder(home, root, platform);
      findings.push({
        kind: "not-registered-copy",
        line: isHome
          ? `this checkout is the home of ${elsewhere.name}; the registered copy ${elsewhere.path} is out of its home: run fleetctl consolidate to move it (nothing was removed)`
          : `this checkout is a stray clone of ${elsewhere.name}; the registered copy is ${elsewhere.path} (nothing was removed, and removing a clone needs the owner's word)`,
        fixable: false,
      });
    } else {
      const reg = listSpacedocks(copyOpts).find((s) =>
        sameFolder(s.path, root, platform),
      );
      if (reg !== undefined) {
        const found = findStrayClones(root, copyOpts);
        recordStrays(reg.path, remoteOf(root), found, copyOpts);
        for (const stray of found)
          findings.push({
            kind: "stray-clones",
            line: strayLine(
              reg.name,
              stray,
              root,
              homeElsewhere(root, reg.name, copyOpts),
              platform,
            ),
            fixable: false,
          });
      }
    }
  } catch {
    // the clone search needs a working repository; its absence is reported above
  }

  // An answer given here that origin does not have (task P4.SS1.SH1.T9): the other machines still show it open.
  try {
    const answers = unsyncedAnswers(root);
    if (answers.length > 0)
      findings.push({
        kind: "unsynced-answers",
        line: unsyncedLine(root, answers),
        fixable: true,
      });
  } catch {
    // needs a working repository; its absence is reported above
  }

  // Plan and decision commits that origin already has, but the checkout could not follow (task P10.SS1.SH1.T145):
  // every plan write adds another local commit on top until it does.
  try {
    const line = notCaughtUp(root);
    if (line !== undefined)
      findings.push({ kind: "plan-not-caught-up", line, fixable: true });
  } catch {
    // needs a working repository; its absence is reported above
  }

  // A copy of the plan that exists but cannot be read (task P30.SS1.SH1.T73): it is never overwritten, and the
  // sync of this plan is stopped until it is repaired or removed. This checkout's shared file is read now; the
  // plan home's and another Sector's are as the last sync found them.
  try {
    for (const line of unreadablePlanLines(root))
      findings.push({ kind: "plan-unreadable", line, fixable: false });
  } catch {
    // no silo: its absence is reported above
  }

  // An ad-hoc signed fleetctl on a Mac: every upgrade makes the keychain ask again.
  for (const program of o.signing?.programs ?? []) {
    const line = adhocLine(
      program,
      o.signing?.read(program),
      undefined,
      o.signing?.release === true,
    );
    if (line !== null)
      findings.push({ kind: "adhoc-fleetctl", line, fixable: false });
  }

  return findings;
}

/**
 * The fleetctl the screens (and the watcher they start) run on this Mac, from the installed mod;
 * that is the program the keychain is asked by. Empty when no compiled fleetctl is installed.
 */
export function installedFleetctls(
  home: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const herdrHome = herdrHomeDir({ platform: "darwin", home, env });
  const fromMod = installedFleetctl(herdrHome, { platform: "darwin" });
  return fromMod === undefined ? [] : [fromMod];
}

// ---------------------------------------------------------------------------
// the repairs

function pruneOrphanBerths(c: Ctx): void {
  const r = spawnSync("git", ["worktree", "prune"], {
    cwd: c.root,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0)
    throw new DoctorError(
      `git worktree prune failed: ${r.stderr.trim() || "no output"}`,
    );
}

/** Check the spacedock and, with `fix`, repair what the fleet home mirror holds. */
export function runDoctor(
  target: string,
  o: DoctorOptions & { fix?: boolean } = {},
): DoctorResult {
  const platform = o.platform ?? (process.platform as Platform);
  const fix = o.fix === true;
  const p = { platform, home: o.home };

  // With no git at all the version check is the whole report; a missing target is still a missing target.
  if (gitVersionText(target) === "") {
    const start = normalizePath(target, p);
    if (!existsSync(start) || !statSync(start).isDirectory())
      throw new DoctorError(`not a folder: ${target}`);
    const findings = findDoctorFindings(target, o);
    return {
      root: start,
      findings,
      fixed: [],
      remaining: findings,
    };
  }

  const root = spacedockOf(target, p);
  const c: Ctx = {
    platform,
    home: o.home,
    fleetHome: o.fleetHome,
    root,
    mirrorDir: spacedockMirrorDir(root, {
      platform,
      home: o.home,
      fleetHome: o.fleetHome,
    }),
  };

  const findings = findDoctorFindings(target, o);
  if (!fix)
    return {
      root,
      findings,
      fixed: [],
      remaining: findings,
      base: baseOf(root),
      plan: planOf(root, p),
    };

  const fixed: string[] = [];
  const silo = joinPath(p, root, SILO_DIR);
  const siloWasGone = !existsSync(silo) || !statSync(silo).isDirectory();

  for (const f of findings) {
    if (f.kind === "exclude") {
      if (ensureExcludeEntry(root, p) === "added")
        fixed.push("re-added the exclude entry /.fleet/");
    } else if (f.kind === "hooks-path" && f.fixable) {
      gitConfigSet(root, "core.hooksPath", ".githooks");
      fixed.push("set core.hooksPath to .githooks");
    } else if (f.kind === "unsynced-answers") {
      commitDecisions(root);
      const p = pushDecisions(root);
      if (unsyncedAnswers(root, { graceMs: 0 }).length === 0)
        fixed.push(`sent the answers to origin (${p.line})`);
    } else if (f.kind === "plan-not-caught-up") {
      const p = pushDecisions(root);
      if (notCaughtUp(root) === undefined)
        fixed.push(`caught the checkout up with origin (${p.line})`);
    } else if (f.kind === "orphan-berths") {
      pruneOrphanBerths(c);
      fixed.push("pruned the orphan worktree records");
    } else if (f.kind === "charter" && f.fixable) {
      const ops = joinPath(p, silo, "ops.toml");
      // The commission below registers: ask before the charter is put back.
      assertRegistryReadable(
        getFleetHome({ home: o.home, fleetHome: o.fleetHome }),
      );
      mkdirSync(joinPath(p, ops, ".."), { recursive: true });
      copyFileSync(joinPath(p, c.mirrorDir, "ops.toml"), ops);
      // Bring the rest of the silo back too when git clean took the whole folder.
      commission(root, { platform, home: o.home, fleetHome: o.fleetHome });
      fixed.push(
        `restored the charter ${SILO_DIR}/ops.toml from the fleet home`,
      );
      if (siloWasGone) fixed.push("re-created the .fleet silo");
    } else if (f.kind === "ledger" && f.fixable) {
      const ledger = joinPath(p, root, SILO_DIR, "ledger", LEDGER_FILE);
      mkdirSync(joinPath(p, ledger, ".."), { recursive: true });
      copyFileSync(joinPath(p, c.mirrorDir, LEDGER_FILE), ledger);
      forgetChat(ledger); // built again from the restored ledger (task P10.SS1.SH1.T176)
      fixed.push(
        `restored the ledger ${SILO_DIR}/ledger/${LEDGER_FILE} from the fleet home`,
      );
    }
  }

  // What is left after the repairs is what the command reports and exits on.
  const remaining = findDoctorFindings(root, o);
  return {
    root,
    findings,
    fixed,
    remaining,
    base: baseOf(root),
    plan: planOf(root, p),
  };
}

// ---------------------------------------------------------------------------
// Command line

export const DOCTOR_USAGE =
  "Usage: fleetctl doctor [path] [--fix] [--json] [--rea] | doctor --fleet all [--json] [--mac <sector>] [--align [--class <ship class>] [--sector <sector>] [--dry-run]]";

/** True when the Spacedock at `root` holds an Assimilation, so its REA state matters. */
function holdsAssimilation(root: string): boolean {
  try {
    return readAssimilations(root).length > 0;
  } catch {
    return false;
  }
}

export interface DoctorCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Where relative paths and the default repository are taken from. */
  home?: string;
  platform?: Platform;
  /** How REA's programs are run; tests pass a runner over fake programs. */
  rea?: Runner;
  /**
   * The Mac signature check; tests pass stand-ins. Defaults to the real one on macOS unless
   * FLEETCTL_NO_SIGNING_CHECK=1 (the test preload sets it, so a test never reads the real install).
   */
  signing?: DoctorOptions["signing"];
  /**
   * How the machine essentials are looked at; tests pass stand-ins. Defaults to the real
   * machine unless FLEETCTL_NO_ESSENTIALS_CHECK=1 (the test preload sets it, so a test that
   * runs doctor through main() never looks at the real core, PATH, app or watcher).
   */
  essentials?: EssentialsProbe;
  /**
   * How GitHub is asked where Pages serves from (task P2.SS1.SH1.T42); tests pass stand-ins. Defaults to
   * `gh api` unless FLEETCTL_NO_PAGES_CHECK=1 (the test preload sets it, so a test never asks GitHub).
   * Its line is a warning: it never changes the exit code.
   */
  pages?: PagesProbe;
  /**
   * This machine's place in the live store (task P26.SS1.SH1.T3); tests pass stand-ins. Defaults to the real
   * check unless FLEETCTL_NO_LIVESTORE_CHECK=1 (the test preload sets it). Its line is information: it never
   * changes the exit code, because fleetctl works the same with no store.
   */
  liveStore?: () => Promise<SelfHealth>;
}

/** The line doctor prints for a folder that holds no Spacedock. */
export function notSpacedockLine(target: string): string {
  return `not a Spacedock: ${target} is not inside a git repository; run fleetctl commission in a repository to make one`;
}

/**
 * Run one `doctor` invocation; returns the exit code. The machine essentials come first and
 * need the core, so the run is asynchronous whenever they are checked.
 */
export function runDoctorCommand(
  args: string[],
  o: DoctorCommandOptions,
): number | Promise<number> {
  const fix = args.includes("--fix");
  const json = args.includes("--json");
  const wantRea = args.includes("--rea");
  const rest = args.filter(
    (a) => a !== "--fix" && a !== "--json" && a !== "--rea",
  );
  const unknown = rest.find((a) => a.startsWith("--"));
  if (unknown !== undefined || rest.length > 1) {
    o.err(DOCTOR_USAGE);
    return 1;
  }
  const target = rest[0] ?? ".";
  const lsProbe =
    o.liveStore ??
    (process.env.FLEETCTL_NO_LIVESTORE_CHECK === "1"
      ? undefined
      : () => fleetHealth(getFleetHome({ home: o.home })));
  if (lsProbe !== undefined)
    return lsProbe().then((ls) => {
      const probe =
        o.essentials ??
        (process.env.FLEETCTL_NO_ESSENTIALS_CHECK === "1"
          ? undefined
          : machineProbe({ platform: o.platform, home: o.home, target }));
      if (probe === undefined)
        return finishDoctor(rest, fix, json, wantRea, o, undefined, ls);
      return checkEssentials(probe).then((e) =>
        finishDoctor(rest, fix, json, wantRea, o, e, ls),
      );
    });
  const probe =
    o.essentials ??
    (process.env.FLEETCTL_NO_ESSENTIALS_CHECK === "1"
      ? undefined
      : machineProbe({ platform: o.platform, home: o.home, target }));
  if (probe === undefined)
    return finishDoctor(rest, fix, json, wantRea, o, undefined);
  return checkEssentials(probe).then((e) =>
    finishDoctor(rest, fix, json, wantRea, o, e),
  );
}

function finishDoctor(
  rest: string[],
  fix: boolean,
  json: boolean,
  wantRea: boolean,
  o: DoctorCommandOptions,
  essentials: Essentials | undefined,
  liveStore?: SelfHealth,
): number {
  const target = rest[0] ?? ".";
  let res: DoctorResult | undefined;
  let failure: string | undefined;
  let outside: string | undefined;
  try {
    const platform = o.platform ?? (process.platform as Platform);
    res = runDoctor(target, {
      platform: o.platform,
      home: o.home,
      fix,
      signing:
        o.signing ??
        (platform === "darwin" && process.env.FLEETCTL_NO_SIGNING_CHECK !== "1"
          ? {
              programs: installedFleetctls(o.home),
              read: (program) => readSignature(program),
              release: isReleaseInstall({ platform, home: o.home }),
            }
          : undefined),
    });
  } catch (e) {
    if (e instanceof NotASpacedockError) outside = notSpacedockLine(target);
    else if (e instanceof DoctorError) failure = e.message;
    else throw e;
  }
  // REA's section is information: it never changes the exit code (a REA fault never fails the rest).
  // The text shows it only on request or when the plan holds an Assimilation; the JSON always has it.
  const showRea =
    json || wantRea || (res !== undefined && holdsAssimilation(res.root));
  const rea = showRea ? reaStatus(o.rea ?? makeRunner()) : undefined;
  const pagesProbe =
    o.pages ??
    (process.env.FLEETCTL_NO_PAGES_CHECK === "1" ? undefined : ghPagesProbe);
  const pages =
    res === undefined || pagesProbe === undefined
      ? undefined
      : checkPagesSource(res.root, pagesProbe);
  // D21: a missing core, a missing app or no Ship Class program at all fails the run.
  const machineOk = essentials === undefined || essentials.fatal.length === 0;
  const spacedockOk =
    outside !== undefined || (res !== undefined && res.remaining.length === 0);
  if (json) {
    o.out(
      JSON.stringify(
        {
          ok: machineOk && spacedockOk,
          essentials: essentials?.lines ?? null,
          root: res?.root ?? null,
          spacedock: outside === undefined,
          error: failure ?? null,
          findings: (res?.remaining ?? []).map((f) => f.line),
          fixed: res?.fixed ?? [],
          base: res?.base ?? null,
          plan: res?.plan ?? null,
          pages: pages ?? null,
          liveStore: liveStore ?? null,
          rea,
        },
        null,
        2,
      ),
    );
    return machineOk && spacedockOk ? 0 : 1;
  }
  for (const l of essentials?.lines ?? []) o.out(l.line);
  // The essentials already said what git is; its finding is not printed twice.
  const shown = (fs: DoctorFinding[]): DoctorFinding[] =>
    essentials === undefined ? fs : fs.filter((f) => f.kind !== "git-version");
  let code = machineOk ? 0 : 1;
  if (outside !== undefined) o.out(outside);
  else if (res === undefined) {
    o.err(`fleetctl doctor: ${failure}`);
    code = 1;
  } else if (res.findings.length === 0) o.out(`doctor ok: ${res.root}`);
  else {
    if (fix) {
      for (const line of res.fixed) o.out(line);
      if (res.remaining.length === 0) o.out(`doctor ok: ${res.root}`);
      else for (const f of shown(res.remaining)) o.out(f.line);
    } else for (const f of shown(res.findings)) o.out(f.line);
    if (res.remaining.length > 0) code = 1;
  }
  if (res !== undefined) o.out(baseLine(res.base));
  if (res?.plan !== undefined) o.out(`plan: ${res.plan.line}`);
  if (pages !== undefined) o.out(pages.line);
  if (liveStore !== undefined) {
    o.out(doctorLine(liveStore));
    const others = notJoinedLine(liveStore);
    if (others !== undefined) o.out(others);
  }
  if (rea !== undefined) for (const line of reaLines(rea)) o.out(line);
  return code;
}
