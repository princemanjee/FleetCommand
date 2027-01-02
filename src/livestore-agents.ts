// The live status of each agent terminal, for the watcher's feed (task P26.SS4.SH1.T1).
//
// FleetView's Dashboard counts the agents that are working, and the Decisions badge and rows follow their tasks. Today the
// window learns it by asking every machine for its terminals; from the live store it reads `live.status` on each agent's
// value, which only this pass puts. One `terminal.list` of this machine's core answers it, and no other machine is asked.
import { type AgentRow, listAgents } from "./adapters.ts";
import { createHcClient } from "./herdr/client.ts";
import { type ConnectOptions, connectHc } from "./herdr/transport.ts";
import type { AgentPass } from "./livestore-keys.ts";

/** The spacedock a terminal with no `fleet.spacedock` label is shown under: the First Mate's, which lives in FleetCommand. */
export const FIRST_MATE_DOCK = "FleetCommand";

/** What a page shows for an agent's state; a program that has ended, or sleeps, is not running and has no status. */
const STATUS: Partial<Record<AgentRow["state"], string>> = {
  // It runs, and has not said it works: `agent ls` says "starting" (task P30.SS1.SH1.T13: the bar said one working too many).
  starting: "idle",
  working: "working",
  idle: "idle",
  blocked: "blocked",
  error: "blocked",
};

/** The agents of one terminal list as the feed's pass wants them: by spacedock name, one entry per task (or name). */
export function agentPassOf(
  rows: readonly AgentRow[],
  spacedocks: readonly string[],
): { spacedock: string; agents: AgentPass[] }[] {
  const by = new Map<string, AgentPass[]>();
  for (const r of rows) {
    const status = STATUS[r.state];
    if (status === undefined) continue;
    const dock =
      r.spacedock ??
      (spacedocks.includes(FIRST_MATE_DOCK) ? FIRST_MATE_DOCK : "");
    const own = r.task ?? r.name ?? "";
    if (dock === "" || own === "") continue;
    // Task P30.SS1.SH1.T13: a terminal on another machine this core reaches ("rog/t33") is that machine's agent: its own
    // key, named with the machine, so it never takes the key of this machine's agent of the same task or name.
    const cut = r.address.indexOf("/");
    const id = cut > 0 ? `${own}@${r.address.slice(0, cut)}` : own;
    const list = by.get(dock) ?? [];
    list.push({
      task: id,
      status,
      ...(r.address !== "" ? { terminal: r.address } : {}),
    });
    by.set(dock, list);
  }
  return [...by].map(([spacedock, agents]) => ({ spacedock, agents }));
}

/** This machine's agent terminals, read from its terminal core; null when the core cannot be reached (nothing is known, so
 * the feed takes no live status off; task P30.SS1.SH1.T13). */
export async function terminalAgentPass(
  connect: ConnectOptions | null | undefined,
  spacedocks: readonly string[],
): Promise<{ spacedock: string; agents: AgentPass[] }[] | null> {
  return (await coreLook(connect, spacedocks)).agents;
}

/** What this machine's terminal core says now: its agent terminals, and the machines it knows. */
export interface CoreLook {
  /** Null when the terminals could not be read. */
  agents: { spacedock: string; agents: AgentPass[] }[] | null;
  /** Null when the machines could not be read. */
  machines: { name: string; host: string; connected: boolean }[] | null;
}

export async function coreLook(
  connect: ConnectOptions | null | undefined,
  spacedocks: readonly string[],
): Promise<CoreLook> {
  const out: CoreLook = { agents: null, machines: null };
  if (connect === null) return out;
  let session: Awaited<ReturnType<typeof connectHc>> | undefined;
  try {
    session = await connectHc({ timeoutMs: 5000, ...connect });
    const client = createHcClient(session);
    await client.hello();
    out.agents = agentPassOf(await listAgents(client), spacedocks);
    const { machines } = await client.call("machine.list", {});
    out.machines = machines.map((m) => ({
      name: m.name,
      host: m.host,
      connected: m.state === "connected",
    }));
    return out;
  } catch {
    return out;
  } finally {
    try {
      session?.close();
    } catch {
      // nothing left to close
    }
  }
}
