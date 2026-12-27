// The watcher's two feeds, the live store's (src/livestore-feed.ts) and the delta sync's (src/delta-watch.ts), in a thread
// of their own (task P10.SS1.SH1.T225).
//
// They ran once per turn of the watcher's loop. A turn waits for git, the terminal core and other machines, so a ledger
// line reached the store 2 to 9 s after it was written. A file event in the same thread was not enough: git is run
// synchronously in many places of the loop, and one such block was measured at 7 s. In their own thread the feeds are
// woken by the write itself (src/feed-watch.ts) and send what is new at once. The timed pass stays: it carries what no
// record says (the terminals, the machine's own state) and finds what a file event missed.
//
// The thread is this same program again: src/cli.ts, or the compiled binary, which starts `runFeedThread` when it finds
// itself in a worker with this module's data. A test that hands in functions (a stand-in store) runs the feeds in the
// calling thread, because a function cannot be handed to another one.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  isMainThread,
  parentPort,
  Worker,
  workerData,
} from "node:worker_threads";
import { readDeltaJoin } from "./delta-machine.ts";
import { createDeltaWatch, type DeltaWatch, shared } from "./delta-watch.ts";
import { watchRecords } from "./feed-watch.ts";
import { listSpacedocks } from "./fleet-home.ts";
import type { ConnectOptions } from "./herdr/transport.ts";
import { terminalAgentPass } from "./livestore-agents.ts";
import { createFeed, type Feed, type FeedOptions } from "./livestore-feed.ts";
import { readJoin } from "./livestore-health.ts";
import { startKeeper } from "./livestore-keeper.ts";
import { readSpendValues } from "./livestore-spend.ts";
import { selfCommand } from "./self-command.ts";
import { statsSampler } from "./stats.ts";
import { getVersion } from "./version.ts";

/** The timed pass: the terminals' live status, the machine's own state, and any change no file event told of. */
export const PASS_EVERY_MS = 1000;
/** The least time between the ends of a push and the start of the next, so a burst of writes goes in a few pushes. */
export const PUSH_GAP_MS = 50;
/** How often a machine that has not joined looks for the join, and a thread that ended is started again. */
const START_EVERY_MS = 1000;
/** How long a stop waits for the feeds to finish what they are sending. */
const STOP_MS = 10_000;

export interface FeedsOptions {
  fleetHome: string;
  /** How the terminal core is reached; `null` never. */
  connect?: ConnectOptions | null;
  log?: (line: string) => void;
  passMs?: number;
  /** `null`: no live store feed. An object holds a test's stand-ins. */
  liveFeed?: Partial<FeedOptions> | null;
  /** `null`: no delta sync. */
  deltaSync?: null;
  /** Tests: both stores' password, in place of the ones in the secret store. */
  password?: string;
  /** Tests: the file the thread runs, in place of this program's own. */
  entry?: string;
}

export interface Feeds {
  /** Whether the feeds run in their own thread now. */
  threaded(): boolean;
  /** Finish what is being sent, then end. */
  stop(): Promise<void>;
}

