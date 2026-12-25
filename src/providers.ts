// Inference providers behind StarFleet Command (plan task 121): an OpenAI-compatible
// server such as oMLX on the Mac Studio. `providers.json` in the fleet home names each
// one: its address, the NAME of its key in the secret store (never the value), the
// Sector it runs on and the name of its machine. The key is read from the secret store
// for each request and sent in one header; it is never written to a file, an argument
// or a log. oMLX listens on the Mac's loopback address only, so on the Mac the server
// is reached there and from another machine through an `ssh -N -L` tunnel to the Mac's
// name (or the destination herdr-core uses for that Sector). `probeProvider` lists its
// models and reports whether it answers; `recordProviderHealth` writes a line when that
// changes, for the watcher. Standard library only.
import { spawn } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import {
  type FleetHomeOptions,
  getFleetHome,
  readFleetSettings,
  thisSector,
} from "./fleet-home.ts";
import {
  defaultAccepts,
  defaultFreePort,
  parseServer,
  sectorTarget,
} from "./local-route.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  listSecrets,
  readSecret,
  type SecretOptions,
  storeSecret,
} from "./secret-store.ts";
import {
  execOnSector,
  type SectorCommandOptions,
  withClient,
} from "./sector.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const PROVIDERS_FILE = "providers.json";
export const PROVIDER_HEALTH_FILE = "provider-health.jsonl";
export const DEFAULT_PROVIDER_NAME = "omlx";

export const PROVIDER_USAGE =
  "Usage: fleetctl route provider add <name> --server <address> [--key <secret-name>] [--on <sector>] [--host <machine>] | route provider add <name> --through starfleet [--key <secret-name>] | route provider ls [--json] | route provider rm <name> | route provider setup [--json] | route complete [--provider <name>] [--model <id>] [--prompt <text>] [--url <address>] [--gateway-key <secret-name>] [--json]";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export interface Provider {
  name: string;
  kind: "openai-compatible";
  /** The OpenAI-compatible base address, ending in `/v1`. */
  server: string;
  /** The key's name in the secret store; its value is never stored here. Unset for a server
   * that needs none (oMLX): no Authorization header is sent. */
  key?: string;
  /** The Sector the server runs on; unset means it is on whichever machine asks. */
  on?: string;
  /** The machine's name for ssh (the Mac's name); else the Sector's herdr-core destination. */
  host?: string;
  /**
   * `starfleet`: reached through the fleet's StarFleet Command (its `/v1` at the address the
   * settings name), whose models for it are `<name>/<model>` (task P8.SS1.SH1.T80). `server`
   * is then not called.
   */
  through?: "starfleet";
}

/** The address a provider that goes through StarFleet Command is reached at, from the fleet's settings. */
export function starfleetProviderBase(o: FleetHomeOptions = {}): string {
  const s = readFleetSettings(getFleetHome(o));
  const url = s?.starfleet_command ?? "";
  if (url === "")
    throw new ProviderError(
      "this fleet names no StarFleet Command; see: fleetctl route use",
    );
  return `${url.replace(/\/$/, "")}/v1`;
}

/** The admin key's name in the secret store (as `route sync`'s ADMIN_SECRET; not imported, to keep this module free of a cycle). */
const STARFLEET_ADMIN_SECRET = "starfleet-admin";

/** The secret store name of the key a provider uses through StarFleet Command. */
export function providerKeySecretName(name: string): string {
  return `starfleet-provider-${name}`.replace(/[^A-Za-z0-9_.-]/g, "-");
}

/**
 * Make a StarFleet Command key allowed only `<name>/*` models, with the fleet's admin key, and
 * keep its value in the secret store under `secret`. The value is never printed or written elsewhere.
 */
