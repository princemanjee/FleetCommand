// One plan per project, whichever machine does the work (task P10.SS1.SH1.T83).
//
// Where the one plan lives: on the project's plan home, one machine named by the fleet setting
// `plan_home_sector` (`fleetctl plan home <sector>`), the same for every project. The owner's PC is the home in this
// fleet. The home's `.fleet/ledger/plan.json` (and `.fleet-plan/v2/plan.json` beside it) is the plan; the plans page
// reads it and nothing else.
//
// How another machine reads and updates it: every machine keeps its working copy (fleetctl's plan commands, dispatch
// and the watcher all read the local file, after merging it with the home's: task P10.SS1.SH1.T97, at the end), but a
// copy never grows on its own. After each plan write on a machine
// that is not the home, a detached `fleetctl plan sync --home` merges its copy with the home's over herdr-core's file
// calls (the same link `fleetctl sync` uses, never git's remote, so a public repository's plan stays private) and
// writes the result to both sides; each side's next plan read takes it in, as after a pull (src/plan-share.ts).
// The merge is three-way against the text both sides last agreed (`.fleet/ledger/plan.v2-home-base.json`), with the
// home's value winning a tie. The first time a machine meets the home there is no such text: its copy is folded in
// (src/plan-fold.ts), so the work both made joins and the rest is added, each move recorded.
//
// A throwaway fleet home (a test's or a trial's, in a temporary folder) never syncs its plan to a real machine (task
// P32.SS1.SH2.T12): only a side the caller hands in is reached. The same holds for a project in the temporary folder
// on a real fleet home (task P38.SS2.SH1.T2): a trial that did not name its own fleet home asked the real plan home.
//
// A test container (a Linux box reached through the Mac) has no plan home set, so its copy never syncs into the one
// plan, and the plans page never lists a hosted container's copy.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import {
  defaultFleetSettings,
  type FleetHomeOptions,
  getFleetHome,
  isInTempFolder,
  readFleetSettings,
  thisSector,
  writeFleetSettings,
} from "./fleet-home.ts";
import { stripBom } from "./paths.ts";
import { foldPlan } from "./plan-fold.ts";
import { oldPending } from "./plan-old.ts";
import {
  isUnshared,
  parseShared,
  planTextHash,
  planTextProblem,
  SHARED_PLAN_REL,
  sealedText,
  sharedPlanPath,
  stripConflicts,
  swapShared,
} from "./plan-share.ts";
import { type Plan, readPlan, validatePlan } from "./plan-store.ts";
import {
  clearUnreadable,
  noteUnreadable,
  unreadableAdvice,
} from "./plan-unreadable.ts";
import {
  ancestorsFor,
  mergePlanTexts,
  newestCommon,
  type OtherSide,
  pauseBeforeRetry,
  SwapUnavailable,
} from "./private-share.ts";
import { writeAtomic } from "./rename-over.ts";
import { isTestFleet } from "./secret-store.ts";
import { isSectorName } from "./sector-names.ts";

/** The plan home named in the fleet settings, or undefined when none is set. */
export function planHome(o: FleetHomeOptions = {}): string | undefined {
  try {
    const s = readFleetSettings(getFleetHome(o));
    return s?.plan_home_sector;
  } catch {
    return undefined;
  }
}

/**
 * Why the plan of `root` may not go to another machine from this fleet home; undefined when it may. With no `root`,
 * only the fleet home is judged. A project in the temporary folder is a trial's, whatever home it runs on.
 */
export function throwawayHome(
  o: FleetHomeOptions = {},
  root?: string,
): string | undefined {
  if (isTestFleet(getFleetHome(o)))
    return "this is a throwaway fleet home, whose plan is never synced to a real machine";
  if (root !== undefined && isInTempFolder(root))
    return "this project is in the temporary folder, and its plan is never synced to a real machine";
  return undefined;
}

/** Set (or with undefined, clear) the plan home in this machine's fleet settings. */
export function setPlanHome(
  sector: string | undefined,
  o: FleetHomeOptions = {},
): void {
  if (sector !== undefined && !isSectorName(sector))
    throw new Error(`not a sector name: "${sector}"`);
  const home = getFleetHome(o);
  const s = readFleetSettings(home) ?? defaultFleetSettings();
  if (sector === undefined) delete s.plan_home_sector;
  else s.plan_home_sector = sector;
  writeFleetSettings(home, s);
}

