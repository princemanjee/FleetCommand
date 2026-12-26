// Whether an agent runs in a terminal now, asked before the owner's words are typed there (task P30.SS1.SH1.T96).
//
// On 25 Dec 2026 three messages of the owner to the First Mate were typed into the PowerShell that stood where it had
// been, which ran them as commands. The core says "no status" for a shell it opened itself (adapters.ts agentMissing),
// but an agent that was started by hand inside a shell and has ended leaves its last status behind: the terminal then
// says "done" over a bare prompt. Only the shell's own programs tell the two apart, so the system is asked for them.
import { setTimeout as sleep } from "node:timers/promises";
import {
  agentMissing,
  CLASS_LABEL,
  isPromptShell,
  TASK_LABEL,
} from "./adapters.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import { childNames } from "./process-tree.ts";

type Children = (pid: number) => string[] | undefined;

/** A console's own helper on Windows: it runs beside every shell. */
const NO_PROGRAM = /^(?:conhost|openconsole)\.exe$/i;

/** The programs that run in a shell, or undefined where the system cannot tell. */
function programsIn(
  t: Pick<Terminal, "foreground" | "pid">,
  children: Children,
): string[] | undefined {
  const pid = t.foreground?.pid ?? t.pid;
  if (typeof pid !== "number") return undefined;
  return children(pid)?.filter((n) => !NO_PROGRAM.test(n));
}

const atPrompt = (t: Terminal): boolean =>
  isPromptShell(t.argv) &&
  (!t.foreground || isPromptShell(t.foreground.argv ?? undefined));

/**
 * True for an agent's terminal that holds only a shell: `agentMissing`, and a shell on this machine that still shows
 * the status of an agent that has ended in it. False where it cannot be told: this also decides what may be closed.
 */
export function onlyShellIn(
  t: Terminal,
  children: Children = childNames,
): boolean {
  if (agentMissing(t)) return true;
  if (t.state === "finished" || !t.status || t.address.includes("/"))
    return false;
  if (t.labels?.["fleet.role"] === "shell" || !atPrompt(t)) return false;
  return programsIn(t, children)?.length === 0;
}

export type AgentHere = { here: true } | { here: false; why: string };

const NO = (why: string): AgentHere => ({ here: false, why });
export const ONLY_A_SHELL = "only a shell is left in its terminal";

/**
 * Whether an agent runs in the terminal `address` of this machine and can take a line. Where it cannot be told the
 * answer is no: a line that waits is not lost, one typed into a shell is. `settleMs`: a shell runs a helper for its
 * prompt for a moment, so a program counts only when it is still there after this time.
 */
export async function agentHere(
  client: Pick<HcClient, "call">,
  address: string,
  o: { children?: Children; settleMs?: number } = {},
): Promise<AgentHere> {
  const children = o.children ?? childNames;
  const get = () => client.call("terminal.get", { terminal: address });
  const t = await get();
  if (t.state === "finished") return NO("its program has ended");
  const labels = t.labels ?? {};
  const shell = atPrompt(t);
  if (shell && !t.status) return NO(ONLY_A_SHELL);
  if (!t.status)
    // A dispatched agent reports what it does once it is ready; before that it may show a question a line would answer.
    return labels[CLASS_LABEL] !== undefined || labels[TASK_LABEL] !== undefined
      ? NO("it is still starting")
      : { here: true };
  if (!shell) return { here: true };
  const first = programsIn(t, children);
  if (first === undefined)
    return NO("it cannot be told whether it runs in the shell in its terminal");
  if (first.length === 0) return NO(ONLY_A_SHELL);
  await sleep(o.settleMs ?? 250);
  const now = await get();
  const still = programsIn(now, children) ?? [];
  return now.state !== "finished" && still.some((n) => first.includes(n))
    ? { here: true }
    : NO(ONLY_A_SHELL);
}

/** `agentHere` over this machine's own core. */
export async function askAgentHere(address: string): Promise<AgentHere> {
  const session = await connectHc({ timeoutMs: 10_000 });
  try {
    return await agentHere(createHcClient(session), address);
  } finally {
    session.close();
  }
}
