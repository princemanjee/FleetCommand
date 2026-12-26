// A message its agent has not been given for 10 minutes while it works wakes the First Mate, once (task
// P30.SS1.SH1.T83). An agent in one very long command has no next step, and a program with no hook gets its messages
// only at its next prompt; either way somebody must know. That it was told is ledgered (`inbox.unread`), so neither a
// restart of the watcher nor a cleared wake queue tells it again. So does one that another machine has not taken for as
// long (task P30.SS1.SH1.T85); only the machine that sent a message tells of it. Standard library only.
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
 * from the start of the agent's terminal. Messages waiting for another machine are told together, the newer ones too,
 * so one outage is one wake, whether an agent is in sight or not. Returns the numbers told now.
 */
export async function tellUnread(
  root: string,
  task: string,
  spacedock: string,
  agent: Terminal | undefined,
  wakes: WakeQueuePaths,
  o: InboxOptions & { now?: number; afterMs?: number } = {},
): Promise<number[]> {
  const now = o.now ?? Date.now();
  const after = o.afterMs ?? UNREAD_WAKE_MS;
  const open = inboxView(root, task, o).filter(
    (m) =>
      !m.handled && m.state === "accepted" && !m.unreadTold && m.origin === "",
  );
  const told = async (due: typeof open) => {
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
  };
  const names = (due: typeof open) =>
    `message${due.length === 1 ? "" : "s"} ${due.map((m) => formatNumber(m.num)).join(", ")}`;
  const waited = (m: { sent: string }) => now - (Date.parse(m.sent) || now);
  const waiting = open.filter((m) => m.place?.why !== undefined);
  const oldest = Math.max(0, ...waiting.map(waited));
  const head = waiting[0];
  if (head !== undefined && oldest >= after) {
    enqueueWake(wakes, {
      id: `unread-${head.request}`,
      ts: new Date(now).toISOString(),
      spacedock,
      actor: task,
      state: "unread",
      line: `${names(waiting)} for it ${waiting.length === 1 ? "is" : "are"} NOT SENT for ${Math.floor(oldest / 60_000)} minutes: ${head.place?.machine} has not taken ${waiting.length === 1 ? "it" : "them"} (${head.place?.why}); ${waiting.length === 1 ? "it waits" : "they wait"} here and go${waiting.length === 1 ? "es" : ""} by ${waiting.length === 1 ? "itself" : "themselves"} once it does (fleetctl inbox list ${task})`,
      reason: UNREAD_REASON,
    });
    return told(waiting);
  }
  if (agent === undefined || agentState(agent) !== "working") return [];
  const age = (sent: string) =>
    now - Math.max(Date.parse(sent) || now, agent.created_ms ?? 0);
  const due = open.filter(
    (m) => m.place?.why === undefined && age(m.sent) >= after,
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
    line: `it works and has not read ${names(due)} for ${minutes} minutes (fleetctl inbox list ${task}); fleetctl inbox now ${task} ${first.num} stops it and gives the first one at once`,
    reason: UNREAD_REASON,
  });
  return told(due);
}