const canon = (s: string | undefined) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");

/**
 * Whether this machine is the plan home `home`: its Sector name or its host name is that name (the PC is `windows`
 * to itself and `prince-desktop` to the Mac).
 */
export function isPlanHome(
  home: string | undefined,
  here: { sector?: string; host?: string } = {},
  o: FleetHomeOptions = {},
): boolean {
  if (home === undefined) return true; // no home: every copy is its own, as before
  const names = [here.sector ?? thisSector(o), here.host ?? safeHost()].map(
    canon,
  );
  return names.includes(canon(home));
}

function safeHost(): string {
  try {
    return hostname();
  } catch {
    return "";
  }
}

/** The plan text this machine and the home last agreed on: the base of the next merge with the home. */
export function homeBasePath(root: string): string {
  return join(root, ".fleet", "ledger", "plan.v2-home-base.json");
}

/** When this machine's copy last matched the home's, in ms: the age a command gives when the home is away. */
export function homeAgreedPath(root: string): string {
  return join(root, ".fleet", "home-agreed-at");
}

/** How old this machine's copy is against the home's, in words. */
function copyAge(root: string, now: number): string {
  let at = Number(readText(homeAgreedPath(root)) ?? Number.NaN);
  if (!Number.isFinite(at))
    try {
      // From before the time was kept: the file of the last merge that changed anything.
      at = statSync(homeBasePath(root)).mtimeMs;
    } catch {
      return "never matched with it yet";
    }
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  const words =
    min < 1
      ? "less than 1 min"
      : min < 60
        ? `${min} min`
        : min < 48 * 60
          ? `${Math.floor(min / 60)} h`
          : `${Math.floor(min / 1440)} days`;
  return `last matched with it ${words} ago`;
}

