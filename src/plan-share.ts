// The plan travels with the project in git (task P8.SS1.SH1.T90). The plan used to live only in each machine's
// `.fleet/ledger/plan.json`, which git never sees, so one project had a different plan on each machine. Now the
// plan is also `.fleet-plan/v2/plan.json` at the repository's root, tracked by git like the decision files of T84
// (`.fleet-plan/plan.json` beside it is what older builds read and write: src/plan-old.ts):
//
//   * every plan write (src/plan-store.ts, `updatePlan`) writes both files under the plan's lock, and a background
//     `fleetctl hold commit` commits `.fleet-plan/` (with `.fleet-decisions/`) on the checkout's own branch and
//     pushes it under T84's rule (only when every unpushed commit is plan or decision files, as a fast-forward);
//   * a pull (or any git merge) brings the other machines' plan into `.fleet-plan/v2/plan.json`; git merges two
//     changed copies with `fleetctl plan merge-driver` (registered in the checkout's git config and named in
//     `.fleet-plan/v2/.gitattributes`), which is the three-way merge of src/plan-merge.ts;
//   * the next read or write here sees the file differ from the copy this machine last wrote or took
//     (`.fleet/ledger/plan.v2-shared-base.json`) and takes it in: the local plan file becomes the shared one, or, when
//     this machine also changed its plan meanwhile, the merge of both. So after a normal pull every machine reads
//     the same plan.
//   * the first time (the migration): a machine whose repository has no shared plan yet shares its own; a machine
//     that finds one already shared merges its own plan into it with no common base, keeping every task, status and
//     decision of both, and lists what disagreed in the file's `conflicts` for the First Mate
//     (`fleetctl plan conflicts`). Its plan file from before is kept as `.fleet/ledger/plan.before-shared.json`.
//
// Off when FLEETCTL_NO_SHARED_PLAN is set (the test preload sets it); a folder with no `.fleet/` silo (an agent's
// isolated copy) never reads or writes the shared plan.

import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { SILO_DIR } from "./commission.ts";
import {
  commitSharedSoon,
  type DecisionRecord,
  decisionsDir,
  readDecisionFiles,
  recordOf,
  writeDecisionFile,
} from "./decision-files.ts";
import { runGitHidden } from "./git-run.ts";
import { withLedgerLock } from "./ledger.ts";
import { stripBom } from "./paths.ts";
import {
  caughtUp,
  conflictKey,
  dropsAnything,
  laterMark,
  type MergeResult,
  mergePlans,
  type PlanConflict,
  recordGone,
  type SharedPlan,
  stable,
} from "./plan-merge.ts";
import { isCopy, OLD_PLAN_REL, settleOld } from "./plan-old.ts";
import { withNewerEdits } from "./plan-order.ts";
import {
  covers,
  keptBefore,
  newerKept,
  remember,
  type Version,
  versionOf,
  withSeal,
  writerId,
} from "./plan-seal.ts";
import {
  type Plan,
  PlanError,
  type PlanItem,
  serializePlan,
  validatePlan,
} from "./plan-store.ts";
import { clearUnreadable, noteUnreadable } from "./plan-unreadable.ts";
import { REAL_PLAN, writeAtomic } from "./rename-over.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The folder of the shared plan at a repository's root; tracked by git, unlike `.fleet/`. */
export const PLAN_DIR = ".fleet-plan";
/**
 * The shared plan, relative to the repository (task P30.SS1.SH1.T76): a name no FleetCommand before this one knows, so
 * none can write over it. The file they know, `.fleet-plan/plan.json`, is a copy and an inbox (src/plan-old.ts).
 */
export const SHARED_PLAN_REL = `${PLAN_DIR}/v2/plan.json`;
/**
 * The git merge drivers' names, in each folder's `.gitattributes` and the checkout's git config. The shared plan has
 * its own: an older build registers the first one only, so its merge is never run on this file.
 */
export const MERGE_DRIVER = "fleet-plan";
const MERGE_DRIVERS = [
  { dir: PLAN_DIR, name: MERGE_DRIVER },
  { dir: `${PLAN_DIR}/v2`, name: `${MERGE_DRIVER}-2` },
];

