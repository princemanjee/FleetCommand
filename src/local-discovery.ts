// Local model discovery (plan task P18.SS3.SH1.T1, ticket 24). The known local-model ports
// (oMLX, Ollama, LM Studio, llama.cpp) are probed on the Mac, and on the ROG when the fleet
// has one, and what answers is handed to `route sync`, which lists the models and registers
// each server with StarFleet Command (OmniRoute) as a provider node. The owner's fixed routes
// hold: local models run on the Mac (and the ROG), never the PC, so the PC is never probed;
// oMLX runs only through OpenCode (dispatch enforces that, and nothing here changes it); an
// existing provider node and the rank combos are never changed by discovery. A server on
// another machine is reached by running curl there through herdr-core, so no port is opened
// and nothing is written on that machine. Standard library only.
import { hostname } from "node:os";
import { type FleetHomeOptions, thisSector } from "./fleet-home.ts";
import { coreExec, type ExecFn, execFetch } from "./providers.ts";
import type { SectorCommandOptions } from "./sector.ts";
import { withClient } from "./sector.ts";

/** The ports local model servers listen on by default, on the machine's loopback address. */
export const KNOWN_LOCAL_SERVERS = [
  { kind: "omlx", port: 8000 },
  { kind: "ollama", port: 11434 },
  { kind: "lmstudio", port: 1234 },
  { kind: "llamacpp", port: 8080 },
] as const;
export type LocalKind = (typeof KNOWN_LOCAL_SERVERS)[number]["kind"];

/** Which of the owner's machines a Sector is: only `mac` and `rog` serve local models. */
export type MachineRole = "mac" | "rog" | "pc" | "other";

const ROG_RE = /(^|[-_.])rog([-_.]|$)/;
const ROG_HOSTS = new Set(["laptop-tp0nnl4l"]);
const PC_NAMES = new Set(["prince-desktop", "windows"]);

const norm = (s: string | undefined): string =>
  String(s ?? "")
    .toLowerCase()
    .replace(/\.local$/, "");

/**
 * A machine's role from its herdr-core name, its host name and (for this machine) its system.
 * The ROG is known by name or host first, because it calls itself `windows` as the PC does;
 * any other Windows machine, or a machine named as the PC, is the PC.
 */
export function machineRole(m: {
  name: string;
  host?: string;
  platform?: string;
}): MachineRole {
  const name = norm(m.name);
  const host = norm(m.host);
  if (
    ROG_RE.test(name) ||
    ROG_RE.test(host) ||
    ROG_HOSTS.has(name) ||
    ROG_HOSTS.has(host)
  )
    return "rog";
  if (m.platform === "win32" || PC_NAMES.has(name) || PC_NAMES.has(host))
    return "pc";
  if (
    m.platform === "darwin" ||
    name === "macos" ||
    /mac/.test(name) ||
    /mac/.test(host)
  )
    return "mac";
  return "other";
}

export interface ProbeTarget {
  sector: string;
  role: "mac" | "rog";
  /** This machine: probed with a plain request, not through herdr-core. */
  local: boolean;
}

export interface NotProbed {
  sector: string;
  why: string;
}

/** The machines to probe: this one and those herdr-core knows, Mac and ROG only. */
export function probeTargets(
  here: { sector: string; host?: string; platform: string },
  machines: readonly { name: string; host?: string }[],
): { targets: ProbeTarget[]; skipped: NotProbed[] } {
  const targets: ProbeTarget[] = [];
  const skipped: NotProbed[] = [];
  const consider = (
    sector: string,
    role: MachineRole,
    local: boolean,
  ): void => {
    if (targets.some((t) => t.sector === sector)) return;
    if (role === "mac" || role === "rog") targets.push({ sector, role, local });
    else
      skipped.push({
        sector,
        why:
          role === "pc"
            ? "the PC serves no local models"
            : "not the Mac or the ROG",
      });
  };
  consider(here.sector, machineRole({ name: here.sector, ...here }), true);
  for (const m of machines)
    if (m.name !== here.sector) consider(m.name, machineRole(m), false);
  return { targets, skipped };
}

