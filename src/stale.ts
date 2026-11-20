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
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { enqueueWake, type WakeQueuePaths } from "./wake-queue.ts";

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
  o: { staleMs: number; now?: number },
): Promise<string[]> {
  const now = o.now ?? Date.now();
  const { terminals } = await client.call("terminal.list", {});
  const ops = createTerminalOps(client);
  const live = new Set<string>();
  const woken: string[] = [];
  for (const t of terminals) {
    if (t.labels?.[LABEL_ROLE] !== "commander") continue;
    if (t.state === "finished" || agentState(t) !== "working") continue;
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
