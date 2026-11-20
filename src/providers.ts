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
import { getFleetHome, type FleetHomeOptions } from "./fleet-home.ts";
import {
  defaultAccepts,
  defaultFreePort,
  parseServer,
  sectorTarget,
} from "./local-route.ts";
import { joinPath, type Platform } from "./paths.ts";
import { readSecret, type SecretOptions } from "./secret-store.ts";
import { type SectorCommandOptions, withClient } from "./sector.ts";
import { sectorOf } from "./verify-sectors.ts";

export const PROVIDERS_FILE = "providers.json";
export const PROVIDER_HEALTH_FILE = "provider-health.jsonl";
export const DEFAULT_PROVIDER_NAME = "omlx";

export const PROVIDER_USAGE =
  "Usage: fleetctl route provider add <name> --server <address> --key <secret-name> [--on <sector>] [--host <machine>] | route provider ls [--json] | route provider rm <name> | route complete [--provider <name>] [--model <id>] [--prompt <text>] [--url <address>] [--gateway-key <secret-name>] [--json]";

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export interface Provider {
  name: string;
  kind: "openai-compatible";
  /** The OpenAI-compatible base address, ending in `/v1`. */
  server: string;
  /** The key's name in the secret store; its value is never stored here. */
  key: string;
  /** The Sector the server runs on; unset means it is on whichever machine asks. */
  on?: string;
  /** The machine's name for ssh (the Mac's name); else the Sector's herdr-core destination. */
  host?: string;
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
      typeof p?.key === "string",
  );
}

function writeProviders(o: FleetHomeOptions, providers: Provider[]): void {
  const f = file(o);
  mkdirSync(getFleetHome(o), { recursive: true });
  writeFileSync(f, `${JSON.stringify({ providers }, null, 2)}\n`);
}

/** Add or replace a provider entry. The key is a name in the secret store, never a value. */
export function addProvider(
  p: Omit<Provider, "kind">,
  o: FleetHomeOptions = {},
): Provider {
  if (!NAME_RE.test(p.name) || p.name.length > 64)
    throw new ProviderError(`invalid provider name "${p.name}"`);
  if (!NAME_RE.test(p.key) || p.key.length > 64)
    throw new ProviderError(
      `invalid key name "${p.key}": the name of a secret in the secret store`,
    );
  parseServer(p.server);
  const entry: Provider = {
    name: p.name,
    kind: "openai-compatible",
    server: p.server.replace(/\/$/, ""),
    key: p.key,
    ...(p.on ? { on: p.on } : {}),
    ...(p.host ? { host: p.host } : {}),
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
}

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

/** Read the key, reach the server (directly, or through ssh from another machine) and list its models. Never throws. */
export async function probeProvider(
  p: Provider,
  d: ProbeDeps = {},
): Promise<ProviderStatus> {
  const started = Date.now();
  const local =
    d.localSector === undefined ? sectorOf(process.platform) : d.localSector;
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
  let key: string;
  try {
    key = await readSecret(p.key, d.secrets);
  } catch (e) {
    return out(
      false,
      `the key "${p.key}" cannot be read: ${(e as Error).message}`,
    );
  }
  let tunnel: Tunnel | undefined;
  try {
    const url = parseServer(p.server);
    let base = p.server;
    if (!direct) {
      if (!LOOPBACK.has(url.hostname))
        return out(
          false,
          "through ssh only a server on the machine's loopback address is reached",
        );
      const host =
        p.host ??
        (await (
          d.resolveHost ??
          (async () => {
            throw new ProviderError("set the machine's name with --host");
          })
        )(p.on as string));
      const remotePort =
        url.port !== "" ? url.port : url.protocol === "https:" ? "443" : "80";
      tunnel = await (d.openTunnel ?? ((h, r) => spawnSshTunnel(h, r)))(
        host,
        remotePort,
        p,
      );
      const b = new URL(url.toString());
      b.hostname = "127.0.0.1";
      b.port = tunnel.baseUrl.slice(tunnel.baseUrl.lastIndexOf(":") + 1);
      base = b.toString().replace(/\/$/, "");
    }
    const res = await (d.fetch ?? fetch)(`${base}/models`, {
      headers: bearer(key),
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
    const models = (body?.data ?? [])
      .map((m) => m.id)
      .filter((i): i is string => typeof i === "string");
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
  probe?: ProbeDeps;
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
    if (sub === "add" && pos.length === 2) {
      const server = flags.get("server");
      const key = flags.get("key");
      if (server === undefined || key === undefined) {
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
    if (sub === "ls" && pos.length === 1) {
      const list = readProviders(fh);
      if (json) o.out(JSON.stringify(list));
      else if (list.length === 0) o.out("no providers");
      else
        for (const p of list)
          o.out(
            `${p.name.padEnd(12)} ${p.server} key:${p.key}${p.on ? ` on:${p.on}` : ""}`,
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