export async function createProviderKey(
  name: string,
  secret: string,
  base: string,
  o: SecretOptions & { fetch?: typeof fetch },
): Promise<void> {
  if (!listSecrets(o).some((x) => x.name === STARFLEET_ADMIN_SECRET))
    throw new ProviderError(
      `no ${STARFLEET_ADMIN_SECRET} key in the secret store; create one in StarFleet Command's dashboard (Management Access) and save it with fleetctl secret set ${STARFLEET_ADMIN_SECRET} -`,
    );
  const admin = await readSecret(STARFLEET_ADMIN_SECRET, o);
  const sector = thisSector();
  const res = await (o.fetch ?? fetch)(new URL("/api/keys", base), {
    method: "POST",
    headers: { "content-type": "application/json", ...bearer(admin) },
    body: JSON.stringify({
      name: `fleet-provider-${name}-${sector}`,
      modelAccessMode: "restricted",
      allowedModels: [`${name}/*`],
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok)
    throw new ProviderError(`creating the key answered ${res.status}`);
  let made: { key?: unknown } = {};
  try {
    made = JSON.parse(text) as { key?: unknown };
  } catch {
    throw new ProviderError("creating the key did not answer JSON");
  }
  if (typeof made.key !== "string" || made.key === "")
    throw new ProviderError("creating the key returned no key");
  await storeSecret(secret, made.key, { ...o, kind: "key", agent: "fleet" });
}

/** The model id a request to the provider names: `<name>/<model>` through StarFleet Command. */
export function providerModelId(p: Provider, model: string): string {
  return p.through === "starfleet" ? `${p.name}/${model}` : model;
}

export class ProviderError extends Error {}

function file(o: FleetHomeOptions): string {
  return joinPath(
    { platform: process.platform as Platform },
    getFleetHome(o),
    PROVIDERS_FILE,
  );
}

export function readProviders(o: FleetHomeOptions = {}): Provider[] {
  const f = file(o);
  if (!existsSync(f)) return [];
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(f, "utf8"));
  } catch {
    throw new ProviderError(`${f} is not valid JSON`);
  }
  const list = (raw as { providers?: unknown })?.providers;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (p): p is Provider =>
      typeof p?.name === "string" &&
      typeof p?.server === "string" &&
      (p?.key === undefined || typeof p?.key === "string"),
  );
}

function writeProviders(o: FleetHomeOptions, providers: Provider[]): void {
  const f = file(o);
  mkdirSync(getFleetHome(o), { recursive: true });
  refuseRealWrite(f, "the real fleet home");
  writeFileSync(f, `${JSON.stringify({ providers }, null, 2)}\n`);
}

/** Add or replace a provider entry. The key is a name in the secret store, never a value. */
export function addProvider(
  p: Omit<Provider, "kind">,
  o: FleetHomeOptions = {},
): Provider {
  if (!NAME_RE.test(p.name) || p.name.length > 64)
    throw new ProviderError(`invalid provider name "${p.name}"`);
  if (p.key !== undefined && (!NAME_RE.test(p.key) || p.key.length > 64))
    throw new ProviderError(
      `invalid key name "${p.key}": the name of a secret in the secret store`,
    );
  parseServer(p.server);
  const entry: Provider = {
    name: p.name,
    kind: "openai-compatible",
    server: p.server.replace(/\/$/, ""),
    ...(p.key !== undefined ? { key: p.key } : {}),
    ...(p.on ? { on: p.on } : {}),
    ...(p.host ? { host: p.host } : {}),
    ...(p.through === "starfleet" ? { through: "starfleet" as const } : {}),
  };
  const all = readProviders(o).filter((x) => x.name !== p.name);
  all.push(entry);
  writeProviders(o, all);
  return entry;
}

export function removeProvider(
  name: string,
  o: FleetHomeOptions = {},
): boolean {
  const all = readProviders(o);
  const rest = all.filter((x) => x.name !== name);
  if (rest.length === all.length) return false;
  writeProviders(o, rest);
  return true;
}

// ---------------------------------------------------------------------------
// Reaching the server

export interface Tunnel {
  baseUrl: string;
  close: () => void;
}

export interface ProbeDeps {
  secrets?: SecretOptions;
  fetch?: typeof fetch;
  /** The Sector of this machine; default from the running platform. */
  localSector?: string | null;
  /** Open a tunnel to the server's loopback port on `host`; default spawns ssh. */
  openTunnel?: (
    host: string,
    remotePort: string,
    provider: Provider,
  ) => Promise<Tunnel>;
  /** The destination herdr-core uses for a Sector, when the provider names no host. */
  resolveHost?: (sector: string) => Promise<string>;
  timeoutMs?: number;
  /** Run a program on another machine of the fleet through herdr-core; default the core machine.exec. */
  exec?: ExecFn;
}

