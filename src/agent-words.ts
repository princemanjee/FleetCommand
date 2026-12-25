// The one table of words for what an agent does, as `fleetctl agent ls` prints it (task P30.SS1.SH1.T63). FleetView's twin is
// `agentWord` in mods/fleet-view/crew.js: test/p30-t63-words.test.ts holds the two together. No other words are used, and no
// word stands for two of these.
import type { Status } from "./plan-store.ts";

export const AGENT_WORDS = {
  working: "working",
  waiting: "waiting for orders",
  asks: "asks a question",
  error: "stopped on an error",
  starting: "starting",
  silent: "stopped responding",
  finished: "finished",
  asleep: "asleep",
  ended: "ended",
} as const;
export type AgentWord = keyof typeof AGENT_WORDS;

/**
 * Which word fits: `status` is what the terminal says now ("lost": its program is gone and a shell is left in it), `task` its
 * Task's status in the plan. A terminal that works is working whatever was reported. Finished is only for an agent that
 * reported its Task done: a terminal's own "done" says no more than that its turn ended.
 */
export function agentWord(
  status: string | null | undefined,
  task: Status | null = null,
): AgentWord {
  if (!status || status === "exited") return "ended";
  if (status === "idle" || status === "done")
    return task === "done" || task === "review" ? "finished" : "waiting";
  if (status === "blocked") return "asks";
  if (
    status === "working" ||
    status === "error" ||
    status === "starting" ||
    status === "asleep"
  )
    return status;
  return "silent";
}
