// Local models for coding (plan task 123): launch a harness that speaks the
// OpenAI API (Codex) straight at a local model server, with no StarFleet Command
// in between. The server is a setting (its `/v1` address, a model name, and the
// name of its key in the secret store), so oMLX on the Mac Studio, or Ollama
// standing in for it, is a settings change. The key's value is read from the
// operating system's secret store at launch and handed to the harness in its
// environment only: never in an argument, a file, a label or a ledger record.
//
// The oMLX server listens on the Mac's loopback address only. An agent on the Mac
// reaches it there. An agent on another machine reaches it through an SSH
// tunnel to the same destination herdr-core uses for that machine (its `target`
// in `machine.list`), run as a terminal in the agent's own core and labelled on
// the agent (TUNNEL_LABEL), so closing the agent closes the tunnel. The server
// is never opened to the network. Standard library only.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { canDial, tailscaleHost, targetHost } from "./fleet-roster.ts";
import {
  AdapterError,
  closeAgent,
  type LaunchDeps,
  type Launched,
  type LaunchOptions,
  launchAgent,
  type ShipClass,
  TUNNEL_LABEL,
} from "./adapters.ts";
import { type FleetHomeOptions, getFleetHome } from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { resolveSpacedock } from "./report.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";

/** The settings of a local route; `server` is the OpenAI-compatible base address, `.../v1`. */
export interface LocalRoute {
  server: string;
  model: string;
  /**
   * The key's name in the secret store (`fleetctl secret`); its value is never a setting.
   * Absent when the server asks for no key: then none is read and none is sent.
   */
  keyName?: string;
  /** A Sector the server is on, when it is not this machine (see `hc machine ls`). */
  on?: string;
  /** A program path in place of the class's own (a private install of the harness). */
  program?: string;
}

/** How one class is pointed at a local server: the model it is given, its arguments and environment. */
export type LocalRouteLaunch = (o: {
  baseUrl: string;
  model: string;
  withKey: boolean;
  platform: string;
}) => { model: string; extraArgs: string[]; env: Record<string, string> };

/**
 * OpenCode: the server as an OpenAI-compatible provider in settings passed for this launch
 * only (OPENCODE_CONFIG_CONTENT), the key read from the environment by OpenCode itself. The
 * model is `<provider>/<model>`.
 */
export function opencodeRouteConfig(
  baseUrl: string,
  model: string,
  withKey: boolean,
): string {
  return JSON.stringify({
    $schema: "https://opencode.ai/config.json",
    model: `${LOCAL_PROVIDER_ID}/${model}`,
    provider: {
      [LOCAL_PROVIDER_ID]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Local model",
        options: {
          baseURL: baseUrl,
          ...(withKey ? { apiKey: `{env:${LOCAL_KEY_ENV}}` } : {}),
        },
        models: { [model]: { name: model } },
      },
    },
    agent: LOCAL_AGENT_CONFIG,
  });
}

/**
 * The OpenCode agent a worker on a local model runs as (bug B23): the limits of the owner's
 * own `local` agent in their OpenCode settings, defined in this launch's settings so it is the
 * same on every machine. The rea tools are off: their definitions alone are larger than the
 * local model's context window, so the model could not answer at all.
 */
export const LOCAL_AGENT_ID = "fleet_local";
export const LOCAL_AGENT_CONFIG = {
  [LOCAL_AGENT_ID]: {
    description:
      "A FleetCommand worker on a local model. The rea tools are off: their definitions alone are larger than the local model's context window.",
    mode: "primary",
    tools: { "rea_*": false },
  },
};

/** The OpenCode arguments that run a launch as the local agent. */
export const LOCAL_AGENT_ARGS: readonly string[] = ["--agent", LOCAL_AGENT_ID];

/**
 * The secret that holds OmniRoute's key. It is also the environment variable the owner's
 * OpenCode settings read it from (`{env:OMNIROUTE_API_KEY}`), so the value goes there only.
 */
export const OMNIROUTE_KEY_SECRET = "OMNIROUTE_API_KEY";

/**
 * The providers of the owner's OpenCode settings that serve a local model, and the secret
 * that holds each one's key (bug B23: `--model omniroute/local-coder`).
 */
export const LOCAL_MODEL_PROVIDERS: Readonly<Record<string, string>> = {
  omniroute: OMNIROUTE_KEY_SECRET,
};

