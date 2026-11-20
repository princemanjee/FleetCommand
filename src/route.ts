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
import { HcError } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import {
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import { fsIsFile, joinPath, type Platform, resolveProgram } from "./paths.ts";
import { type SectorCommandOptions, withClient } from "./sector.ts";
import { sectorOf } from "./verify-sectors.ts";
import { syncRoutes } from "./route-sync.ts";

export const ROUTE_USAGE =
  "Usage: fleetctl route status [--url <address>] [--sector <name>] [--json] | route detect [--json] | route start [--on <sector>] [--program <path>] [-- <args...>] | route stop [--on <sector>] | route sync [--dry-run] [--root <path>] [--url <address>] [--json]";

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
      sector = sectorOf(platform) ?? settings?.fleet_name ?? null;
  }
  return { url, source, sector };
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
    return {
      reachable: false,
      http_status: null,
      ms: Date.now() - started,
      detail: timedOut ? "no answer in time" : "connection refused or failed",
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
  rest: string[];
  error?: string;
}

function parseFlags(args: string[]): Flags {
  const f: Flags = { json: false, rest: [] };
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
    else if (a === "--on" || a.startsWith("--on=")) f.on = take("--on");
    else if (a === "--program" || a.startsWith("--program="))
      f.program = take("--program");
    else f.error = `unknown option ${a}`;
  }
  for (const k of ["url", "sector", "on", "program", "root"] as const)
    if (k in f && (f[k] === undefined || f[k] === ""))
      f.error = `--${k} needs a value`;
  return f;
}

export interface RouteCommandOptions extends SectorCommandOptions {
  home?: string;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  /** How long `route start` waits for the health endpoint, in ms. Default 10000. */
  startWaitMs?: number;
}

async function runStatus(f: Flags, o: RouteCommandOptions): Promise<number> {
  const target = resolveTarget({ ...f, home: o.home, env: o.env });
  const health = await checkHealth(target.url, { fetch: o.fetch });
  const body = {
    reachable: health.reachable,
    url: target.url,
    health_url: new URL(HEALTH_PATH, target.url).toString(),
    sector: target.sector,
    source: target.source,
    http_status: health.http_status,
    ms: health.ms,
    detail: health.detail,
  };
  if (f.json) o.out(JSON.stringify(body));
  else
    o.out(
      `StarFleet Command ${health.reachable ? "reachable" : "unreachable"} at ${target.url}${target.sector ? ` (Sector ${target.sector})` : ""}: ${health.detail}`,
    );
  return health.reachable ? 0 : 1;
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
  const found = detectProgram({ env: o.env });
  // On another Sector the program name is looked up on that Sector's own PATH.
  const program =
    f.program ?? (f.on !== undefined ? "omniroute" : found.program);
  if (program == null) {
    for (const l of INSTALL_STEPS) o.err(l);
    return 1;
  }
  return withClient(o, f.json, async (client) => {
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
  });
}

async function runStop(f: Flags, o: RouteCommandOptions): Promise<number> {
  return withClient(o, f.json, async (client) => {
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
  });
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
  });
  if (f.json) o.out(JSON.stringify(r));
  else {
    for (const c of r.changes)
      o.out(
        `${r.applied ? "" : "would "}${c.action} ${c.kind} ${c.name} (${c.detail})`,
      );
    if (r.changes.length === 0) o.out("no changes");
    for (const p of r.problems) o.err(p);
  }
  return r.problems.length > 0 ? 1 : 0;
}

/** Run one `route` command; returns the exit code. */
export async function runRouteCommand(
  args: string[],
  o: RouteCommandOptions,
): Promise<number> {
  const verb = args[0];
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
