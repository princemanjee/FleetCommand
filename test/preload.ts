// Preloaded for every test run (bunfig.toml).
//
// 1. No test touches the real fleet home. Before any test file loads, FLEET_HOME is pointed at a
//    fresh temporary folder for the whole run, so a test that sets no fleet home of its own (or
//    restores "the previous value" after setting one) still writes into a temporary folder. The
//    real fleet home's top-level files (settings.json, the spacedock registry and the rest) are
//    read before the run and again after it; if one changed, appeared or went, the run fails and
//    names the file (task P8.SS1.SH1.T53: a test once rewrote the real settings.json). The caches
//    the running fleet rewrites by itself during a run (LIVE_FILES) are not compared. A change in
//    contents with no trace of the run in it is the running fleet's own (bug B2) and is reported
//    as a warning, not a failure (classifyRealHomeChanges).
// 2. Test files point FLEET_HOME at a folder inside their own temporary folder and remove that
//    temporary folder when they end, but the variable keeps naming the removed folder. Code that a
//    later file runs without its own setting then re-creates the fleet home there, and an empty
//    folder is left in the temporary folder. Every value given to FLEET_HOME is noted here and
//    removed when the whole run ends, with its parent folder if that is then empty.
// 5. The removal never touches a folder the run did not make (task P8.SS1.SH1.T46: a Commander's
//    test run noted the real fleet home it inherited and deleted it). A noted value is removed only
//    when it lies inside the temporary folder the run started with, and never when it is, holds or
//    lies inside the FLEET_HOME the run inherited; any other value is left where it is.
//
// The notes go through a Proxy on process.env. A test may replace process.env with a plain
// object (install-ui restores its environment that way), which would let the values set after
// the replacement go unnoted and the folders they name would remain. The wrapper is therefore
// re-applied before every test, and whatever FLEET_HOME the replaced object already names is
// noted at that moment, so a value is noted even if it was set while the wrapper was gone.
// First, so every module loaded after it sees the moved clock (FLEET_TEST_CLOCK_DAYS).
import "./shifted-clock.ts";
import { afterAll, afterEach, beforeEach } from "bun:test";
import { standInTreeHost } from "../src/agent-tree.ts";
import { standInDiskReader } from "../src/disk-guard.ts";
import { isDescendant, sampleParents } from "../src/process-tree.ts";
import { gateDirectTestRun } from "../src/test-lock-direct.ts";
import { standInDisk } from "./disk-standin.ts";

// No test reads the machine's real free disk space (task P30.SS1.SH1.T52): on a machine below the
// 20 GB floor every dispatch in the run was refused. A test about the floor passes its own reading.
standInDiskReader(standInDisk);

// No test ends a real program's tree (task P30.SS2.SH5.T5): a scripted terminal says `pid: 1`
// or `pid: 7`, and closing it must not look that number up on this machine. A test about
// ending a tree passes its own host.
standInTreeHost(() => undefined);