export interface FoundServer {
  sector: string;
  role: "mac" | "rog";
  kind: LocalKind;
  port: number;
  /** The server's OpenAI-compatible base address on its own machine. */
  server: string;
  /** The models it lists; empty when it asks for a key. */
  models: string[];
  /** It answers as a model server but asks for a key, so its models cannot be listed. */
  needsKey?: true;
}

export interface Discovery {
  found: FoundServer[];
  /** The Sectors that were probed, in order. */
  probed: string[];
  skipped: NotProbed[];
}

export interface DiscoverDeps {
  /** A request on this machine; default the global fetch. */
  fetch?: typeof fetch;
  /** Run a program on another machine through herdr-core; default the core's machine.exec. */
  exec?: ExecFn;
  /** The fleet's other machines; default herdr-core's `machine.list` ([] when it does not answer). */
  machines?: () => Promise<{ name: string; host?: string }[]>;
  /** This machine; default from the fleet settings and the running system. */
  here?: { sector: string; host?: string; platform: string };
  timeoutMs?: number;
}

/**
 * The models a server lists at `<base>/models`; `key` when it answers as an API that asks for a
 * key (401 or 403 with a JSON body, as oMLX does with its key turned on); null when it does not
 * answer as a model server.
 */
async function listModels(
  base: string,
  f: typeof fetch,
  ms: number,
): Promise<string[] | "key" | null> {
  try {
    const res = await f(`${base}/models`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(ms),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      if (res.status !== 401 && res.status !== 403) return null;
      try {
        return typeof JSON.parse(text) === "object" ? "key" : null;
      } catch {
        return null;
      }
    }
    const body = (await res.json().catch(() => null)) as {
      data?: { id?: unknown }[];
    } | null;
    if (!Array.isArray(body?.data)) return null;
    return body.data
      .map((m) => m?.id)
      .filter((i): i is string => typeof i === "string" && i !== "");
  } catch {
    return null;
  }
}

/** Probe the known ports on the Mac and the ROG. Never probes the PC; never throws. */
export async function discoverLocalModels(
  o: FleetHomeOptions = {},
  d: DiscoverDeps = {},
): Promise<Discovery> {
  const here = d.here ?? {
    sector: thisSector(o),
    host: safeHost(),
    platform: process.platform,
  };
  const machines = await (d.machines?.() ?? Promise.resolve([])).catch(
    () => [],
  );
  const { targets, skipped } = probeTargets(here, machines);
  const ms = d.timeoutMs ?? 3000;
  const found: FoundServer[] = [];
  for (const t of targets) {
    const f = t.local
      ? (d.fetch ?? fetch)
      : execFetch(t.sector, d.exec ?? coreExec());
    for (const s of KNOWN_LOCAL_SERVERS) {
      const server = `http://127.0.0.1:${s.port}/v1`;
      const models = await listModels(server, f, ms);
      if (models === null || (models !== "key" && models.length === 0))
        continue;
      found.push({
        sector: t.sector,
        role: t.role,
        kind: s.kind,
        port: s.port,
        server,
        ...(models === "key"
          ? { models: [], needsKey: true as const }
          : { models }),
      });
    }
  }
  return { found, probed: targets.map((t) => t.sector), skipped };
}

function safeHost(): string | undefined {
  try {
    return hostname();
  } catch {
    return undefined;
  }
}

/** The fleet's machines (name and host) through herdr-core's `machine.list`; [] when it does not answer. */
export function coreMachineHosts(
  o: Partial<SectorCommandOptions>,
): () => Promise<{ name: string; host?: string }[]> {
  return async () => {
    let found: { name: string; host?: string }[] = [];
    await withClient(
      { out: () => {}, err: () => {}, ...o },
      false,
      async (client) => {
        const { machines } = await client.call("machine.list", {});
        found = machines.map((m) => ({
          name: String(m.name),
          host: typeof m.host === "string" ? m.host : undefined,
        }));
        return 0;
      },
    ).catch(() => 1);
    return found;
  };
}
