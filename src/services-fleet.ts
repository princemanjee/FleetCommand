// The machines a service can be put on, and how to run a program on each (task P27.SS1.SH2.T1). A machine reached through
// another one (the Linux containers on the Mac) is not one of them. With no terminal core the fleet is this machine alone.
import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { thisSector } from "./fleet-home.ts";
import { readRoster } from "./fleet-roster.ts";
import { onThisMachine } from "./fleet-sync.ts";
import { fleetctlOn, remoteProgram } from "./fleets.ts";
import { createHcClient } from "./herdr/client.ts";
import { connectHc } from "./herdr/transport.ts";
import type { MachineNames } from "./mac-services.ts";
import { execOnSector, listSectors } from "./sector.ts";
import { membersHere } from "./sector-members.ts";
import { selfCommand } from "./self-command.ts";
import { pathWithDocker } from "./services-facts.ts";
import {
  fleetNameOf,
  packet,
  readList,
  takePacket,
  withFleetNames,
  writeList,
} from "./services-store.ts";

export interface Ran {
  code: number;
  out: string;
  err: string;
}
export interface RunOptions {
  timeoutMs?: number;
  input?: string;
}
export interface FleetMachine {
  name: string;
  here: boolean;
  /** Why it cannot be asked now; not there: it can. */
  away?: string;
}
export interface ServicesFleet {
  /** The fleet's name of this machine. */
  here: string;
  machines: FleetMachine[];
  /** Run a program there, as an argument list; never rejects. */
  run(machine: string, argv: string[], o?: RunOptions): Promise<Ran>;
  /** Run fleetctl there. */
  fleetctl(machine: string, args: string[], o?: RunOptions): Promise<Ran>;
  close(): void;
}

/** The longest a program on another machine may run (herdr-core's own limit). */
export const LONGEST_MS = 600_000;

export function runHere(argv: string[], o: RunOptions = {}): Promise<Ran> {
  return new Promise((res) => {
    const child = spawn(argv[0] as string, argv.slice(1), {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      timeout: o.timeoutMs ?? 60_000,
      env:
        process.platform === "darwin"
          ? { ...process.env, PATH: pathWithDocker() }
          : process.env,
    });
    let out = "";
    let err = "";
    child.stdout.setEncoding("utf8").on("data", (c: string) => {
      out += c;
    });
    child.stderr.setEncoding("utf8").on("data", (c: string) => {
      err += c;
    });
    child.stdin.on("error", () => {});
    child.on("error", (e) => res({ code: 127, out, err: e.message }));
    child.on("close", (code, signal) =>
      res({
        code: code ?? 124,
        out,
        err:
          signal === null
            ? err
            : `${err}\nended after ${Math.round((o.timeoutMs ?? 60_000) / 1000)} s`.trim(),
      }),
    );
    child.stdin.end(o.input ?? "");
  });
}

const lone = (here: string): ServicesFleet => ({
  here,
  machines: [{ name: here, here: true }],
  run: (_m, argv, o) => runHere(argv, o),
  fleetctl: (_m, args, o) => runHere([...selfCommand(), ...args], o),
  close: () => {},
});

/**
 * The fleet as this machine's core sees it. Only a fleet home whose own member list names a machine reaches it: a
 * throwaway fleet home started beside the real core must never send its list to the real machines.
 */