// 3. The gates' time limits ("woken within 10 s") are stretched for the tests, so a busy
//    machine cannot fail a gate for being slow. The acceptance run (no variable) keeps them.
process.env.FLEET_GATE_SLACK ??= "6";
// 4. `fleetctl install ui` and `upgrade` run through main() never swap a real icon (ticket 34).
process.env.FLEETCTL_NO_ICON ??= "1";
// `fleetctl limits` never starts the real Claude Code and Codex in a test (task P30.SS1.SH1.T120).
process.env.FLEETCTL_NO_LIMITS ??= "1";
// A start never asks the real Codex how it is signed in (task P30.SS1.SH1.T131); its own test clears this.
process.env.FLEETCTL_NO_SIGNIN_CHECK ??= "1";
// `install ui` through main() never switches a real Herdr window.
process.env.FLEETCTL_NO_WINDOW_SWITCH ??= "1";
// A test behaves the same in a Linux test container as anywhere else (task P10.SS1.SH1.T157: the docs update decision).
process.env.FLEETCTL_NO_CONTAINER_CHECK ??= "1";
// The Mac doctor never reads the signature of the real installed fleetctl in a test.
process.env.FLEETCTL_NO_SIGNING_CHECK ??= "1";
// `fleetctl doctor` run through main() never looks at the real core, PATH, Herdr app or watcher (review fix 08).
process.env.FLEETCTL_NO_ESSENTIALS_CHECK ??= "1";
process.env.FLEETCTL_NO_REA_TOOL ??= "1";
// `fleetctl doctor` never asks GitHub where Pages serves from in a test (task P2.SS1.SH1.T42).
process.env.FLEETCTL_NO_PAGES_CHECK ??= "1";
// A test never signs in to the live store (task P26.SS1.SH1.T3).
process.env.FLEETCTL_NO_LIVESTORE_CHECK ??= "1";
// P2.SS1.SH1.T57: `fleetctl task accept` never lands (merge, push, teardown) unless a test passes its own steps.
process.env.FLEETCTL_NO_AUTOLAND ??= "1";
// P30.SS1.SH1.T71: a test never changes the priority of a process on the machine: a stand-in
// terminal's made-up process number may be a real program of the owner's. The priority's own
// tests (test/work-priority.test.ts) start their own processes and pass their own setting.
process.env.FLEET_WORK_PRIORITY ??= "normal";
// P10.SS1.SH1.T238: a direct `bun test` of many files waits here for the machine's test lock, before
// the next line turns the lock off for the tests themselves (src/test-lock-direct.ts).
await gateDirectTestRun();
// P10.SS1.SH1.T235: a test's merge check never waits on the machine's test lock (the suite running it
// holds that already); a test of the lock names its own file with FLEET_TEST_LOCK.
process.env.FLEET_TEST_LOCK ??= "off";
// P8.SS1.SH1.T52: `fleetctl hold` and `plan block` ask a model in a detached fleetctl; never from a test.
process.env.FLEETCTL_NO_BG_SUGGEST ??= "1";
// P8.SS1.SH1.T84: `fleetctl hold` and `answer` commit decision files in a detached fleetctl; never from a test.
process.env.FLEETCTL_NO_DECISION_COMMIT ??= "1";
// P8.SS1.SH1.T90: the plan is shared in git (.fleet-plan/plan.json) only in a test about it (it clears the variable).
process.env.FLEETCTL_NO_SHARED_PLAN ??= "1";
// `fleetctl plan home <sector>` sets the home on every connected machine (task P10.SS1.SH1.T92): never from a test.
process.env.FLEETCTL_NO_PLAN_HOME_SPREAD ??= "1";
// Tests run in repositories with no origin; a test of the public-repository rule (T91) sets its own.
process.env.FLEETCTL_REPO_VISIBILITY ??= "private";
// P8.SS1.SH1.T84: no recommended Unblock it is approved by itself in a test that is not about it.
process.env.FLEETCTL_NO_AUTO_APPROVE ??= "1";
// 5. `fleetctl spend --period history` run through main() never opens the owner's MemPalace (P8.SS1.SH1.T47);
//    a test that wants one passes its own env.
process.env.FLEETCTL_NO_PALACE ??= "1";
// P29.SS3.SH1.T2: a done report owes no retro and no watcher calls a model for one, except in a test about it.
process.env.FLEETCTL_NO_RETRO ??= "1";
// P15.SS3.SH1.T3: lessons never read the owner's real PRM library in a test; a test about it names its own folder.
process.env.FLEETCTL_NO_LIBRARY ??= "1";
// P15.SS3.SH1.T3: `fleetctl search` never reads the owner's real Claude Code transcripts in a test.
process.env.FLEETCTL_NO_PAST_CHATS ??= "1";
// P15.SS3.SH1.T1: no test reaches the real Hindsight service, and corrections become proposed lessons only in
// a test about them (each clears the variable or passes its own options).
process.env.FLEETCTL_NO_HINDSIGHT ??= "1";
process.env.FLEETCTL_NO_LESSON_PROPOSALS ??= "1";
// P8.SS1.SH1.T81: `fleetctl install` and `upgrade` run through main() never add a login item that starts the watcher.
process.env.FLEETCTL_NO_AUTOSTART ??= "1";
// P8.SS1.SH1.T81: Record decision no longer waits for the Decisions page's reload; it runs on after the test. The
// test files share a Bun process, so each test waits for it here and a reload never reads the next test's fakes.
afterEach(async () => {
  // biome-ignore lint/suspicious/noExplicitAny: the FleetView mod's shared state
  const after = (globalThis as any).__fvDec3?.after;
  if (after)
    await Promise.race([after, new Promise((r) => setTimeout(r, 5000))]);
});
// P2.SS1.SH1.T65: a watcher started by a test never shares the fleet's member list with real machines.
// B43: a test that replaces process.env with a snapshot taken before this line would drop it, so
// keepRosterSyncOff() puts it back before every test as well.
function keepRosterSyncOff(): void {
  process.env.FLEETCTL_NO_ROSTER_SYNC ??= "1";
}
keepRosterSyncOff();
// P10.SS1.SH1.T65: a `secret set` run through main() never replicates to real machines in a test.
process.env.FLEETCTL_NO_SECRET_SYNC ??= "1";
// 6. No test reaches the real herdr-core (bug B2). A run started from a Commander's or the
//    supervisor's terminal inherits HC_TERMINAL_SOCKET (and on this account the default session
//    is the real core), so fleetctl run in-process by a test read the real fleet's live
//    terminals: decisions.test.ts then saw a real agent "working" and failed now and then in the
//    merge guard's check. Every run gets its own unused session; a test that wants a core starts
//    a private one and names it itself (test/private-core.ts).
delete process.env.HC_SOCKET;
delete process.env.HC_TERMINAL_SOCKET;
process.env.HC_SESSION = `fc-test-none-${process.pid}`;
// 7. The suite acts as the owner, also when an agent runs it in its own isolated copy (task P30.SS1.SH1.T47):
//    a command only the owner or the supervisor runs would refuse there. A test of that rule names its own caller.
delete process.env.FLEET_COMMANDER_TASK;
delete process.env.HC_TERMINAL_ID;
callerDefaults.cwd = tmpdir();
ownerSign.read = async () => undefined;

