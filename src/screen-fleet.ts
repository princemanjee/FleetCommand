// FleetView's reads, one fleetctl program each (plan task 157).
//
// `fleetctl screen fleet [--snapshots] [--stats-path <path>] [--json]`: everything fleet-wide one
// FleetView refresh needs, in one JSON object:
//   fleets      what `fleet ls --json` prints ({ fleets, unreachable })
//   groups      one entry per reachable fleet with no protocol break (any release, task P10.SS1.SH1.T131): { fleet, ok, err, spacedocks, agents, bearings }
//               (`spacedock ls --json`, `agent list --json` and `bearings --json` of that fleet)
//   sectors     `sector ls --json`, here `sector here --json`, home `fleet home --json`,
//               planHome `plan home --json` (task P10.SS1.SH1.T83)
//   supervisor  `watch supervisor --json`, stats `stats --json --path <path>` (with --stats-path)
//   secrets     `secret list --json` (names and sharing only, never a value)
//   snapshots   with --snapshots: { <fleet>: { <spacedock path>: <screen snapshot> } } for every
//               spacedock of every group (another fleet's with its last ledger records). Keyed by
//               path, not name: one machine may hold two spacedocks of one name (bug B45).
// A part that failed is null.
// With --local (task P10.SS1.SH1.T231) only this machine is read: no other machine is listed or asked. FleetView uses it
// while the live store is joined but has given it no values it can draw (a store that is down, or a first load not done).
//
// `fleetctl --fleet <sector> screen snapshot ...`: the other fleet's own snapshot. When that
// fleet's fleetctl is older and has no `screen snapshot`, this program asks it for each part
// instead, so FleetView still starts one program on this machine.
//
// Other fleets are reached through herdr-core, one connection per program.

import { protocolBreak } from "./fleet-protocol.ts";
import type { FleetListing } from "./fleets.ts";
import { askVersion, fleetctlOn, listFleets, remoteProgram } from "./fleets.ts";
import { createHcClient, type HcClient } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  type HcSession,
} from "./herdr/transport.ts";
import type { Terminal } from "./herdr/types.ts";
import { isReadOnlyCall } from "./screen-check-host.ts";
import {
  assembleSnapshot,
  inPool,
  localPart,
  parseSnapshotArgs,
  planGateAt,
  planWrittenAt,
  proofsAt,
  type ReadPart,
  type Run,
  SNAPSHOT_USAGE,
} from "./screen-snapshot.ts";
import {
  type AgentTerminal,
  agentTerminals,
  placesOf,
} from "./screen-terminals.ts";
import { execOnSector } from "./sector.ts";
import { withReports } from "./terminal-report.ts";
import { getVersion } from "./version.ts";

export interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Whether a command `hcRemote.run` sends to another fleet only reads, so a stalled call may be
 * sent once more. `plan home` with just --json and --root reads the setting (a sector or --clear
 * writes it); every other command is judged by `isReadOnlyCall`.
 */
export function isReadOnlyRemoteRun(args: string[]): boolean {
  return (
    isReadOnlyCall(args) ||
    (args[0] === "plan" &&
      args[1] === "home" &&
      !args.includes("--clear") &&
      args
        .slice(2)
        .every(
          (a, i, all) =>
            a === "--json" ||
            a === "--root" ||
            (i > 0 && all[i - 1] === "--root"),
        ))
  );
}

/** Runs a fleetctl command in another fleet and returns what it printed. */
export type RemoteRun = (fleet: string, args: string[]) => Promise<Captured>;

export interface Remote {
  run: RemoteRun;
  /** Every fleet the core reaches (null when the core cannot be reached). */
  listing: () => Promise<FleetListing | null>;
  /** Every terminal of this core and its connected machines (null when the core cannot be reached). */
  terminals?: () => Promise<Terminal[] | null>;
  close: () => void;
}

