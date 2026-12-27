// Who may merge, land, accept, finish a Task and answer a decision (task P30.SS1.SH1.T47). On 25 Dec 2026 a
// catch-up worker ran `fleetctl ship merge` itself and put its branch on main after one of its check runs had
// failed. Only the owner or the supervisor does these; an agent finishes with `fleetctl report done`. An agent is
// told by:
//   - its folder: it runs in an isolated copy (a linked worktree);
//   - its terminal's `fleet.role` label: commander, fighter, captain, commodore or admiral;
//   - FLEET_COMMANDER_TASK, set at dispatch, only when the terminal's label cannot be read. A program an agent once
//     started (the core, the FleetView window) may still carry the variable, so a terminal the core knows decides.
// The landing queue and the watcher call the code behind these commands, not the commands. The one that does start
// a command, `startLandRun` (src/land.ts), starts it with `withoutAgent`, so an agent's report still lands its Task.
import { COMMANDER_ENV } from "./command-guard-hook.ts";
import { LABEL_ROLE } from "./dispatch.ts";
import { createHcClient, HcRpcError } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import type { Platform } from "./paths.ts";
import { PlanError } from "./plan-store.ts";
import { resolveSpacedock } from "./report.ts";

type Env = Record<string, string | undefined>;

/** The roles of agents' terminals; the owner's and the supervisor's terminals carry none of them. */
const AGENT_ROLES: readonly string[] = [
  "commander",
  "fighter",
  "captain",
  "commodore",
  "admiral",
];

const TERMINAL_ENV = "HC_TERMINAL_ID";

export interface CallerIo {
  /** The folder the command runs in; default the process's own. */
  cwd?: string;
  platform?: Platform;
  home?: string;
  env?: Env;
  /** The caller's terminal role; default asks herdr-core. It throws when that cannot be told. Tests pass a stand-in. */
  callerRole?: () => Promise<string | undefined>;
  /** The labels of the caller's terminal, undefined when it runs in none, as src/plan-rights.ts takes them. Tests. */
  callerLabels?: () => Promise<Readonly<Record<string, string>> | undefined>;
}

/** The folder used when the caller names none. Only the test preload sets it: the suite itself runs in an agent's copy. */
export const callerDefaults: { cwd: string } = { cwd: "." };

/** The role label of the terminal named by HC_TERMINAL_ID, asked of herdr-core. Throws outside a terminal it knows. */
export async function terminalRole(env: Env): Promise<string | undefined> {
  return (await terminalOf(env)).labels?.[LABEL_ROLE];
}

async function terminalOf(
  env: Env,
): Promise<{ state: string; labels?: Readonly<Record<string, string>> }> {
  const id = (env[TERMINAL_ENV] ?? "").trim();
  if (id === "") throw new Error("not in a terminal herdr-core knows");
  const session = await connectHc();
  try {
    const client = createHcClient(session);
    await client.hello();
    return await client.call("terminal.get", { terminal: id });
  } finally {
    session.close();
  }
}

/** The roles of the supervisor's terminals, which are also the names they sign with. */
const LEAD_ROLES = ["first-mate", "orchestrator"] as const;
export type LeadRole = (typeof LEAD_ROLES)[number];

/**
 * The supervisor whose terminal this command runs in, undefined in the owner's own, or "unknown" when it runs in a
 * terminal and herdr-core cannot be asked whose (task P21.SS2.SH1.T2). A terminal that has ended, or that the core does
 * not know, left its id behind in a window or shell: it says nothing.
 */
export async function leadCaller(
  o: CallerIo = {},
): Promise<LeadRole | "unknown" | undefined> {
  const env = o.env ?? process.env;
  try {
    let role: string | undefined;
    if (o.callerRole !== undefined) role = await o.callerRole();
    else if (o.callerLabels !== undefined)
      role = (await o.callerLabels())?.[LABEL_ROLE];
    else {
      const t = await terminalOf(env);
      role = t.state === "live" ? t.labels?.[LABEL_ROLE] : undefined;
    }
    return LEAD_ROLES.find((r) => r === role);
  } catch (e) {
    return (env[TERMINAL_ENV] ?? "").trim() === "" || e instanceof HcRpcError
      ? undefined
      : "unknown";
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

/** Terminals `fleetctl agent stop` and `agent close` never end, by their role label, and what stops each instead. */
const STOP_KEPT: Record<string, string> = {
  watcher: "the watcher's terminal; stop it with fleetctl watch stop",
  "first-mate":
    "the supervisor's terminal; only the owner ends it, from their own terminal with hc kill",
  orchestrator:
    "the Orchestrator's terminal; stop it with fleetctl orchestrator stop",
};

interface StopTarget {
  address: string;
  labels?: Record<string, string>;
  parent?: string | null;
}

/**
 * Why `fleetctl agent stop <target>` (or `agent close`, with `verb` "close") is refused, or null when it may go
 * on (task P30.SS2.SH5.T5):
 *   - the watcher's, the supervisor's and the Orchestrator's terminals are never stopped this way;
 *   - no terminal stops itself: the command would end the program that runs it;
 *   - an agent stops only the helpers it started itself (role `fighter`, its own terminal as parent).
 * The caller is the terminal named by HC_TERMINAL_ID; `callerOf` reads it from the core.
 */
export async function stopRefusal(
  target: StopTarget,
  env: Env,
  callerOf: (id: string) => Promise<StopTarget | undefined>,
  verb: "stop" | "close" = "stop",
): Promise<string | null> {
  const kept = STOP_KEPT[target.labels?.[LABEL_ROLE] ?? ""];
  if (kept !== undefined) return `${target.address} is ${kept}`;
  const id = (env[TERMINAL_ENV] ?? "").trim();
  const me = id === "" ? undefined : await callerOf(id).catch(() => undefined);
  if (me === undefined) {
    // Not in a terminal this core knows. A program an agent started still carries the variable.
    const task = id === "" ? "" : (env[COMMANDER_ENV] ?? "").trim();
    return task === ""
      ? null
      : `this runs for the agent of ${task}, whose own terminal cannot be read, so which helpers are its own is not known`;
  }
  if (me.address === target.address)
    return `${target.address} is the terminal this command runs in; a terminal does not ${verb} itself`;
  const role = me.labels?.[LABEL_ROLE];
  if (role === undefined || !AGENT_ROLES.includes(role)) return null;
  const mine =
    target.labels?.[LABEL_ROLE] === "fighter" && target.parent === me.address;
  return mine
    ? null
    : `this runs in an agent's terminal (${role}, ${me.address}), and an agent ${verb}s only the helpers it started itself; ${target.address} is not one of them`;
}

/** `env` without what marks an agent's process, for a program that goes on after the agent's command. */
export function withoutAgent(env: Env): Env {
  const out = { ...env };
  delete out[COMMANDER_ENV];
  delete out[TERMINAL_ENV];
  return out;
}