export function sharedPlanPath(root: string): string {
  return join(root, PLAN_DIR, "v2", "plan.json");
}

function ledgerFile(root: string, name: string): string {
  return join(root, SILO_DIR, "ledger", name);
}

/** The shared plan as this machine last wrote or took it: the base of the next merge. */
export function basePath(root: string): string {
  return ledgerFile(root, "plan.v2-shared-base.json");
}
/** The shared file's size and time when it last matched the base, so a plain read need not read it. */
function seenPath(root: string): string {
  return ledgerFile(root, "plan.v2-shared-seen");
}
/** This machine's own plan from before the first merge with a shared one. */
export function beforeSharedPath(root: string): string {
  return ledgerFile(root, "plan.before-shared.json");
}

/** Whether the plan of `root` is shared: on, unless switched off for tests, in a commissioned checkout. */
export function sharingOn(root: string): boolean {
  if (process.env.FLEETCTL_NO_SHARED_PLAN) return false;
  return existsSync(join(root, SILO_DIR));
}

function readText(file: string): string | undefined {
  try {
    return stripBom(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

/** A shared plan's text as a plan plus its conflicts; undefined when it is not one (a half-merged file). */
export function parseShared(text: string | undefined): SharedPlan | undefined {
  if (text === undefined) return undefined;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (v === null || typeof v !== "object" || Array.isArray(v)) return undefined;
  const { conflicts, ...plan } = v as SharedPlan;
  if (validatePlan(plan).length > 0) return undefined;
  return {
    ...(plan as Plan),
    ...(Array.isArray(conflicts) && conflicts.length > 0 ? { conflicts } : {}),
  };
}

/**
 * Why a shared plan's text cannot be read as a plan (task P30.SS1.SH1.T73); undefined when it can, and when there
 * is no text at all (no file, or an empty one: nothing there to keep). A text this names must never be overwritten.
 */
export function planTextProblem(text: string | undefined): string | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch (e) {
    return `not valid JSON: ${(e as Error).message}`;
  }
  if (v === null || typeof v !== "object" || Array.isArray(v))
    return "not a JSON object";
  const { conflicts: _c, ...plan } = v as SharedPlan;
  const problems = validatePlan(plan);
  if (problems.length === 0) return undefined;
  const more = problems.length - 3;
  return `${problems.slice(0, 3).join("; ")}${more > 0 ? `; and ${more} more` : ""}`;
}

export function stripConflicts(p: SharedPlan): Plan {
  const { conflicts: _c, ...plan } = p;
  return plan;
}

/** The shared file's text: the plan as plan.json stores it, then its conflicts. */
export function serializeShared(
  plan: Plan,
  conflicts: PlanConflict[] = [],
): string {
  const body = { ...stripConflicts(plan as SharedPlan) } as SharedPlan;
  if (conflicts.length > 0) body.conflicts = conflicts;
  return serializePlan(body);
}

/**
 * The text this checkout writes: {@link serializeShared} with its seal, so a merge knows which build wrote it. A sync
 * seals under a name of its own (`by`): it may write the other machine's copy and not this one, and a save made here
 * meanwhile has not seen that copy, whatever its number.
 */
export function sealedText(
  root: string,
  plan: Plan,
  conflicts: PlanConflict[] = [],
  by: "save" | "sync" = "save",
): string {
  const id = writerId(root);
  if (id === undefined) return serializeShared(plan, conflicts);
  const writer = by === "sync" ? `${id}-sync` : id;
  return serializeShared(plan, withSeal(plan, conflicts, writer));
}

/** What names one copy of the shared plan: its text's hash, or `none` when there is no plan there (no file, or an empty one). */
export function planTextHash(text: string | undefined): string {
  const t = text === undefined ? "" : stripBom(text).trimEnd();
  return t === "" ? "none" : createHash("sha256").update(t).digest("hex");
}

/**
 * Write `text` as the shared plan of the checkout at `root` only when that file is still the copy `expect` names
 * ({@link planTextHash}), checked and written in one step under the plan's lock (task P30.SS1.SH1.T76). "changed":
 * another write landed since that copy was read, and nothing was written. Every write of a merge goes through here,
 * on this machine and, as `fleetctl plan swap`, on the plan home for another machine. `also` runs under the same
 * lock after the write; `still` can refuse it.
 */
export async function swapShared(
  root: string,
  expect: string,
  text: string,
  o: { still?: () => boolean; also?: () => void } = {},
): Promise<"written" | "changed"> {
  const why =
    text.trim() === "" ? "it is empty" : planTextProblem(stripBom(text));
  if (why !== undefined)
    throw new PlanError(`not written over the shared plan: ${why}`);
  const file = sharedPlanPath(root);
  // The plan's own lock; a folder that is not commissioned gets no silo from a lock.
  const lock = existsSync(join(root, SILO_DIR))
    ? ledgerFile(root, "plan.json")
    : file;
  return withLedgerLock(lock, {}, () => {
    // What an older build wrote comes in first: then this is not the copy that was read, and the caller merges again.
    if (settleOld(root) === "blocked") return "changed";
    const now = readText(file);
    if (planTextHash(now) !== expect || o.still?.() === false) return "changed";
    if (now !== text) {
      remember(root, now);
      writeAtomic(file, text);
      remember(root, text);
    }
    o.also?.();
    settleOld(root);
    return "written";
  });
}

function statKey(file: string): string | undefined {
  try {
    const s = statSync(file);
    return `${s.size}:${s.mtimeMs}`;
  } catch {
    return undefined;
  }
}

/**
 * Note the shared file as matching the base. `key` is its size and time taken before its text was read (task
 * P10.SS1.SH1.T174): a read outside the lock that took them after could mark as seen a file replaced in between,
 * and that file would never be taken in.
 */
function noteSeen(
  root: string,
  key: string | undefined = statKey(sharedPlanPath(root)),
): void {
  if (key === undefined) return;
  try {
    writeFileSync(seenPath(root), key);
  } catch {
    // a read-only silo: the next read compares the texts again
  }
}

/**
 * There while a save is in this machine's plan and not in its shared copy yet (task P30.SS1.SH1.T76): the write was
 * stopped, or another program held the file. The next read or save shares it.
 */
function unsharedPath(root: string): string {
  return ledgerFile(root, "plan.unshared");
}
export function isUnshared(root: string): boolean {
  return existsSync(unsharedPath(root));
}
export function markUnshared(root: string): void {
  refuseRealWrite(unsharedPath(root), REAL_PLAN);
  try {
    writeFileSync(unsharedPath(root), "");
  } catch {
    // a read-only silo: the save itself says so
  }
}
function clearUnshared(root: string): void {
  if (!isUnshared(root)) return;
  try {
    unlinkSync(unsharedPath(root));
  } catch {
    return; // the next read shares the same plan again, which changes nothing
  }
  clearUnreadable(root, "share-late");
}

/** The copy the shared file and this machine's plan last agreed on. */
export function sharedBase(root: string): SharedPlan | undefined {
  return parseShared(readText(basePath(root)));
}

/** The conflicts the shared file lists now. */
export function sharedConflicts(root: string): PlanConflict[] {
  return parseShared(readText(sharedPlanPath(root)))?.conflicts ?? [];
}

export interface Incoming {
  /** The plan this machine should now hold. */
  plan: Plan;
  /** The conflicts the shared file should list. */
  conflicts: PlanConflict[];
  /** The merge, when this machine's plan had changes of its own (or it is the first meeting). */
  merge?: MergeResult;
  /** No base: this machine's plan meets a shared one for the first time. */
  first: boolean;
  /** Ids moved by this merge or by the merge that made the incoming file (git's merge driver on any machine). */
  renamed: MergeResult["renamed"];
  /** The shared file's text this was made from: it is written over only while it is still that. */
  from: string | undefined;
}

/** The ids the incoming file's merges moved: its "renumbered" conflicts that the base did not list yet. */
function renamesSince(
  base: SharedPlan | undefined,
  shared: SharedPlan,
): MergeResult["renamed"] {
  const had = new Set((base?.conflicts ?? []).map(conflictKey));
  return (shared.conflicts ?? [])
    .filter((c) => c.kind === "renumbered" && !had.has(conflictKey(c)))
    .map((c) => ({
      from: String(c.other),
      to: String(c.kept),
      side: "theirs" as const,
    }));
}

/**
 * The shared plan with every title, description, priority and order this machine has a later edit of (task
 * P30.SS1.SH1.T61), and the later mark of the owner's authorization (T109): an older shared file put back (a git checkout, a restored copy) does not undo them. An id the
 * incoming file's merge gave to other work is left alone.
 */
function withLocalEdits(
  shared: Plan,
  local: Plan,
  renamed: MergeResult["renamed"],
): Plan {
  const mine = new Map(local.items.map((i) => [i.id, i]));
  const other = (id: string) =>
    renamed.some((r) => id === r.from || id.startsWith(`${r.from}.`));
  return {
    ...shared,
    items: shared.items.map((i) => {
      const m = mine.get(i.id);
      if (m === undefined || m.level !== i.level || other(i.id)) return i;
      const out = withNewerEdits(i, m);
      const mark = laterMark(out.authorized, m.authorized);
      return withLaterGo(
        stable(mark) === stable(out.authorized)
          ? out
          : { ...out, authorized: mark },
        m.go,
      );
    }),
  };
}

/** `i` with the later of its own press of Start work and `go` (task P30.SS2.SH1.T18). */
function withLaterGo(i: PlanItem, go: PlanItem["go"]): PlanItem {
  const later = laterMark(i.go, go);
  return later === undefined || stable(later) === stable(i.go)
    ? i
    : { ...i, go: later };
}

export function thisMachine(): string {
  return hostname();
}

/**
 * What the shared file brings in for a machine whose plan is `local`: undefined when it brings nothing (no file,
 * the file unchanged since this machine last wrote or took it, or a file git left half merged).
 */
export function incoming(
  root: string,
  local: Plan | undefined,
  o: { machine?: string; now?: string } = {},
): Incoming | undefined {
  if (!sharingOn(root)) return undefined;
  const file = sharedPlanPath(root);
  const key = statKey(file);
  if (key === undefined) return undefined;
  if (readText(seenPath(root)) === key && local !== undefined) return undefined;
  const text = readText(file);
  let shared = parseShared(text);
  if (shared === undefined) {
    // It exists and cannot be read: it stays as it is, and so does this machine's plan (task P30.SS1.SH1.T73).
    const why = planTextProblem(text);
    if (why !== undefined) noteUnreadable(root, { where: "here", file, why });
    return undefined;
  }
  clearUnreadable(root, "here");
  const opts = {
    machine: o.machine ?? thisMachine(),
    now: o.now,
    ancestor: (v: Version) => keptBefore(root, v)?.plan,
  };
  // A copy this checkout was sent and had not read yet, written over by an older FleetCommand from an older copy: it
  // is in the history, and is put back here (task P30.SS1.SH1.T76).
  const newer = newerKept(root, versionOf(shared));
  let putBack = false;
  if (newer !== undefined) {
    const seen = caughtUp(newer, shared, opts);
    if (!seen.behind) {
      putBack = true;
      const at = opts.now ?? new Date().toISOString();
      shared = {
        ...seen.plan,
        conflicts: [
          ...(seen.plan.conflicts ?? []),
          ...seen.put.map((c) => ({ at, on: opts.machine, ...c })),
        ],
      };
    }
  }
  const baseText = readText(basePath(root));
  if (!putBack && baseText === text && local !== undefined) {
    noteSeen(root, key);
    return undefined;
  }
  const base = parseShared(baseText);
  const renamed = renamesSince(base, shared);
  if (local === undefined)
    return {
      plan: stripConflicts(shared),
      conflicts: shared.conflicts ?? [],
      first: false,
      renamed,
      from: text,
    };
  // Taken as it is only when nothing this machine holds is gone from it: a gap is a removal only when it was
  // recorded, which the merge below looks at (task P30.SS1.SH1.T76).
  if (
    base !== undefined &&
    stable(stripConflicts(base)) === stable(local) &&
    covers(versionOf(shared), versionOf(base)) &&
    !dropsAnything(local, shared)
  )
    return {
      plan: withLocalEdits(stripConflicts(shared), local, renamed),
      conflicts: shared.conflicts ?? [],
      first: false,
      renamed,
      from: text,
    };
  if (base === undefined && stable(stripConflicts(shared)) === stable(local))
    return {
      plan: local,
      conflicts: shared.conflicts ?? [],
      first: true,
      renamed: [],
      from: text,
    };
  // This machine's plan changes only by its own writes, so what it lacks of the base it took away itself.
  const own = recordGone(base, local, base?.conflicts ?? [], {
    machine: o.machine ?? thisMachine(),
    now: o.now,
  });
  const merge = mergePlans(
    base,
    { ...local, ...(own.length > 0 ? { conflicts: own } : {}) },
    shared,
    { ...opts, oursName: "this machine", theirsName: "the shared plan" },
  );
  const merged = stripConflicts(merge.plan);
  // Where both copies changed a press of Start work, the later one stands, as for a Task's own mark.
  const presses = new Map(
    [...local.items, ...shared.items].flatMap((i) =>
      i.go === undefined ? [] : [[i.id, [] as PlanItem["go"][]] as const],
    ),
  );
  for (const i of [...local.items, ...shared.items])
    presses.get(i.id)?.push(i.go);
  const plan: Plan = {
    ...merged,
    items: merged.items.map((i) =>
      (presses.get(i.id) ?? []).reduce(withLaterGo, i),
    ),
  };
  const problems = validatePlan(plan);
  if (problems.length > 0)
    throw new PlanError(
      `the shared plan ${file} could not be merged with this machine's plan`,
      problems,
    );
  return {
    plan,
    conflicts: merge.plan.conflicts ?? [],
    merge,
    first: base === undefined,
    renamed: [...renamed, ...merge.renamed],
    from: text,
  };
}

const driverDone = new Set<string>();

/** The command git runs to merge two copies of the shared plan. */
export function mergeDriverCommand(): string {
  const exe = process.execPath.replace(/\\/g, "/");
  // The installed fleetctl is one program; run from source, `fleetctl` on PATH is the installed one.
  const program = /^fleetctl(\.exe)?$/i.test(basename(exe))
    ? `"${exe}"`
    : "fleetctl";
  return `${program} plan merge-driver %O %A %B`;
}

const DRIVERS_READ = [
  "config",
  "--local",
  "--get-regexp",
  "^merge\\..*\\.driver$",
];
const unmergedRead = () => [
  "ls-files",
  "-u",
  "--",
  OLD_PLAN_REL,
  SHARED_PLAN_REL,
];

/** The first questions a plan's sync asks git, for a reader of many projects to ask side by side (P30.SS1.SH1.T125). */
export const planShareReads = (): string[][] => [unmergedRead(), DRIVERS_READ];

/** Name the merge driver for git in this checkout (config) and in the repository (`.fleet-plan/.gitattributes`). */
export function ensureMergeDriver(root: string): void {
  for (const { dir, name } of MERGE_DRIVERS) {
    const attrs = join(root, dir, ".gitattributes");
    const text = `plan.json merge=${name}\n`;
    if (readText(attrs) === text) continue;
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(attrs, text);
  }
  if (driverDone.has(root)) return;
  driverDone.add(root);
  // Read once for every driver: a git start is slow on Windows, and bearings does this in each project.
  const read = runGitHidden(root, DRIVERS_READ);
  const have = new Map(
    read.out.split(/\r?\n/).map((line) => {
      const [key = "", ...value] = line.split(" ");
      return [key, value.join(" ")];
    }),
  );
  for (const { name } of MERGE_DRIVERS)
    registerDriver(root, name, have.get(`merge.${name}.driver`));
}

function registerDriver(
  root: string,
  name: string,
  have: string | undefined,
): void {
  const want = mergeDriverCommand();
  // A driver set by the installed fleetctl stays when this run is from source.
  if (have !== undefined && (have === want || want.startsWith("fleetctl ")))
    return;
  // The command first: a driver with a name and no command stops every merge of the file.
  const set = runGitHidden(root, [
    "config",
    "--local",
    `merge.${name}.driver`,
    want,
  ]);
  if (set.code === 0)
    runGitHidden(root, [
      "config",
      "--local",
      `merge.${name}.name`,
      "fleetctl plan merge (task P8.SS1.SH1.T90)",
    ]);
}

/**
 * Write the shared file (and the base it now is) for `plan`, then commit it in the background. Called under the
 * plan's lock with the plan just stored locally.
 *
 * Task P30.SS1.SH1.T73: a shared file that exists and cannot be read as a plan (a newer fleetctl's, a damaged one,
 * one git left half merged) is never written over: it and the base stay, the plan just stored locally stays, and
 * the file is recorded for doctor and the First Mate. The next read that can read it merges the two.
 *
 * Task P30.SS1.SH1.T76: nor is one that another write replaced since this machine took it in ("moved"): only the
 * copy this machine last wrote or took, or `from` (the copy `plan` was merged with), is written over. The caller
 * takes the new copy in; the base stays, so that merge sees what this machine changed.
 */
export function writeShared(
  root: string,
  plan: Plan,
  conflicts: PlanConflict[],
  from?: string,
  /**
   * Runs once the shared file holds the plan and before the base does. A merge stores the local plan here: stopped in
   * between, the next read merges again from the same base and finds each Task under the id the shared file gave it.
   * The local plan stored first, a stop left a Task under an id only this machine knew, and two stops made it two.
   */
  stored?: () => void,
): "written" | "same" | "unreadable" | "moved" {
  const file = sharedPlanPath(root);
  // A plan shared under the old name only, and not readable: nothing takes its place (task P30.SS1.SH1.T73).
  if (!existsSync(file) && settleOld(root) === "blocked") return "unreadable";
  const text = sealedText(root, plan, conflicts);
  ensureMergeDriver(root);
  const had = readText(file);
  const changed = had !== text;
  // The copy this machine last wrote or took is a plan; anything else is checked before it is replaced.
  if (changed && had !== readText(basePath(root))) {
    const why = planTextProblem(had);
    if (why !== undefined) {
      noteUnreadable(root, { where: "here", file, why });
      return "unreadable";
    }
    if (had !== from && planTextHash(had) !== "none") return "moved";
  }
  if (changed) {
    remember(root, had);
    writeAtomic(file, text);
    remember(root, text);
  }
  stored?.();
  if (readText(basePath(root)) !== text) writeAtomic(basePath(root), text);
  noteSeen(root);
  // The copy for older builds. What one wrote meanwhile is taken in now, and by this machine's plan at its next read.
  settleOld(root);
  clearUnshared(root);
  if (changed) commitSharedSoon(root);
  return changed ? "written" : "same";
}

/** Keep this machine's plan from before its first merge with a shared one. */
export function keepBeforeShared(root: string, localFile: string): void {
  const dest = beforeSharedPath(root);
  if (existsSync(dest) || !existsSync(localFile)) return;
  try {
    copyFileSync(localFile, dest);
  } catch {
    // best effort: the merge keeps every item anyway
  }
}

/**
 * Decisions whose id a merge moved: the decision file of the old id, when it is this decision's, moves with it,
 * so the Decisions page and the plan keep agreeing (src/decision-files.ts).
 */
export function moveDecisionFiles(
  root: string,
  plan: Plan,
  renamed: MergeResult["renamed"],
): string[] {
  if (renamed.length === 0 || !existsSync(decisionsDir(root))) return [];
  const files = readDecisionFiles(root);
  const out: string[] = [];
  const movedId = (id: string) => {
    for (const r of renamed)
      if (id === r.from || id.startsWith(`${r.from}.`))
        return r.to + id.slice(r.from.length);
    return id;
  };
  for (const item of plan.items) {
    if (item.hold === undefined) continue;
    for (const r of renamed) {
      if (!(item.id === r.to || item.id.startsWith(`${r.to}.`))) continue;
      const old = r.from + item.id.slice(r.to.length);
      const f: DecisionRecord | undefined = files.get(old);
      if (f === undefined || f.prompt !== item.hold.prompt) continue;
      if (movedId(f.origin) !== item.hold.origin) continue;
      // The old id may now be the other machine's decision: its file stays when that one matches it.
      const kept = plan.items.find((i) => i.id === old);
      const keptOwns =
        kept?.hold !== undefined &&
        kept.hold.origin === f.origin &&
        kept.hold.prompt === f.prompt;
      writeDecisionFile(root, recordOf(item, plan, f.held_on));
      if (!keptOwns) {
        try {
          unlinkSync(join(decisionsDir(root), `${old}.json`));
        } catch {
          // already gone
        }
      }
      out.push(`${old} -> ${item.id}`);
    }
  }
  if (out.length > 0) commitSharedSoon(root);
  return out;
}

// ---------------------------------------------------------------------------
// The git merge driver and a merge git left unfinished

/** `fleetctl plan merge-driver <base> <ours> <theirs>`: merge the three copies into `ours`. 0 when merged. */
export function runMergeDriver(
  baseFile: string,
  oursFile: string,
  theirsFile: string,
  o: { machine?: string; now?: string; root?: string } = {},
): { code: number; line: string } {
  const base = readText(baseFile);
  const ours = parseShared(readText(oursFile));
  const theirs = parseShared(readText(theirsFile));
  if (ours === undefined || theirs === undefined)
    return {
      code: 1,
      line: `not merged: ${ours === undefined ? "this side's" : "the other side's"} plan is not a valid plan`,
    };
  // The file older builds know: copies nobody changed say nothing of their own, the shared plan has it all. It is made
  // again from the merged plan at the next read. One an older build changed is merged, and keeps the marks of both.
  if (isCopy(theirs) && isCopy(ours))
    return { code: 0, line: "merged the plan's copy for older FleetCommands" };
  const b =
    base === undefined || base.trim() === "" ? undefined : parseShared(base);
  const r = mergePlans(b, ours, theirs, {
    machine: o.machine ?? thisMachine(),
    now: o.now,
  });
  const plan = stripConflicts(r.plan);
  const problems = validatePlan(plan);
  if (problems.length > 0)
    return { code: 1, line: `not merged: ${problems.slice(0, 3).join("; ")}` };
  // git runs the driver in the checkout it merges in.
  // The file older builds know keeps its marks and gets no seal: what one of them changed is still to be taken in.
  const marked = r.plan.conflicts?.some((c) => c.kind === "copy") === true;
  writeFileSync(
    oursFile,
    marked
      ? serializeShared(plan, r.plan.conflicts)
      : sealedText(o.root ?? process.cwd(), plan, r.plan.conflicts),
  );
  return {
    code: 0,
    line: `merged the plan: ${r.added.length} conflict${r.added.length === 1 ? "" : "s"} listed for the First Mate`,
  };
}

/**
 * The merged text to write over the shared file `now` holds: `merged` (git's three stages merged), or, when a plan
 * write replaced git's half-merged text with a plan of its own meanwhile, that plan's changes since this side's
 * stage (`ours`) merged in too (task P10.SS1.SH1.T174), so a plan command run during the merge is not lost.
 */
function withLateWrites(
  ours: string | undefined,
  merged: string,
  now: string | undefined,
  o: { machine?: string; now?: string; root: string },
): string {
  const late = parseShared(now);
  if (late === undefined || now === ours || now === merged) return merged;
  const r = mergePlans(parseShared(ours), late, parseShared(merged) ?? late, {
    machine: o.machine ?? thisMachine(),
    now: o.now,
    oursName: "this machine",
    theirsName: "the merge",
  });
  const plan = stripConflicts(r.plan);
  if (validatePlan(plan).length > 0) return merged;
  return sealedText(o.root, plan, r.plan.conflicts);
}

/**
 * A merge git stopped on the shared plan (a checkout with no merge driver configured, or an older fleetctl): merge
 * the three stages here, stage the result, and finish the merge commit when nothing else is left unmerged. The
 * shared file is written under the plan's lock (task P10.SS1.SH1.T174), merged again with any plan write made
 * since git stopped; the lock is not held while git commits.
 */
export async function finishUnmergedPlan(
  root: string,
  o: { machine?: string; now?: string } = {},
): Promise<string | undefined> {
  // Asked once for both files first: nearly every time neither is unmerged, and a git start is slow on Windows.
  const unmerged = runGitHidden(root, unmergedRead());
  if (unmerged.code !== 0 || unmerged.out === "") return undefined;
  // The file older builds know first: what one of them changed is then taken in with the shared plan.
  let line: string | undefined;
  for (const rel of [OLD_PLAN_REL, SHARED_PLAN_REL]) {
    const r = await finishUnmerged(root, rel, o);
    if (r === undefined) continue;
    if (!r.done) return r.line;
    line = r.line;
  }
  if (line === undefined) return undefined;
  await withLedgerLock(ledgerFile(root, "plan.json"), {}, () => {
    settleOld(root);
  });
  runGitHidden(root, ["add", "--", OLD_PLAN_REL, SHARED_PLAN_REL]);
  const left = runGitHidden(root, ["diff", "--name-only", "--diff-filter=U"]);
  const inMerge =
    runGitHidden(root, ["rev-parse", "-q", "--verify", "MERGE_HEAD"]).code ===
    0;
  if (left.out !== "" || !inMerge)
    return `${line}; staged (other files are still unmerged)`;
  const c = runGitHidden(root, ["commit", "--no-edit"]);
  return c.code === 0
    ? `${line}; the merge is committed`
    : `${line}; the merge is staged (commit: ${(c.err || c.out).split(/\r?\n/).pop()})`;
}

async function finishUnmerged(
  root: string,
  rel: string,
  o: { machine?: string; now?: string },
): Promise<{ done: boolean; line: string } | undefined> {
  const u = runGitHidden(root, ["ls-files", "-u", "--", rel]);
  if (u.code !== 0 || u.out === "") return undefined;
  const stage = (n: number) => {
    const r = runGitHidden(root, ["show", `:${n}:${rel}`]);
    return r.code === 0 ? r.out : undefined;
  };
  const tmp = join(root, SILO_DIR, `plan-merge-${process.pid}`);
  mkdirSync(tmp, { recursive: true });
  try {
    const files = [1, 2, 3].map((n) => {
      const f = join(tmp, `${n}.json`);
      writeFileSync(f, stage(n) ?? "");
      return f;
    });
    const r = runMergeDriver(
      files[0] as string,
      files[1] as string,
      files[2] as string,
      { ...o, root },
    );
    if (r.code !== 0) return { done: false, line: r.line };
    const merged = readFileSync(files[1] as string, "utf8");
    const ours = stage(2);
    await withLedgerLock(ledgerFile(root, "plan.json"), {}, () => {
      const file = join(root, rel);
      const now = readText(file);
      writeAtomic(file, withLateWrites(ours, merged, now, { ...o, root }));
    });
    clearUnreadable(root, "here");
    runGitHidden(root, ["add", "--", rel]);
    return { done: true, line: r.line };
  } finally {
    for (const n of [1, 2, 3])
      try {
        unlinkSync(join(tmp, `${n}.json`));
      } catch {
        // gone
      }
    try {
      rmdirSync(tmp);
    } catch {
      // not empty or gone
    }
  }
}

/**
 * Acknowledge conflicts in the shared list (task P10.SS1.SH1.T123): the numbers given (1 is the first listed), `all`,
 * or `joins` (every "duplicate" and "renumbered" record: the fold kept every item, so there is nothing to do). They
 * stay in the file, marked, so a fold or merge run again does not list them afresh.
 */
export function acknowledgedConflicts(
  list: PlanConflict[],
  which: number[] | "all" | "joins",
): PlanConflict[] {
  const pick = new Set(Array.isArray(which) ? which.map((n) => n - 1) : []);
  return list.map((c, i) => {
    const hit =
      which === "all" ||
      (which === "joins" &&
        (c.kind === "duplicate" || c.kind === "renumbered")) ||
      pick.has(i);
    return hit && c.acknowledged !== true ? { ...c, acknowledged: true } : c;
  });
}

/**
 * Clear conflicts from the shared list: the numbers given (1 is the first listed), or all. The records of what was
 * taken away on purpose stay: without one, the next merge would bring the removed Task back.
 */
export function clearedConflicts(
  list: PlanConflict[],
  which: number[] | "all",
): PlanConflict[] {
  const drop = which === "all" ? undefined : new Set(which.map((n) => n - 1));
  return list.filter(
    (c, i) =>
      c.kind === "gone" ||
      c.kind === "seal" ||
      (drop !== undefined && !drop.has(i)),
  );
}
