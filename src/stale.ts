// Stale and wedged Commander and Fighter detection (plan task 51, P15.SS4.SH1.T2). On a slow
// timer the watcher reads the screen of each Commander and Fighter terminal that still reports
// `working` and keeps a hash of it. A Commander whose screen has not changed for the threshold
// queues one First Mate wake; a Fighter sends one inbox message to its parent Commander instead
// of a First Mate wake. Reading only: nothing is ever typed.
//
// One alert for each quiet stretch (task P30.SS1.SH1.T77). The stretch ends when the screen shows
// something new: a clock, a spinner, a status that flips to idle and back, and a restart of the
// watcher do not end it (`quiet.json` in the watcher's folder keeps what was told). While it lasts
// the First Mate is told again only after `stale_again_minutes`. An agent whose check, build or
// landing runs is not quiet: its time starts when that ends (`agentRuns`). Where that cannot be
// seen, the alert goes.
// Standard library only.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { agentState } from "./adapters.ts";
import { liveCheckDirs } from "./check-procs.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "./dispatch.ts";
import { LABEL_TARGET, ROLE_FIGHTER } from "./fighter.ts";
import { listSpacedocks, readFleetSettings } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import type { Terminal } from "./herdr/types.ts";
import { sendInbox } from "./inbox.ts";
import { readLandQueue } from "./land.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import { readPlan } from "./plan-store.ts";
import { STILL_RUNNING } from "./prompt-idle.ts";
import { type CpuSample, lookAtStuck, screenProgress } from "./stuck.ts";
import { lastStatus, taskHistory } from "./teardown.ts";
import { refuseRealWrite } from "./test-guard.ts";
import { taskTestRun, testLockPath } from "./test-lock.ts";
import {
  enqueueWake,
  staleTerminalGone,
  type WakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

/** How long a working Commander's screen may stay unchanged. Default 10 minutes. */
export const DEFAULT_STALE_MS = 600_000;
/**
 * How long a screen that shows live work (a running shell or a spinner) may stay unchanged
 * before it is raised: 45 minutes. A worker waiting on its own `bun run check` looks still.
 */
export const DEFAULT_BUSY_STALE_MS = 2_700_000;
/** How often the screens are read. Default 30 seconds. */
export const DEFAULT_STALE_SCAN_MS = 30_000;
/** How long until the same quiet stretch is told again (the fleet setting `stale_again_minutes`). */
export const DEFAULT_STALE_AGAIN_MINUTES = 120;
/** Lines of the screen that are hashed. */
const SCREEN_LINES = 200;

interface Seen {
  hash: string;
  /** The hash of the screen without what moves while nothing happens. */
  progress: string;
  /** Since when it is quiet (ms): this hash was first seen, or the agent went to work, or its run ended. */
  since: number;
  /** When this quiet stretch was told (ms). */
  told?: number;
  /** The processor times at the last look at its processes. */
  cpu?: CpuSample;
  /** A check, build or landing of it ran at the last look. */
  ran?: boolean;
}

export type StaleTracker = Map<string, Seen>;

/** The wait before the same quiet stretch is told again, in ms; `null` when it never is (0). */
export function staleAgainMs(fleetHome: string): number | null {
  const m =
    readFleetSettings(fleetHome)?.stale_again_minutes ??
    DEFAULT_STALE_AGAIN_MINUTES;
  return m <= 0 ? null : m * 60_000;
}

type Kept = Record<string, { progress: string; told: number }>;

/** The quiet stretches that were told, by terminal; none when the file cannot be read. */
function readKept(file: string): Kept {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Kept;
    return typeof v === "object" && v !== null ? v : {};
  } catch {
    return {};
  }
}