/** The local-model provider a model is named under (`omniroute/<model>`), or null for any other. */
export function localModelProvider(model: string | undefined): string | null {
  const provider = model?.split("/")[0];
  return provider !== undefined &&
    model !== provider &&
    Object.hasOwn(LOCAL_MODEL_PROVIDERS, provider)
    ? provider
    : null;
}

/**
 * The local model an OpenCode dispatch that names none runs on (task P10.SS1.SH1.T168): the
 * Director's `fallback_model` when its fallback class is OpenCode, else the first local entry
 * (`omniroute/<model>`) of the commander's `[routes]`; null when the charter names none. Never
 * OpenCode's own free cloud model, which ran out at "Free usage limit reached".
 */
export function opencodeCharterModel(charter: {
  director?: { fallback?: { class: string; model: string } };
  routes: Partial<Record<string, string>>;
}): string | null {
  const fb = charter.director?.fallback;
  if (fb !== undefined && fb.class === "opencode") return fb.model.trim();
  for (const entry of (charter.routes.commander ?? "").split(",")) {
    const m = entry.trim();
    if (localModelProvider(m) !== null) return m;
  }
  return null;
}

/** Why an OpenCode dispatch with no model and no local model in the charter is refused. */
export const OPENCODE_NO_MODEL =
  "an OpenCode worker needs a local model and none was named: give --model omniroute/<model>, or set the charter's [director] fallback = \"opencode\" with fallback_model, or a [routes] commander entry omniroute/<model>; OpenCode's own free cloud model is never used";

/**
 * How OpenCode is started on a local model of the owner's own settings (`omniroute/<model>`):
 * as the local agent, with the provider's key read from the secret store into the environment
 * variable those settings read. Throws a LocalRouteError naming the secret when it is missing.
 */
export async function opencodeLocalModel(
  model: string,
  secrets: SecretOptions = {},
): Promise<{ extraArgs: string[]; env: Record<string, string> }> {
  const provider = localModelProvider(model);
  if (provider === null)
    throw new LocalRouteError(`${model} is not a local model`);
  const secret = LOCAL_MODEL_PROVIDERS[provider] as string;
  let key: string;
  try {
    key = (await readSecret(secret, secrets)).trim();
  } catch (e) {
    throw new LocalRouteError(
      `the ${provider} key cannot be read from the secret store (${(e as Error).message}); put it there with: fleetctl secret set ${secret} -`,
    );
  }
  return {
    extraArgs: [...LOCAL_AGENT_ARGS],
    env: {
      [secret]: key,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        agent: LOCAL_AGENT_CONFIG,
      }),
    },
  };
}

/** The classes that can take a local route, and how each is pointed at the server. */
export const LOCAL_ROUTES: Readonly<Record<string, LocalRouteLaunch>> = {
  codex: (o) => ({
    model: o.model,
    extraArgs: [
      ...codexRouteArgs(o.baseUrl, o.platform, o.withKey),
      // Codex 0.172's unelevated sandbox on Windows cannot start a process at all
      // ("CreateProcessAsUserW failed: 5"), and then it asks a person to approve each command,
      // so the Commander sat blocked before `fleetctl report` (plan task P8.SS1.SH1.T50).
      ...(o.platform === "win32"
        ? ["--dangerously-bypass-approvals-and-sandbox"]
        : []),
    ],
    env: {},
  }),
  opencode: (o) => ({
    model: `${LOCAL_PROVIDER_ID}/${o.model}`,
    extraArgs: [...LOCAL_AGENT_ARGS],
    env: {
      OPENCODE_CONFIG_CONTENT: opencodeRouteConfig(
        o.baseUrl,
        o.model,
        o.withKey,
      ),
    },
  }),
};

/** The classes that speak the OpenAI API and so can take a local route. */
export const LOCAL_ROUTE_CLASSES: readonly string[] = Object.keys(LOCAL_ROUTES);

/** The environment variable that carries the key to the harness. */
export const LOCAL_KEY_ENV = "FLEET_LOCAL_MODEL_KEY";

/** The provider id the harness's settings give the local server. */
export const LOCAL_PROVIDER_ID = "fleet_local";

/** The label on an agent launched on a local route. */
export const ROUTE_LABEL = "fleet.route";

/** The ledger event kind written for each run on a local route. */
export const LOCAL_RUN_EVENT = "agent.local_model";