/** Run `argv` on the named machine with `input` on its stdin; stdout as text. */
export type ExecFn = (
  on: string,
  argv: string[],
  input?: string,
  timeoutMs?: number,
) => Promise<{ code: number | null; stdout: string }>;

export interface ProviderStatus {
  name: string;
  kind: string;
  server: string;
  sector: string | null;
  via: "direct" | "tunnel";
  reachable: boolean;
  models: string[];
  ms: number;
  detail: string;
}

/** Start `ssh -N -L` as a plain child process (arguments as a list); resolves when the port accepts. */
export async function spawnSshTunnel(
  host: string,
  remotePort: string,
): Promise<Tunnel> {
  if (!/^[A-Za-z0-9][A-Za-z0-9@._:-]*$/.test(host))
    throw new ProviderError(`"${host}" cannot be used as an ssh destination`);
  const port = await defaultFreePort();
  const child = spawn(
    "ssh",
    [
      "-N",
      "-o",
      "BatchMode=yes",
      "-o",
      "ExitOnForwardFailure=yes",
      "-L",
      `127.0.0.1:${port}:127.0.0.1:${remotePort}`,
      "--",
      host,
    ],
    { stdio: "ignore", windowsHide: true },
  );
  let ended = false;
  child.once("exit", () => {
    ended = true;
  });
  child.once("error", () => {
    ended = true;
  });
  const close = () => {
    if (!ended) child.kill();
  };
  const until = Date.now() + 20_000;
  for (;;) {
    if (await defaultAccepts(port))
      return { baseUrl: `127.0.0.1:${port}`, close };
    if (ended || Date.now() >= until) {
      close();
      throw new ProviderError(
        ended
          ? `the ssh connection to ${host} ended (it must work without a password)`
          : `the ssh connection to ${host} did not come up`,
      );
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

function bearer(key: string): Record<string, string> {
  return { authorization: `Bearer ${key.trim()}` };
}

/** The headers a request to the provider carries: its key from the secret store, or none. */
export async function providerAuth(
  p: Provider,
  secrets?: SecretOptions,
): Promise<Record<string, string>> {
  return p.key === undefined ? {} : bearer(await readSecret(p.key, secrets));
}

/**
 * The address to call a provider at: its own when it runs on this machine, else a tunnel to the
 * machine it runs on (the stored ssh destination, or the Sector's destination through herdr-core).
 * The caller closes the tunnel.
 */
export async function reachProvider(
  p: Provider,
  d: ProbeDeps = {},
): Promise<{ base: string; close: () => void; fetch?: typeof fetch }> {
  const local = d.localSector === undefined ? thisSector() : d.localSector;
  if (p.through === "starfleet")
    return { base: starfleetProviderBase(d.secrets ?? {}), close: () => {} };
  if (p.on === undefined || p.on === local)
    return { base: p.server, close: () => {} };
  const url = parseServer(p.server);
  if (!LOOPBACK.has(url.hostname))
    throw new ProviderError(
      "through ssh only a server on the machine's loopback address is reached",
    );
  if (
    p.host === undefined &&
    d.openTunnel === undefined &&
    d.resolveHost === undefined
  )
    return {
      base: p.server,
      close: () => {},
      fetch: execFetch(p.on, d.exec ?? coreExec()),
    };
  const host =
    p.host ??
    (await (
      d.resolveHost ??
      (async () => {
        throw new ProviderError("set the machine's name with --host");
      })
    )(p.on));
  const remotePort =
    url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
  const tunnel = await (d.openTunnel ?? ((h, r) => spawnSshTunnel(h, r)))(
    host,
    remotePort,
    p,
  );
  const b = new URL(url.toString());
  b.hostname = "127.0.0.1";
  b.port = tunnel.baseUrl.slice(tunnel.baseUrl.lastIndexOf(":") + 1);
  return { base: b.toString().replace(/\/$/, ""), close: tunnel.close };
}

/** A fetch that runs curl on another machine of the fleet through herdr-core (no ssh, no address). */
export function execFetch(on: string, exec: ExecFn): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const ms = 120_000;
    const argv = [
      "curl",
      "-sS",
      "-m",
      String(Math.ceil(ms / 1000)),
      "-w",
      "\n%{http_code}",
      "-X",
      init?.method ?? "GET",
    ];
    const headers = (init?.headers ?? {}) as Record<string, string>;
    for (const [k, v] of Object.entries(headers)) argv.push("-H", `${k}: ${v}`);
    const body = typeof init?.body === "string" ? init.body : undefined;
    if (body !== undefined) argv.push("--data-binary", "@-");
    argv.push(url);
    const r = await exec(on, argv, body, ms);
    if (r.code !== 0)
      throw new ProviderError(`curl on ${on} ended with ${r.code}`);
    const cut = r.stdout.lastIndexOf("\n");
    const status = Number(r.stdout.slice(cut + 1));
    return new Response(r.stdout.slice(0, cut), { status });
  }) as unknown as typeof fetch;
}

