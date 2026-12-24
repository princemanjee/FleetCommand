// `fleetctl route` (plan task 82): the StarFleet Command service check. StarFleet
// Command is the OmniRoute gateway (decision D9). `route detect` finds the program
// and its data folder on this machine and prints install steps when it is absent,
// `route start` / `route stop` keep it as a herdr-core terminal in the Sector
// that is to run it, and `route status` reads its health endpoint at the address
// this fleet's settings name (`starfleet_command` in settings.json, with
// `starfleet_command_sector` when another Sector runs it). Nothing here installs,
// configures or reads keys from OmniRoute. To check another Sector's own fleet:
// `fleetctl --fleet <sector> route status`. Standard library only.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, resolve as resolvePath } from "node:path";
import {
  ensureFleetHome,
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import { createHcClient, type HcClient, HcError } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { connectHc } from "./herdr/transport.ts";
import { addressForAgent, taskUsage } from "./launch-route.ts";
import { syncLocalCoder } from "./local-coder-sync.ts";
import {
  coreMachineHosts,
  type DiscoverDeps,
  discoverLocalModels,
} from "./local-discovery.ts";
import { runLocalCommand } from "./local-models.ts";
import { openTunnel } from "./local-route.ts";
import { fsIsFile, joinPath, type Platform, resolveProgram } from "./paths.ts";
import {
  coreExec,
  coreHostResolver,
  type ProbeDeps,
  probeAll,
  runProviderCommand,
} from "./providers.ts";
import { heldCommandersOf } from "./quota-continue.ts";
import {
  type AccessCheck,
  allOn,
  checksFromEnv,
  ENV,
  hardenDataFolder,
  LOOPBACK_BIND,
  listensBeyondLoopback,
  mergeChecks,
  type Probes,
  probeAccess,
  readServiceEnv,
} from "./route-access.ts";
import { FIRST_MATE_ROUTE, heldShipsOf } from "./route-hold.ts";
import { ADMIN_SECRET, syncRoutes } from "./route-sync.ts";
import { listSecrets, readSecret, type SecretOptions } from "./secret-store.ts";
import { type SectorCommandOptions, withClient } from "./sector.ts";
import { localSectorName } from "./sector-names.ts";
import { applyShields, recordBudgetRefusal } from "./shield.ts";
import { probeUsageRead, type UsageReadProbe } from "./spend.ts";
import {
  certificateProblem,
  fleetCaPath,
  installFleetCa,
  readCa,
  writeCaBundle,
} from "./starfleet-tls.ts";

export const ROUTE_USAGE =
  "Usage: fleetctl route status [--url <address>] [--sector <name>] [--key <secret>] [--json] | route detect [--json] | route start [--on <sector>] [--shared] [--program <path>] [-- <args...>] | route stop [--on <sector>] | route sync [--dry-run] [--root <path>] [--url <address>] [--json] | route local-coder [--dry-run] [--url <address>] [--json] | route use own|<sector> [--transport ssh|listen] [--url <address>] [--ca <pem file>|--no-ca] [--json] | route harden [--data-dir <path>] [--listen <host>] [--rotate] [--json] | route tunnel [stop] [--json] | route provider add|ls|rm | route complete [--provider <name>] [--model <id>] [--prompt <text>] [--url <address>] [--gateway-key <secret-name>] [--json] | route usage --task <id>|--key <key name> [--url <address>] [--json] | route shield [--dry-run] [--root <path>] [--url <address>] [--json] | route refused --ship <sprint-id> --rank captain|commander|lieutenant [--limit daily|weekly|monthly] [--root <path>] [--json] -- <failure text> | route check [--json] | route resolve <rank> | route prove";

/** OmniRoute's own default address. */
export const DEFAULT_STARFLEET_URL = "http://127.0.0.1:20128";
export const HEALTH_PATH = "/api/health";
/** The label on the kept terminal that runs StarFleet Command, and its name. */
export const ROLE_LABEL = "fleet.role";
export const ROLE_VALUE = "starfleet-command";
export const TERMINAL_NAME = "starfleet-command";

export const INSTALL_STEPS: readonly string[] = [
  "OmniRoute (StarFleet Command) was not found on this machine. To install it:",
  "  1. Install Node.js (an LTS version) from https://nodejs.org if it is not there.",
  "  2. Run: npm install -g omniroute",
  "  3. Start it: fleetctl route start   (a kept terminal in herdr-core)",
  "  4. Check it: fleetctl route status",
  "Its settings and keys are kept in its own data folder, which fleetctl never reads.",
];

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export interface RouteTarget {
  url: string;
  source: "flag" | "settings" | "default";
  sector: string | null;
}

/** The address and Sector this fleet uses for StarFleet Command. */
export function resolveTarget(
  o: { url?: string; sector?: string } & FleetHomeOptions,
  platform: Platform = process.platform as Platform,
): RouteTarget {
  const settings = readFleetSettings(getFleetHome(o));
  let url = DEFAULT_STARFLEET_URL;
  let source: RouteTarget["source"] = "default";
  if (o.url !== undefined) {
    url = o.url;
    source = "flag";
  } else if (
    settings?.starfleet_command != null &&
    settings.starfleet_command !== ""
  ) {
    url = settings.starfleet_command;
    source = "settings";
  }
  let sector = o.sector ?? settings?.starfleet_command_sector ?? null;
  if (sector === null) {
    let host = "";
    try {
      host = new URL(url).hostname;
    } catch {
      host = "";
    }
    // A loopback address is on the machine that asks.
    if (LOOPBACK.has(host) || LOOPBACK.has(`[${host}]`))
      sector = localSectorName({ platform, settings });
  }
  return { url, source, sector };
}

export type Transport = "loopback" | "ssh" | "listen";
/** The name of the Ship key in the secret store that `route status` tries, unless `--key` names another. */
export const DEFAULT_KEY_NAME = "starfleet-ship-key";
/** Labels on the kept terminal that carries the forwarded port. */
export const TUNNEL_SERVICE_LABEL = "fleet.service";
export const TUNNEL_PORT_LABEL = "fleet.tunnel_port";

export interface Route extends RouteTarget {
  transport: Transport;
}

/**
 * Where this fleet's StarFleet Command is and how it is reached. Its own, or one in
 * this machine's Sector: the address as written, on the loopback address. Another
 * Sector's: an ssh forward (the default, over the connection herdr-core uses), or
 * its listening address when the settings ask for `listen`.
 */
export function resolveRoute(
  o: { url?: string; sector?: string } & FleetHomeOptions,
  platform: Platform = process.platform as Platform,
): Route {
  const t = resolveTarget(o, platform);
  const settings = readFleetSettings(getFleetHome(o));
  const own = new Set(
    [localSectorName({ platform, settings }), settings?.fleet_name].filter(
      (x): x is string => typeof x === "string",
    ),
  );
  const shared =
    (o.sector ?? settings?.starfleet_command_sector) !== undefined &&
    t.sector !== null &&
    !own.has(t.sector);
  const transport: Transport = !shared
    ? "loopback"
    : settings?.starfleet_command_transport === "listen"
      ? "listen"
      : "ssh";
  return { ...t, transport };
}

export interface Health {
  reachable: boolean;
  http_status: number | null;
  ms: number;
  detail: string;
}

/** Read the health endpoint: reachable means an HTTP 2xx answer. Never throws. */
export async function checkHealth(
  base: string,
  o: { timeoutMs?: number; fetch?: typeof fetch } = {},
): Promise<Health> {
  const started = Date.now();
  let healthUrl: string;
  try {
    healthUrl = new URL(HEALTH_PATH, base).toString();
  } catch {
    return {
      reachable: false,
      http_status: null,
      ms: 0,
      detail: `"${base}" is not an address`,
    };
  }
  try {
    const res = await (o.fetch ?? fetch)(healthUrl, {
      signal: AbortSignal.timeout(o.timeoutMs ?? 3000),
    });
    await res.text().catch(() => "");
    return {
      reachable: res.ok,
      http_status: res.status,
      ms: Date.now() - started,
      detail: res.ok ? "health endpoint answered" : `answered ${res.status}`,
    };
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    const cert = timedOut ? null : certificateProblem(e);
    return {
      reachable: false,
      http_status: null,
      ms: Date.now() - started,
      detail: timedOut
        ? "no answer in time"
        : cert !== null
          ? `its certificate is not trusted (${cert}); name its CA: fleetctl route use own|<sector> --ca <pem file>`
          : "connection refused or failed",
    };
  }
}

export interface Detection {
  program: string | null;
  data_folder: string | null;
  running: boolean;
  installed: boolean;
}

/** Find OmniRoute on this machine, read-only: the program on PATH and its data folder. */
export function detectProgram(
  o: {
    platform?: Platform;
    env?: Record<string, string | undefined>;
    home?: string;
  } = {},
): Pick<Detection, "program" | "data_folder"> {
  const platform = o.platform ?? (process.platform as Platform);
  const env = o.env ?? process.env;
  const home = o.home ?? homedir();
  const p = { platform };
  const program =
    resolveProgram("omniroute", {
      platform,
      pathEnv: env.PATH ?? env.Path ?? "",
      isFile: fsIsFile(platform),
    }) ?? null;
  const candidates = [
    env.DATA_DIR,
    joinPath(p, home, ".omniroute"),
    ...(platform === "win32" && env.APPDATA
      ? [joinPath(p, env.APPDATA, "omniroute")]
      : []),
  ].filter((d): d is string => d !== undefined && d !== "");
  return {
    program,
    data_folder: candidates.find((d) => existsSync(d)) ?? null,
  };
}

interface Flags {
  json: boolean;
  url?: string;
  sector?: string;
  on?: string;
  program?: string;
  dryRun?: boolean;
  root?: string;
  key?: string;
  transport?: string;
  dataDir?: string;
  listen?: string;
  shared: boolean;
  task?: string;
  rotate: boolean;
  ca?: string;
  noCa: boolean;
  ship?: string;
  rank?: string;
  limit?: string;
  rest: string[];
  positional: string[];
  error?: string;
}

function parseFlags(args: string[]): Flags {
  const f: Flags = {
    json: false,
    shared: false,
    rotate: false,
    noCa: false,
    rest: [],
    positional: [],
  };
  const dash = args.indexOf("--");
  const own = dash < 0 ? args : args.slice(0, dash);
  if (dash >= 0) f.rest = args.slice(dash + 1);
  for (let i = 0; i < own.length; i++) {
    const a = own[i] as string;
    const take = (name: string): string | undefined =>
      a === name ? own[++i] : a.slice(name.length + 1);
    if (a === "--json") f.json = true;
    else if (a === "--url" || a.startsWith("--url=")) f.url = take("--url");
    else if (a === "--sector" || a.startsWith("--sector="))
      f.sector = take("--sector");
    else if (a === "--dry-run") f.dryRun = true;
    else if (a === "--root" || a.startsWith("--root=")) f.root = take("--root");
    else if (a === "--ship" || a.startsWith("--ship=")) f.ship = take("--ship");
    else if (a === "--rank" || a.startsWith("--rank=")) f.rank = take("--rank");
    else if (a === "--limit" || a.startsWith("--limit="))
      f.limit = take("--limit");
    else if (a === "--on" || a.startsWith("--on=")) f.on = take("--on");
    else if (a === "--program" || a.startsWith("--program="))
      f.program = take("--program");
    else if (a === "--key" || a.startsWith("--key=")) f.key = take("--key");
    else if (a === "--transport" || a.startsWith("--transport="))
      f.transport = take("--transport");
    else if (a === "--data-dir" || a.startsWith("--data-dir="))
      f.dataDir = take("--data-dir");
    else if (a === "--listen" || a.startsWith("--listen="))
      f.listen = take("--listen");
    else if (a === "--task" || a.startsWith("--task=")) f.task = take("--task");
    else if (a === "--shared") f.shared = true;
    else if (a === "--rotate") f.rotate = true;
    else if (a === "--ca" || a.startsWith("--ca=")) f.ca = take("--ca");
    else if (a === "--no-ca") f.noCa = true;
    else if (a.startsWith("--")) f.error = `unknown option ${a}`;
    else f.positional.push(a);
  }
  for (const k of [
    "url",
    "sector",
    "on",
    "program",
    "key",
    "transport",
    "dataDir",
    "listen",
    "root",
    "ship",
    "rank",
    "task",
    "limit",
    "ca",
  ] as const)
    if (k in f && (f[k] === undefined || f[k] === ""))
      f.error = `--${k === "dataDir" ? "data-dir" : k} needs a value`;
  return f;
}

export interface RouteCommandOptions extends SectorCommandOptions {
  home?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** How long `route start` waits for the health endpoint, in ms. Default 10000. */
  startWaitMs?: number;
  /** Test hooks for reaching the providers behind StarFleet Command. */
  probe?: ProbeDeps;
  /** Where Ship keys are read from; tests pass a fake store. */
  secrets?: SecretOptions;
  /** Where the service's own data folder is, when it is not found by `detect`. */
  dataDir?: string;
  /** Test hooks for `route sync`'s local model discovery. */
  discover?: DiscoverDeps;
}

/** One short connection to the core; the caller's function gets a client. */
async function withCore<T>(
  o: RouteCommandOptions,
  fn: (client: HcClient) => Promise<T>,
): Promise<T> {
  const session = await (o.connect ?? connectHc)(o.connectOptions);
  try {
    const client = createHcClient(session);
    await client.hello();
    return await fn(client);
  } finally {
    session.close();
  }
}

/** The live terminal that carries the forwarded port to a Sector's StarFleet Command. */
export async function findTunnel(
  client: HcClient,
  sector: string,
): Promise<{ address: string; port: number } | null> {
  const { terminals } = await client.call("terminal.list", {});
  for (const t of terminals) {
    const l = t.labels ?? {};
    if (
      l[TUNNEL_SERVICE_LABEL] === ROLE_VALUE &&
      l["fleet.sector"] === sector &&
      t.state !== "finished" &&
      /^\d+$/.test(l[TUNNEL_PORT_LABEL] ?? "")
    )
      return { address: t.address, port: Number(l[TUNNEL_PORT_LABEL]) };
  }
  return null;
}

/** The forwarded port to a Sector's StarFleet Command: the one that is open, or a new one. */
export async function ensureTunnel(
  client: HcClient,
  sector: string,
  server: string,
): Promise<{ address: string; port: number; reused: boolean }> {
  const found = await findTunnel(client, sector);
  if (found !== null) return { ...found, reused: true };
  let port = 0;
  const t = await openTunnel(
    client,
    { server, model: "", keyName: "", on: sector },
    {
      extraLabels: (p) => {
        port = p;
        return {
          [TUNNEL_SERVICE_LABEL]: ROLE_VALUE,
          [TUNNEL_PORT_LABEL]: String(p),
        };
      },
    },
  );
  return { address: t.address, port, reused: false };
}

function remoteLoopbackUrl(r: Route): string {
  return r.url;
}

export type RouteCause =
  | "service-down"
  | "sector-offline"
  | "tunnel-closed"
  | "transport-down"
  | "migrating";

export interface RouteProbe {
  route: Route;
  url: string;
  tunnel: string | null;
  health: Health;
  /** When unreachable: the service is down, the Sector is offline or the transport is. */
  cause: RouteCause | null;
  /** The transport's own state for the Sector (herdr-core's machine state), when it could be read. */
  sector_state: string | null;
}

/** Read the health endpoint through the route and tell the Sector offline from the service down. */
export async function probeRoute(
  f: { url?: string; sector?: string },
  o: RouteCommandOptions,
): Promise<RouteProbe> {
  const route = resolveRoute({ ...f, home: o.home, env: o.env });
  const remote = route.url;
  let url = remote;
  let tunnel: string | null = null;
  let note: string | null = null;
  let sectorState: string | null = null;
  let coreDown = false;
  const shared = route.transport !== "loopback" && route.sector !== null;
  if (shared) {
    try {
      const sector = route.sector as string;
      const seen = await withCore(o, async (c) => ({
        found: route.transport === "ssh" ? await findTunnel(c, sector) : null,
        machines: (await c.call("machine.list", {})).machines,
      }));
      sectorState = seen.machines.find((m) => m.name === sector)?.state ?? null;
      if (route.transport === "ssh") {
        if (seen.found === null)
          note = `no forwarded port is open to ${route.sector}; run: fleetctl route tunnel`;
        else {
          tunnel = seen.found.address;
          const u = new URL(remote);
          u.hostname = "127.0.0.1";
          u.port = String(seen.found.port);
          url = u.toString().replace(/\/$/, "");
        }
      }
    } catch (e) {
      coreDown = true;
      if (route.transport === "ssh")
        note = `could not reach herdr-core: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  const health =
    note !== null
      ? { reachable: false, http_status: null, ms: 0, detail: note }
      : await checkHealth(url, { fetch: o.fetch });
  let cause: RouteCause | null = null;
  if (!health.reachable) {
    if (sectorState !== null && sectorState !== "connected")
      cause = "sector-offline";
    else if (coreDown) cause = "transport-down";
    else if (route.transport === "ssh" && tunnel === null)
      cause = "tunnel-closed";
    else cause = "service-down";
  }
  return { route, url, tunnel, health, cause, sector_state: sectorState };
}

async function runStatus(f: Flags, o: RouteCommandOptions): Promise<number> {
  const { route, url, tunnel, health, cause, sector_state } = await probeRoute(
    f,
    o,
  );
  let probes: Probes | null = null;
  let keyName: string | null = null;
  if (health.reachable) {
    let key: string | undefined;
    keyName = f.key ?? DEFAULT_KEY_NAME;
    try {
      key = await readSecret(keyName, {
        ...o.secrets,
        home: o.home,
        env: o.env,
      });
    } catch {
      key = undefined;
    }
    probes = await probeAccess(url, { key, fetch: o.fetch });
  }
  // Whether the usage record answers with the fleet's admin key, when the service answers at all.
  let usage: UsageReadProbe | null = null;
  if (health.reachable)
    usage = await probeUsageRead(url, {
      ...o.secrets,
      home: o.home,
      env: o.env,
      fetch: o.fetch,
    });
  // The service's own settings can be read only on the machine that runs it.
  const dataFolder =
    route.transport === "loopback"
      ? (o.dataDir ?? detectProgram({ env: o.env }).data_folder)
      : null;
  const fromEnv =
    dataFolder === null ? null : checksFromEnv(readServiceEnv(dataFolder));
  const checks: AccessCheck[] = mergeChecks(fromEnv, probes);
  let listening: boolean | null = null;
  if (route.transport === "loopback" && health.reachable) {
    const u = new URL(url);
    const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    listening = (await listensBeyondLoopback(port)).listening;
  }
  const access: Record<string, { on: boolean | null; detail: string }> = {};
  for (const c of checks) access[c.name] = { on: c.on, detail: c.detail };
  const body = {
    reachable: health.reachable,
    url,
    health_url: new URL(HEALTH_PATH, url).toString(),
    sector: route.sector,
    transport: route.transport,
    ca: fleetCaPath({ home: o.home, env: o.env }),
    remote_url: remoteLoopbackUrl(route),
    tunnel,
    cause,
    sector_state,
    held_ships: heldShipsOf(getFleetHome({ home: o.home, env: o.env })),
    held_commanders: heldCommandersOf(
      getFleetHome({ home: o.home, env: o.env }),
    ),
    first_mate: FIRST_MATE_ROUTE,
    source: route.source,
    http_status: health.http_status,
    ms: health.ms,
    detail: health.detail,
    access,
    access_checks_on: allOn(checks),
    key_accepted: probes?.key_accepted ?? null,
    key_name: keyName,
    usage:
      usage ??
      ({
        readable: false,
        status: null,
        detail: "the service is not reachable",
      } as UsageReadProbe),
    listens_beyond_loopback: listening,
    providers: await probeAll(
      { home: o.home, env: o.env },
      {
        resolveHost: coreHostResolver({ ...o, err: () => {} }),
        ...o.probe,
      },
    ),
  };
  if (f.json) o.out(JSON.stringify(body));
  else {
    o.out(
      `StarFleet Command ${health.reachable ? "reachable" : "unreachable"} at ${url}${route.sector ? ` (Sector ${route.sector}, ${route.transport})` : ""}: ${health.detail}`,
    );
    if (body.ca !== null) o.out(`  CA: ${body.ca}`);
    for (const c of checks)
      o.out(
        `  ${c.name}: ${c.on === null ? "unknown" : c.on ? "on" : "OFF"} (${c.detail})`,
      );
    if (cause !== null)
      o.out(
        `  cause: ${cause}${sector_state ? ` (Sector state ${sector_state})` : ""}`,
      );
    for (const h of body.held_ships)
      o.out(`  held: Ship ${h.ship} in ${h.spacedock} since ${h.since}`);
    for (const h of body.held_commanders)
      o.out(
        `  held: Commander ${h.task ?? h.terminal} (${h.ship_class}) in ${h.spacedock} resets ${h.resets_at}`,
      );
    o.out(`  First Mate: ${FIRST_MATE_ROUTE.detail}`);
    if (probes?.key_accepted != null)
      o.out(
        `  ship key ${keyName}: ${probes.key_accepted ? "accepted" : "refused"}`,
      );
    o.out(
      `  usage: ${body.usage.readable ? body.usage.detail : `not readable: ${body.usage.detail}`}`,
    );
    // A hardened service may answer beyond loopback on purpose (a shared one, task P8.SS1.SH1.T80).
    if (listening === true && !allOn(checks))
      o.out(
        "  it answers beyond the loopback address; run: fleetctl route harden",
      );
    else if (listening === true)
      o.out(
        "  it answers beyond the loopback address, with its access checks on",
      );
    for (const p of body.providers)
      o.out(
        `  provider ${p.name} ${p.reachable ? "reachable" : "unreachable"}: ${p.detail}${p.models.length > 0 ? ` (${p.models.join(", ")})` : ""}`,
      );
  }
  return health.reachable ? 0 : 1;
}

async function runUse(f: Flags, o: RouteCommandOptions): Promise<number> {
  const choice = f.positional[0];
  if (choice === undefined || f.positional.length > 1) {
    o.err(ROUTE_USAGE);
    return 1;
  }
  const transport = f.transport ?? "ssh";
  if (transport !== "ssh" && transport !== "listen") {
    o.err('--transport is "ssh" or "listen"');
    return 1;
  }
  if (f.ca !== undefined && f.noCa) {
    o.err("name --ca <pem file> or --no-ca, not both");
    return 1;
  }
  let caPath: string | undefined;
  let caPem: string | undefined;
  if (f.ca !== undefined) {
    caPath = isAbsolute(f.ca) ? f.ca : resolvePath(f.ca);
    try {
      caPem = readCa(caPath);
    } catch (e) {
      o.err((e as Error).message);
      return 1;
    }
  }
  const { homeDir, settings } = ensureFleetHome({
    ...o,
    ...(o.home === undefined ? {} : { home: o.home }),
  });
  const next = { ...settings };
  if (caPath !== undefined) next.starfleet_command_ca = caPath;
  if (f.noCa) delete next.starfleet_command_ca;
  delete next.starfleet_command_sector;
  delete next.starfleet_command_transport;
  if (choice === "own") {
    next.starfleet_command = f.url ?? null;
  } else {
    if (f.url !== undefined) {
      let host = "";
      try {
        host = new URL(f.url).hostname;
      } catch {
        o.err(`"${f.url}" is not an address`);
        return 1;
      }
      const loop = LOOPBACK.has(host) || LOOPBACK.has(`[${host}]`);
      if (transport === "ssh" && !loop) {
        o.err(
          "through ssh only an address on the Sector's own loopback is reached; use --transport listen for a listening address",
        );
        return 1;
      }
      if (transport === "listen" && loop) {
        o.err(
          "--transport listen needs the Sector's listening address in --url",
        );
        return 1;
      }
    } else if (transport === "listen") {
      o.err("--transport listen needs --url, the Sector's listening address");
      return 1;
    }
    next.starfleet_command = f.url ?? null;
    next.starfleet_command_sector = choice;
    next.starfleet_command_transport = transport;
  }
  writeFleetSettings(homeDir, next);
  const bundle =
    caPem === undefined
      ? null
      : writeCaBundle({ fleetHome: homeDir, env: o.env }, caPem);
  const body = {
    use: choice,
    transport: choice === "own" ? "loopback" : transport,
    url: next.starfleet_command ?? DEFAULT_STARFLEET_URL,
    ca: next.starfleet_command_ca ?? null,
    ca_bundle: bundle,
  };
  if (f.json) o.out(JSON.stringify(body));
  else {
    o.out(
      choice === "own"
        ? `this fleet uses its own StarFleet Command at ${body.url}`
        : `this fleet uses the StarFleet Command in Sector ${choice}, over ${transport === "ssh" ? "an ssh forward" : "its listening address"}`,
    );
    if (body.ca !== null)
      o.out(
        `its certificate is checked against the CA in ${body.ca} and the system's own CAs; launched harnesses get NODE_EXTRA_CA_CERTS and SSL_CERT_FILE`,
      );
    if (choice !== "own")
      o.out(
        `turn its access checks on first, in that Sector: fleetctl --fleet ${choice} route harden`,
      );
  }
  return 0;
}

async function runHarden(f: Flags, o: RouteCommandOptions): Promise<number> {
  const folder =
    f.dataDir ?? o.dataDir ?? detectProgram({ env: o.env }).data_folder;
  if (folder == null) {
    o.err(
      "StarFleet Command's data folder was not found; name it with --data-dir",
    );
    return 1;
  }
  const r = hardenDataFolder(folder, {
    listen: f.listen,
    rotate: f.rotate,
  });
  const checks = checksFromEnv(readServiceEnv(folder));
  if (f.json)
    o.out(
      JSON.stringify({
        file: r.file,
        set: r.set,
        kept: r.kept,
        bind: r.bind,
        access: Object.fromEntries(checks.map((c) => [c.name, c.on])),
      }),
    );
  else {
    o.out(`access checks written to ${r.file} (owner only)`);
    o.out(`  set: ${r.set.join(", ") || "nothing"}`);
    o.out(`  kept: ${r.kept.join(", ") || "nothing"}`);
    o.out(
      `  the service listens on ${r.bind}; restart it for the settings to apply. Create a Ship key in its dashboard with the dashboard password kept in that file.`,
    );
  }
  return allOn(checks) ? 0 : 1;
}

async function runTunnel(f: Flags, o: RouteCommandOptions): Promise<number> {
  const route = resolveRoute({ ...f, home: o.home, env: o.env });
  if (route.transport !== "ssh" || route.sector === null) {
    o.err(
      "this fleet's settings do not name another Sector over ssh; see: fleetctl route use <sector>",
    );
    return 1;
  }
  const sector = route.sector;
  const name = `route ${f.positional[0] === "stop" ? "tunnel stop" : "tunnel"}`;
  return withClient(
    o,
    f.json,
    async (client) => {
      if (f.positional[0] === "stop") {
        const { terminals } = await client.call("terminal.list", { all: true });
        const mine = terminals.filter(
          (t) =>
            t.labels?.[TUNNEL_SERVICE_LABEL] === ROLE_VALUE &&
            t.labels?.["fleet.sector"] === sector,
        );
        const ops = createTerminalOps(client);
        for (const t of mine) {
          const k = await ops.kill(t.address);
          if (k.state === "finished") await ops.remove(t.address);
        }
        o.out(
          mine.length === 0
            ? "no forwarded port is open"
            : `closed the forwarded port to ${sector}`,
        );
        return 0;
      }
      const { address, port, reused } = await ensureTunnel(
        client,
        sector,
        route.url,
      );
      if (f.json)
        o.out(
          JSON.stringify({
            sector,
            tunnel: address,
            port,
            reused,
          }),
        );
      else
        o.out(
          `${reused ? "forwarded port already open" : "opened a forwarded port"} to StarFleet Command in ${sector}: 127.0.0.1:${port}`,
        );
      return 0;
    },
    name,
  );
}

/** The requests StarFleet Command served for a task id or a key: the check that a launch was routed. */
async function runUsage(f: Flags, o: RouteCommandOptions): Promise<number> {
  if ((f.task === undefined) === (f.key === undefined)) {
    o.err("name one of --task <id> or --key <secret>");
    o.err(ROUTE_USAGE);
    return 1;
  }
  const route = resolveRoute({ ...f, home: o.home, env: o.env });
  const base =
    route.transport === "ssh"
      ? (
          await withCore(o, (client) =>
            addressForAgent({
              client,
              url: f.url,
              sector: f.sector,
              home: o.home,
              env: o.env,
            }),
          )
        ).url
      : route.url.replace(/\/$/, "");
  const requests = await taskUsage(
    base,
    { task: f.task, key: f.key },
    { fetch: o.fetch, ...o.secrets, home: o.home, env: o.env },
  );
  if (f.json)
    o.out(
      JSON.stringify({
        task: f.task ?? null,
        key: f.key ?? null,
        requests: requests.length,
      }),
    );
  else
    o.out(
      `${requests.length} request${requests.length === 1 ? "" : "s"} for ${f.task !== undefined ? `task ${f.task}` : `key ${f.key}`}`,
    );
  return requests.length > 0 ? 0 : 1;
}

async function runDetect(f: Flags, o: RouteCommandOptions): Promise<number> {
  const found = detectProgram({ env: o.env });
  const target = resolveTarget({ ...f, home: o.home, env: o.env });
  const running = (await checkHealth(target.url, { fetch: o.fetch })).reachable;
  const d: Detection = {
    ...found,
    running,
    // A running instance is installed, wherever its program lives.
    installed: found.program !== null || found.data_folder !== null || running,
  };
  if (f.json)
    o.out(JSON.stringify({ ...d, sector: target.sector, url: target.url }));
  else {
    o.out(`program: ${d.program ?? "not on PATH"}`);
    o.out(`data folder: ${d.data_folder ?? "not found"}`);
    o.out(`running at ${target.url}: ${running ? "yes" : "no"}`);
    if (!d.installed) for (const l of INSTALL_STEPS) o.out(l);
  }
  return d.installed ? 0 : 1;
}

async function runStart(f: Flags, o: RouteCommandOptions): Promise<number> {
  // The address the service binds, set as HOSTNAME in its terminal. Never left to
  // the core's own HOSTNAME: Fedora and Rocky export the machine name there, which
  // moves a loopback route off loopback (Linux parity gap G4).
  let bind = LOOPBACK_BIND;
  if (f.shared || f.listen !== undefined) {
    if (f.on !== undefined) {
      o.err(
        `the access checks are read where the service runs: fleetctl --fleet ${f.on} route start --shared`,
      );
      return 1;
    }
    const folder = o.dataDir ?? detectProgram({ env: o.env }).data_folder;
    const checks =
      folder === null ? null : checksFromEnv(readServiceEnv(folder));
    if (checks === null || !allOn(checks)) {
      o.err(
        "refusing to start a StarFleet Command that other Sectors can reach with its access checks off; run: fleetctl route harden",
      );
      for (const c of checks ?? [])
        if (c.on !== true) o.err(`  ${c.name}: ${c.detail}`);
      return 1;
    }
    // A shared service binds where `route harden` wrote it; --listen names it here.
    bind =
      f.listen ??
      (folder === null ? undefined : readServiceEnv(folder)[ENV.bind]) ??
      LOOPBACK_BIND;
  }
  const found = detectProgram({ env: o.env });
  // On another Sector the program name is looked up on that Sector's own PATH.
  const program =
    f.program ?? (f.on !== undefined ? "omniroute" : found.program);
  if (program == null) {
    for (const l of INSTALL_STEPS) o.err(l);
    return 1;
  }
  return withClient(
    o,
    f.json,
    async (client) => {
      const { terminals } = await client.call("terminal.list", {});
      const live = terminals.find(
        (t) => t.labels?.[ROLE_LABEL] === ROLE_VALUE && t.state !== "finished",
      );
      if (live !== undefined) {
        o.err(`StarFleet Command already has a kept terminal: ${live.address}`);
        return 1;
      }
      const ops = createTerminalOps(client);
      const r = await ops.run([program, ...f.rest], {
        name: TERMINAL_NAME,
        keep: true,
        outlive_parent: true,
        no_notify: true,
        labels: { [ROLE_LABEL]: ROLE_VALUE },
        env: { [ENV.bind]: bind },
        ...(f.on === undefined ? {} : { on: f.on }),
      });
      const target = resolveTarget({ ...f, home: o.home, env: o.env });
      let up = false;
      // The health endpoint is read from here only when the service is on this machine.
      if (f.on === undefined) {
        const until = Date.now() + (o.startWaitMs ?? 10_000);
        while (!up && Date.now() < until) {
          up = (await checkHealth(target.url, { fetch: o.fetch })).reachable;
          if (!up) await new Promise((res) => setTimeout(res, 500));
        }
      }
      const text = `started StarFleet Command in a kept terminal (${r.address})${f.on ? ` on ${f.on}` : ""}${f.on === undefined ? (up ? "; health endpoint answers" : "; health endpoint not answering yet") : ""}`;
      if (f.json)
        o.out(
          JSON.stringify({
            address: r.address,
            sector: f.on ?? target.sector,
            reachable: f.on === undefined ? up : null,
          }),
        );
      else o.out(text);
      return 0;
    },
    "route start",
  );
}

async function runStop(f: Flags, o: RouteCommandOptions): Promise<number> {
  return withClient(
    o,
    f.json,
    async (client) => {
      // `all` also lists a finished one, so a service that crashed is cleaned up too.
      const { terminals } = await client.call("terminal.list", { all: true });
      const mine = terminals.find((t) => t.labels?.[ROLE_LABEL] === ROLE_VALUE);
      if (mine === undefined) {
        o.out("StarFleet Command has no kept terminal here; nothing to stop");
        return 0;
      }
      const ops = createTerminalOps(client);
      const t = await ops.kill(mine.address);
      if (t.state === "finished") await ops.remove(mine.address);
      o.out(`stopped StarFleet Command (${mine.address})`);
      return 0;
    },
    "route stop",
  );
}

async function runSync(f: Flags, o: RouteCommandOptions): Promise<number> {
  const r = await syncRoutes({
    root: f.root,
    url: f.url,
    sector: f.sector,
    dryRun: f.dryRun === true,
    fetch: o.fetch,
    home: o.home,
    env: o.env,
    // Local model servers on the Mac (and the ROG), never the PC (P18.SS3.SH1.T1).
    discover: () =>
      discoverLocalModels(
        { home: o.home },
        {
          exec: coreExec({
            connect: o.connect,
            connectOptions: o.connectOptions,
          }),
          machines: coreMachineHosts({
            connect: o.connect,
            connectOptions: o.connectOptions,
          }),
          ...o.discover,
        },
      ),
  });
  if (f.json) o.out(JSON.stringify(r));
  else {
    for (const c of r.changes)
      o.out(
        `${r.applied ? "" : "would "}${c.action} ${c.kind} ${c.name} (${c.detail})`,
      );
    for (const l of r.local ?? [])
      o.out(
        `local ${l.kind} on ${l.sector} (${l.server}): ${l.needsKey === true ? "models not listed" : l.models.join(", ")}; ${l.state} as ${l.prefix}/<model>${l.note === undefined ? "" : ` (${l.note})`}`,
      );
    if (r.local !== undefined && r.local.length === 0)
      o.out("local: no model server answers on the Mac or the ROG");
    for (const s of r.notProbed ?? [])
      o.out(`not probed: ${s.sector} (${s.why})`);
    // A problem means the run failed; it does not also report `no changes` (B24r).
    if (r.changes.length === 0 && r.problems.length === 0) o.out("no changes");
    for (const p of r.problems) o.err(p);
  }
  return r.problems.length > 0 ? 1 : 0;
}

/** `route local-coder` (task P10.SS1.SH1.T178): spread the local-coder combo and give local connections a 64k-sized timeout. */
async function runLocalCoder(
  f: Flags,
  o: RouteCommandOptions,
): Promise<number> {
  const target = resolveTarget({
    url: f.url,
    sector: f.sector,
    home: o.home,
    env: o.env,
  });
  const secrets = { home: o.home, env: o.env };
  const token = listSecrets(secrets).some((s) => s.name === ADMIN_SECRET)
    ? await readSecret(ADMIN_SECRET, secrets)
    : null;
  const omlxKey = listSecrets(secrets).some(
    (s) => s.name === "OMLX_API_KEY_OWNER",
  )
    ? await readSecret("OMLX_API_KEY_OWNER", secrets)
    : null;
  const r = await syncLocalCoder({
    url: target.url,
    token,
    fetch: o.fetch,
    dryRun: f.dryRun === true,
    // oMLX asks for a key; Ollama does not.
    listModels: async (base, prefix) => {
      const res = await fetch(`${base.replace(/\/+$/, "")}/models`, {
        headers:
          prefix === "omlx" && omlxKey !== null
            ? { authorization: `Bearer ${omlxKey}` }
            : {},
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`${base}/models answered ${res.status}`);
      const j = (await res.json()) as { data?: { id?: string }[] };
      return (j.data ?? []).map((x) => x.id ?? "").filter((x) => x !== "");
    },
  });
  if (f.json) o.out(JSON.stringify(r));
  else {
    for (const c of r.changes)
      o.out(
        `${r.applied ? "" : "would "}change ${c.kind} ${c.name} (${c.detail})`,
      );
    if (r.changes.length === 0 && r.problems.length === 0) o.out("no changes");
    for (const p of r.problems) o.err(p);
  }
  return r.problems.length > 0 ? 1 : 0;
}

async function runShield(f: Flags, o: RouteCommandOptions): Promise<number> {
  const r = await applyShields({
    root: f.root,
    url: f.url,
    sector: f.sector,
    dryRun: f.dryRun === true,
    fetch: o.fetch,
    home: o.home,
    env: o.env,
    connect: o.connect,
    connectOptions: o.connectOptions,
  });
  if (f.json) o.out(JSON.stringify(r));
  else {
    for (const c of r.changes)
      o.out(
        `${r.applied ? "" : "would "}${c.action} budget ${c.key} (daily ${c.limits.daily}, weekly ${c.limits.weekly}, monthly ${c.limits.monthly} USD)`,
      );
    for (const s of r.resumed) o.out(`resumed held Ship ${s}`);
    // A problem means the run failed; it does not also report `no changes` (B24r).
    if (
      r.changes.length === 0 &&
      r.resumed.length === 0 &&
      r.problems.length === 0
    )
      o.out("no changes");
    for (const p of r.problems) o.err(p);
  }
  return r.problems.length > 0 ? 1 : 0;
}

async function runRefused(f: Flags, o: RouteCommandOptions): Promise<number> {
  if (f.ship === undefined || f.rank === undefined || f.rest.length === 0) {
    o.err(ROUTE_USAGE);
    return 1;
  }
  const r = await recordBudgetRefusal(
    {
      root: f.root ?? ".",
      ship: f.ship,
      rank: f.rank as "captain",
      ...(f.limit === undefined ? {} : { limit: f.limit as "daily" }),
      text: f.rest.join(" "),
    },
    {
      home: o.home,
      env: o.env,
      connect: o.connect,
      connectOptions: o.connectOptions,
    },
  );
  if (f.json) o.out(JSON.stringify(r));
  else
    o.out(
      r.recorded
        ? `recorded the budget refusal for ${f.ship}${r.hold ? ` (held for ${r.hold.limit} budget; resets ${r.hold.resets_at}; interrupted ${r.interrupted?.length ?? 0} agent(s))` : ""}`
        : `nothing recorded: ${r.reason}`,
    );
  return 0;
}

/** Run one `route` command; returns the exit code. */
export async function runRouteCommand(
  args: string[],
  o: RouteCommandOptions,
): Promise<number> {
  const verb = args[0];
  // The fleet's own CA is trusted for every request below (task P8.SS1.SH1.T80).
  installFleetCa({ home: o.home, env: o.env });
  if (verb === "resolve" || verb === "prove")
    return runLocalCommand(verb, args.slice(1), {
      ...o,
      probe: o.probe,
      gatewayUrl: (u) =>
        resolveTarget({ url: u, home: o.home, env: o.env }).url,
    });
  if (verb === "provider" || verb === "complete")
    return runProviderCommand(
      verb,
      args.slice(1),
      { ...o, fetch: o.fetch },
      (u) => resolveTarget({ url: u, home: o.home, env: o.env }).url,
    );
  const f = parseFlags(args.slice(1));
  if (f.error !== undefined) {
    o.err(f.error);
    o.err(ROUTE_USAGE);
    return 1;
  }
  try {
    if (verb === "status") return await runStatus(f, o);
    if (verb === "detect") return await runDetect(f, o);
    if (verb === "start") return await runStart(f, o);
    if (verb === "stop") return await runStop(f, o);
    if (verb === "sync") {
      try {
        return await runSync(f, o);
      } catch (e) {
        o.err(`fleetctl route sync: ${(e as Error).message}`);
        return 1;
      }
    }
    if (verb === "local-coder") {
      try {
        return await runLocalCoder(f, o);
      } catch (e) {
        o.err(`fleetctl route local-coder: ${(e as Error).message}`);
        return 1;
      }
    }
    if (verb === "use") return await runUse(f, o);
    if (verb === "harden") return await runHarden(f, o);
    if (verb === "tunnel") return await runTunnel(f, o);
    if (verb === "shield" || verb === "refused") {
      try {
        return await (verb === "shield" ? runShield(f, o) : runRefused(f, o));
      } catch (e) {
        o.err(`fleetctl route ${verb}: ${(e as Error).message}`);
        return 1;
      }
    }
    if (verb === "check") {
      const { routeCheckPass } = await import("./route-watch.ts");
      const r = await routeCheckPass(o);
      if (f.json) o.out(JSON.stringify(r));
      else
        o.out(
          r.active
            ? `StarFleet Command ${r.reachable ? "reachable" : `unreachable (${r.cause})`}; ${r.held.length} Ship(s) held${r.changed ? ` (${r.changed})` : ""}`
            : "this fleet names no StarFleet Command; nothing to watch",
        );
      return r.reachable ? 0 : 1;
    }
    if (verb === "usage") return await runUsage(f, o);
  } catch (e) {
    if (e instanceof HcError) {
      o.err(`fleetctl route: ${e.message}`);
      return 1;
    }
    throw e;
  }
  o.err(ROUTE_USAGE);
  return 1;
}