function writeKept(file: string, tracker: StaleTracker): void {
  const kept: Kept = {};
  for (const [address, s] of tracker)
    if (s.told !== undefined)
      kept[address] = { progress: s.progress, told: s.told };
  if (JSON.stringify(kept) === JSON.stringify(readKept(file))) return;
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(kept)}\n`);
  renameSync(tmp, file);
}

/** A command that checks or builds. A server or a log that runs on beside a hung agent is neither. */
const CHECK_OR_BUILD =
  /\b(?:bun|npm|pnpm|yarn|deno)\s+(?:run\s+)?(?:\S*(?:test|check|build|lint|typecheck)\S*)|\b(?:tsc|biome|eslint|vitest|jest|pytest|make|cmake|ninja|xcodebuild|msbuild|gradlew?|webpack)\b|\b(?:cargo|go|swift|dotnet|vite|next|docker)\s+(?:test|build|check|clippy)\b/;

export interface RunLook {
  terminal: Terminal;
  /** The spacedock's folder; undefined when it is not registered here. */
  root: string | undefined;
  task: string | undefined;
  screen: string;
  /** What it writes counts as fresh for this long. */
  freshMs: number;
  now: number;
  before?: CpuSample;
}

/**
 * Whether a check, build or landing of the agent runs: its test run goes or waits in the machine's queue, its Task is
 * landing, or a check or build command of its own works (uses the processor or writes). A command that hangs does not
 * count. `cpu` is for the next look: with only one, it is not known whether a command works.
 */
export function agentRuns(
  o: RunLook,
  look: typeof lookAtStuck = lookAtStuck,
): { runs: boolean; cpu?: CpuSample } {
  if (o.root !== undefined && o.task !== undefined) {
    const { root, task } = o;
    const any = [
      () => taskTestRun(testLockPath(), root, task) !== undefined,
      () => liveCheckDirs(root, task).size > 0,
      () =>
        readLandQueue(root).some(
          (e) =>
            e.task.toLowerCase() === task.toLowerCase() &&
            (e.state === "queued" || e.state === "landing"),
        ),
    ].some((is) => {
      try {
        return is();
      } catch {
        return false; // not known: the alert goes
      }
    });
    if (any) return { runs: true };
  }
  const { pid, address, cwd } = o.terminal;
  if (pid == null || address.includes("/")) return { runs: false };
  const seen = look({
    pid,
    screen: o.screen,
    berth: cwd,
    since: o.now - o.freshMs,
    before: o.before,
    now: o.now,
  });
  if (seen?.commands.some((c) => CHECK_OR_BUILD.test(c.command)) !== true)
    return { runs: false };
  return {
    // The first look only takes the processor times: the next scan says whether it works.
    runs:
      o.before === undefined ||
      seen.busy === true ||
      (seen.outputAt !== null && o.now - seen.outputAt < o.freshMs),
    cpu: seen.cpu,
  };
}

/**
 * Whether a task is finished: its plan item says `done`, or the ledger says its berth was torn
 * down or its worker's last report was `done`, a later `resolved` aside (the plan is shared through git and can lag or be
 * replaced by an older pulled copy, as at T6's teardown). A finished task never gets a
 * stale-screen alert, whatever its terminal still reports: the last report of a closed terminal
 * stays `working`. An unknown spacedock or task is not closed.
 */
export function taskIsDone(
  spacedock: string,
  task: string | undefined,
  o: { fleetHome?: string } = {},
): boolean {
  if (task === undefined) return false;
  try {
    for (const s of listSpacedocks(o)) {
      if (s.name !== spacedock || !s.exists) continue;
      try {
        if (
          readPlan(s.path)?.items.find((i) => i.id === task)?.status === "done"
        )
          return true;
      } catch {
        // an unreadable plan cannot prove it done; the ledger still can
      }
      const h = taskHistory(readLedger(ledgerPath(s.path)).records, task);
      if (h.dispatch !== null && h.tornDown) return true;
      if (lastStatus(h.reports)?.state === "done") return true;
    }
  } catch {
    // an unreadable ledger cannot prove it done
  }
  return false;
}

/**
 * Whether a screen shows its agent waiting on running work: Claude Code's "1 shell still
 * running" (or "1 MCP task still running") line or its spinner line ("Billowing… (3m 2s · ↓ 1.2k tokens)"), Codex's
 * "Working (3m 2s • esc to interrupt)", OpenCode's "esc interrupt". Only the last lines are
 * looked at, so an old spinner line far up the scrollback does not count.
 */
export function screenShowsWork(text: string): boolean {
  const tail = text.split(/\r?\n/).slice(-25).join("\n");
  return (
    STILL_RUNNING.test(tail) ||
    /\besc(?:ape)?\s+(?:to\s+)?interrupt\b/i.test(tail) ||
    /^\W*\p{L}[\p{L}-]*(?:…|\.\.\.)\s*\((?:\d+[hms]\s*)+/mu.test(tail) ||
    /\bWorking\s*\((?:\d+[hms]\s*)+/.test(tail)
  );
}

export const hashScreen = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/** The inbox message sent to a Fighter's parent Commander when its screen has stayed unchanged. */
export function silentFighterLine(
  address: string,
  target: string | undefined,
  minutes: number,
): string {
  const who =
    target === undefined
      ? `Fighter ${address}`
      : `Fighter for ${target} (${address})`;
  return `${who} has been silent for ${minutes} minute(s) while reporting working; inspect it with hc read ${address}.`;
}

/** Resolve the repository root of a registered spacedock, using `cwd` to break name ties. */
function spacedockRoot(
  spacedock: string | undefined,
  cwd: string | undefined,
  o: { fleetHome?: string } = {},
): string | undefined {
  if (spacedock === undefined || spacedock === "") return undefined;
  try {
    const matches = listSpacedocks(o).filter(
      (s) => s.name === spacedock && s.exists,
    );
    if (matches.length === 0) return undefined;
    if (matches.length === 1 || cwd === undefined || cwd === "")
      return matches[0]?.path;
    const fold = (p: string) =>
      process.platform === "win32" || process.platform === "darwin"
        ? p.toLowerCase()
        : p;
    const normCwd = fold(cwd.replaceAll("\\", "/"));
    const byCwd = matches.find((s) => {
      const base = fold(s.path.replaceAll("\\", "/")).replace(/\/+$/, "");
      return normCwd === base || normCwd.startsWith(`${base}/`);
    });
    return byCwd?.path ?? matches[0]?.path;
  } catch {
    return undefined;
  }
}

/**
 * One scan: read every working Commander's and Fighter's screen, update the hashes, queue one
 * First Mate wake for each Commander whose screen has been unchanged for `staleMs`, and send one
 * inbox message to the parent Commander for each Fighter silent for `staleMs`. Returns the
 * addresses escalated on this scan.
 */
export async function scanStale(
  client: Pick<HcClient, "call">,
  tracker: StaleTracker,
  queue: WakeQueuePaths,
  o: {
    staleMs: number;
    /** The longer limit for a screen that shows live work. Default 45 minutes. */
    busyMs?: number;
    now?: number;
    /** True for a task or target that is done: it is never escalated. Default: none is. */
    closed?: (spacedock: string, task: string | undefined) => boolean;
    /** Fleet home holding the spacedock registry (used to locate a Fighter's Commander inbox). */
    fleetHome?: string;
    /** The wait before the same quiet stretch is told again; `null` never. Default 120 minutes. */
    againMs?: number | null;
    /** Keeps what was told over a restart of the watcher. */
    keptFile?: string;
    /** Whether a check, build or landing of the agent runs. Default `agentRuns`. */
    runs?: (look: RunLook) => { runs: boolean; cpu?: CpuSample };
    /** True for a terminal currently held for a usage limit: skipped without waking. */
    held?: (address: string) => boolean;
  },
): Promise<string[]> {
  const now = o.now ?? Date.now();
  const { terminals } = await client.call("terminal.list", {});
  // A wake queued while its terminal was open says nothing once that terminal has gone.
  withdrawWakes(queue, (e) => staleTerminalGone(e, terminals));
  const ops = createTerminalOps(client);
  const live = new Set<string>();
  const woken: string[] = [];
  const homeOpts = o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome };
  const againMs =
    o.againMs === undefined ? DEFAULT_STALE_AGAIN_MINUTES * 60_000 : o.againMs;
  // What an earlier watcher told: its screen's own hash is not kept, so it is read afresh.
  for (const [address, k] of Object.entries(
    o.keptFile === undefined ? {} : readKept(o.keptFile),
  ))
    if (!tracker.has(address))
      tracker.set(address, { hash: "", since: now, ...k });
  for (const t of terminals) {
    const role = t.labels?.[LABEL_ROLE];
    if (role !== "commander" && role !== ROLE_FIGHTER) continue;
    if (t.state === "finished") continue;
    const parent =
      role === ROLE_FIGHTER && t.parent
        ? terminals.find((p) => p.address === t.parent)
        : undefined;
    const spacedock =
      t.labels?.[LABEL_SPACEDOCK] ?? parent?.labels?.[LABEL_SPACEDOCK];
    const task = t.labels?.[LABEL_TASK] ?? parent?.labels?.[LABEL_TASK];
    const target = role === ROLE_FIGHTER ? t.labels?.[LABEL_TARGET] : undefined;
    const dockName = spacedock ?? "unknown";
    if (
      o.closed?.(dockName, task) ||
      (target !== undefined && o.closed?.(dockName, target))
    )
      continue; // done: not live, so its hash is dropped below
    if (o.held?.(t.address)) continue; // held for a usage limit: wait for reset without waking
    if (agentState(t) !== "working") {
      // Not quiet now, but the same screen when it works again is the same stretch.
      const seen = tracker.get(t.address);
      if (seen === undefined) continue;
      live.add(t.address);
      seen.since = now;
      continue;
    }
    live.add(t.address);
    let hash: string;
    let progress: string;
    let screen: string;
    let busy = false;
    try {
      const text = (await ops.read(t.address, SCREEN_LINES)).text;
      screen = text;
      hash = hashScreen(text);
      progress = hashScreen(screenProgress(text));
      busy = screenShowsWork(text);
    } catch {
      continue; // unreadable now: try again next scan
    }
    const prev = tracker.get(t.address);
    if (prev === undefined || prev.hash !== hash) {
      tracker.set(t.address, {
        hash,
        progress,
        since: now,
        ...(prev?.told !== undefined && prev.progress === progress
          ? { told: prev.told }
          : {}),
      });
      continue;
    }
    const limit = busy
      ? Math.max(o.staleMs, o.busyMs ?? DEFAULT_BUSY_STALE_MS)
      : o.staleMs;
    if (now - prev.since < limit) continue;
    if (
      prev.told !== undefined &&
      (role === ROLE_FIGHTER || againMs === null || now - prev.told < againMs)
    )
      continue;
    const run = (o.runs ?? agentRuns)({
      terminal: t,
      root: spacedockRoot(spacedock, t.cwd, homeOpts),
      task,
      screen,
      freshMs: o.staleMs,
      now,
      before: prev.cpu,
    });
    if (run.runs) {
      // The first look at a command settles nothing: asked again at the next scan.
      prev.ran = run.cpu === undefined || prev.cpu !== undefined;
      if (prev.ran) prev.since = now;
      prev.cpu = prev.ran ? undefined : run.cpu;
      continue;
    }
    prev.cpu = undefined;
    if (prev.ran === true) {
      // It ended since the last look, perhaps just now: quiet from here on.
      prev.ran = false;
      prev.since = now;
      continue;
    }
    const minutes = Math.max(1, Math.round((now - prev.since) / 60_000));
    if (role === ROLE_FIGHTER) {
      if (task === undefined) continue;
      const root = spacedockRoot(spacedock, t.cwd, homeOpts);
      if (root === undefined) continue;
      try {
        await sendInbox(
          root,
          task,
          silentFighterLine(t.address, target, minutes),
          {
            from: "watcher",
          },
        );
      } catch {
        continue; // undeliverable right now: try again next scan
      }
      prev.told = now;
      woken.push(t.address);
      continue;
    }
    enqueueWake(queue, {
      // Named after the moment it went quiet, or, told again, after this one.
      id: `stale-${t.address}-${prev.told === undefined ? prev.since : now}`,
      ts: new Date(now).toISOString(),
      spacedock: dockName,
      ...(task === undefined ? {} : { actor: task }),
      state: "stale",
      line: `its screen has not changed for ${minutes} minute(s) while it reports working`,
      reason: "stale-screen",
    });
    prev.told = now;
    woken.push(t.address);
  }
  // A terminal that is gone, done or held starts afresh if it works again.
  for (const a of [...tracker.keys()]) if (!live.has(a)) tracker.delete(a);
  if (o.keptFile !== undefined) writeKept(o.keptFile, tracker);
  return woken;
}
