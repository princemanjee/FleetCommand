// Where FleetCommand is checked out on each paired Sector, found from the fleet itself (bug B34),
// so `bun run verify:sectors` needs no hand-made `.verify-sectors.json`. herdr-core lists the
// machines (`hc machine ls --json`); each machine's own fleetctl says which Sector it is
// (`fleetctl sector here --json`) and where its Spacedocks are (`fleetctl spacedock ls --json`).
// The checkout is the Spacedock whose origin is this repository's, else the one named
// FleetCommand. Everything runs through the caller's Exec, so tests script it.
import { normalizeRemote } from "./clones.ts";
import { FLEETCTL_INSTALL_PATHS } from "./fleets.ts";
import type { Sector, SectorOs } from "./sector-names.ts";
import type { Exec } from "./verify-sectors.ts";
import { windowsShellArgv } from "./windows-path.ts";

/** How to reach one Sector's FleetCommand checkout. */
export interface FoundCheckout {
  machine: string;
  remotePath: string;
  os: SectorOs;
}

/** Seconds each question to a Sector's fleetctl may take. */
export const ASK_TIMEOUT_SECONDS = 60;

/** The JSON value in `text`, skipping anything printed around it; undefined when none parses. */
export function jsonIn(text: string): unknown {
  const starts = [text.indexOf("{"), text.indexOf("[")].filter((i) => i >= 0);
  if (starts.length === 0) return undefined;
  const from = Math.min(...starts);
  const to = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (to < from) return undefined;
  try {
    return JSON.parse(text.slice(from, to + 1));
  } catch {
    return undefined;
  }
}

/** The system `fleetctl sector here` names ("Windows", "macOS", "Linux"). */
export function osOfHere(os: unknown): SectorOs {
  if (os === "Windows") return "windows";
  if (os === "macOS") return "macos";
  return "linux";
}

/**
 * The ways to start fleetctl on a machine, tried in order: the bare name (on herdr-core's PATH),
 * the install paths in `sh` (a Mac's core starts with launchd's short PATH), then Windows
 * PowerShell with the registry PATH loaded first (bug B41).
 */
export function fleetctlArgvs(machine: string, args: string[]): string[][] {
  const base = [
    "exec",
    "--on",
    machine,
    "--timeout",
    String(ASK_TIMEOUT_SECONDS),
    "--",
  ];
  const words = args.join(" ");
  const find = `for p in ${FLEETCTL_INSTALL_PATHS.join(" ")}; do if [ -x "$p" ]; then exec "$p" ${words}; fi; done; exit 127`;
  return [
    [...base, "fleetctl", ...args],
    [...base, "sh", "-c", find],
    [...base, ...windowsShellArgv(`fleetctl ${words}; exit $LASTEXITCODE`)],
  ];
}

/** A machine's fleetctl answer as JSON; undefined when no way of starting it answered. */
export async function askFleetctl(
  exec: Exec,
  machine: string,
  args: string[],
): Promise<unknown> {
  for (const argv of fleetctlArgvs(machine, args)) {
    const r = await exec("hc", argv);
    if (r.code !== 0) continue;
    const v = jsonIn(r.output);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** The connected machines herdr-core knows; null when it does not answer. */
export async function connectedMachines(exec: Exec): Promise<string[] | null> {
  const r = await exec("hc", ["machine", "ls", "--json"]);
  if (r.code !== 0) return null;
  const v = jsonIn(r.output) as { machines?: unknown } | undefined;
  if (!v || !Array.isArray(v.machines)) return null;
  return v.machines
    .filter(
      (m): m is { name: string; state?: unknown } =>
        Boolean(m) && typeof (m as { name?: unknown }).name === "string",
    )
    .filter((m) => m.state === undefined || m.state === "connected")
    .map((m) => m.name);
}

/** This repository's Spacedock in a `spacedock ls --json` list: same origin, else named FleetCommand. */
export function pickCheckout(
  list: unknown,
  repoRemote: string,
): string | undefined {
  if (!Array.isArray(list)) return undefined;
  const docks = list.filter(
    (
      d,
    ): d is {
      name?: unknown;
      path: string;
      remote?: unknown;
      exists?: unknown;
    } =>
      Boolean(d) &&
      typeof (d as { path?: unknown }).path === "string" &&
      (d as { exists?: unknown }).exists !== false,
  );
  const want = normalizeRemote(repoRemote);
  const byRemote =
    want === ""
      ? undefined
      : docks.find(
          (d) =>
            typeof d.remote === "string" && normalizeRemote(d.remote) === want,
        );
  const byName = docks.find(
    (d) =>
      typeof d.name === "string" && d.name.toLowerCase() === "fleetcommand",
  );
  return (byRemote ?? byName)?.path;
}

/**
 * Each Sector's checkout, or why it was not found. A Sector is the connected machine whose
 * fleetctl calls itself that Sector; machines are asked in parallel.
 */
export async function findCheckouts(
  sectors: Sector[],
  o: { exec: Exec; repoRemote: string },
): Promise<Map<Sector, FoundCheckout | string>> {
  const found = new Map<Sector, FoundCheckout | string>();
  if (sectors.length === 0) return found;
  const machines = await connectedMachines(o.exec);
  if (machines === null) {
    for (const s of sectors)
      found.set(s, "herdr-core did not list its machines (hc machine ls)");
    return found;
  }
  const heres = await Promise.all(
    machines.map(async (machine) => ({
      machine,
      here: (await askFleetctl(o.exec, machine, [
        "sector",
        "here",
        "--json",
      ])) as { name?: unknown; os?: unknown } | undefined,
    })),
  );
  await Promise.all(
    sectors.map(async (sector) => {
      // Two machines can call themselves one Sector (a second PC is `windows` too): the one
      // with this repository's checkout is it.
      const hits = heres.filter((h) => h.here?.name === sector);
      if (hits.length === 0) {
        found.set(
          sector,
          `no connected machine's fleetctl says it is the ${sector} Sector (fleetctl sector ls, fleetctl sector set-name)`,
        );
        return;
      }
      for (const hit of hits) {
        const list = await askFleetctl(o.exec, hit.machine, [
          "spacedock",
          "ls",
          "--json",
        ]);
        const path = pickCheckout(list, o.repoRemote);
        if (path === undefined) continue;
        found.set(sector, {
          machine: hit.machine,
          remotePath: path,
          os: osOfHere(hit.here?.os),
        });
        return;
      }
      found.set(
        sector,
        `the fleet on ${hits.map((h) => h.machine).join(", ")} has no FleetCommand Spacedock registered (fleetctl spacedock ls there)`,
      );
    }),
  );
  return found;
}