/** The settings file in the fleet home; the flags override what it holds. */
export const LOCAL_ROUTE_FILE = "local-route.json";

export class LocalRouteError extends AdapterError {
  constructor(message: string) {
    super("local_route", message);
  }
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** Parse and check a server address: http(s), with a host, and no credentials in it. */
export function parseServer(server: string): URL {
  let url: URL;
  try {
    url = new URL(server);
  } catch {
    throw new LocalRouteError(`the server "${server}" is not an address`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new LocalRouteError(`the server "${server}" must be http or https`);
  if (url.username !== "" || url.password !== "")
    throw new LocalRouteError(
      "the server address must not carry credentials; the key is a secret-store name",
    );
  return url;
}

/** Check a route's settings; throws a LocalRouteError naming what is wrong. */
export function checkRoute(route: LocalRoute): void {
  parseServer(route.server);
  if (route.model.trim() === "")
    throw new LocalRouteError("the route needs a model name");
  if (
    route.keyName !== undefined &&
    (!NAME_RE.test(route.keyName) || route.keyName.length > 64)
  )
    throw new LocalRouteError(
      `invalid key name "${route.keyName}": the name of a secret in the secret store`,
    );
}

/** The Codex settings (as `-c` overrides) that make the server the provider; the model is `--model`. */
export function codexRouteArgs(
  baseUrl: string,
  platform: string = process.platform,
  withKey = true,
): string[] {
  const q = (v: string) => JSON.stringify(v);
  const p = `model_providers.${LOCAL_PROVIDER_ID}`;
  return [
    `model_provider=${q(LOCAL_PROVIDER_ID)}`,
    `${p}.name=${q("Local model")}`,
    `${p}.base_url=${q(baseUrl)}`,
    ...(withKey ? [`${p}.env_key=${q(LOCAL_KEY_ENV)}`] : []),
    // Current Codex takes only the Responses wire format for a custom provider.
    `${p}.wire_api=${q("responses")}`,
    // Codex otherwise writes a snapshot of its shell environment, key included,
    // into its home folder (shell_snapshots/) while it runs.
    "features.shell_snapshot=false",
    // On Windows Codex otherwise stops at its sandbox set-up menu, whose first
    // choice needs Administrator permissions; this is the one that needs none.
    ...(platform === "win32" ? [`windows.sandbox=${q("unelevated")}`] : []),
  ].flatMap((kv) => ["-c", kv]);
}

/**
 * A local route from `--local`, `--local-server`, `--local-model`, `--local-key`, `--local-on`
 * and `--local-program` over the fleet home's settings file (`--model` also names the model);
 * null when no local flag was given. A route needs a server and a model; the key is optional.
 */
export function routeFromFlags(
  flags: Map<string, string | true>,
  o: FleetHomeOptions = {},
): LocalRoute | null {
  const str = (k: string) =>
    typeof flags.get(k) === "string" ? (flags.get(k) as string) : undefined;
  const given = [...flags.keys()].some((k) => k.startsWith("local-"));
  if (!flags.has("local") && !given) return null;
  const saved = readRouteSettings(o) ?? {};
  const server = str("local-server") ?? saved.server;
  const keyName = str("local-key") ?? saved.keyName;
  const model = str("local-model") ?? str("model") ?? saved.model;
  if (server === undefined || model === undefined)
    throw new LocalRouteError(
      "a local route needs a server and a model: pass --local-server and --local-model, or put server and model in local-route.json in the fleet home (a key is optional: --local-key or key in that file)",
    );
  const on = str("local-on") ?? saved.on;
  const program = str("local-program") ?? saved.program;
  return {
    server,
    model,
    ...(keyName === undefined ? {} : { keyName }),
    ...(on === undefined ? {} : { on }),
    ...(program === undefined ? {} : { program }),
  };
}

/** The local-route settings file of a fleet home, or null when there is none. */
export function readRouteSettings(
  o: FleetHomeOptions = {},
): Partial<LocalRoute> | null {
  const file = joinPath(
    { platform: process.platform as Platform },
    getFleetHome(o),
    LOCAL_ROUTE_FILE,
  );
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new LocalRouteError(`${file} is not valid JSON`);
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw new LocalRouteError(`${file} must hold a JSON object`);
  const r = raw as Record<string, unknown>;
  const out: Partial<LocalRoute> = {};
  for (const [from, to] of [
    ["server", "server"],
    ["model", "model"],
    ["key", "keyName"],
    ["on", "on"],
    ["program", "program"],
  ] as const) {
    const v = r[from];
    if (v === undefined) continue;
    if (typeof v !== "string")
      throw new LocalRouteError(`${file}: "${from}" must be a string`);
    out[to] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// The tunnel

export interface TunnelDeps extends LaunchDeps {
  /** The core that knows the Sectors (`machine.list`), when it is not the one running the agent. */
  sectors?: Pick<HcClient, "call">;
  /** A free port on the loopback address. */
  freePort?: () => Promise<number>;
  /** Whether something accepts connections on the loopback port. */
  accepts?: (port: number) => Promise<boolean>;
  /** How long to wait for the tunnel to accept connections. Default 20000 ms. */
  tunnelTimeoutMs?: number;
  /** Labels to add to the tunnel's terminal, from its local port. */
  extraLabels?: (port: number) => Record<string, string>;
  /** Whether this machine's ssh settings name a host for `name` (a `Host` entry). Default: sshHasAlias. */
  /** Whether what the ssh settings' name stands for takes a connection (default: a TCP connect). */
  aliasAnswers?: (name: string) => Promise<boolean>;
  sshAlias?: (name: string) => boolean;
}

/**
 * Whether this machine's ssh settings make `name` an alias for some other host: `ssh -G`
 * prints the settings ssh would use, and an alias's `hostname` is not the name itself.
 * Nothing is connected to.
 */
export function sshHasAlias(name: string): boolean {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return false;
  const r = spawnSync("ssh", ["-G", name], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  if (r.error || r.status !== 0) return false;
  const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith("hostname "));
  const host = line?.slice("hostname ".length).trim().toLowerCase();
  return host !== undefined && host !== "" && host !== name.toLowerCase();
}

/**
 * Whether the ssh settings' own name is still the one to use: always, unless herdr-core reaches the Sector by a
 * Tailscale address and what the name stands for does not answer (task P32.SS1.SH2.T72).
 */
export async function aliasStands(
  name: string,
  known: string,
  answers: (name: string) => Promise<boolean> = aliasDials,
): Promise<boolean> {
  return !tailscaleHost(targetHost(known)) || (await answers(name));
}

async function aliasDials(name: string): Promise<boolean> {
  const r = spawnSync("ssh", ["-G", name], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 10_000,
  });
  const said = (key: string) =>
    r.stdout
      ?.split(/\r?\n/)
      .find((l) => l.startsWith(`${key} `))
      ?.slice(key.length + 1)
      .trim();
  const host = said("hostname");
  return host !== undefined && canDial(host, Number(said("port") ?? 22), 3000);
}

export function defaultFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export function defaultAccepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const c = connect({ host: "127.0.0.1", port });
    c.once("connect", () => {
      c.destroy();
      resolve(true);
    });
    c.once("error", () => resolve(false));
  });
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The destination herdr-core reaches a Sector at: its `target`, checked for use as an ssh argument. */
export async function sectorTarget(
  client: Pick<HcClient, "call">,
  sector: string,
): Promise<string> {
  const { machines } = await client.call("machine.list", {});
  const m = machines.find((x) => x.name === sector);
  if (m === undefined)
    throw new LocalRouteError(
      `no Sector named "${sector}"; known: ${machines.map((x) => x.name).join(", ") || "none"}`,
    );
  const target = m.target;
  if (
    typeof target !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9@._:-]*$/.test(target)
  )
    throw new LocalRouteError(
      `Sector "${sector}" has no destination an ssh tunnel can use`,
    );
  return target;
}

/**
 * Open the tunnel to a server on a Sector and return the address the harness
 * uses: the server's path on a free loopback port here. Only a server on the
 * Sector's own loopback address is reached; anything else is refused.
 */
export async function openTunnel(
  client: Pick<HcClient, "call">,
  route: LocalRoute,
  deps: TunnelDeps = {},
): Promise<{ address: string; baseUrl: string }> {
  const sleep = deps.sleep ?? defaultSleep;
  const now = deps.now ?? Date.now;
  const url = parseServer(route.server);
  if (!LOOPBACK.has(url.hostname))
    throw new LocalRouteError(
      `through a Sector only a server on its loopback address is reached, not "${url.hostname}"`,
    );
  const remotePort =
    url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
  const sector = route.on as string;
  const known = await sectorTarget(deps.sectors ?? client, sector);
  // The core's destination for the Mac Studio is its .local name, which often fails to
  // resolve from Windows (ssh exit code 255), while the owner's ssh settings name the Sector
  // with its address (plan task P8.SS1.SH1.T50). The name ssh works by in a shell wins.
  const target =
    (deps.sshAlias ?? sshHasAlias)(sector) &&
    (await aliasStands(sector, known, deps.aliasAnswers))
      ? sector
      : known;
  const port = await (deps.freePort ?? defaultFreePort)();
  const run = await client.call("terminal.run", {
    argv: [
      "ssh",
      "-N",
      "-o",
      "BatchMode=yes",
      "-o",
      "ExitOnForwardFailure=yes",
      "-o",
      "ServerAliveInterval=30",
      "-o",
      "ConnectTimeout=15",
      "-L",
      `127.0.0.1:${port}:127.0.0.1:${remotePort}`,
      "--",
      target,
    ],
    labels: {
      "fleet.role": "tunnel",
      "fleet.sector": route.on as string,
      ...(deps.extraLabels?.(port) ?? {}),
    },
    no_parent: true,
    no_notify: true,
  });
  const address = run.address;
  const accepts = deps.accepts ?? defaultAccepts;
  const deadline = now() + (deps.tunnelTimeoutMs ?? 20_000);
  try {
    for (;;) {
      if (await accepts(port)) break;
      const t = await client.call("terminal.get", { terminal: address });
      if (t.state === "finished") {
        // ssh's own words say why (a name that does not resolve, a refused key, a port in use).
        const said = await client
          .call("terminal.read", { terminal: address })
          .then((x) =>
            (x as { text?: string }).text
              ?.split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l !== "")
              .slice(-3)
              .join(" / "),
          )
          .catch(() => undefined);
        throw new LocalRouteError(
          `the tunnel to ${route.on} (ssh ${target}) ended at once (exit code ${t.exit_code ?? "none"})${said ? `: ${said}` : ""}; ssh must reach the Sector without a password`,
        );
      }
      if (now() >= deadline)
        throw new LocalRouteError(`the tunnel to ${route.on} did not come up`);
      await sleep(250);
    }
  } catch (e) {
    await closeAgent(client, address).catch(() => undefined);
    throw e;
  }
  const base = new URL(url.toString());
  base.hostname = "127.0.0.1";
  base.port = String(port);
  return { address, baseUrl: base.toString().replace(/\/$/, "") };
}

