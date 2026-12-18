// Stale and wedged Commander detection (plan task 51). On a slow timer the watcher reads the
// screen of each Commander terminal that still reports `working` and keeps a hash of it. A
// screen whose hash has not changed for the threshold is a wedged Commander: one wake is
// queued, and no more until the screen changes. Reading only: nothing is ever typed.
// A wake is named after the terminal and the moment its screen last changed, so the queue's
// own de-duplication also keeps a repeated scan from queueing it twice.
// Standard library only.
import { createHash } from "node:crypto";
import { agentState } from "./adapters.ts";
import { LABEL_ROLE, LABEL_SPACEDOCK, LABEL_TASK } from "./dispatch.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { ledgerPath, readLedger } from "./ledger.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { readPlan } from "./plan-store.ts";
import { lastStatus, taskHistory } from "./teardown.ts";
import {
  enqueueWake,
  staleTerminalGone,
  type WakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

/** How long a working Commander's screen may stay unchanged. Default 10 minutes. */
export const DEFAULT_STALE_MS = 600_000;
/** How often the screens are read. Default 30 seconds. */
export const DEFAULT_STALE_SCAN_MS = 30_000;
/** Lines of the screen that are hashed. */
const SCREEN_LINES = 200;

interface Seen {
  hash: string;
  /** When this hash was first seen (ms). */
  since: number;
  escalated: boolean;
}

export type StaleTracker = Map<string, Seen>;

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

export const hashScreen = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/**
 * One scan: read every working Commander's screen, update the hashes, and queue one wake for
 * each whose screen has been unchanged for `staleMs`. Returns the addresses woken for.
 */
export async function scanStale(
  client: Pick<HcClient, "call">,
  tracker: StaleTracker,
  queue: WakeQueuePaths,
  o: {
    staleMs: number;
    now?: number;
    /** True for a task that is done: it is never woken for. Default: none is. */
    closed?: (spacedock: string, task: string | undefined) => boolean;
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
  for (const t of terminals) {
    if (t.labels?.[LABEL_ROLE] !== "commander") continue;
    if (t.state === "finished" || agentState(t) !== "working") continue;
    if (
      o.closed?.(
        t.labels?.[LABEL_SPACEDOCK] ?? "unknown",
        t.labels?.[LABEL_TASK],
      )
    )
      continue; // done: not live, so its hash is dropped below
    if (o.held?.(t.address)) continue; // held for a usage limit: wait for reset without waking
    live.add(t.address);
    let hash: string;
    try {
      hash = hashScreen((await ops.read(t.address, SCREEN_LINES)).text);
    } catch {
      continue; // unreadable now: try again next scan
    }
    const prev = tracker.get(t.address);
    if (prev === undefined || prev.hash !== hash) {
      tracker.set(t.address, { hash, since: now, escalated: false });
      continue;
    }
    if (prev.escalated || now - prev.since < o.staleMs) continue;
    prev.escalated = true;
    const task = t.labels?.[LABEL_TASK];
    const minutes = Math.max(1, Math.round((now - prev.since) / 60_000));
    enqueueWake(queue, {
      id: `stale-${t.address}-${prev.since}`,
      ts: new Date(now).toISOString(),
      spacedock: t.labels?.[LABEL_SPACEDOCK] ?? "unknown",
      ...(task === undefined ? {} : { actor: task }),
      state: "stale",
      line: `its screen has not changed for ${minutes} minute(s) while it reports working`,
      reason: "stale-screen",
    });
    woken.push(t.address);
  }
  // A terminal that is gone or no longer working starts afresh if it works again.
  for (const a of [...tracker.keys()]) if (!live.has(a)) tracker.delete(a);
  return woken;
}
