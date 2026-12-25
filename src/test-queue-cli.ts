// `fleetctl tests queue [--json]`: the machine's test queue as it stands (task P30.SS1.SH1.T71):
// the suites running, and the runs waiting in the order they will go. A read; it changes nothing.
import { type RunningSuite, testLockPath, testQueueNow } from "./test-lock.ts";
import {
  mostRuns,
  type QueueTicket,
  repoOfFolder,
  taskOfFolder,
} from "./test-queue.ts";

export const TESTS_USAGE = "Usage: fleetctl tests queue [--json]";

export interface TestsCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  env?: Record<string, string | undefined>;
  cwd?: string;
  now?: () => number;
  alive?: (pid: number) => boolean;
}

function minutes(since: string, now: number): string {
  const ms = Date.parse(since);
  if (!Number.isFinite(ms)) return "for an unknown time";
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  return m < 1 ? "under a minute" : `${m} min`;
}

function who(r: {
  task?: string;
  priority?: string;
  kind?: string;
  cwd: string;
}): string {
  const task = r.task ?? taskOfFolder(r.cwd)?.task;
  // A copy of the repository from before the queue names neither priority nor kind.
  const rank =
    r.priority === undefined
      ? "from a copy without the queue"
      : `${r.priority}, ${r.kind ?? "agent"}`;
  return `${task ?? "no Task"} (${rank})`;
}

/** The queue in lines, the same on every system. */
export function queueLines(
  q: { running: RunningSuite[]; waiting: QueueTicket[] },
  most: number,
  now: number,
): string[] {
  const lines = [
    `test runs on this machine: ${q.running.length} running, ${q.waiting.length} waiting; at most ${most} at once, fewer when the machine is busy, never none`,
  ];
  lines.push(q.running.length === 0 ? "running: none" : "running:");
  for (const r of q.running)
    lines.push(
      `  ${who(r)}, ${minutes(r.started, now)} so far, process ${r.pid}, ${r.cwd}`,
    );
  lines.push(
    q.waiting.length === 0
      ? "waiting: none"
      : "waiting, in the order they go (landings first, then the most urgent, then the longest wait; each 30 minutes of waiting raises a turn):",
  );
  q.waiting.forEach((t, i) => {
    lines.push(
      `  ${i + 1}. ${who(t)}, waiting ${minutes(t.since, now)}, process ${t.pid}, ${t.cwd}`,
    );
  });
  return lines;
}

/** Run `fleetctl tests`; returns the exit code. */
export function runTestsCommand(
  args: string[],
  o: TestsCommandOptions,
): number {
  const flags = args.slice(1);
  if (args[0] !== "queue" || flags.some((a) => a !== "--json")) {
    o.err(TESTS_USAGE);
    return 1;
  }
  const env = o.env ?? process.env;
  const cwd = o.cwd ?? process.cwd();
  const lock = testLockPath(env);
  const most = mostRuns(env);
  const q =
    lock === null
      ? { running: [], waiting: [] }
      : testQueueNow(lock, { alive: o.alive });
  if (flags.includes("--json")) {
    o.out(JSON.stringify({ lock, most, ...q }));
    return 0;
  }
  if (lock === null)
    o.out("FLEET_TEST_LOCK=off here: test runs take no place and do not wait");
  for (const line of queueLines(q, most, (o.now ?? Date.now)())) o.out(line);
  return 0;
}