// ---------------------------------------------------------------------------
// The launch

export interface LocalLaunchOptions extends LaunchOptions {
  /** Where the ledger and secrets are found; tests point these at temporary folders. */
  secrets?: SecretOptions;
  ledger?: LedgerOptions;
}

export interface LocalLaunched extends Launched {
  route: {
    server: string;
    model: string;
    keyName: string | null;
    on: string | null;
  };
  /** The tunnel's terminal, when the server is on another Sector. */
  tunnel: string | null;
  ledgerId: string;
}

/** The spacedock whose ledger records the run; it must be commissioned (`fleetctl commission`). */
function ledgerRoot(cwd: string | undefined): string {
  const { root } = resolveSpacedock(cwd ?? process.cwd());
  if (
    !existsSync(
      joinPath({ platform: process.platform as Platform }, root, ".fleet"),
    )
  )
    throw new LocalRouteError(
      `${root} is not commissioned: the run is recorded in its ledger, so run "fleetctl commission" first`,
    );
  return root;
}

export interface LocalPrepared {
  /** The launch options the route adds: model, program, harness settings, key and labels. */
  options: Pick<
    LaunchOptions,
    "model" | "program" | "extraArgs" | "env" | "labels"
  >;
  /** The tunnel's terminal, when the server is on another Sector. */
  tunnel: { address: string; baseUrl: string } | null;
}