import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { callerDefaults } from "../src/agent-guard.ts";
import { FLEET_HOME_ENV, getFleetHome } from "../src/fleet-home.ts";
import { ownerSign } from "../src/owner-hand.ts";
import { processEnd } from "../src/proc.ts";
import { noteTestRun } from "../src/test-guard.ts";
import { failIfBackgroundAlive } from "./track-processes.ts";
import { closeAllHerdrApps } from "./ui-app.ts";

/** The real fleet home, as the environment named it before the run. */
export const realHome = getFleetHome();
/** The real fleet home's spacedock registry file. */
export const realRegistry = join(realHome, "spacedocks.json");

/**
 * Top-level files the running fleet (FleetView, the watcher) rewrites on its own while a test run
 * is under way; a change to one of them (or an atomic temp sibling like `usage-cache.json.<pid>.tmp`
 * written while replacing it) is not the run's doing.
 */
export const LIVE_FILES: readonly string[] = [
  "usage-cache.json",
  "spend-history.json",
  "strays.json",
  "daily-report.json",
  "route-watch.json",
  "decision-suggestions.json",
  "fleet-members.json",
  "fleet-presence.json",
  // Every open window rewrites the answers it shares (mods/fleet-view/sharedreads.js, task P10.SS1.SH1.T237).
  "screen-reads.json",
  // The lock of a read of the limits, and SQLite's journal beside it (src/limits.ts).
  "limits.lock",
  "limits.lock-journal",
];

/**
 * The temp file a running window writes for a moment beside the fleet home while it saves its live values
 * (mods/fleet-view/livestore.js, localcopy.js): `live-last.<id>.tmp` and `live-last.<id>.<n>.tmp`. The same pattern
 * as LIVE_PART_TMP in src/screen-helpers.ts, which clears stale ones.
 */
const LIVE_PART_TMP = /^live-last\.[A-Za-z0-9_-]+(\.\d+)?\.tmp$/;

/**
 * Whether `name` is one of the live files (`LIVE_FILES`) or an atomic temp sibling written beside
 * one while replacing it (e.g. `usage-cache.json.5416.tmp`, `fleet-members.json.1234.1700000.tmp`).
 */
export function isLiveFile(name: string): boolean {
  if (LIVE_PART_TMP.test(name)) return true;
  return LIVE_FILES.some(
    (live) =>
      name === live ||
      (name.startsWith(`${live}.`) && name.endsWith(".tmp")) ||
      name.startsWith(`${live}.tmp-`),
  );
}

/**
 * Files the system itself writes into a folder somebody looks at (Finder, Explorer): no write by a test. On 26 Dec
 * 2026 a run failed on the Mac because Finder made a .DS_Store in the real fleet home meanwhile.
 */
const SYSTEM_FILES = new Set([".ds_store", "desktop.ini", "thumbs.db"]);

/** Every top-level file of `folder` (not the live ones or their temp siblings, nor the system's own) with its contents; empty when it is absent. */
export function snapshotFiles(folder: string): Map<string, string> {
  const files = new Map<string, string>();
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return files;
  }
  for (const name of names) {
    if (isLiveFile(name) || SYSTEM_FILES.has(name.toLowerCase())) continue;
    const path = join(folder, name);
    try {
      if (!statSync(path).isFile()) continue;
      files.set(name, readFileSync(path, "latin1"));
    } catch {
      // gone between the listing and the read: left out, so it shows as removed if it was there
    }
  }
  return files;
}

