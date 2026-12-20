// Every live agent terminal herdr-core knows, on this machine and every connected one, for FleetView
// (plan task 159). One `terminal.list` on the herdr-core connection `screen fleet` (or a remote
// `screen snapshot`) already holds, so it starts no program of its own.
//
// Each record says where the agent works and whether FleetCommand launched it:
//   address    `t7` here, `machine/t7` on another machine
//   machine    null here, else the machine's name in herdr-core
//   fleet      "local" here, else the machine's name (a fleet is named after its sector), or null
//              when no fleet of that name is listed
//   spacedock  the spacedock it belongs to: its `fleet.spacedock` label, else the spacedock of its
//              fleet whose folder holds the agent's working folder; null = a loose agent
//   launched   "fleetcommand" (dispatched: it carries a `fleet.role` label) or "outside"
import { modelOf, routeOf } from "./agent-model.ts";
import type { Terminal } from "./herdr/types.ts";

export interface AgentTerminal {
  address: string;
  machine: string | null;
  name: string | null;
  app: string | null;
  /** The harness class it was started as (`fleet.class`, else the program it reports). */
  harness: string | null;
  model: string | null;
  route: string | null;
  state: string;
  msg: string | null;
  folder: string;
  fleet: string | null;
  spacedock: string | null;
  launched: "fleetcommand" | "outside";
  role: string | null;
  task: string | null;
  space: string | null;
  status_ms: number | null;
  created_ms: number | null;
  /** The Task's newest reported state and line (task P20.SS3.SH1.T2); absent when it has none. */
  report?: { state: string; line: string; at: string; age: string };
}

export interface SpacedockPlace {
  fleet: string;
  spacedocks: { name: string; path: string }[];
}

/** A path compared as text: forward slashes, no trailing slash, and lower case for a Windows drive path. */
export function pathKey(p: string): string {
  let s = String(p ?? "").replace(/\\/g, "/");
  while (s.length > 1 && s.endsWith("/") && !/^[A-Za-z]:\/$/.test(s))
    s = s.slice(0, -1);
  return /^[A-Za-z]:(\/|$)/.test(s) ? s.toLowerCase() : s;
}

/** Whether `folder` is `root` or inside it. */
export function within(folder: string, root: string): boolean {
  const f = pathKey(folder);
  const r = pathKey(root);
  if (!f || !r) return false;
  return f === r || f.startsWith(r.endsWith("/") ? r : `${r}/`);
}

/** A program that reports what it does (OSC 7501), or a dispatched one, is an agent. */
export function isAgentTerminal(t: Terminal): boolean {
  if (!t || t.state !== "live") return false;
  const labels = t.labels ?? {};
  // The fleet watcher (`fleetctl watch`, fleet.role=watcher) is the fleet's own background
  // process, not an agent (bugs B7, B11). A shell opened by `fleetctl term open` has its own
  // role and is not an agent either (task P22.SS2.SH1.T1).
  if (labels["fleet.role"] === "watcher" || labels["fleet.role"] === "shell")
    return false;
  if (labels["fleet.role"]) return true;
  // herdr-core: a plain program reports no status at all; a harness reports one (OSC 7501).
  return Boolean(
    t.status && typeof t.status.state === "string" && t.status.state,
  );
}

const machineOf = (address: string) =>
  address.includes("/") ? address.slice(0, address.indexOf("/")) : null;

/** The agent terminals of `list`, each placed in its fleet and spacedock. */
export function agentTerminals(
  list: Terminal[] | null | undefined,
  places: SpacedockPlace[],
): AgentTerminal[] {
  const fleets = new Map(places.map((p) => [p.fleet, p]));
  const out: AgentTerminal[] = [];
  for (const t of Array.isArray(list) ? list : []) {
    if (!isAgentTerminal(t)) continue;
    const address = String(t.address);
    const machine = machineOf(address);
    const labels = t.labels ?? {};
    const fleet =
      machine === null ? "local" : fleets.has(machine) ? machine : null;
    const folder = String(t.foreground?.cwd || t.cwd || "");
    let spacedock: string | null = labels["fleet.spacedock"] || null;
    if (!spacedock && fleet) {
      let best = -1;
      for (const s of fleets.get(fleet)?.spacedocks ?? []) {
        if (!s.path || !within(folder, s.path)) continue;
        const n = pathKey(s.path).length;
        if (n > best) {
          best = n;
          spacedock = s.name;
        }
      }
      // A berth's folder is also inside its spacedock; with no folder at all the start folder is tried.
      if (!spacedock && t.cwd && t.cwd !== folder)
        for (const s of fleets.get(fleet)?.spacedocks ?? [])
          if (s.path && within(t.cwd, s.path)) {
            spacedock = s.name;
            break;
          }
    }
    out.push({
      address,
      machine,
      name: t.name ?? null,
      app: t.status?.app ?? labels["fleet.class"] ?? t.foreground?.name ?? null,
      harness: labels["fleet.class"] ?? t.status?.app ?? null,
      model: modelOf(t),
      route: routeOf(t),
      state: t.status?.state ?? "unknown",
      msg: t.status?.msg ?? null,
      folder,
      fleet,
      spacedock,
      launched: labels["fleet.role"] ? "fleetcommand" : "outside",
      role: labels["fleet.role"] ?? null,
      task: labels["fleet.task"] ?? null,
      space: labels["herdr.space"] ?? null,
      status_ms: t.status_ms ?? null,
      created_ms: t.created_ms ?? null,
    });
  }
  return out;
}

/** The places of a `screen fleet` answer's groups (each fleet's `spacedock ls`). */
export function placesOf(
  groups: { fleet: string; spacedocks: unknown }[],
): SpacedockPlace[] {
  return groups.map((g) => ({
    fleet: g.fleet,
    spacedocks: (Array.isArray(g.spacedocks) ? g.spacedocks : [])
      .filter(
        (s): s is { name: string; path: string } =>
          Boolean(s) &&
          typeof s === "object" &&
          typeof (s as { name?: unknown }).name === "string" &&
          typeof (s as { path?: unknown }).path === "string",
      )
      .map((s) => ({ name: s.name, path: s.path })),
  }));
}