const parse = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** One herdr-core connection for this program; each fleet's version is asked once. */
export function hcRemote(
  o: {
    connect?: (opts?: ConnectOptions) => Promise<HcSession>;
    connectOptions?: ConnectOptions;
    env?: Record<string, string | undefined>;
    version?: string;
    /** Seconds one remote command may run. */
    timeout?: number;
    /** The fleet listing (tests); `fleets.ts` listFleets by default. */
    listFleets?: typeof listFleets;
  } = {},
): Remote {
  let session: HcSession | undefined;
  let client: Promise<HcClient> | undefined;
  const versions = new Map<string, Promise<string | { reason: string }>>();
  // Bug B47: a member reached through another machine (the fc-* containers behind the Mac) is run
  // through that machine, as `--fleet` does (fleets.ts runInFleet). This core does not know it as a
  // machine, so every read of it failed with machine_unknown and the PC listed none of its
  // spacedocks while the Mac listed them all. Learned from the listing: fleet -> relay.
  const relays = new Map<string, string>();
  const mine = o.version ?? getVersion();
  const program = remoteProgram(o.env ?? process.env);
  const open = () => {
    client ??= (async () => {
      // Bug B49: the session waits for each reply 10 s by default; a fleet whose read took longer
      // (a slow container, a machine drawing its own snapshots) came back "no answer". The wait now
      // outlasts the time one remote command may run.
      session = await (o.connect ?? connectHc)({
        ...o.connectOptions,
        timeoutMs: Math.max(
          o.connectOptions?.timeoutMs ?? 0,
          (o.timeout ?? 120) * 1000 + 20_000,
        ),
      });
      const c = createHcClient(session);
      await c.hello();
      return c;
    })();
    return client;
  };
  const versionOf = (c: HcClient, fleet: string) => {
    let v = versions.get(fleet);
    if (!v) {
      v = askVersion(c, fleet, program).then((a) =>
        "version" in a ? a.version : a,
      );
      versions.set(fleet, v);
    }
    return v;
  };
  return {
    async run(fleet, args) {
      try {
        const c = await open();
        const v = await versionOf(c, fleet);
        if (typeof v !== "string")
          return {
            code: 1,
            stdout: "",
            stderr: `fleet ${fleet} is not reachable: ${v.reason}`,
          };
        // Fleets of different releases command each other (task P10.SS1.SH1.T131), as `fleet ls` and `--fleet`
        // judge it; only a protocol break (a different major release) is refused.
        const broken = protocolBreak(v, mine);
        if (broken !== null)
          return {
            code: 1,
            stdout: "",
            stderr: `fleet ${fleet}: ${broken}: not commanding it`,
          };
        const relay = relays.get(fleet);
        const on = relay ?? fleet;
        // Only a read-only command is idempotent; `hcRemote.run` also carries REA runs and other
        // commands that write, and those must never be sent twice.
        const readOnly = isReadOnlyRemoteRun(args);
        const r = await execOnSector(
          c,
          [
            await fleetctlOn(c, on, program),
            ...(relay === undefined ? [] : ["--fleet", fleet]),
            ...args,
          ],
          {
            on,
            timeout: o.timeout ?? 120,
            idempotent: readOnly,
          },
        );
        const text = (b: Uint8Array) => Buffer.from(b).toString("utf8");
        if (r.timedOut)
          return {
            code: 124,
            stdout: text(r.stdout),
            stderr: `fleet ${fleet} timed out after ${r.ms} ms`,
          };
        return {
          code: r.code ?? 1,
          stdout: r.truncated ? "" : text(r.stdout),
          stderr: r.truncated ? "output too long" : text(r.stderr),
        };
      } catch (e) {
        return {
          code: 1,
          stdout: "",
          stderr: e instanceof Error ? e.message : String(e),
        };
      }
    },
    async listing() {
      try {
        const c = await open();
        const l = await (o.listFleets ?? listFleets)(c, {
          version: mine,
          env: o.env,
        });
        for (const f of l.fleets) {
          if (f.local) continue;
          versions.set(f.name, Promise.resolve(f.version));
          if (f.via !== undefined) relays.set(f.name, f.via);
        }
        return l;
      } catch {
        return null;
      }
    },
    async terminals() {
      try {
        const c = await open();
        const r = await c.call("terminal.list", {});
        return Array.isArray(r?.terminals) ? r.terminals : null;
      } catch {
        return null;
      }
    },
    close() {
      session?.close();
    },
  };
}