/** The real ExecFn: the core machine.exec (no terminal opens). */
export function coreExec(o: Partial<SectorCommandOptions> = {}): ExecFn {
  return async (on, argv, input, timeoutMs) => {
    let out: { code: number | null; stdout: string } | undefined;
    const code = await withClient(
      {
        out: () => {},
        err: () => {},
        // The session's own request timeout (10 s) must outlast the program.
        connectOptions: { timeoutMs: (timeoutMs ?? 60_000) + 20_000 },
        ...o,
      },
      false,
      async (client) => {
        const r = await execOnSector(client, argv, {
          on,
          input: input === undefined ? null : new TextEncoder().encode(input),
          timeout: Math.ceil((timeoutMs ?? 60_000) / 1000),
        });
        out = { code: r.code, stdout: new TextDecoder().decode(r.stdout) };
        return 0;
      },
    );
    if (code !== 0 || out === undefined)
      throw new ProviderError(
        "herdr-core could not run the program on the machine",
      );
    return out;
  };
}

/** Read the key, reach the server (directly, or through ssh from another machine) and list its models. Never throws. */
export async function probeProvider(
  p: Provider,
  d: ProbeDeps = {},
): Promise<ProviderStatus> {
  const started = Date.now();
  const local = d.localSector === undefined ? thisSector() : d.localSector;
  const direct = p.on === undefined || p.on === local;
  const out = (
    reachable: boolean,
    detail: string,
    models: string[] = [],
  ): ProviderStatus => ({
    name: p.name,
    kind: p.kind,
    server: p.server,
    sector: p.on ?? local,
    via: direct ? "direct" : "tunnel",
    reachable,
    models,
    ms: Date.now() - started,
    detail,
  });
  let headers: Record<string, string>;
  try {
    headers = await providerAuth(p, d.secrets);
  } catch (e) {
    return out(
      false,
      `the key "${p.key}" cannot be read: ${(e as Error).message}`,
    );
  }
  let tunnel: { close: () => void } | undefined;
  try {
    const reached = await reachProvider(p, d);
    tunnel = reached;
    const base = reached.base;
    const res = await (reached.fetch ?? d.fetch ?? fetch)(`${base}/models`, {
      headers,
      signal: AbortSignal.timeout(d.timeoutMs ?? 5000),
    });
    if (!res.ok) {
      await res.text().catch(() => "");
      return out(
        false,
        res.status === 401 || res.status === 403
          ? `the server refused the key (${res.status})`
          : `answered ${res.status}`,
      );
    }
    const body = (await res.json().catch(() => null)) as {
      data?: { id?: unknown }[];
    } | null;
    const all = (body?.data ?? [])
      .map((m) => m.id)
      .filter((i): i is string => typeof i === "string");
    // Through StarFleet Command only this provider's models count, by their own names.
    const models =
      p.through === "starfleet"
        ? all
            .filter((i) => i.startsWith(`${p.name}/`))
            .map((i) => i.slice(p.name.length + 1))
        : all;
    return out(
      models.length > 0,
      models.length > 0
        ? `${models.length} model(s) listed`
        : "answered but lists no model",
      models,
    );
  } catch (e) {
    const timedOut = e instanceof Error && e.name === "TimeoutError";
    return out(
      false,
      timedOut
        ? "no answer in time"
        : e instanceof ProviderError
          ? e.message
          : "the Mac or the server is off, or the connection failed",
    );
  } finally {
    tunnel?.close();
  }
}