/**
 * Everything a launch on a local route needs before the harness starts: the harness and the
 * program checked, the key read when the route names one, and the tunnel opened when the
 * server is on another Sector. Nothing is started before every check has passed; the caller
 * closes `tunnel` if a later step fails.
 */
export async function prepareLocalRoute(
  client: Pick<HcClient, "call">,
  cls: ShipClass,
  route: LocalRoute,
  base: Pick<LaunchOptions, "extraArgs" | "env" | "labels">,
  o: { secrets?: SecretOptions; which?: (program: string) => string | null },
  deps: TunnelDeps = {},
): Promise<LocalPrepared> {
  if (!LOCAL_ROUTE_CLASSES.includes(cls.name))
    throw new LocalRouteError(
      `a local route needs a harness that speaks the OpenAI API (${LOCAL_ROUTE_CLASSES.join(", ")}), not ${cls.name}`,
    );
  checkRoute(route);
  const program = route.program ?? cls.program;
  if ((o.which ?? ((p) => Bun.which(p)))(program) === null)
    throw new LocalRouteError(
      `the ${program} program was not found on PATH, so ${cls.name} cannot start on a local model; install it on this machine (no other class was tried)`,
    );
  let key: string | undefined;
  if (route.keyName !== undefined) {
    try {
      key = (await readSecret(route.keyName, o.secrets)).trim();
    } catch (e) {
      throw new LocalRouteError(
        `the key "${route.keyName}" cannot be read: ${(e as Error).message}`,
      );
    }
  }
  const tunnel =
    route.on === undefined ? null : await openTunnel(client, route, deps);
  const baseUrl =
    tunnel?.baseUrl ?? parseServer(route.server).toString().replace(/\/$/, "");
  const pointed = (LOCAL_ROUTES[cls.name] as LocalRouteLaunch)({
    baseUrl,
    model: route.model,
    withKey: key !== undefined,
    platform: process.platform,
  });
  return {
    options: {
      model: pointed.model,
      ...(route.program === undefined ? {} : { program: route.program }),
      extraArgs: [...pointed.extraArgs, ...(base.extraArgs ?? [])],
      env: {
        ...base.env,
        ...pointed.env,
        ...(key === undefined ? {} : { [LOCAL_KEY_ENV]: key }),
      },
      labels: {
        ...base.labels,
        [ROUTE_LABEL]: "local",
        ...(tunnel === null ? {} : { [TUNNEL_LABEL]: tunnel.address }),
      },
    },
    tunnel,
  };
}