/** The agent terminals of one spacedock, from a list read on the same connection (null: not read). */
export async function spacedockTerminals(
  read: (() => Promise<Terminal[] | null>) | undefined,
  fleet: string,
  root: string,
  name: string | undefined,
): Promise<AgentTerminal[] | null> {
  if (!read) return null;
  const list = await read();
  if (!list) return null;
  const key = name ?? "";
  const places = [{ fleet, spacedocks: [{ name: key, path: root }] }];
  return withReports(
    agentTerminals(list, places).filter(
      (t) => t.fleet === fleet && t.spacedock === key,
    ),
    places,
  );
}

// An older fleetctl prints the usage of `screen` (or of `screen snapshot`) for words it does not know.
const OLDER = /Usage: fleetctl screen/;

/**
 * Another fleet's snapshot of one spacedock: its own `screen snapshot`, or the parts one by one when
 * its fleetctl is older (`older` remembers such fleets for the rest of this program).
 */
export async function remoteSnapshot(
  remote: RemoteRun,
  fleet: string,
  root: string,
  name: string | undefined,
  events: boolean,
  older: Set<string> = new Set(),
): Promise<Record<string, unknown> | null> {
  if (!older.has(fleet)) {
    const r = await remote(fleet, [
      "screen",
      "snapshot",
      "--json",
      "--root",
      root,
      ...(name ? ["--name", name] : []),
      ...(events ? ["--events"] : []),
    ]);
    const j = r.code === 0 ? parse(r.stdout) : null;
    if (j && typeof j === "object" && !Array.isArray(j) && "plan" in j)
      return j as Record<string, unknown>;
    if (!OLDER.test(`${r.stderr}\n${r.stdout}`)) return null;
    older.add(fleet);
  }
  const read: ReadPart = async (args) => {
    const r = await remote(fleet, args);
    return r.code === 0 ? parse(r.stdout) : null;
  };
  return assembleSnapshot(read, root, name, events, 3);
}

/** `fleetctl --fleet <sector> screen snapshot ...`. */
export async function runRemoteSnapshotCommand(
  fleet: string,
  args: string[],
  io: { out: (line: string) => void; err: (line: string) => void },
  remote: Remote = hcRemote(),
): Promise<number> {
  const a = parseSnapshotArgs(args);
  if (!a) {
    io.err(SNAPSHOT_USAGE);
    return 1;
  }
  try {
    const snap = await remoteSnapshot(
      remote.run,
      fleet,
      a.root,
      a.name,
      a.events,
    );
    if (!snap) {
      io.err(`fleetctl screen snapshot: fleet ${fleet} did not answer`);
      return 1;
    }
    snap.terminals = await spacedockTerminals(
      remote.terminals,
      fleet,
      a.root,
      a.name,
    );
    io.out(JSON.stringify(snap));
    return 0;
  } finally {
    remote.close();
  }
}

/** `fleetctl plan home --json`, and which fleet of the listing is that home (task P10.SS1.SH1.T92). */
export interface PlanHomeAnswer {
  home: string | null;
  here: boolean;
  sector?: string;
  host?: string;
  /** The listing's name for the home: `local` when it is this machine. */
  fleet?: string | null;
  /** The machine that named the home, when this one has none set. */
  from?: string;
}

const canonName = (s: string | null | undefined): string =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.local$/, "");

/**
 * The plan home as the plans page needs it (task P10.SS1.SH1.T92): this machine's setting, else the first other
 * machine's, with `fleet` naming the home in this machine's listing. The PC calls itself `windows` and the Mac calls
 * it `prince-desktop`, so a home is matched by Sector name, then by host name.
 */