export async function probeAll(
  o: FleetHomeOptions,
  d: ProbeDeps = {},
): Promise<ProviderStatus[]> {
  const out: ProviderStatus[] = [];
  for (const p of readProviders(o))
    out.push(await probeProvider(p, { ...d, secrets: { ...o, ...d.secrets } }));
  return out;
}

/** Append one line to the fleet home's provider health log for each provider whose answer changed. */
export function recordProviderHealth(
  fleetHome: string,
  statuses: ProviderStatus[],
  now: () => Date = () => new Date(),
): ProviderStatus[] {
  const plat = { platform: process.platform as Platform };
  const dir = joinPath(plat, fleetHome, "watcher");
  const log = joinPath(plat, dir, PROVIDER_HEALTH_FILE);
  const last = new Map<string, boolean>();
  if (existsSync(log))
    for (const line of readFileSync(log, "utf8").split("\n")) {
      try {
        const r = JSON.parse(line) as { provider: string; reachable: boolean };
        last.set(r.provider, r.reachable);
      } catch {}
    }
  const changed = statuses.filter((s) => last.get(s.name) !== s.reachable);
  if (changed.length === 0) return [];
  refuseRealWrite(log, "the real fleet home");
  mkdirSync(dir, { recursive: true });
  for (const s of changed)
    appendFileSync(
      log,
      `${JSON.stringify({ at: now().toISOString(), provider: s.name, reachable: s.reachable, detail: s.detail, models: s.models.length })}\n`,
    );
  return changed;
}

// ---------------------------------------------------------------------------
// A completion through StarFleet Command

export interface CompleteResult {
  ok: boolean;
  provider: string;
  model: string;
  answer: string | null;
  detail: string;
}

export async function completeThroughGateway(
  gatewayUrl: string,
  model: string,
  prompt: string,
  o: { gatewayKey?: string; fetch?: typeof fetch; timeoutMs?: number } = {},
): Promise<{
  ok: boolean;
  answer: string | null;
  model: string;
  detail: string;
}> {
  try {
    const res = await (o.fetch ?? fetch)(
      new URL("/v1/chat/completions", gatewayUrl),
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(o.gatewayKey ? bearer(o.gatewayKey) : {}),
        },
        body: JSON.stringify({
          model,
          messages: [{ role: "user", content: prompt }],
          max_tokens: 32,
          stream: false,
        }),
        signal: AbortSignal.timeout(o.timeoutMs ?? 120_000),
      },
    );
    if (!res.ok) {
      await res.text().catch(() => "");
      return {
        ok: false,
        answer: null,
        model,
        detail: `StarFleet Command answered ${res.status}`,
      };
    }
    const body = (await res.json()) as {
      model?: string;
      choices?: { message?: { content?: string } }[];
    };
    const answer = body.choices?.[0]?.message?.content ?? null;
    return {
      ok: answer !== null,
      answer,
      model: body.model ?? model,
      detail: answer !== null ? "answered" : "no answer in the reply",
    };
  } catch {
    return {
      ok: false,
      answer: null,
      model,
      detail: "StarFleet Command did not answer",
    };
  }
}

export interface ProviderCommandOptions extends SectorCommandOptions {
  home?: string;
  fetch?: typeof fetch;
  probe?: SetupDeps;
  gatewayUrl?: string;
}

