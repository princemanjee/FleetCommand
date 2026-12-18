// Routing at launch (plan task 85): every agent a supervisor launches reaches its
// model through StarFleet Command. For a harness the launch sets StarFleet
// Command's address as reached from the agent's Sector (the address as written for
// its own Sector or a listening one, a forwarded port in the agent's core for a
// shared one in another Sector) and the key of the agent's Ship and rank, in the
// environment only. Requests are tagged with the task id as the session header
// where the harness can send one (see `ShipClass.routing`); a harness that cannot
// is given a short-lived key of its own for the task, so its requests are told
// apart by key. `taskUsage` asks StarFleet Command what a task id or key has used.
// Key values live in the secret store and in the agent's environment, never in an
// argument, a label or the ledger. Standard library only.
import {
  AdapterError,
  type LaunchRouting,
  type RoutingLaunch,
  type ShipClass,
} from "./adapters.ts";
import {
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
} from "./fleet-home.ts";
import type { HcClient } from "./herdr/client.ts";
import { providerKeySecretName } from "./providers.ts";
import { ensureTunnel, type Route, resolveRoute } from "./route.ts";
import {
  ADMIN_SECRET,
  comboName,
  KEYS_PATH,
  keySecretName,
  type SyncRank,
} from "./route-sync.ts";
import {
  checkSecretName,
  listSecrets,
  readSecret,
  type SecretOptions,
  storeSecret,
} from "./secret-store.ts";
import { caLaunchEnv } from "./starfleet-tls.ts";

/** Where StarFleet Command lists the requests it served; `session` or `key` narrows them. */
export const USAGE_PATH = "/api/usage/requests";
/** How long a key made for a task lasts. */
export const TASK_KEY_HOURS = 24;
/** Labels on a routed agent: how its requests are told apart. */
export const LABEL_ROUTE = "fleet.route";
export const LABEL_ROUTE_KEY = "fleet.route_key";
export const LABEL_ROUTE_URL = "fleet.route_url";

export class LaunchRouteError extends AdapterError {
  constructor(message: string) {
    super("launch_route", message);
  }
}

/** The secret store name of a task's own key. */
export function taskKeySecretName(task: string): string {
  const n = `starfleet-task-${task}`.replace(/[^A-Za-z0-9_.-]/g, "-");
  checkSecretName(n);
  return n;
}

export interface LaunchRouteOptions extends SecretOptions, FleetHomeOptions {
  /** The core the agent starts in, for the forwarded port to another Sector. */
  client: HcClient;
  fetch?: typeof fetch;
  url?: string;
  sector?: string;
  /** For tests: the lifetime of a task key, in hours. */
  keyHours?: number;
}

/** Whether this fleet's settings name a StarFleet Command, so that launches are routed. */
export function routingConfigured(o: FleetHomeOptions = {}): boolean {
  const s = readFleetSettings(getFleetHome(o));
  return s?.starfleet_command != null && s.starfleet_command !== "";
}

/** StarFleet Command's address as the agent's Sector reaches it. */
export async function addressForAgent(
  o: LaunchRouteOptions,
): Promise<{ url: string; route: Route; tunnel: string | null }> {
  const route = resolveRoute(o);
  if (route.transport !== "ssh" || route.sector === null)
    return { url: route.url.replace(/\/$/, ""), route, tunnel: null };
  const t = await ensureTunnel(o.client, route.sector, route.url);
  const u = new URL(route.url);
  u.hostname = "127.0.0.1";
  u.port = String(t.port);
  return { url: u.toString().replace(/\/$/, ""), route, tunnel: t.address };
}

