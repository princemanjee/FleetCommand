// A message its agent has not been given for 10 minutes while it works wakes the First Mate, once (task
// P30.SS1.SH1.T83). An agent in one very long command has no next step, and a program with no hook gets its messages
// only at its next prompt; either way somebody must know. That it was told is ledgered (`inbox.unread`), so neither a
// restart of the watcher nor a cleared wake queue tells it again. Standard library only.
import { agentState } from "./adapters.ts";
import type { Terminal } from "./herdr/types.ts";
import {
  formatNumber,
  INBOX_UNREAD,
  type InboxOptions,
  inboxView,
} from "./inbox.ts";
import { appendEvent } from "./ledger.ts";
import { enqueueWake, type WakeQueuePaths } from "./wake-queue.ts";

/** How long a message may stay unread while its agent works. */
export const UNREAD_WAKE_MS = 600_000;
export const UNREAD_REASON = "unread-message";

/**
 * Queue one wake naming the messages of `task` unread for `afterMs`, counted from when each was sent or, when later,
 * from the start of the agent's terminal. Returns the numbers told now.
 */
export async function tellUnread(
  root: string,
  task: string,
  spacedock: string,
  agent: Terminal | undefined,
  wakes: WakeQueuePaths,
  o: InboxOptions & { now?: number; afterMs?: number } = {},
): Promise<number[]> {
  if (agent === undefined || agentState(agent) !== "working") return [];
  const now = o.now ?? Date.now();
  const age = (sent: string) =>
    now - Math.max(Date.parse(sent) || now, agent.created_ms ?? 0);
  const due = inboxView(root, task, o).filter(
    (m) =>
      !m.handled &&
      m.state === "accepted" &&
      !m.unreadTold &&
      age(m.sent) >= (o.afterMs ?? UNREAD_WAKE_MS),
  );
  const first = due[0];
  if (first === undefined) return [];
  const minutes = Math.floor(Math.max(...due.map((m) => age(m.sent))) / 60_000);
  enqueueWake(wakes, {
    id: `unread-${first.request}`,
    ts: new Date(now).toISOString(),
    spacedock,
    actor: task,
    state: "unread",
    line: `it works and has not read message${due.length === 1 ? "" : "s"} ${due.map((m) => formatNumber(m.num)).join(", ")} for ${minutes} minutes (fleetctl inbox list ${task}); fleetctl inbox now ${task} ${first.num} stops it and gives the first one at once`,
    reason: UNREAD_REASON,
  });
  for (const m of due)
    await appendEvent(
      root,
      {
        kind: INBOX_UNREAD,
        actor: "watcher",
        data: { task, num: m.num, request: m.request },
      },
      o,
    );
  return due.map((m) => m.num);
}