/** `route provider ...` and `route complete ...`; returns the exit code. */
export async function runProviderCommand(
  verb: "provider" | "complete",
  args: string[],
  o: ProviderCommandOptions,
  gateway: (flagUrl: string | undefined) => string,
): Promise<number> {
  const fh: FleetHomeOptions = { home: o.home };
  const flags = new Map<string, string>();
  const pos: string[] = [];
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") json = true;
    else if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
      const v = eq < 0 ? args[++i] : a.slice(eq + 1);
      if (v === undefined || v === "") {
        o.err(`--${name} needs a value`);
        return 1;
      }
      flags.set(name, v);
    } else pos.push(a);
  }
  try {
    if (verb === "complete") {
      const name = flags.get("provider") ?? DEFAULT_PROVIDER_NAME;
      const p = readProviders(fh).find((x) => x.name === name);
      let model = flags.get("model");
      if (model === undefined) {
        if (p === undefined) {
          o.err(`no provider named ${name}; add it with route provider add`);
          return 1;
        }
        const st = await probeProvider(p, {
          ...o.probe,
          secrets: fh,
          fetch: o.fetch,
        });
        model = st.models[0];
        if (model === undefined) {
          o.err(`provider ${name} lists no model: ${st.detail}`);
          return 1;
        }
      }
      let gk: string | undefined;
      const gkName = flags.get("gateway-key");
      if (gkName !== undefined) gk = await readSecret(gkName, fh);
      const r = await completeThroughGateway(
        gateway(flags.get("url")),
        `${name}/${model}`,
        flags.get("prompt") ?? "Reply with the single word: ready",
        { gatewayKey: gk, fetch: o.fetch },
      );
      const body: CompleteResult = {
        ok: r.ok,
        provider: name,
        model: r.model,
        answer: r.answer,
        detail: r.detail,
      };
      o.out(
        json
          ? JSON.stringify(body)
          : r.ok
            ? `${name}/${model} answered: ${r.answer}`
            : `no answer: ${r.detail}`,
      );
      return r.ok ? 0 : 1;
    }
    const sub = pos[0];
    if (sub === "add" && pos.length === 2 && flags.has("through")) {
      if (flags.get("through") !== "starfleet") {
        o.err('--through is "starfleet"');
        return 1;
      }
      const name = pos[1] as string;
      let base: string;
      try {
        base = starfleetProviderBase(fh);
      } catch (e) {
        o.err((e as Error).message);
        return 1;
      }
      let key = flags.get("key");
      let made = false;
      if (key === undefined) {
        key = providerKeySecretName(name);
        if (!listSecrets(fh).some((x) => x.name === key)) {
          await createProviderKey(name, key, base, {
            ...fh,
            fetch: o.fetch,
          });
          made = true;
        }
      }
      const entry = addProvider(
        { name, server: base, key, through: "starfleet" },
        fh,
      );
      o.out(
        json
          ? JSON.stringify({ ...entry, key_created: made })
          : `${name} goes through StarFleet Command at ${base} with the key ${key}${made ? " (made now, allowed only " + name + "/* models)" : ""}`,
      );
      return 0;
    }
    if (sub === "add" && pos.length === 2) {
      const server = flags.get("server");
      const key = flags.get("key");
      if (server === undefined) {
        o.err(PROVIDER_USAGE);
        return 1;
      }
      addProvider(
        {
          name: pos[1] as string,
          server,
          key,
          on: flags.get("on"),
          host: flags.get("host"),
        },
        fh,
      );
      o.out("ok");
      return 0;
    }
    if (sub === "setup" && pos.length === 1) {
      const r = await setupLocalProvider(fh, {
        ...o.probe,
        fetch: o.fetch,
        machines: o.probe?.machines ?? coreMachines(o),
      });
      o.out(
        json
          ? JSON.stringify(r)
          : `${r.added ? "added" : "unchanged"}: ${r.detail}`,
      );
      return 0;
    }
    if (sub === "ls" && pos.length === 1) {
      const list = readProviders(fh);
      if (json) o.out(JSON.stringify(list));
      else if (list.length === 0) o.out("no providers");
      else
        for (const p of list)
          o.out(
            `${p.name.padEnd(12)} ${p.server} key:${p.key ?? "none"}${p.on ? ` on:${p.on}` : ""}`,
          );
      return 0;
    }
    if (sub === "rm" && pos.length === 2) {
      if (!removeProvider(pos[1] as string, fh)) {
        o.err(`no provider named ${pos[1]}`);
        return 1;
      }
      o.out("ok");
      return 0;
    }
  } catch (e) {
    o.err(`fleetctl route: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
  o.err(PROVIDER_USAGE);
  return 1;
}

/** The destination herdr-core uses for a Sector, through the core `connect` of a command. */
export function coreHostResolver(
  o: SectorCommandOptions,
): (sector: string) => Promise<string> {
  return async (sector) => {
    let found = "";
    const code = await withClient(o, false, async (client) => {
      found = await sectorTarget(client, sector);
      return 0;
    });
    if (code !== 0)
      throw new ProviderError(
        "herdr-core could not name the Sector's destination; set --host",
      );
    return found;
  };
}

// ---------------------------------------------------------------------------
// Setting up the free local provider

export const OMLX_URL = "http://localhost:8000/v1";

export interface SetupDeps extends ProbeDeps {
  /** The machines of the fleet (name and ssh destination); default asks herdr-core. */
  machines?: () => Promise<{ name: string; target: string }[]>;
}

export interface SetupResult {
  added: boolean;
  detail: string;
}

async function answers(
  base: string,
  fetcher: typeof fetch,
  ms: number,
): Promise<boolean> {
  try {
    const res = await fetcher(`${base}/models`, {
      signal: AbortSignal.timeout(ms),
    });
    if (!res.ok) return false;
    const body = (await res.json()) as { data?: unknown[] } | null;
    return (body?.data?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/**
 * Add the `omlx` provider when oMLX answers and none is named so. On the machine that runs oMLX
 * it is at localhost; from the other machine it is the same loopback address on the Mac, reached
 * through herdr-core (the machine name is stored, never an address).
 * oMLX needs no key; FleetCommand pays for nothing here. Never throws.
 */
export async function setupLocalProvider(
  o: FleetHomeOptions,
  d: SetupDeps = {},
): Promise<SetupResult> {
  try {
    if (readProviders(o).some((p) => p.name === DEFAULT_PROVIDER_NAME))
      return { added: false, detail: "an omlx provider is already set up" };
  } catch {
    return { added: false, detail: "providers.json cannot be read" };
  }
  const fetcher = d.fetch ?? fetch;
  const ms = d.timeoutMs ?? 3000;
  const local = d.localSector === undefined ? thisSector() : d.localSector;
  if (await answers(OMLX_URL, fetcher, ms)) {
    addProvider({ name: DEFAULT_PROVIDER_NAME, server: OMLX_URL }, o);
    return { added: true, detail: `omlx answers at ${OMLX_URL}` };
  }
  const machines = await (d.machines?.() ?? Promise.resolve([])).catch(
    () => [],
  );
  for (const m of machines) {
    if (!/^[A-Za-z0-9][A-Za-z0-9@._:-]*$/.test(m.name)) continue;
    const entry = { name: DEFAULT_PROVIDER_NAME, server: OMLX_URL, on: m.name };
    try {
      const reached = await reachProvider(
        { ...entry, kind: "openai-compatible" },
        { ...d, localSector: local },
      );
      try {
        if (await answers(reached.base, reached.fetch ?? fetcher, ms)) {
          addProvider(entry, o);
          return { added: true, detail: `omlx answers on ${m.name}` };
        }
      } finally {
        reached.close();
      }
    } catch {}
  }
  return {
    added: false,
    detail: "no oMLX answered here or on another machine",
  };
}

/** The fleet's machines (name and ssh destination) through the core `machine.list`; [] when the core does not answer. */
export function coreMachines(
  o: SectorCommandOptions,
): () => Promise<{ name: string; target: string }[]> {
  return async () => {
    let found: { name: string; target: string }[] = [];
    await withClient(o, false, async (client) => {
      const { machines } = await client.call("machine.list", {});
      found = machines.flatMap((m) =>
        typeof m.target === "string"
          ? [{ name: String(m.name), target: m.target }]
          : [],
      );
      return 0;
    });
    return found;
  };
}