/** The files of `folder` that changed, appeared or went since `before`, as full paths. */
export function changedFiles(
  folder: string,
  before: Map<string, string>,
): string[] {
  const after = snapshotFiles(folder);
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names]
    .filter((n) => before.get(n) !== after.get(n))
    .sort()
    .map((n) => join(folder, n));
}

/** The ways a path can be spelled inside a file: as is, with forward slashes, JSON-escaped. */
function spellings(path: string): string[] {
  const p = path.toLowerCase();
  return [...new Set([p, p.replaceAll("\\", "/"), p.replaceAll("\\", "\\\\")])];
}

/** The top-level keys of two JSON texts that differ; empty when either does not parse. */
function changedKeys(a: string | undefined, b: string | undefined): string[] {
  try {
    const x = JSON.parse(a ?? "") as Record<string, unknown>;
    const y = JSON.parse(b ?? "") as Record<string, unknown>;
    if (typeof x !== "object" || typeof y !== "object" || !x || !y) return [];
    return [...new Set([...Object.keys(x), ...Object.keys(y)])]
      .filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]))
      .sort();
  } catch {
    return [];
  }
}

/**
 * Sort the real fleet home's changes into those the run made (`fail`) and those the running
 * fleet most likely made itself (`warn`). Bug B2: a merge check takes many minutes, and the live
 * fleet rewrote its own settings.json meanwhile (a route or CA change in another terminal), so
 * the run failed as Bun's bare "(fail) (unnamed)" with no test at fault. A file that appears or
 * goes, any change to the spacedock registry, and a change whose contents carry a trace of this
 * run (its temporary folder or a fleet home it set) still fail the run; any other change in
 * contents is reported, naming the file and its changed keys, but does not fail it.
 */
export function classifyRealHomeChanges(
  folder: string,
  before: Map<string, string>,
  traces: Iterable<string>,
): { fail: string[]; warn: string[] } {
  const after = snapshotFiles(folder);
  const marks = [...traces].filter((t) => t !== "").flatMap(spellings);
  const fail: string[] = [];
  const warn: string[] = [];
  for (const path of changedFiles(folder, before)) {
    const name = relative(folder, path);
    const was = before.get(name);
    const now = after.get(name);
    const ours =
      was === undefined ||
      now === undefined ||
      name === "spacedocks.json" ||
      marks.some((m) => now.toLowerCase().includes(m));
    if (ours) {
      fail.push(path);
      continue;
    }
    const keys = changedKeys(was, now);
    warn.push(keys.length > 0 ? `${path} (${keys.join(", ")})` : path);
  }
  return { fail, warn };
}

const realBefore = snapshotFiles(realHome);

/** The FLEET_HOME this run was started with (a Commander's real fleet home, say); never removed. */
export const inheritedHome: string | undefined = (() => {
  const v = process.env[FLEET_HOME_ENV];
  return v === undefined || v === "" ? undefined : v;
})();

/** The temporary folder the run started with, in both spellings (macOS links /var to /private/var). */
export const tempRoots: string[] = (() => {
  const roots = [tmpdir()];
  try {
    roots.push(realpathSync(tmpdir()));
  } catch {
    // keep the one spelling
  }
  return roots;
})();

const key = (path: string): string => {
  const r = resolve(path);
  return process.platform === "win32" || process.platform === "darwin"
    ? r.toLowerCase()
    : r;
};