export function resolvePlanHome(
  mine: PlanHomeAnswer | null,
  peers: { fleet: string; answer: PlanHomeAnswer | null }[],
  machines: { name: string; host?: string | null }[],
): PlanHomeAnswer | null {
  const fleetOf = (name: string): string => {
    const c = canonName(name);
    return (
      machines.find((m) => canonName(m.name) === c)?.name ??
      machines.find((m) => canonName(m.host) === c)?.name ??
      name
    );
  };
  if (mine?.home)
    return { ...mine, fleet: mine.here ? "local" : fleetOf(mine.home) };
  // By host name only: Sector names repeat (the PC and the ROG both call themselves `windows`).
  const me = [mine?.host].map(canonName).filter(Boolean);
  for (const p of peers) {
    const a = p.answer;
    if (!a?.home) continue;
    const base = {
      home: a.home,
      ...(mine?.sector === undefined ? {} : { sector: mine.sector }),
      ...(mine?.host === undefined ? {} : { host: mine.host }),
      from: p.fleet,
    };
    if (a.here) return { ...base, here: false, fleet: p.fleet };
    if (me.includes(canonName(a.home)))
      return { ...base, here: true, fleet: "local" };
    return { ...base, here: false, fleet: fleetOf(a.home) };
  }
  return mine;
}

export const SCREEN_FLEET_USAGE =
  "Usage: fleetctl screen fleet [--snapshots] [--local] [--stats-path <path>] [--json]";

interface Group {
  fleet: string;
  ok: boolean;
  err: string;
  spacedocks: unknown;
  agents: unknown;
  /** The Commanders asleep there (`agent asleep --json`, task P16.SS2.SH1.T1); null when not read. */
  asleep: unknown;
  bearings: unknown;
}