function readText(file: string): string | undefined {
  try {
    return stripBom(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export interface HomeSyncResult {
  /**
   * none: no plan on either side; same: nothing to do; sent: the home had none; folded: first meeting; merged;
   * busy: no merge got through: a plan changed at every try, or the home's FleetCommand is too old to check its
   * plan before a write (task P30.SS1.SH1.T76); both copies are kept and the First Mate is told;
   * away: the home could not be reached or written; the changes wait here and the First Mate is told;
   * unreadable: a copy exists but could not be read, so neither was changed (task P30.SS1.SH1.T73).
   */
  plan:
    | "none"
    | "same"
    | "sent"
    | "folded"
    | "merged"
    | "busy"
    | "away"
    | "unreadable";
  /** On a fold: how many items joined the home's, were added under a new id, kept their id. */
  joined?: number;
  moved?: number;
  kept?: number;
  line: string;
}

/** How many times a sync starts again when the home's plan or this machine's changed after it was read. */
export const HOME_SYNC_TRIES = 5;

/** This machine's plan as a sync sees it: the shared file (or the local plan when none), and a key of both files. */
interface HereSnapshot {
  text: string | undefined;
  key: string;
  /** The shared file alone, as `swapShared` names it. */
  shared: string;
}

function snapshotHere(root: string): HereSnapshot {
  const local = readText(join(root, ".fleet", "ledger", "plan.json"));
  const shared = readText(sharedPlanPath(root));
  return {
    text: shared ?? local,
    key: JSON.stringify([shared ?? null, local ?? null]),
    shared: planTextHash(shared),
  };
}

/**
 * Write `text` here as the shared plan and the new base with the home, under the plan's lock, only when this
 * machine's plan is still `seen` (task P10.SS1.SH1.T174). False when a plan write landed while the home was being
 * reached: nothing is written, so that write is kept, and the sync starts again. The lock is taken only here, after
 * the calls to the home, never across one.
 */
async function writeHereIfUnchanged(
  root: string,
  seen: HereSnapshot,
  text: string,
): Promise<boolean> {
  // A folder fleetctl has not commissioned keeps no copy (and taking the lock would make a silo there).
  if (!existsSync(join(root, ".fleet"))) return true;
  const wrote = await swapShared(root, seen.shared, text, {
    still: () => snapshotHere(root).key === seen.key,
    also: () => {
      if (readText(homeBasePath(root)) !== text)
        writeAtomic(homeBasePath(root), text);
      writeAtomic(homeAgreedPath(root), String(Date.now()));
    },
  });
  return wrote === "written";
}

/**
 * The home could not be reached, or its plan could not be read or written (task P30.SS1.SH1.T76): one line, and a
 * record for doctor and the First Mate until a sync gets through. It said nothing, or stopped with a bare error.
 */
export function homeAway(
  root: string,
  why: string,
  o: { homeName: string; now?: string },
): HomeSyncResult {
  noteUnreadable(root, {
    where: "home-away",
    file: `the plan home ${o.homeName}'s ${SHARED_PLAN_REL}`,
    why,
    ...(o.now === undefined ? {} : { now: o.now }),
  });
  return {
    plan: "away",
    line: `not synced with the plan home ${o.homeName}: ${why}; this machine's changes are kept here, and the next sync takes them`,
  };
}

/**
 * Bring this machine's copy of `root`'s plan and the plan home's copy together (`home` reads and writes the home's
 * checkout). Both end up with the same text, and it becomes the base of the next merge.
 *
 * Task P10.SS1.SH1.T174: the calls to the home take time, and a plan write here may land meanwhile. This machine's
 * copy is written only under the plan's lock and only when it is still the copy the merge used; otherwise the sync
 * starts again from the new copy (the home already holds the earlier merge, which the next try takes as the home's
 * side, against the same base). The lock is never held across a call to the home.
 */
export async function syncWithHome(
  root: string,
  home: OtherSide,
  o: { machine: string; homeName: string; now?: string },
): Promise<HomeSyncResult> {
  let why = `it or this machine's plan changed at each of ${HOME_SYNC_TRIES} tries`;
  try {
    for (let i = 1; i <= HOME_SYNC_TRIES; i++) {
      if (i > 1) await pauseBeforeRetry(i);
      const r = await syncWithHomeOnce(root, home, o);
      if (r === undefined) continue;
      if (r.plan !== "unreadable") clearUnreadable(root, "home-busy");
      if (r.plan !== "away") clearUnreadable(root, "home-away");
      return r;
    }
  } catch (e) {
    const said = e instanceof Error ? e.message : String(e);
    if (!(e instanceof SwapUnavailable)) return homeAway(root, said, o);
    why = said;
  }
  // Both copies stay as they are, and it is recorded for doctor and the First Mate until a sync gets through.
  noteUnreadable(root, {
    where: "home-busy",
    file: `the plan home ${o.homeName}'s ${SHARED_PLAN_REL}`,
    why,
    ...(o.now === undefined ? {} : { now: o.now }),
  });
  return {
    plan: "busy",
    line: `not merged with the plan home ${o.homeName}: ${why}; both copies are kept, and the next sync takes the changes`,
  };
}

/** One try; undefined when the home's plan or this machine's changed after it was read. */
async function syncWithHomeOnce(
  root: string,
  home: OtherSide,
  o: { machine: string; homeName: string; now?: string },
): Promise<HomeSyncResult | undefined> {
  const rel = SHARED_PLAN_REL;
  // A save here that was stopped before it was shared goes along, and what an older build wrote here.
  if (isUnshared(root) || oldPending(root)) readPlan(root);
  const seen = snapshotHere(root);
  const hereText = seen.text;
  // The base changes only in a sync's locked write, which checks `seen` first.
  const agreed = readText(homeBasePath(root));
  const thereRead = await home.read(rel);
  // An empty file holds nothing to keep: it is no plan.
  const thereText = thereRead?.trim() === "" ? undefined : thereRead;
  const base = newestCommon(root, agreed, hereText, thereText);
  const writeHere = (text: string) => writeHereIfUnchanged(root, seen, text);
  // Task P30.SS1.SH1.T76: the home is written only while it still holds what was read; two machines that synced at
  // once each wrote the whole file, and the first one's Task was gone.
  const writeHome = async (text: string) =>
    (await home.swap(rel, thereRead, text)) === "written";
  // Task P30.SS1.SH1.T73: a copy that exists and cannot be read (a newer fleetctl's, a damaged file, a read that
  // failed) is not "no plan". Both copies stay as they are, this plan's sync stops here, and it is recorded for
  // doctor and the First Mate. It used to be overwritten with the other side's copy.
  const stop = (what: string, why: string): HomeSyncResult => ({
    plan: "unreadable",
    line: `${what}; neither copy was changed; ${unreadableAdvice(why)}`,
  });
  const failed = thereText === undefined ? home.failed?.(rel) : undefined;
  if (failed !== undefined)
    return homeAway(root, `its plan could not be read (${failed})`, o);
  const stamp = o.now === undefined ? {} : { now: o.now };
  const whyThere = planTextProblem(thereText);
  if (whyThere !== undefined) {
    const file = `the plan home ${o.homeName}'s ${rel}`;
    noteUnreadable(root, { where: "home", file, why: whyThere, ...stamp });
    return stop(
      `${file} exists but cannot be read as a plan (${whyThere})`,
      whyThere,
    );
  }
  // It reads: its record goes, under whichever name a sync recorded this machine (`fleetctl sync` records the
  // same copy as `sector:<name>`), so doctor does not go on naming a copy that is fine.
  clearUnreadable(root, "home");
  clearUnreadable(root, `sector:${o.homeName}`);
  const whyHere = planTextProblem(hereText);
  if (whyHere !== undefined) {
    const file = existsSync(sharedPlanPath(root))
      ? sharedPlanPath(root)
      : join(root, ".fleet", "ledger", "plan.json");
    noteUnreadable(root, { where: "here", file, why: whyHere, ...stamp });
    return stop(
      `${file} exists but cannot be read as a plan (${whyHere})`,
      whyHere,
    );
  }
  if (hereText === undefined && thereText === undefined)
    return { plan: "none", line: "no plan on this machine or the plan home" };
  if (thereText === undefined) {
    const p = parseShared(hereText);
    if (p === undefined)
      return { plan: "none", line: "this machine's plan could not be read" };
    const text = sealedText(root, stripConflicts(p), p.conflicts, "sync");
    if (!(await writeHome(text))) return undefined;
    if (!(await writeHere(text))) return undefined;
    return {
      plan: "sent",
      line: `the plan home ${o.homeName} had no plan: this machine's was sent`,
    };
  }
  if (hereText === undefined) {
    if (!(await writeHere(thereText))) return undefined;
    return { plan: "same", line: `took the plan from ${o.homeName}` };
  }
  if (base === undefined) {
    // The first meeting: fold this machine's copy into the one plan.
    const one = parseShared(thereText);
    const mine = parseShared(hereText);
    if (one === undefined || mine === undefined)
      return {
        plan: "none",
        line: "a plan could not be read; nothing changed",
      };
    const r = foldPlan(one, mine, {
      from: o.machine,
      machine: o.machine,
      now: o.now,
    });
    const plain = stripConflicts(r.plan);
    const problems = validatePlan(plain);
    if (problems.length > 0)
      return {
        plan: "none",
        line: `the folded plan would be invalid (${problems[0]}); nothing changed`,
      };
    const text = sealedText(root, plain, r.plan.conflicts, "sync");
    if (text !== thereText && !(await writeHome(text))) return undefined;
    if (!(await writeHere(text))) return undefined;
    return {
      plan: "folded",
      joined: r.joined.length,
      moved: r.moved.length,
      kept: r.kept.length,
      line: `folded this machine's plan into ${o.homeName}'s: ${r.joined.length} items were already there, ${r.kept.length} added under their own id, ${r.moved.length} added under a new id (listed in fleetctl plan conflicts)`,
    };
  }
  // The home's side is "ours": it wins a tie.
  const merged = mergePlanTexts(base, thereText, hereText, {
    machine: o.machine,
    now: o.now,
    root,
    ancestor: await ancestorsFor(root, home, base, [thereText, hereText]),
  });
  if (merged === undefined)
    return {
      plan: "none",
      line: "the two plans could not be merged; nothing changed",
    };
  if (merged === thereText && merged === hereText) {
    if (!(await writeHere(merged))) return undefined;
    return { plan: "same", line: `the plan matches ${o.homeName}'s` };
  }
  if (merged !== thereText && !(await writeHome(merged))) return undefined;
  if (!(await writeHere(merged))) return undefined;
  return { plan: "merged", line: `merged with ${o.homeName}'s plan` };
}

/** The plan `text` names as a plan (for a plan file given by hand); throws when it is not one. */
export function planFromText(text: string): Plan {
  const p = parseShared(stripBom(text));
  if (p === undefined) throw new Error("not a plan file");
  return stripConflicts(p);
}

/** This fleetctl as a command: bun and the source entry in a checkout, the compiled program otherwise. */
function selfArgv(): string[] {
  const entry = join(import.meta.dir, "cli.ts");
  return existsSync(entry) ? [process.execPath, entry] : [process.execPath];
}

/**
 * After a plan write on a machine that is not the plan home: merge with the home soon, in a detached
 * `fleetctl plan sync --home`, one for a burst of writes. Off in tests (FLEETCTL_NO_SHARED_PLAN) and where no home
 * is set or this machine is the home.
 */
export function syncHomeSoon(root: string, o: FleetHomeOptions = {}): boolean {
  if (process.env.FLEETCTL_NO_SHARED_PLAN || process.env.FLEETCTL_NO_HOME_SYNC)
    return false;
  const home = planHome(o);
  if (home === undefined || isPlanHome(home, {}, o)) return false;
  if (throwawayHome(o, root) !== undefined) return false;
  const mark = join(root, ".fleet", "home-sync-pending");
  try {
    const at = Number(readFileSync(mark, "utf8"));
    if (Date.now() - at < 60_000) return false;
  } catch {
    // none waiting
  }
  try {
    writeFileSync(mark, String(Date.now()));
  } catch {
    return false;
  }
  try {
    const [program, ...lead] = selfArgv();
    const kid = spawn(
      program as string,
      [...lead, "plan", "sync", "--home", "--delay", "5", "--root", root],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    kid.on("error", () => {});
    kid.unref();
    return true;
  } catch {
    return false;
  }
}

/** The waiting home sync is starting: later writes start their own. */
export function clearHomeSyncPending(root: string): void {
  try {
    writeFileSync(join(root, ".fleet", "home-sync-pending"), "0");
  } catch {
    // no silo
  }
}

// ---------------------------------------------------------------------------
// Reads see the home's plan (task P10.SS1.SH1.T97)
//
// Writes went to the home, but reads never came from it: on the Mac (home prince-desktop) `fleetctl dispatch
// P10.SS1.SH1.T96` said "plan: no such item" for a Task the PC had made, until `fleetctl sync --on prince-desktop`.
// Now dispatch, task and plan commands on a machine that is not the home merge with the home first, under a short
// time limit; when the home does not answer in time the command goes on with this machine's copy. The watcher does
// the same on a timer, so the plans page and the standing order see the home's plan too.

/** How long a command waits for the plan home before it reads this machine's copy. */
export const HOME_PULL_TIMEOUT_MS = 3_000;
/** How long the watcher waits: nobody waits on it, so a slow home still gets through. */
export const HOME_PULL_WATCHER_TIMEOUT_MS = 8_000;
/** A pull this recent is fresh enough: a burst of commands waits on the home once. */
export const HOME_PULL_FRESH_MS = 15_000;
/** How often the watcher refreshes each project's plan from the home. */
export const HOME_PULL_EVERY_MS = 60_000;

export interface HomePullOptions extends FleetHomeOptions {
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  /** Pull even when the last pull was recent (the watcher's timer). */
  force?: boolean;
  /** Runs `argv` (fleetctl's own arguments) with a time limit; tests pass a fake. Default: a child fleetctl. */
  run?: (
    argv: string[],
    timeoutMs: number,
  ) => Promise<{ code: number | null; timedOut: boolean }>;
  /** The time now in ms (tests). */
  now?: () => number;
}

export interface HomePullResult {
  /** skipped: nothing to pull (no home, this is the home, off, fresh); pulled; timed-out; failed. */
  state: "skipped" | "pulled" | "timed-out" | "failed";
  /** For a skip, why; otherwise what happened, in a line fit to show. */
  line: string;
}

/** Where the time of this project's last pull from the home is kept, with ` failed` after it when it did not answer. */
export function homePullMarkPath(root: string): string {
  return join(root, ".fleet", "home-pull-at");
}

function runSelf(
  argv: string[],
  timeoutMs: number,
  env: Record<string, string | undefined>,
): Promise<{ code: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    const [program, ...lead] = selfArgv();
    let timedOut = false;
    let kid: ReturnType<typeof spawn>;
    try {
      kid = spawn(program as string, [...lead, ...argv], {
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, ...env, FLEETCTL_NO_HOME_PULL: "1" },
      });
    } catch {
      resolve({ code: null, timedOut: false });
      return;
    }
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        kid.kill();
      } catch {
        // gone already
      }
    }, timeoutMs);
    kid.on("error", () => {
      clearTimeout(timer);
      resolve({ code: null, timedOut });
    });
    kid.on("exit", (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut });
    });
  });
}