export async function openFleet(fleetHome: string): Promise<ServicesFleet> {
  const roster = readRoster(fleetHome);
  const alone = lone(thisSector({ fleetHome }));
  if (roster.members.length === 0) return alone;
  let session: Awaited<ReturnType<typeof connectHc>>;
  try {
    session = await connectHc({ timeoutMs: LONGEST_MS + 20_000 });
  } catch {
    return alone;
  }
  try {
    const client = createHcClient(session);
    const { machines } = await listSectors(client);
    const members = await membersHere(client, machines, fleetHome);
    const known = new Set(roster.members.map((m) => m.id));
    const here =
      members?.rows.find((r) => r.how === "this_machine")?.name ?? alone.here;
    const others = machines
      .filter(
        (m) =>
          known.has(m.id) && !m.via && !m.temporary && !onThisMachine(m.target),
      )
      .map(
        (m): FleetMachine => ({
          name: m.name,
          here: false,
          ...(m.state === "connected"
            ? {}
            : {
                away: `it is away (${m.state.replaceAll("_", " ")}); turn it on and connect it`,
              }),
        }),
      );
    const there = async (
      on: string,
      argv: string[],
      o: RunOptions = {},
    ): Promise<Ran> => {
      try {
        const r = await execOnSector(client, argv, {
          on,
          timeout: Math.ceil(
            Math.min(o.timeoutMs ?? 60_000, LONGEST_MS) / 1000,
          ),
          input: o.input === undefined ? null : Buffer.from(o.input, "utf8"),
        });
        const text = (b: Uint8Array) => Buffer.from(b).toString("utf8");
        return {
          code: r.timedOut ? 124 : (r.code ?? 1),
          out: text(r.stdout),
          err: r.timedOut
            ? `ended after ${Math.round(r.ms / 1000)} s`
            : text(r.stderr),
        };
      } catch (e) {
        return {
          code: 126,
          out: "",
          err: e instanceof Error ? e.message : String(e),
        };
      }
    };
    return {
      here,
      machines: [{ name: here, here: true }, ...others],
      run: (m, argv, o) => (m === here ? runHere(argv, o) : there(m, argv, o)),
      fleetctl: async (m, args, o) =>
        m === here
          ? runHere([...selfCommand(), ...args], o)
          : there(
              m,
              [
                await fleetctlOn(client, m, remoteProgram(process.env)),
                ...args,
              ],
              o,
            ),
      close: () => session.close(),
    };
  } catch {
    session.close();
    return alone;
  }
}

export const namesHere = (fleetHome: string): MachineNames => ({
  host: hostname(),
  sector: thisSector({ fleetHome }),
});

/** The first line a program said why it failed, for a person. */
export function said(r: Ran): string {
  const lines = `${r.err}\n${r.out}`.split(/\r?\n/).map((l) => l.trim());
  return (lines.find(Boolean) ?? `it ended with ${r.code}`).slice(0, 300);
}

/**
 * Exchange the list with every machine that can be reached, until nobody has news (three rounds at most). Returns the
 * machines that did not take it, each with the reason.
 */
export async function syncList(
  fleetHome: string,
  fleet: ServicesFleet,
): Promise<{ name: string; why: string }[]> {
  const others = fleet.machines.filter((m) => !m.here);
  const missed = new Map<string, string>(
    others.flatMap((m) => (m.away ? [[m.name, m.away] as const] : [])),
  );
  const names: Record<string, MachineNames> = {
    [fleet.here]: namesHere(fleetHome),
  };
  const noteNames = (): boolean => {
    const f = readList(fleetHome);
    if (f === undefined) return false;
    const next = withFleetNames({
      ...f,
      machines: { ...f.machines, ...names },
    });
    if (JSON.stringify(next) === JSON.stringify(f)) return false;
    writeList(fleetHome, next);
    return true;
  };
  noteNames();
  for (let round = 0; round < 3; round++) {
    const mine = packet(fleetHome) ?? { list: null, checks: [] };
    const answers = await Promise.all(
      others
        .filter((m) => !m.away)
        .map(async (m) => ({
          m,
          r: await fleet.fleetctl(m.name, ["services", "merge", "-"], {
            timeoutMs: 30_000,
            input: JSON.stringify(mine),
          }),
        })),
    );
    let news = false;
    for (const { m, r } of answers) {
      try {
        if (r.code !== 0) throw new Error(said(r));
        const v = JSON.parse(r.out) as { names?: MachineNames };
        if (takePacket(fleetHome, v)) news = true;
        if (v.names?.host) names[m.name] = v.names;
        missed.delete(m.name);
      } catch (e) {
        missed.set(m.name, e instanceof Error ? e.message : String(e));
      }
    }
    if (noteNames()) news = true;
    if (!news) break;
  }
  return [...missed].map(([name, why]) => ({ name, why }));
}

/** The machine a person or an old list means, or undefined when the fleet has none of that name. */
export function machineNamed(
  fleetHome: string,
  fleet: ServicesFleet,
  name: string,
): FleetMachine | undefined {
  const full = fleetNameOf(name, readList(fleetHome)?.machines);
  return fleet.machines.find(
    (m) => m.name.toLowerCase() === full.toLowerCase(),
  );
}