/** `fleetctl screen fleet ...`. `run` is fleetctl's own command table (this process). */
export async function runScreenFleet(
  args: string[],
  io: {
    run: Run;
    out: (line: string) => void;
    err: (line: string) => void;
  },
  remote: Remote = hcRemote(),
): Promise<number> {
  let snapshots = false;
  let localOnly = false;
  let statsPath: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--json") continue;
    if (a === "--snapshots") snapshots = true;
    else if (a === "--local") localOnly = true;
    else if (a === "--stats-path" && args[i + 1] !== undefined)
      statsPath = args[++i];
    else {
      io.err(SCREEN_FLEET_USAGE);
      return 1;
    }
  }
  const local = localPart(io.run);
  // What a local command printed, and its error line when it failed.
  const localFull = async (a: string[]) => {
    const lines: string[] = [];
    const errs: string[] = [];
    let code = 1;
    try {
      code = await io.run(
        a,
        (l) => lines.push(l),
        (l) => errs.push(l),
      );
    } catch (e) {
      errs.push(e instanceof Error ? e.message : String(e));
    }
    return {
      code,
      json: code === 0 ? parse(lines.join("\n")) : null,
      err: errs.join("\n").trim(),
    };
  };
  try {
    const listing = (localOnly ? null : await remote.listing()) ?? {
      fleets: [
        {
          name: "local",
          local: true,
          version: getVersion(),
          reachable: true as const,
          compatible: true,
        },
      ],
      unreachable: [],
    };
    const fleets = listing.fleets.filter((f) => f.local || f.compatible);
    const groups: Group[] = await Promise.all(
      fleets.map(async (f): Promise<Group> => {
        if (f.local) {
          const [sd, ag, br, zz] = await Promise.all([
            localFull(["spacedock", "ls", "--json"]),
            localFull(["agent", "list", "--json"]),
            localFull(["bearings", "--json"]),
            localFull(["agent", "asleep", "--json"]),
          ]);
          return {
            fleet: "local",
            ok: sd.code === 0,
            err: sd.code === 0 ? "" : sd.err || "fleetctl failed",
            spacedocks: sd.json,
            agents: ag.json,
            asleep: zz.json,
            bearings: br.json,
          };
        }
        const [sd, ag, br, zz] = await Promise.all([
          remote.run(f.name, ["spacedock", "ls", "--json"]),
          remote.run(f.name, ["agent", "list", "--json"]),
          remote.run(f.name, ["bearings", "--json"]),
          // An older fleetctl there has no `agent asleep`: it fails and nothing is shown asleep.
          remote.run(f.name, ["agent", "asleep", "--json"]),
        ]);
        return {
          fleet: f.name,
          ok: sd.code === 0,
          err: sd.code === 0 ? "" : sd.stderr.trim() || "fleetctl failed",
          spacedocks: sd.code === 0 ? parse(sd.stdout) : null,
          agents: ag.code === 0 ? parse(ag.stdout) : null,
          asleep: zz.code === 0 ? parse(zz.stdout) : null,
          bearings: br.code === 0 ? parse(br.stdout) : null,
        };
      }),
    );
    const sectors = await local(["sector", "ls", "--json"]);
    // Where every project's one plan lives (task P10.SS1.SH1.T83): the plans page shows that copy. Task
    // P10.SS1.SH1.T92: with the fleet entry that is the home, so every machine shows the same copy; a machine with no
    // home of its own learns it from the others.
    const mineHome = (await local([
      "plan",
      "home",
      "--json",
    ])) as PlanHomeAnswer | null;
    const peerHomes = mineHome?.home
      ? []
      : await Promise.all(
          fleets
            .filter((f) => !f.local && !f.via && !f.hosted)
            .map(async (f) => {
              // A fleetctl from before T92 answers `plan home` only inside a repository: give it one of that
              // machine's own spacedocks (every fleetctl takes --root; the new one needs none).
              const g = groups.find((x) => x.fleet === f.name);
              const first = (Array.isArray(g?.spacedocks) ? g.spacedocks : [])
                .map((s) => (s as { path?: unknown })?.path)
                .find((x): x is string => typeof x === "string" && x !== "");
              const r = await remote.run(f.name, [
                "plan",
                "home",
                "--json",
                ...(first === undefined ? [] : ["--root", first]),
              ]);
              return {
                fleet: f.name,
                answer:
                  r.code === 0
                    ? (parse(
                        r.stdout.trim().split(/\r?\n/)[0] ?? "",
                      ) as PlanHomeAnswer | null)
                    : null,
              };
            }),
        );
    const out: Record<string, unknown> = {
      fleets: listing,
      groups,
      sectors,
      here: await local(["sector", "here", "--json"]),
      home: await local(["fleet", "home", "--json"]),
      planHome: resolvePlanHome(
        mineHome,
        peerHomes,
        ((sectors as { machines?: unknown } | null)?.machines ?? []) as {
          name: string;
          host?: string | null;
        }[],
      ),
      supervisor: await local(["watch", "supervisor", "--json"]),
      secrets: await local(["secret", "list", "--json"]),
      stats: statsPath
        ? await local(["stats", "--json", "--path", statsPath])
        : null,
      // Every live agent terminal on every machine, placed in its spacedock (plan task 159).
      terminals: await (async () => {
        const list = remote.terminals ? await remote.terminals() : null;
        if (!list) return null;
        const places = placesOf(groups);
        return withReports(agentTerminals(list, places), places);
      })(),
    };
    if (snapshots) {
      const older = new Set<string>();
      const all: Record<string, Record<string, unknown>> = {};
      for (const g of groups) all[g.fleet] = {};
      // Task P10.SS1.SH1.T109: every fleet at once (each still at most 2 spacedocks at a time), not one fleet after
      // another: the whole answer took 29 s on the Mac and 38 s on the ROG, most of it waiting on the slowest machines.
      await Promise.all(
        groups.map(async (g) => {
          const list = (Array.isArray(g.spacedocks) ? g.spacedocks : []).filter(
            (s): s is { name: string; path: string } =>
              Boolean(s) &&
              typeof s === "object" &&
              typeof (s as { name?: unknown }).name === "string" &&
              typeof (s as { path?: unknown }).path === "string",
          );
          const mine = all[g.fleet] as Record<string, unknown>;
          if (g.fleet === "local") {
            // Bug B47: planAt as `screen snapshot` gives it. Without it this machine's copy of a project
            // held on two machines never counted (lib.js newerCopy reads planAt), so each machine counted
            // the other's copy and the two windows' numbers differed whenever the copies did.
            for (const s of list)
              mine[s.path] = {
                ...(await assembleSnapshot(local, s.path, s.name)),
                planAt: planWrittenAt(s.path),
                ...planGateAt(s.path),
                ...proofsAt(s.path),
              };
          } else {
            const snaps = await inPool(list, 2, (s) =>
              remoteSnapshot(remote.run, g.fleet, s.path, s.name, true, older),
            );
            list.forEach((s, i) => {
              mine[s.path] = snaps[i] ?? null;
            });
          }
        }),
      );
      out.snapshots = all;
    }
    io.out(JSON.stringify(out));
    return 0;
  } finally {
    remote.close();
  }
}
