// Who may merge, land, accept, finish a Task and answer a decision (task P30.SS1.SH1.T47). On 25 Dec 2026 a
// catch-up worker ran `fleetctl ship merge` itself and put its branch on main after one of its check runs had
// failed. Only the owner or the supervisor does these; an agent finishes with `fleetctl report done`. An agent is
// told by:
//   - its folder: it runs in an isolated copy (a linked worktree);
//   - its terminal's `fleet.role` label: commander, fighter or captain;
//   - FLEET_COMMANDER_TASK, set at dispatch, only when the terminal's label cannot be read. A program an agent once
//     started (the core, the FleetView window) may still carry the variable, so a terminal the core knows decides.
// The landing queue and the watcher call the code behind these commands, not the commands. The one that does start
// a command, `startLandRun` (src/land.ts), starts it with `withoutAgent`, so an agent's report still lands its Task.
import { COMMANDER_ENV } from "./command-guard-hook.ts";
import { LABEL_ROLE } from "./dispatch.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import type { Platform } from "./paths.ts";
import { PlanError } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

type Env = Record<string, string | undefined>;

/** The roles of agents' terminals; the owner's and the supervisor's terminals carry none of them. */
const AGENT_ROLES: readonly string[] = ["commander", "fighter", "captain"];

const TERMINAL_ENV = "HC_TERMINAL_ID";

export interface CallerIo {
  /** The folder the command runs in; default the process's own. */
  cwd?: string;
  platform?: Platform;
  home?: string;
  env?: Env;
  /** The caller's terminal role; default asks herdr-core. It throws when that cannot be told. Tests pass a stand-in. */
  callerRole?: () => Promise<string | undefined>;
}

/** The folder used when the caller names none. Only the test preload sets it: the suite itself runs in an agent's copy. */
export const callerDefaults: { cwd: string } = { cwd: "." };

/** The role label of the terminal named by HC_TERMINAL_ID, asked of herdr-core. Throws outside a terminal it knows. */
export async function terminalRole(env: Env): Promise<string | undefined> {
  const id = (env[TERMINAL_ENV] ?? "").trim();
  if (id === "") throw new Error("not in a terminal herdr-core knows");
  const session = await connectHc();
  try {
    const client = createHcClient(session);
    await client.hello();
    const t = await client.call("terminal.get", { terminal: id });
    return t.labels?.[LABEL_ROLE];
  } finally {
    session.close();
  }
}

/** What says an agent runs this command and where to run it instead, or undefined when nothing does. */
export async function agentCaller(
  o: CallerIo = {},
): Promise<{ why: string; from: string } | undefined> {
  const env = o.env ?? process.env;
  let berth: string | undefined;
  try {
    berth = resolveSpacedock(
      o.cwd ?? callerDefaults.cwd,
      o.platform ?? (process.platform as Platform),
      o.home,
    ).berth;
  } catch {
    // Not in a repository, so not in an isolated copy.
  }
  if (berth !== undefined)
    return {
      why: `this is an agent's isolated copy (${berth})`,
      from: "the repository itself",
    };
  const terminal = (role: string) => ({
    why: `this runs in an agent's terminal (${role})`,
    from: "your own terminal",
  });
  let role: string | undefined;
  try {
    role = await (o.callerRole ?? (() => terminalRole(env)))();
  } catch {
    const task = (env[COMMANDER_ENV] ?? "").trim();
    return task === "" ? undefined : terminal(`commander of ${task}`);
  }
  return role !== undefined && AGENT_ROLES.includes(role)
    ? terminal(role)
    : undefined;
}

/** Refuse when an agent runs this; `verb` is what only the owner or the supervisor does ("merges a branch"). */
export async function refuseAgent(
  verb: string,
  o: CallerIo = {},
): Promise<void> {
  const agent = await agentCaller(o);
  if (agent === undefined) return;
  throw new PlanError(
    `refused: ${agent.why}, and only the owner or the supervisor ${verb}. An agent finishes with fleetctl report done "<what you delivered>"; the supervisor does the rest. The owner or the supervisor runs this from ${agent.from}`,
  );
}

/** `env` without what marks an agent's process, for a program that goes on after the agent's command. */
export function withoutAgent(env: Env): Env {
  const out = { ...env };
  delete out[COMMANDER_ENV];
  delete out[TERMINAL_ENV];
  return out;
}