/** The checkout these tests run from. */
const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Whether `child` lies strictly inside `parent` (never the folder itself). */
function strictlyInside(child: string, parent: string): boolean {
  const rel = relative(key(parent), key(child));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Whether the end-of-run cleanup may remove `folder`: it lies inside the run's temporary folder,
 * and it is not the inherited FLEET_HOME, a folder inside it, or a folder that holds it.
 */
export function mayRemove(
  folder: string,
  opts: { inherited?: string; tempRoots: string[]; checkout?: string },
): boolean {
  if (!opts.tempRoots.some((root) => strictlyInside(folder, root)))
    return false;
  // A checkout that is itself in the temporary folder (a throwaway clone) is never removed, nor
  // anything in it or above it.
  const checkout = opts.checkout ?? CHECKOUT;
  if (
    key(folder) === key(checkout) ||
    strictlyInside(folder, checkout) ||
    strictlyInside(checkout, folder)
  )
    return false;
  const inherited = opts.inherited;
  if (inherited !== undefined) {
    if (key(folder) === key(inherited)) return false;
    if (strictlyInside(folder, inherited)) return false;
    if (strictlyInside(inherited, folder)) return false;
  }
  return true;
}

/** Remove the noted fleet homes the run may remove (see mayRemove), with an emptied parent. */
export function cleanUpNotedHomes(
  homes: Iterable<string>,
  opts: { inherited?: string; tempRoots: string[] },
): void {
  for (const home of homes) {
    if (!mayRemove(home, opts)) continue;
    rmSync(home, { recursive: true, force: true });
    try {
      const parent = dirname(home);
      if (mayRemove(parent, opts) && readdirSync(parent).length === 0)
        rmdirSync(parent);
    } catch {
      // The parent is gone or still holds something of its owner's; leave it.
    }
  }
}

export const notedHomes = new Set<string>();
let proxy: NodeJS.ProcessEnv | undefined;

function note(value: unknown): void {
  if (typeof value === "string" && value !== "") notedHomes.add(value);
}

/** Wrap the current process.env again; a no-op when the wrapper is already in place. */
export function wrapEnv(): void {
  if (process.env === proxy) return;
  proxy = new Proxy(process.env, {
    set(target, key, value) {
      if (key === FLEET_HOME_ENV) note(value);
      return Reflect.set(target, key, value);
    },
  });
  note((process.env as Record<string, unknown>)[FLEET_HOME_ENV]);
  process.env = proxy;
}

export function liveHerdrPids(): number[] {
  if (process.platform === "win32") {
    try {
      const r = spawnSync(
        "tasklist",
        ["/NH", "/FO", "CSV", "/FI", "IMAGENAME eq herdr-app.exe"],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 10_000,
        },
      );
      const lines = (r.stdout ?? "").trim().split(/\r?\n/).filter(Boolean);
      const pids: number[] = [];
      for (const line of lines) {
        const match = line.match(/^"herdr-app\.exe","(\d+)"/i);
        if (match && match[1]) pids.push(Number(match[1]));
      }
      return pids;
    } catch {
      return [];
    }
  }
  try {
    const r = spawnSync("pgrep", ["-x", "herdr-app"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    return (r.stdout ?? "").trim().split(/\s+/).filter(Boolean).map(Number);
  } catch {
    return [];
  }
}

export const herdrPidsBefore = new Set<number>(liveHerdrPids());

export function ourSpawnedHerdrPids(): number[] {
  const spawnedPids = liveHerdrPids().filter(
    (pid) => !herdrPidsBefore.has(pid),
  );
  if (spawnedPids.length === 0) return [];
  const parents = sampleParents();
  if (!parents) return spawnedPids;
  return spawnedPids.filter((pid) => isDescendant(parents, pid, process.pid));
}

wrapEnv();
beforeEach(() => {
  wrapEnv();
  // Names the running test file to the programs it starts (task P30.SS1.SH1.T72, src/test-guard.ts).
  noteTestRun();
  // A file that ended by unsetting FLEET_HOME sent the next file to the real fleet home.
  process.env[FLEET_HOME_ENV] ??= runHome;
  keepRosterSyncOff();
});

// The run-wide temporary fleet home (noted above, so it is removed at the end too).
const runHome = join(
  mkdtempSync(join(tmpdir(), "fleetctl-run-")),
  "fleet-home",
);
process.env[FLEET_HOME_ENV] = runHome;

afterAll(() => {
  closeAllHerdrApps();
  cleanUpNotedHomes(notedHomes, { inherited: inheritedHome, tempRoots });
  const { fail, warn } = classifyRealHomeChanges(realHome, realBefore, [
    ...tempRoots,
    ...[...notedHomes].filter(
      (h) => inheritedHome === undefined || key(h) !== key(inheritedHome),
    ),
  ]);
  for (const w of warn) {
    console.warn(
      `WARNING: the real fleet home changed during the test run with no trace of the run in it (the running fleet, most likely): ${w}`,
    );
  }
  if (fail.length > 0) {
    throw new Error(
      `the test run changed the real fleet home (${fail.join(", ")}): a test or gate ran without a temporary FLEET_HOME`,
    );
  }
  failIfBackgroundAlive();

  const spawnedPids = ourSpawnedHerdrPids();
  if (spawnedPids.length > 0) {
    for (const pid of spawnedPids) {
      processEnd(pid);
    }
    if (process.env.FLEET_UI_TESTS !== "1") {
      throw new Error(
        `a test started herdr-app without FLEET_UI_TESTS=1 (pid ${spawnedPids.join(", ")}): tests that launch real herdr-app must be gated by FLEET_UI_TESTS=1`,
      );
    } else {
      throw new Error(
        `a UI test left herdr-app running after completion (pid ${spawnedPids.join(", ")}): tests must close every window they open`,
      );
    }
  }
});
