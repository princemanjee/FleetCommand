// Sleep idle Commanders and wake them on the next message (task P16.SS2.SH1.T1; spec
// .scratch/cloudroom-integration/spec.md, "Sleep"; ADR 0006).
//
// The watcher closes a Commander's terminal once it has been idle for `sleep_after_minutes` (fleet setting, default
// 30, 0 off) with nothing in its steering inbox still open and a native session the recovery preflight calls ready,
// and appends `ship.sleep`. Its Berth and native session stay, so the program's memory is given back and nothing else
// is lost. The next inbox message to it resumes it into that session first (`ship.wake`, by src/resume.ts); the
// inbox pass then types the message once the resumed Commander is idle, as for any Commander.
//
// A Task is asleep from its latest `ship.sleep` until a later `ship.wake`, `ship.resume`, dispatch or teardown.
// The supervisor's automatic restart leaves an asleep Task alone; `fleetctl agent ls` and FleetView show it asleep.

import { agentState, closeAgent } from "./adapters.ts";
import { type Left, leftJobs, namesOf } from "./agent-tree.ts";
import {
  DISPATCH_EVENT,
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
} from "./dispatch.ts";
import { readFleetSettings } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import type { Terminal } from "./herdr/types.ts";
import { inboxView } from "./inbox.ts";
import { makeRouting } from "./launch-route.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
} from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { screenShowsBackgroundWork } from "./prompt-idle.ts";
import {
  RESUME_EVENT,
  type Resumed,
  type ResumeInput,
  resumeTask,
  taskPreflight,
} from "./resume.ts";
import type { PreflightDeps } from "./session-preflight.ts";
import { TEARDOWN_EVENT } from "./teardown.ts";
import { taskTestRun, testLockPath } from "./test-lock.ts";

export const SLEEP_EVENT = "ship.sleep";
export const WAKE_EVENT = "ship.wake";

/** The default idle time before sleep, in minutes (the fleet setting `sleep_after_minutes`). */
export const DEFAULT_SLEEP_MINUTES = 30;

/** The idle time before sleep in ms from the fleet settings; `null` when the setting turns sleep off (0). */
export function sleepAfterMs(fleetHome: string): number | null {
  const m =
    readFleetSettings(fleetHome)?.sleep_after_minutes ?? DEFAULT_SLEEP_MINUTES;
  return m <= 0 ? null : m * 60_000;
}

function sameOn(platform: Platform) {
  return (a: unknown, b: string): boolean =>
    typeof a === "string" &&
    (platform === "linux" ? a === b : a.toLowerCase() === b.toLowerCase());
}

/** What a Task's latest sleep recorded, while it is still asleep. */
export interface Asleep {
  task: string;
  /** When it was put to sleep (ISO). */
  since: string;
  /** The terminal name it had, so a listing can show it. */
  name: string | null;
  class: string | null;
  session: string | null;
  berth: string | null;
  model: string | null;
  /** The ledger id of the `ship.sleep` record. */
  event: string;
}

function asleepFrom(r: LedgerRecord): Asleep {
  const d = r.data ?? {};
  const s = (v: unknown): string | null =>
    typeof v === "string" && v !== "" ? v : null;
  return {
    task: String(d.task ?? ""),
    since: r.ts,
    name: s(d.name),
    class: s(d.class),
    session: s(d.session),
    berth: s(d.berth),
    model: s(d.model),
    event: r.id,
  };
}

/** Whether `task` is asleep: its latest sleep has no later wake, resume, dispatch or teardown. */
export function asleepOf(
  records: readonly LedgerRecord[],
  task: string,
  platform: Platform = process.platform as Platform,
): Asleep | null {
  const same = sameOn(platform);
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i] as LedgerRecord;
    if (!same(r.data?.task, task)) continue;
    if (r.kind === SLEEP_EVENT) return asleepFrom(r);
    if (
      r.kind === WAKE_EVENT ||
      r.kind === RESUME_EVENT ||
      r.kind === DISPATCH_EVENT ||
      r.kind === TEARDOWN_EVENT
    )
      return null;
  }
  return null;
}

/** Every Task asleep in one ledger, oldest sleep first. */
export function asleepTasks(
  records: readonly LedgerRecord[],
  platform: Platform = process.platform as Platform,
): Asleep[] {
  const tasks = new Map<string, string>();
  for (const r of records)
    if (r.kind === SLEEP_EVENT && typeof r.data?.task === "string") {
      const key =
        platform === "linux" ? r.data.task : r.data.task.toLowerCase();
      tasks.set(key, r.data.task);
    }
  const out: Asleep[] = [];
  for (const task of tasks.values()) {
    const a = asleepOf(records, task, platform);
    if (a !== null) out.push(a);
  }
  return out.sort((a, b) => a.since.localeCompare(b.since));
}

/** Inbox messages to `task` that are accepted or delivered and not completed. */
export function openMessages(
  root: string,
  task: string,
  o: { platform?: Platform; home?: string } = {},
): number[] {
  try {
    return inboxView(root, task, o)
      .filter((m) => m.state === "accepted" || m.state === "delivered")
      .map((m) => m.num);
  } catch {
    return [];
  }
}