/** Runs `fleetctl <args>` on this machine. */
function runSelf(
  args: string[],
  fleetHome: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  const [cmd, ...pre] = selfCommand();
  return new Promise((res) => {
    execFile(
      cmd as string,
      [...pre, ...args],
      {
        env: { ...process.env, FLEET_HOME: fleetHome },
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
      },
      (e, stdout, stderr) => {
        const code = e === null ? 0 : typeof e.code === "number" ? e.code : 1;
        res({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

/** Run the feeds in this thread until `stop`. */
export function runFeeds(o: FeedsOptions): { stop(): Promise<void> } {
  const docks = () => listSpacedocks({ fleetHome: o.fleetHome });
  const startedAt = new Date().toISOString();
  // Each agent terminal's live status goes into the store every pass (task P26.SS4.SH1.T1), so a page reads it from memory.
  const agentPass = shared(
    () =>
      terminalAgentPass(
        o.connect,
        docks().map((s) => s.name),
      ),
    400,
  );
  // The Spend page's dollars, shields and usage on this machine, about once a minute (task P26.SS4.SH1.T3).
  const spendPass = shared(
    () => readSpendValues((args) => runSelf(args, o.fleetHome), new Date()),
    50_000,
  );
  const stats = statsSampler(o.fleetHome);
  const machinePass = () => ({
    version: getVersion(),
    os: process.platform,
    reachable: true,
    watcher: { pid: process.pid, startedAt },
    stats: stats(),
  });
  const password =
    o.password === undefined
      ? {}
      : { password: async () => o.password as string };
  const delta: DeltaWatch | null =
    o.deltaSync === null
      ? null
      : createDeltaWatch({
          fleetHome: o.fleetHome,
          ...(o.log !== undefined ? { log: o.log } : {}),
          ...password,
          feed: { agentPass, spendPass, machinePass },
        });

  let live: Feed | null = null;
  let tried = Number.NEGATIVE_INFINITY;
  let first = true;
  // A watcher that started before `fleetctl livestore join` starts feeding after the join, with no restart
  // (task P10.SS1.SH1.T216): the join file is looked for again every second while there is no feed.
  const open = () => {
    if (live !== null || o.liveFeed === null) return;
    if (Date.now() - tried < START_EVERY_MS) return;
    tried = Date.now();
    try {
      live = createFeed({
        fleetHome: o.fleetHome,
        ...(o.log !== undefined ? { log: o.log } : {}),
        agentPass,
        spendPass,
        machinePass,
        ...password,
        ...o.liveFeed,
      });
      if (live !== null && !first)
        o.log?.("live store: joined; feeding started");
    } catch (e) {
      o.log?.(
        `live store: feed not started: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    first = false;
  };

  let stopped = false;
  let written = false;
  let pushing: Promise<void> | undefined;
  /** The push that carries the summaries a burst held back. */
  let later: ReturnType<typeof setTimeout> | undefined;
  /** Send what was written; what is written meanwhile goes in the next round. */
  const push = () => {
    written = true;
    if (pushing !== undefined || stopped) return;
    pushing = (async () => {
      while (written && !stopped) {
        written = false;
        const left = await Promise.all([live?.push(), delta?.push()]);
        const wait = Math.max(...left.map((l) => l ?? 0));
        if (wait > 0) {
          clearTimeout(later);
          later = setTimeout(push, wait);
        }
        await Bun.sleep(PUSH_GAP_MS);
      }
    })().finally(() => {
      pushing = undefined;
    });
  };
  const records = watchRecords(push);
  // Which machine's live store is in charge, for a store with a backup; without one it does nothing (P27.SS1.SH2.T2).
  const keeper =
    o.liveFeed === null
      ? null
      : startKeeper({
          fleetHome: o.fleetHome,
          ...(o.log !== undefined ? { log: o.log } : {}),
          ...(o.password !== undefined ? password : {}),
        });

  let passing: Promise<void> | undefined;
  const pass = () => {
    try {
      open();
      delta?.pass();
      // After both feeds are there: a folder watched from now on is sent once at its start.
      records.follow((o.liveFeed?.spacedocks ?? docks)());
    } catch (e) {
      o.log?.(`feeds: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (live !== null && passing === undefined)
      passing = live.pass().finally(() => {
        passing = undefined;
      });
  };
  pass();
  const timer = setInterval(pass, o.passMs ?? PASS_EVERY_MS);

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(later);
      records.close();
      await pushing?.catch(() => {});
      await passing?.catch(() => {});
      live?.close();
      await keeper?.stop();
      await delta?.close().catch(() => {});
    },
  };
}

// ------------------------------------------------------------------ the thread

interface ThreadData {
  fleetFeeds: true;
  o: Omit<FeedsOptions, "log">;
}

/** Whether this program was started as the feeds' thread. */
export function inFeedThread(): boolean {
  return (
    !isMainThread &&
    (workerData as Partial<ThreadData> | null)?.fleetFeeds === true
  );
}

/** The body of the feeds' thread: src/cli.ts calls it when `inFeedThread()`. */
export function runFeedThread(): void {
  const port = parentPort;
  if (port === null) return;
  const feeds = runFeeds({
    ...(workerData as ThreadData).o,
    log: (line) => port.postMessage({ log: line }),
  });
  port.on("message", async () => {
    await feeds.stop();
    port.postMessage({ stopped: true });
    port.close();
  });
}

/** This program's entry file: beside this one in a checkout, the binary itself when compiled. */
function entryFile(): string {
  const entry = join(import.meta.dir, "cli.ts");
  return existsSync(entry) ? entry : Bun.main;
}

/** The feeds of this machine, for the watcher. A machine that joined neither store starts nothing until it does. */
export function startFeeds(o: FeedsOptions): Feeds {
  if (o.liveFeed === null && o.deltaSync === null)
    return { threaded: () => false, stop: async () => {} };
  const hasFunctions =
    o.liveFeed != null ||
    Object.values(o.connect ?? {}).some((v) => typeof v === "function");
  if (hasFunctions) {
    const feeds = runFeeds(o);
    return { threaded: () => false, stop: () => feeds.stop() };
  }

  const joined = () =>
    (o.liveFeed !== null && readJoin(o.fleetHome) !== null) ||
    (o.deltaSync !== null && readDeltaJoin(o.fleetHome) !== null);
  let worker: Worker | undefined;
  let stopping = false;
  let ended: () => void = () => {};
  const start = () => {
    if (worker !== undefined || stopping || !joined()) return;
    const { log: _log, ...plain } = o;
    const data: ThreadData = { fleetFeeds: true, o: plain };
    const w = new Worker(o.entry ?? entryFile(), { workerData: data });
    worker = w;
    w.on("message", (m: { log?: string; stopped?: boolean }) => {
      if (m.log !== undefined) o.log?.(m.log);
      if (m.stopped === true) ended();
    });
    const gone = (why: string) => {
      if (worker !== w) return;
      worker = undefined;
      ended();
      // The positions are kept on disk, so the next thread goes on from the last confirmed record.
      if (!stopping)
        o.log?.(`feeds: the thread ended (${why}); starting again`);
    };
    w.on("error", (e: Error) => gone(e.message));
    w.on("exit", (code: number) => gone(`code ${code}`));
  };
  start();
  const timer = setInterval(() => {
    try {
      start();
    } catch (e) {
      o.log?.(
        `feeds: not started: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }, START_EVERY_MS);
  return {
    threaded: () => worker !== undefined,
    async stop() {
      stopping = true;
      clearInterval(timer);
      const w = worker;
      if (w === undefined) return;
      await new Promise<void>((resolve) => {
        const late = setTimeout(resolve, STOP_MS);
        ended = () => {
          clearTimeout(late);
          resolve();
        };
        w.postMessage("stop");
      });
      worker = undefined;
      w.unref();
    },
  };
}
