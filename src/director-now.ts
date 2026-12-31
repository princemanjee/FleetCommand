// Start work NOW (`fleetctl task authorize --now`, task P33.SS1.SH2.T2): one Director pass at once, on the machine whose
// Director starts the work, and what that pass did with each authorized Task.
//
//   - Two passes side by side could start one Task twice, so where a watcher runs, its Director does the pass: the
//     asking is a time in `<fleet home>/director/now.json`, which the watcher reads at each turn of its loop. A pass that
//     began at or after that time saw the press; it writes `now-answer.json`, first when it has decided (a start takes a
//     minute) and again when it is through.
//   - With no watcher on the supervisor's machine the command runs the pass itself, as `fleetctl director pass` does.
//   - Where the First Mate runs on another machine, the plan is brought together with the plan home's first, so the press
//     is there, and that machine's `fleetctl director now` does the rest.
//
// Nothing here chooses a Task or a machine: the pass is the ordinary one, with every limit.

import { mkdirSync, readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { firstMateIsRemote } from "./change-check.ts";
import { loadCharter } from "./charter.ts";
import {
  type AuthorizedWord,
  createDirectorRuntime,
  type DirectorDeps,
  fleetctlOnMachine,
  machineOfAddress,
  type PassResult,
  runDirectorPass,
} from "./director.ts";
import { LABEL_ROLE, spacedockNameOf } from "./dispatch.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";
import { type HomePullResult, pullFromHome } from "./plan-home.ts";
import { writeAtomic } from "./rename-over.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { FIRST_MATE_ROLE } from "./wake-queue.ts";

const PLAT = { platform: process.platform as Platform };

/** How long the command waits for the watcher's pass: a start takes up to a minute. */
export const NOW_WAIT_MS = 90_000;
/** An asking older than this is not taken up: the watcher was away, and its first pass sees the press anyway. */
const ASK_FRESH_MS = 5 * 60_000;

export interface DirectorAnswer {
  words: AuthorizedWord[];
  /** Why some or all of it is not known. */
  problem?: string;
}

/** What the watcher's Director writes: `at` is when the pass began. */
interface Written extends DirectorAnswer {
  at: number;
  done: boolean;
}

const fileIn = (fleetHome: string, name: string) =>
  joinPath(PLAT, fleetHome, "director", name);
const askFile = (fleetHome: string) => fileIn(fleetHome, "now.json");
const answerFile = (fleetHome: string) => fileIn(fleetHome, "now-answer.json");

function read<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

function write(fleetHome: string, file: string, body: unknown): void {
  refuseRealWrite(file, "the real fleet home");
  mkdirSync(joinPath(PLAT, fleetHome, "director"), { recursive: true });
  writeAtomic(file, JSON.stringify(body));
}

/** Whether somebody asked for a pass after the last one that answered began (`last`). */
export function passAsked(
  fleetHome: string,
  last: number,
  now: number = Date.now(),
): boolean {
  const at = read<{ at: number }>(askFile(fleetHome))?.at;
  return typeof at === "number" && at > last && now - at < ASK_FRESH_MS;
}

/** The words of a pass as an answer; a pass that planned nothing says why. */
export function answerOf(r: PassResult): DirectorAnswer {
  return {
    words: r.authorized ?? [],
    ...(r.idle === undefined ? {} : { problem: r.idle }),
  };
}

/** The watcher's answer to whoever asked, of a pass that began at `at`. */
export function writeAnswer(
  fleetHome: string,
  at: number,
  done: boolean,
  answer: DirectorAnswer,
): void {
  write(fleetHome, answerFile(fleetHome), { at, done, ...answer });
}

export interface NowDeps {
  fleetHome?: string;
  /** What runs on every machine; default: the real core. */
  list?: DirectorDeps["list"];
  /** Whether a watcher runs here. */
  watched?: () => boolean;
  /** Runs one pass here; default: the ordinary pass, as `fleetctl director pass` runs it. */
  pass?: () => Promise<PassResult>;
  fleetctlOn?: NonNullable<DirectorDeps["fleetctlOn"]>;
  pull?: (root: string) => Promise<HomePullResult>;
  waitMs?: number;
}

const pullNow = (root: string) =>
  pullFromHome(root, { force: true, timeoutMs: 8_000 });

const nameOf = (root: string): string =>
  spacedockNameOf(loadCharter(root).charter, root, PLAT.platform);

/** One pass here: by the watcher when one runs, else by this process. */
export async function askHere(o: NowDeps = {}): Promise<DirectorAnswer> {
  const fleetHome = o.fleetHome ?? getFleetHome();
  // Loaded here: the watcher loads this module.
  const { runningWatcher, watcherPaths } = await import("./watcher.ts");
  const watched =
    o.watched ?? (() => runningWatcher(watcherPaths(fleetHome)) !== undefined);
  if (!watched()) {
    if (o.pass !== undefined) return answerOf(await o.pass());
    const { coreList } = await import("./director-cli.ts");
    const { workerOps } = await import("./director-workers.ts");
    return answerOf(
      await runDirectorPass(createDirectorRuntime(), {
        fleetHome,
        list: coreList,
        ...workerOps(),
        awaitLogins: true,
      }),
    );
  }
  const waitMs = o.waitMs ?? NOW_WAIT_MS;
  const at = Date.now();
  write(fleetHome, askFile(fleetHome), { at });
  let last: Written | undefined;
  while (last?.done !== true && Date.now() - at < waitMs) {
    await sleep(100);
    const a = read<Written>(answerFile(fleetHome));
    if (a !== undefined && a.at >= at) last = a;
  }
  if (last === undefined)
    return {
      words: [],
      problem: `the watcher's Director did not answer within ${Math.round(waitMs / 1000)} s`,
    };
  return {
    words: last.words,
    ...(last.problem === undefined ? {} : { problem: last.problem }),
  };
}

/** Before a pass asked for from another machine: that machine's press comes in from the plan home. */
export async function takePress(
  project: string,
  fleetHome: string,
): Promise<void> {
  for (const s of listSpacedocks({ fleetHome })) {
    if (!s.exists) continue;
    try {
      if (nameOf(s.path) === project) await pullNow(s.path);
    } catch {
      // not a readable charter: the Director does not look at it either
    }
  }
}

/** One pass on the supervisor's machine, and what it did with the authorized Tasks of the project in `root`. */
export async function askDirectorNow(
  root: string,
  o: NowDeps = {},
): Promise<DirectorAnswer> {
  const list = o.list ?? (await import("./director-cli.ts")).coreList;
  const { terminals } = await list();
  const name = nameOf(root);
  const mine = (a: DirectorAnswer): DirectorAnswer => ({
    ...a,
    words: a.words.filter((w) => w.spacedock === name),
  });
  if (!firstMateIsRemote(terminals)) return mine(await askHere(o));
  const mate = terminals.find(
    (t) => t.state !== "finished" && t.labels?.[LABEL_ROLE] === FIRST_MATE_ROLE,
  );
  const there = machineOfAddress(mate?.address ?? "", "");
  const pulled = await (o.pull ?? pullNow)(root);
  if (pulled.state === "timed-out" || pulled.state === "failed")
    return { words: [], problem: pulled.line };
  const r = await (o.fleetctlOn ?? fleetctlOnMachine)(there, [
    "director",
    "now",
    "--project",
    name,
    "--json",
  ]);
  const from = r.out.indexOf('{"words"');
  if (r.code !== 0 || from < 0) {
    const last = r.out.trim().split(/\r?\n/).at(-1)?.trim() ?? "";
    return {
      words: [],
      problem: `${there}, where the First Mate runs, could not be asked: ${last === "" ? `it ended with ${r.code ?? "a time-out"}` : last}`,
    };
  }
  return mine(
    JSON.parse(r.out.slice(from, r.out.lastIndexOf("}") + 1)) as DirectorAnswer,
  );
}