/** The ledger record of a run on a local route. */
export function localRunEvent(
  cls: ShipClass,
  route: LocalRoute,
  address: string,
  actor: string,
  tunnel: string | null,
) {
  return {
    kind: LOCAL_RUN_EVENT,
    actor,
    data: {
      class: cls.name,
      address,
      route: "local",
      // The run used a model served on this fleet's own hardware, outside
      // StarFleet Command: no StarFleet Command route or budget was involved.
      outside_starfleet_command: true,
      model: route.model,
      server: route.server,
      key_name: route.keyName ?? null,
      sector: route.on ?? null,
      tunnel,
    },
  };
}

/**
 * Launch a harness on a local route: read the key (when the route has one), open the tunnel
 * if the server is on another Sector, start the harness pointed at the server, and
 * record the run in the ledger. A failure at any step undoes the earlier ones.
 */
export async function launchLocalAgent(
  client: Pick<HcClient, "call">,
  cls: ShipClass,
  route: LocalRoute,
  opts: LocalLaunchOptions = {},
  deps: TunnelDeps = {},
): Promise<LocalLaunched> {
  const root = ledgerRoot(opts.cwd);
  const { options, tunnel } = await prepareLocalRoute(
    client,
    cls,
    route,
    opts,
    { secrets: opts.secrets, which: deps.which },
    deps,
  );
  let launched: Launched | undefined;
  try {
    launched = await launchAgent(client, cls, { ...opts, ...options }, deps);
    const appended = await appendEvent(
      root,
      localRunEvent(
        cls,
        route,
        launched.address,
        opts.name ?? launched.address,
        tunnel?.address ?? null,
      ),
      opts.ledger,
    );
    return {
      ...launched,
      route: {
        server: route.server,
        model: route.model,
        keyName: route.keyName ?? null,
        on: route.on ?? null,
      },
      tunnel: tunnel?.address ?? null,
      ledgerId: appended.record.id,
    };
  } catch (e) {
    if (launched !== undefined)
      await closeAgent(client, launched.address).catch(() => undefined);
    else if (tunnel !== null)
      await closeAgent(client, tunnel.address).catch(() => undefined);
    throw e;
  }
}