/**
 * Before a plan read on a machine that is not the plan home: merge `root`'s plan with the home's
 * (`fleetctl plan sync --home`), waiting at most `timeoutMs`. Never throws; when the home is away the read goes on
 * with this machine's copy. Off in tests (FLEETCTL_NO_SHARED_PLAN), inside the sync itself (FLEETCTL_NO_HOME_PULL),
 * where no home is set, on the home, and for a folder fleetctl has not commissioned.
 */
export async function pullFromHome(
  root: string,
  o: HomePullOptions = {},
): Promise<HomePullResult> {
  const env = o.env ?? process.env;
  const skip = (line: string): HomePullResult => ({ state: "skipped", line });
  if (
    env.FLEETCTL_NO_SHARED_PLAN ||
    env.FLEETCTL_NO_HOME_SYNC ||
    env.FLEETCTL_NO_HOME_PULL
  )
    return skip("off");
  const fo = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
  const home = planHome(fo);
  if (home === undefined) return skip("no plan home set");
  if (isPlanHome(home, {}, fo)) return skip("this machine is the plan home");
  if (!existsSync(join(root, ".fleet"))) return skip("not a fleetctl project");
  const throwaway = o.run === undefined ? throwawayHome(fo, root) : undefined;
  if (throwaway !== undefined) return skip(throwaway);
  const now = o.now ?? Date.now;
  const mark = homePullMarkPath(root);
  const using = () =>
    `using this machine's copy of the plan, ${copyAge(root, now())}`;
  const away = () =>
    `could not reach the plan home ${home} (fleetctl plan sync --home says why): ${using()}`;
  if (!o.force) {
    const [at, failed] = (readText(mark) ?? "").trim().split(" ");
    if (at && now() - Number(at) < HOME_PULL_FRESH_MS)
      return failed === undefined
        ? skip("pulled just now")
        : { state: "failed", line: away() };
  }
  const note = (text: string) => {
    try {
      writeFileSync(mark, text);
    } catch {
      // a read-only silo still pulls
    }
  };
  note(String(now()));
  const timeoutMs = o.timeoutMs ?? HOME_PULL_TIMEOUT_MS;
  const argv = ["plan", "sync", "--home", "--root", root];
  const r = await (o.run ?? ((a, t) => runSelf(a, t, env)))(argv, timeoutMs);
  if (r.timedOut || r.code !== 0) note(`${now()} failed`);
  if (r.timedOut)
    return {
      state: "timed-out",
      line: `the plan home ${home} did not answer within ${Math.round(timeoutMs / 1000)} s: ${using()}`,
    };
  if (r.code !== 0)
    return {
      state: "failed",
      line: away(),
    };
  return { state: "pulled", line: `merged with ${home}'s plan` };
}

/**
 * The Sector `fleetctl sync` uses when none is named and several are connected (task P10.SS1.SH1.T97): the plan
 * home, when this machine is not it and the home is among them (by Sector name or host). Otherwise undefined, and
 * sync still asks for --on.
 */
export function homeAmong<T extends { name: string; host?: string | null }>(
  connected: T[],
  home: string | undefined,
  isHome: boolean,
): T | undefined {
  if (home === undefined || isHome || canon(home) === "") return undefined;
  return (
    connected.find((m) => canon(m.name) === canon(home)) ??
    connected.find((m) => canon(m.host ?? "") === canon(home))
  );
}