async function api(
  f: typeof fetch,
  base: string,
  path: string,
  token: string | null,
  method: string,
  body?: unknown,
): Promise<unknown> {
  const res = await f(new URL(path, base).toString(), {
    method,
    headers: {
      accept: "application/json",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text();
  if (!res.ok)
    throw new LaunchRouteError(`${method} ${path} answered ${res.status}`);
  try {
    return text === "" ? {} : JSON.parse(text);
  } catch {
    throw new LaunchRouteError(`${method} ${path} did not answer JSON`);
  }
}

async function adminToken(o: SecretOptions): Promise<string | null> {
  return listSecrets(o).some((s) => s.name === ADMIN_SECRET)
    ? await readSecret(ADMIN_SECRET, o)
    : null;
}

/**
 * A key for one task, allowed only the rank's combo and expiring after a day. A key
 * already in the secret store for the task is used again.
 */
export async function provisionTaskKey(
  task: string,
  rank: SyncRank,
  base: string,
  o: LaunchRouteOptions,
): Promise<string> {
  const secret = taskKeySecretName(task);
  if (listSecrets(o).some((s) => s.name === secret))
    return await readSecret(secret, o);
  const hours = o.keyHours ?? TASK_KEY_HOURS;
  const made = (await api(
    o.fetch ?? fetch,
    base,
    KEYS_PATH,
    await adminToken(o),
    "POST",
    {
      name: `fleet-task-${task}`,
      allowedModels: [comboName(rank)],
      expiresAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
    },
  )) as { key?: unknown };
  if (typeof made.key !== "string" || made.key === "")
    throw new LaunchRouteError(`creating the key for ${task} returned no key`);
  await storeSecret(secret, made.key, { ...o, kind: "key", agent: "fleet" });
  return made.key;
}

export interface RouteLaunchInput {
  cls: ShipClass;
  rank: SyncRank;
  /** The Ship the agent belongs to, when it has one. */
  ship: string | null;
  /** The id requests are tagged with: the Task, or the Ship for a Captain. */
  task: string;
  /** The model asked for, when the launch names one. */
  model?: string;
  /** The Berth the agent runs in, for a harness whose settings are files in it (Pi). */
  berth?: string;
}

/** What a supervisor's launch asks of its routing. */
export type RoutingResolver = (a: RouteLaunchInput) => Promise<LaunchRouting>;

/** The environment, arguments and labels that route one agent through StarFleet Command. */
export async function routeLaunch(
  i: RouteLaunchInput,
  o: LaunchRouteOptions,
  allow?: RouteAllowance,
): Promise<LaunchRouting> {
  if (i.cls.routing === undefined)
    throw new LaunchRouteError(
      `${i.cls.name} has no routing through StarFleet Command`,
    );
  const { url } = await addressForAgent(o);
  // An allowed harness with a provider key of its own uses it (allowed only its models).
  if (allow !== undefined && allow.keySecret !== "") {
    if (!listSecrets(o).some((s) => s.name === allow.keySecret))
      throw new LaunchRouteError(
        `${i.cls.name} goes through StarFleet Command with the key ${allow.keySecret}, which is not in the secret store; run: fleetctl route provider add omlx --through starfleet`,
      );
    const key = await readSecret(allow.keySecret, o);
    const r = i.cls.routing(
      {
        baseUrl: url,
        key,
        task: i.task,
        model: i.model,
        ...(i.berth === undefined ? {} : { berth: i.berth }),
      },
      o.platform,
    );
    return {
      env: { ...caLaunchEnv(o), ...r.env },
      extraArgs: r.extraArgs,
      ...(r.model === undefined ? {} : { model: r.model }),
      ...(r.files === undefined ? {} : { files: r.files }),
      labels: {
        [LABEL_ROUTE]: "starfleet",
        [LABEL_ROUTE_URL]: url,
        [LABEL_ROUTE_KEY]: allow.keySecret,
      },
    };
  }
  const shipSecret = i.ship === null ? null : keySecretName(i.ship, i.rank);
  const haveShipKey =
    shipSecret !== null && listSecrets(o).some((s) => s.name === shipSecret);
  const probe: RoutingLaunch = i.cls.routing(
    {
      baseUrl: url,
      key: "-",
      task: i.task,
      ...(i.model === undefined ? {} : { model: i.model }),
      ...(i.berth === undefined ? {} : { berth: i.berth }),
    },
    o.platform,
  );
  // The Ship's key serves a harness that tags by header; any other is told apart by a key of its own.
  const own = !probe.taggedByHeader || !haveShipKey;
  const keyName = own ? taskKeySecretName(i.task) : (shipSecret as string);
  const key = own
    ? await provisionTaskKey(i.task, i.rank, url, o)
    : await readSecret(keyName, o);
  const r = i.cls.routing(
    {
      baseUrl: url,
      key,
      ...(probe.taggedByHeader ? { task: i.task } : {}),
      ...(i.model === undefined ? {} : { model: i.model }),
      ...(i.berth === undefined ? {} : { berth: i.berth }),
    },
    o.platform,
  );
  return {
    // The fleet's CA, when StarFleet Command's certificate is signed by one (task P8.SS1.SH1.T80).
    env: { ...caLaunchEnv(o), ...r.env },
    extraArgs: r.extraArgs,
    ...(r.model === undefined ? {} : { model: r.model }),
    ...(r.files === undefined ? {} : { files: r.files }),
    labels: {
      [LABEL_ROUTE]: "starfleet",
      [LABEL_ROUTE_URL]: url,
      [LABEL_ROUTE_KEY]: keyName,
    },
  };
}

/**
 * The harnesses that keep their own subscription login and are never sent through StarFleet
 * Command, whatever else is allowed (the owner's order, task P8.SS1.SH1.T80).
 */
export const OWN_LOGIN_CLASSES: ReadonlySet<string> = new Set([
  "claude-code",
  "antigravity",
]);

/**
 * What StarFleet Command routes: the harnesses and models the owner allows through it, and
 * nothing else (task P8.SS1.SH1.T80). Today that is OpenCode on oMLX models (`omlx/<model>`).
 */
export interface RouteAllowance {
  /** The model prefix this harness may take through StarFleet Command. */
  modelPrefix: string;
  /** The provider key it uses (allowed only those models), from `route provider add --through starfleet`. */
  keySecret: string;
}
export const ROUTED_HARNESSES: Readonly<Record<string, RouteAllowance>> = {
  opencode: { modelPrefix: "omlx/", keySecret: providerKeySecretName("omlx") },
  // Pi (P18.SS2.SH1.T1): any OmniRoute model, through a key made for the Task (no provider key).
  pi: { modelPrefix: "", keySecret: "" },
};

/** The allowance a launch gets, or null when it launches on its own (no route at all). */
export function routeAllowance(
  a: Pick<RouteLaunchInput, "cls" | "model">,
  allowed: Readonly<Record<string, RouteAllowance>> = ROUTED_HARNESSES,
): RouteAllowance | null {
  if (OWN_LOGIN_CLASSES.has(a.cls.name)) return null;
  const allow = allowed[a.cls.name];
  if (allow === undefined || a.cls.routing === undefined) return null;
  if (allow.modelPrefix !== "" && !a.model?.startsWith(allow.modelPrefix))
    return null;
  return allow;
}

/** A resolver for the launches of one supervisor command, or undefined when the fleet is not routed. */
export function makeRouting(
  o: LaunchRouteOptions & {
    /** For tests and gates: what is routed in place of ROUTED_HARNESSES. */
    allowed?: Readonly<Record<string, RouteAllowance>>;
  },
): RoutingResolver | undefined {
  if (!routingConfigured(o)) return undefined;
  // Anything the owner does not allow is launched as it is: no address, key or labels of the route.
  return (a) => {
    const allow = routeAllowance(a, o.allowed);
    return allow === null
      ? Promise.resolve({ env: {}, extraArgs: [], labels: {} })
      : routeLaunch(a, o, allow);
  };
}

export interface UsageRequest {
  session?: string;
  key?: string;
  model?: string;
  [k: string]: unknown;
}

/** The requests StarFleet Command served for a task id (the session header) or a key name. */
export async function taskUsage(
  base: string,
  q: { task?: string; key?: string },
  o: { fetch?: typeof fetch } & SecretOptions = {},
): Promise<UsageRequest[]> {
  const u = new URL(USAGE_PATH, base);
  if (q.task !== undefined) u.searchParams.set("session", q.task);
  if (q.key !== undefined) u.searchParams.set("key", q.key);
  const data = (await api(
    o.fetch ?? fetch,
    base,
    `${u.pathname}${u.search}`,
    await adminToken(o),
    "GET",
  )) as { requests?: unknown } | unknown[];
  const list = Array.isArray(data) ? data : data.requests;
  return Array.isArray(list) ? (list as UsageRequest[]) : [];
}