/** Why a Commander is not put to sleep now, or null when it may be. Reads only. */
export function sleepRefusal(
  terminal: Terminal,
  input: {
    root: string;
    task: string;
    records: readonly LedgerRecord[];
    afterMs: number;
    now: number;
    platform?: Platform;
    home?: string;
    preflight?: PreflightDeps;
    /** A Commander held for a usage limit is left alone (src/quota-continue.ts). */
    held?: (address: string) => boolean;
    /** What the Task's test run does in the machine's queue, or undefined; default `taskTestRun`. */
    testRun?: (root: string, task: string) => string | undefined;
  },
): string | null {
  if (agentState(terminal) !== "idle")
    return `not idle (${agentState(terminal)})`;
  const since = terminal.status_ms ?? null;
  if (since === null) return "no idle time known";
  const idle = input.now - since;
  if (idle < input.afterMs)
    return `idle ${Math.floor(idle / 1000)} s, under ${Math.floor(input.afterMs / 1000)} s`;
  if (input.held?.(terminal.address) === true) return "held for a usage limit";
  // An agent whose test run waits in the machine's queue, or is going, is not idle (task
  // P30.SS1.SH1.T71): closing its terminal ends the run, and on 25 Dec seven Mac agents lost their
  // place that way.
  const run = (
    input.testRun ??
    ((root: string, task: string) => taskTestRun(testLockPath(), root, task))
  )(input.root, input.task);
  if (run !== undefined) return run;
  const open = openMessages(input.root, input.task, {
    platform: input.platform,
    home: input.home,
  });
  if (open.length > 0)
    return `inbox message${open.length === 1 ? "" : "s"} ${open.join(", ")} still open`;
  const pre = taskPreflight(input.records, input.task, {
    ...(input.home === undefined ? {} : { home: input.home }),
    ...input.preflight,
    ...(input.platform === undefined ? {} : { platform: input.platform }),
  });
  if (pre.status !== "ready" || pre.id === null)
    return `native session ${pre.status}: ${pre.detail}`;
  return null;
}

export interface SleepSpacedock {
  root: string;
  /** The name its Commanders carry in their `fleet.spacedock` label. */
  name: string;
  records: readonly LedgerRecord[];
}

export interface SleepPassOptions {
  afterMs: number;
  now?: () => number;
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  preflight?: PreflightDeps;
  held?: (address: string) => boolean;
  testRun?: (root: string, task: string) => string | undefined;
  /**
   * Reads the Commander's screen. Given, a Commander whose screen shows work left running in the
   * background (a shell, a monitor, an MCP task) is not put to sleep, and neither is one whose
   * screen cannot be read (task P30.SS1.SH1.T71).
   */
  readScreen?: (address: string) => Promise<string>;
  /** Closes the terminal; default `closeAgent`. */
  close?: (client: Pick<HcClient, "call">, address: string) => Promise<unknown>;
  /** What the agent started and left running; default `leftJobs`. Undefined: it cannot be read. */
  jobs?: (
    client: Pick<HcClient, "call">,
    terminal: Terminal,
  ) => Promise<Left[] | undefined>;
  log?: (line: string) => void;
}

/** What was last said about each terminal that is kept awake for what it left running. */
const keptAwake = new Map<string, string>();

export interface Slept {
  spacedock: string;
  task: string;
  address: string;
  session: string;
  idleMs: number;
  event: string;
}

/**
 * One sleep pass: every live Commander of the given spacedocks that has been idle at least `afterMs`, with no open
 * inbox message and a ready native session, has its terminal closed and `ship.sleep` appended.
 */
export async function sleepPass(
  client: Pick<HcClient, "call">,
  docks: readonly SleepSpacedock[],
  o: SleepPassOptions,
): Promise<Slept[]> {
  const out: Slept[] = [];
  if (docks.length === 0) return out;
  const platform = o.platform ?? (process.platform as Platform);
  const now = (o.now ?? Date.now)();
  const { terminals } = await client.call("terminal.list", {
    labels: { [LABEL_ROLE]: "commander" },
  });
  for (const dock of docks)
    for (const t of terminals) {
      if (t.state === "finished") continue;
      if (t.labels?.[LABEL_SPACEDOCK] !== dock.name) continue;
      const task = t.labels?.[LABEL_TASK];
      if (typeof task !== "string" || task === "") continue;
      const why = sleepRefusal(t, {
        root: dock.root,
        task,
        records: dock.records,
        afterMs: o.afterMs,
        now,
        platform,
        ...(o.home === undefined ? {} : { home: o.home }),
        ...(o.preflight === undefined ? {} : { preflight: o.preflight }),
        ...(o.held === undefined ? {} : { held: o.held }),
        ...(o.testRun === undefined ? {} : { testRun: o.testRun }),
      });
      if (why !== null) continue;
      if (o.readScreen !== undefined) {
        let screen: string | undefined;
        try {
          screen = await o.readScreen(t.address);
        } catch {
          screen = undefined;
        }
        if (screen === undefined || screenShowsBackgroundWork(screen)) {
          o.log?.(
            `sleep ${dock.name}/${task}: left awake, ${screen === undefined ? "its screen could not be read" : "it has work running in the background"}`,
          );
          continue;
        }
      }
      const pre = taskPreflight(dock.records, task, {
        ...(o.home === undefined ? {} : { home: o.home }),
        ...o.preflight,
        platform,
      });
      // A message may have come in while the checks ran: it is typed after a wake, never lost, but a Commander
      // with one waiting is not closed.
      if (openMessages(dock.root, task, { platform, home: o.home }).length > 0)
        continue;
      // A dev server or a build the agent left going on purpose would end with its terminal
      // (ticket W5), so an agent with one is not put to sleep; neither is one whose programs
      // cannot be read.
      const jobs = await (o.jobs ?? leftJobs)(client, t).catch(() => undefined);
      if (jobs === undefined || jobs.length > 0) {
        const line =
          jobs === undefined
            ? `sleep ${dock.name}/${task}: not put to sleep, the programs of ${t.address} could not be read`
            : `sleep ${dock.name}/${task}: not put to sleep, ${t.address} still runs ${namesOf(jobs)}`;
        // Said once for each terminal and reason, not on every pass.
        if (keptAwake.get(t.address) !== line) o.log?.(line);
        keptAwake.set(t.address, line);
        continue;
      }
      keptAwake.delete(t.address);
      const idleMs = now - (t.status_ms ?? now);
      try {
        await (o.close ?? closeAgent)(client, t.address);
      } catch (e) {
        o.log?.(
          `sleep ${dock.name}/${task}: closing ${t.address} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
        continue;
      }
      const r = await appendEvent(
        dock.root,
        {
          kind: SLEEP_EVENT,
          data: {
            task,
            terminal: t.address,
            name: t.name ?? null,
            class: t.labels?.["fleet.class"] ?? pre.class,
            session: pre.id,
            idle_ms: idleMs,
            after_ms: o.afterMs,
          },
        },
        o.ledger ?? { platform, home: o.home },
      );
      out.push({
        spacedock: dock.name,
        task,
        address: t.address,
        session: pre.id as string,
        idleMs,
        event: r.record.id,
      });
    }
  return out;
}

/** The first message a Commander woken from sleep gets: its conversation is there, and a message comes next. */
export function wakeMessage(task: string, nums: readonly number[]): string {
  const list = nums.map((n) => String(n).padStart(4, "0")).join(", ");
  const one = nums.length === 1;
  return `You were asleep after being idle and were resumed into your own conversation for Task ${task}. Inbox message${one ? "" : "s"} ${list} ${one ? "is" : "are"} typed in next, once you are idle: wait for ${one ? "it" : "them"}, then act on ${one ? "it" : "them"} and report with fleetctl report.`;
}

export interface WakeOptions {
  platform?: Platform;
  home?: string;
  ledger?: LedgerOptions;
  /** Starts the Commander again; default `resumeTask` with the dispatch's route, key and sandbox. */
  resume?: (
    client: Pick<HcClient, "call">,
    input: ResumeInput,
  ) => Promise<Resumed>;
  fleetHome?: string;
  /** Handoff text for a fresh launch (the terminal's last lines); default none. */
  handoff?: (spacedock: string, task: string) => string;
}

export interface Woken {
  task: string;
  how: "resume" | "fresh";
  address: string;
  messages: number[];
  event: string;
}

/**
 * Wake an asleep Task because inbox messages wait for it: resume it into its native session (a fresh launch with
 * the reason when that cannot start), then append `ship.wake`. The messages are not typed here: the inbox pass types
 * them once the woken Commander is idle.
 */
export async function wakeTask(
  client: Pick<HcClient, "call">,
  root: string,
  task: string,
  messages: readonly number[],
  o: WakeOptions = {},
): Promise<Woken> {
  const platform = o.platform ?? (process.platform as Platform);
  const resume =
    o.resume ??
    ((cl: Pick<HcClient, "call">, input: ResumeInput) =>
      resumeTask(cl, input, {
        platform,
        ...(o.home === undefined ? {} : { home: o.home }),
        routing: makeRouting({ client: cl as HcClient }),
        sandbox: o.fleetHome === undefined ? {} : { fleetHome: o.fleetHome },
      }));
  const r = await resume(client, {
    task,
    repo: root,
    by: "wake",
    message: (t) => wakeMessage(t, messages),
    // A fresh launch (the session could not be resumed) is told the same: messages come next.
    handoff: (spacedock, t) =>
      `${o.handoff?.(spacedock, t) ?? ""} ${wakeMessage(t, messages)}`,
  });
  const rec = await appendEvent(
    root,
    {
      kind: WAKE_EVENT,
      data: {
        task: r.task,
        how: r.how,
        terminal: r.address,
        messages: [...messages],
        ...(r.session === null ? {} : { session: r.session }),
        ...(r.reason === null ? {} : { reason: r.reason }),
      },
    },
    o.ledger ?? { platform, home: o.home },
  );
  return {
    task: r.task,
    how: r.how,
    address: r.address,
    messages: [...messages],
    event: rec.record.id,
  };
}
