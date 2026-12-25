// Hindsight client (plan task P15.SS3.SH1.T1): retains, recalls, lists and deletes lessons in
// Hindsight's HTTP API (`/v1/default/banks/{bank}/memories`), reaching the Mac's service directly
// on the host Sector or over an `ssh -N -L` tunnel across the Sector link from the PC and ROG,
// with a durable offline queue (`<fleet home>/ledger/hindsight-queue.jsonl`) modeled on
// src/memory-remote.ts. Standard library only; no shell.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import {
  defaultFleetSettings,
  type FleetHomeOptions,
  type FleetSettings,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import { ROSTER_FILE, type Roster } from "./fleet-roster.ts";
import { createHcClient } from "./herdr/client.ts";
import {
  type ConnectOptions,
  connectHc,
  type HcSession,
} from "./herdr/transport.ts";
import { withLedgerLock } from "./ledger.ts";
import { sshHasAlias } from "./local-route.ts";
import { type OpenTunnel, type Tunnel, takeLock } from "./memory-remote.ts";
import { joinPath, type Platform } from "./paths.ts";
import { readSecret, type SecretBackend } from "./secret-store.ts";
import { localSectorName } from "./sector-names.ts";
import { sshDestinationArgs } from "./ssh-target.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** Hindsight did not answer (down, timed out, tunnel unreachable): queued entries stay on disk. */
export class HindsightUnreachable extends Error {}
/** Hindsight answered and refused the request (bad token or invalid payload). */
export class HindsightRefused extends Error {}
export class HindsightError extends Error {}

export const HINDSIGHT_DEFAULT_PORT = 8888;
export const HINDSIGHT_DEFAULT_ADDRESS = `http://127.0.0.1:${HINDSIGHT_DEFAULT_PORT}`;
export const HINDSIGHT_DEFAULT_SECTOR = "macos";
export const HINDSIGHT_DEFAULT_BANK = "fleet-lessons";
export const HINDSIGHT_QUEUE_FILE = "hindsight-queue.jsonl";
export const HINDSIGHT_REJECTED_FILE = "hindsight-queue-rejected.jsonl";

const FLUSH_STALE_MS = 10 * 60_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const RETAIN_TIMEOUT_MS = 90_000;

export interface HindsightConfig {
  /** Sector hosting the Hindsight service (default `macos`). */
  sector: string;
  /** Hindsight HTTP address on its host Sector (default `http://127.0.0.1:8888`). */
  address: string;
  /** Bank id for fleet lessons (default `fleet-lessons`). */
  bank: string;
  /** Optional secret name holding a bearer token. */
  token_secret?: string;
  /** True when explicitly configured in settings, env or options rather than falling back to defaults. */
  explicit: boolean;
}

export interface HindsightOptions extends FleetHomeOptions {
  /** Direct Hindsight base URL override (bypasses SSH tunnel; handy for tests and local overrides). */
  baseUrl?: string;
  /** Override bank id. */
  bank?: string;
  /** Override host Sector name. */
  sector?: string;
  /** Direct SSH target (e.g. `macstudio@10.0.0.214` or alias) instead of resolving from Sector name. */
  sshTarget?: string;
  /** Bearer token override (tests); defaults to secret store when `token_secret` is set. */
  token?: string;
  backend?: SecretBackend;
  /** HTTP request timeout in milliseconds. */
  timeoutMs?: number;
  /** Retain timeout in milliseconds (Hindsight extraction can take ~20s). */
  retainTimeoutMs?: number;
  /** Test seam for opening the Sector SSH tunnel. */
  openTunnel?: OpenTunnel;
  /** Test seam for resolving a Sector name to an SSH destination. */
  resolveSectorHost?: (sector: string) => Promise<string>;
  /** Test seam for herdr-core connection when resolving Sector targets. */
  connect?: (opts?: ConnectOptions) => Promise<HcSession>;
  connectOptions?: ConnectOptions;
  /** The platform's ssh program; default `ssh`. */
  sshProgram?: string;
  /** Pre-opened handle (tests / batch callers). */
  handle?: HindsightHandle;
}

export interface HindsightMemoryItem {
  content: string;
  context?: string;
  document_id?: string;
  timestamp?: string;
  tags?: string[];
  metadata?: Record<string, string>;
}

export interface HindsightRecallResult {
  id: string;
  text: string;
  type?: string | null;
  context?: string | null;
  document_id?: string | null;
  metadata?: Record<string, string> | null;
  tags?: string[] | null;
  mentioned_at?: string | null;
  scores?: Record<string, number | null> | null;
}

export interface HindsightRecallResponse {
  results: HindsightRecallResult[];
}

export interface HindsightDocumentSummary {
  id: string;
  bank_id: string;
  content_hash?: string | null;
  created_at?: string;
  updated_at?: string;
  text_length?: number;
  memory_unit_count?: number;
  document_metadata?: Record<string, unknown> | null;
  retain_params?: Record<string, unknown> | null;
  tags?: string[];
}

export interface HindsightListDocumentsResponse {
  items: HindsightDocumentSummary[];
  total: number;
  limit: number;
  offset: number;
}

export interface HindsightHealth {
  reachable: boolean;
  status?: number;
  reason?: string;
  body?: unknown;
}

function native(): { platform: Platform } {
  return { platform: process.platform as Platform };
}

/** Read Hindsight configuration from options, environment, fleet settings and defaults. */
export function readHindsightConfig(o: HindsightOptions = {}): HindsightConfig {
  const env = o.env ?? process.env;
  let settings: FleetSettings | null = null;
  try {
    settings = readFleetSettings(getFleetHome(o));
  } catch {
    settings = null;
  }
  const stored = settings?.hindsight;
  const envUrl = env.FLEETCTL_HINDSIGHT_URL?.trim();
  const envBank = env.FLEETCTL_HINDSIGHT_BANK?.trim();
  const envSector = env.FLEETCTL_HINDSIGHT_SECTOR?.trim();
  const explicit = Boolean(
    o.baseUrl !== undefined ||
      o.sector !== undefined ||
      o.bank !== undefined ||
      (envUrl !== undefined && envUrl !== "") ||
      (envSector !== undefined && envSector !== "") ||
      (envBank !== undefined && envBank !== "") ||
      stored !== undefined,
  );
  return {
    sector:
      o.sector ??
      (envSector && envSector !== "" ? envSector : undefined) ??
      stored?.sector ??
      HINDSIGHT_DEFAULT_SECTOR,
    address:
      o.baseUrl ??
      (envUrl && envUrl !== "" ? envUrl : undefined) ??
      stored?.address ??
      HINDSIGHT_DEFAULT_ADDRESS,
    bank:
      o.bank ??
      (envBank && envBank !== "" ? envBank : undefined) ??
      stored?.bank ??
      HINDSIGHT_DEFAULT_BANK,
    ...(stored?.token_secret === undefined
      ? {}
      : { token_secret: stored.token_secret }),
    explicit,
  };
}

/** Persist Hindsight settings in the fleet home's settings.json. */
export function setHindsightConfig(
  patch: Partial<NonNullable<FleetSettings["hindsight"]>>,
  o: HindsightOptions = {},
): HindsightConfig {
  const home = getFleetHome(o);
  const current =
    readFleetSettings(home) ??
    defaultFleetSettings(o.platform ?? (process.platform as Platform));
  const merged = { ...(current.hindsight ?? {}), ...patch };
  if (merged.address !== undefined) {
    try {
      const u = new URL(merged.address);
      if (u.protocol !== "http:" && u.protocol !== "https:")
        throw new HindsightError(
          "Hindsight address must be http:// or https://",
        );
    } catch (e) {
      if (e instanceof HindsightError) throw e;
      throw new HindsightError(
        `not a valid Hindsight address: ${merged.address}`,
      );
    }
  }
  writeFleetSettings(home, { ...current, hindsight: merged });
  return readHindsightConfig(o);
}

/**
 * True when Hindsight calls should be attempted. In test runs (`FLEETCTL_NO_PALACE=1` or
 * `FLEETCTL_NO_HINDSIGHT=1`), Hindsight is skipped unless explicitly configured in fleet
 * settings, env (`FLEETCTL_HINDSIGHT_URL`) or options (`baseUrl`, `openTunnel`, `handle`).
 */
export function isHindsightEnabled(o: HindsightOptions = {}): boolean {
  const env = o.env ?? process.env;
  if (
    o.handle !== undefined ||
    o.baseUrl !== undefined ||
    o.openTunnel !== undefined
  )
    return true;
  if (env.FLEETCTL_NO_HINDSIGHT === "1") return false;
  const cfg = readHindsightConfig(o);
  if (cfg.explicit) return true;
  if (env.FLEETCTL_NO_PALACE === "1") return false;
  return true;
}

/** True when Hindsight runs on this Sector (or a direct URL was explicitly given). */
export function isHindsightLocal(
  cfg: HindsightConfig,
  o: HindsightOptions = {},
): boolean {
  const env = o.env ?? process.env;
  if (o.baseUrl !== undefined) return true;
  if (env.FLEETCTL_HINDSIGHT_URL && env.FLEETCTL_HINDSIGHT_URL.trim() !== "")
    return true;
  if (o.sshTarget !== undefined) return false;
  let settings: FleetSettings | null = null;
  try {
    settings = readFleetSettings(getFleetHome(o));
  } catch {
    settings = null;
  }
  const plat = o.platform ?? process.platform;
  const local = localSectorName({ platform: plat, settings });
  if (cfg.sector.toLowerCase() === local.toLowerCase()) return true;
  if (cfg.sector.toLowerCase() === "macos" && plat === "darwin") return true;
  return false;
}

// ---------------------------------------------------------------------------
// HTTP transport

interface HttpAnswer {
  status: number;
  text: string;
}

const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ECONNABORTED",
]);

function httpCall(
  method: "GET" | "POST" | "PUT" | "DELETE",
  url: string,
  body: string | undefined,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<HttpAnswer> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const send = u.protocol === "https:" ? httpsRequest : httpRequest;
    const reqHeaders: Record<string, string> = {
      Accept: "application/json",
      ...headers,
    };
    if (body !== undefined) {
      reqHeaders["Content-Type"] = "application/json";
      reqHeaders["Content-Length"] = String(Buffer.byteLength(body));
    }
    const req = send(u, { method, headers: reqHeaders }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString("utf8"),
        }),
      );
      res.on("error", (e) =>
        reject(
          new HindsightUnreachable(
            `Hindsight's answer was cut off: ${e.message}`,
          ),
        ),
      );
    });
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("timed out"));
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      const code = e.code ?? "";
      if (UNREACHABLE_CODES.has(code) || e.message === "timed out") {
        reject(
          new HindsightUnreachable(`Hindsight did not answer: ${e.message}`),
        );
      } else {
        reject(
          new HindsightUnreachable(`Hindsight connection error: ${e.message}`),
        );
      }
    });
    if (body !== undefined) req.end(body);
    else req.end();
  });
}

function authHeaders(token: string | undefined): Record<string, string> {
  return token === undefined ? {} : { Authorization: `Bearer ${token}` };
}

function checkHttpAnswer(
  answer: HttpAnswer,
  op: string,
  allowNotFound = false,
): unknown {
  if (allowNotFound && answer.status === 404)
    return { ok: true, notFound: true };
  if (answer.status === 401 || answer.status === 403)
    throw new HindsightRefused(
      `Hindsight refused authorization for ${op} (HTTP ${answer.status})`,
    );
  if (answer.status >= 500 || answer.status === 0)
    throw new HindsightUnreachable(
      `Hindsight is not serving ${op} (HTTP ${answer.status})`,
    );
  if (answer.status < 200 || answer.status >= 300)
    throw new HindsightRefused(
      `Hindsight rejected ${op} (HTTP ${answer.status}): ${answer.text.slice(0, 200)}`,
    );
  if (answer.text.trim() === "") return {};
  try {
    return JSON.parse(answer.text);
  } catch {
    return answer.text;
  }
}

// ---------------------------------------------------------------------------
// Sector-link SSH tunnel

function parseSshDestination(target: string): { host: string; port?: string } {
  const clean = target.replace(/^ssh:\/\//, "");
  const m = /^(.+):(\d+)$/.exec(clean);
  if (m) return { host: m[1] as string, port: m[2] as string };
  return { host: clean };
}

/** The ssh command that forwards a free local port to Hindsight on the Mac Sector. */
export function hindsightTunnelArgv(
  target: string,
  localPort: number,
  remote: { host: string; port: number },
  program = "ssh",
): string[] {
  const { host, port } = parseSshDestination(target);
  return [
    program,
    "-N",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    "ServerAliveInterval=15",
    "-o",
    "ConnectTimeout=15",
    ...(port === undefined ? [] : ["-p", port]),
    "-L",
    `127.0.0.1:${localPort}:${remote.host}:${remote.port}`,
    ...sshDestinationArgs(host),
  ];
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const c = connect({ host: "127.0.0.1", port });
    c.once("connect", () => {
      c.destroy();
      resolve(true);
    });
    c.once("error", () => resolve(false));
  });
}

/** Open an `ssh -N -L` tunnel to the Sector hosting Hindsight; lives until `close()`. */
export const openHindsightSshTunnel: OpenTunnel = async (target, remote, o) => {
  const port = await freePort();
  const [program, ...rest] = hindsightTunnelArgv(
    target,
    port,
    remote,
    o.sshProgram ?? "ssh",
  );
  const child = spawn(program as string, rest, {
    stdio: ["ignore", "ignore", "pipe"],
    windowsHide: true,
  });
  let stderr = "";
  let gone: string | undefined;
  child.stderr?.on("data", (d: Buffer) => {
    stderr += d.toString("utf8");
  });
  child.once("error", (e) => {
    gone = e.message;
  });
  child.once("exit", (code) => {
    gone = `ssh exited ${code}`;
  });
  const close = () => {
    if (!child.killed) child.kill();
  };
  const until = Date.now() + (o.timeoutMs ?? 15_000);
  while (Date.now() < until) {
    if (gone !== undefined) break;
    if (await accepts(port)) return { base: `http://127.0.0.1:${port}`, close };
    await sleep(100);
  }
  close();
  throw new HindsightUnreachable(
    `no ssh connection to ${target}: ${gone ?? "timed out"}${stderr.trim() === "" ? "" : ` (${stderr.trim().split(/\r?\n/)[0]})`}`,
  );
};

function readRosterTarget(
  sector: string,
  o: HindsightOptions,
): string | undefined {
  const file = joinPath(native(), getFleetHome(o), ROSTER_FILE);
  if (!existsSync(file)) return undefined;
  try {
    const roster = JSON.parse(readFileSync(file, "utf8")) as Partial<Roster>;
    const members = Array.isArray(roster.members) ? roster.members : [];
    const want = sector.toLowerCase();
    const match =
      members.find((m) => !m.removed && m.name.toLowerCase() === want) ??
      (want === "macos"
        ? members.find((m) => !m.removed && /mac/i.test(m.name))
        : undefined);
    if (!match?.reach) return undefined;
    const reaches = Object.values(match.reach)
      .filter((r) => !r.via && typeof r.target === "string" && r.target !== "")
      .sort((a, b) => (b.at_ms ?? 0) - (a.at_ms ?? 0));
    const nonLoopback = reaches.find(
      (r) => !/^(?:ssh:\/\/)?(?:[^@]+@)?(127\.|localhost|::1)/i.test(r.target),
    );
    return (nonLoopback ?? reaches[0])?.target;
  } catch {
    return undefined;
  }
}

async function resolveCoreTarget(
  sector: string,
  o: HindsightOptions,
): Promise<string | undefined> {
  let session: HcSession | undefined;
  try {
    session = await (o.connect ?? connectHc)({
      timeoutMs: 3000,
      ...o.connectOptions,
    });
    const client = createHcClient(session);
    await client.hello();
    const { machines } = await client.call("machine.list", {});
    const want = sector.toLowerCase();
    const m =
      machines.find((x) => x.name.toLowerCase() === want) ??
      (want === "macos"
        ? machines.find((x) => /mac/i.test(x.name))
        : undefined);
    if (typeof m?.target === "string" && m.target !== "") return m.target;
  } catch {
    // core not running or unreachable; fall back to roster / alias
  } finally {
    session?.close();
  }
  return undefined;
}

/** Resolve a Sector name to an SSH destination (alias, `user@host`, roster reach, or core target). */
export async function resolveSectorSshTarget(
  sector: string,
  o: HindsightOptions = {},
): Promise<string> {
  if (o.sshTarget !== undefined && o.sshTarget.trim() !== "")
    return o.sshTarget.trim();
  if (o.resolveSectorHost !== undefined) return o.resolveSectorHost(sector);
  if (sector.includes("@")) return sector;
  if (sshHasAlias(sector)) return sector;
  const fromCore = await resolveCoreTarget(sector, o);
  if (fromCore !== undefined) return fromCore;
  const fromRoster = readRosterTarget(sector, o);
  if (fromRoster !== undefined) return fromRoster;
  return sector;
}

// ---------------------------------------------------------------------------
// Hindsight handle

export interface HindsightHandle {
  base: string;
  bank: string;
  route: "local" | "tunnel";
  health(): Promise<HindsightHealth>;
  ensureBank(bank?: string): Promise<void>;
  retain(items: HindsightMemoryItem[], bank?: string): Promise<unknown>;
  recall(
    query: string,
    opts?: {
      bank?: string;
      tags?: string[];
      tagsMatch?: "any" | "all" | "any_strict" | "all_strict" | "exact";
      budget?: "low" | "mid" | "high";
      maxTokens?: number;
    },
  ): Promise<HindsightRecallResponse>;
  listDocuments(opts?: {
    bank?: string;
    limit?: number;
    offset?: number;
  }): Promise<HindsightListDocumentsResponse>;
  deleteDocument(documentId: string, bank?: string): Promise<void>;
  close(): void;
}

async function resolveToken(
  cfg: HindsightConfig,
  o: HindsightOptions,
): Promise<string | undefined> {
  if (o.token !== undefined) return o.token;
  if (cfg.token_secret === undefined) return undefined;
  try {
    return await readSecret(cfg.token_secret, o);
  } catch {
    return undefined;
  }
}

function buildHandle(
  base: string,
  bank: string,
  token: string | undefined,
  route: "local" | "tunnel",
  close: () => void,
  timeoutMs: number,
  retainTimeoutMs: number,
): HindsightHandle {
  const root = base.replace(/\/+$/, "");
  const headers = authHeaders(token);
  const ensured = new Set<string>();
  return {
    base: root,
    bank,
    route,
    close,
    async health(): Promise<HindsightHealth> {
      try {
        const ans = await httpCall(
          "GET",
          `${root}/health`,
          undefined,
          headers,
          Math.min(timeoutMs, 5000),
        );
        if (ans.status >= 200 && ans.status < 300) {
          let body: unknown = ans.text;
          try {
            body = JSON.parse(ans.text);
          } catch {
            // plain text health response
          }
          return { reachable: true, status: ans.status, body };
        }
        return {
          reachable: false,
          status: ans.status,
          reason: `HTTP ${ans.status}`,
        };
      } catch (e) {
        return {
          reachable: false,
          reason: e instanceof Error ? e.message : String(e),
        };
      }
    },
    async ensureBank(targetBank = bank): Promise<void> {
      if (ensured.has(targetBank)) return;
      const ans = await httpCall(
        "PUT",
        `${root}/v1/default/banks/${encodeURIComponent(targetBank)}`,
        JSON.stringify({
          retain_extraction_mode: "verbatim",
          enable_observations: false,
        }),
        headers,
        timeoutMs,
      );
      checkHttpAnswer(ans, `ensureBank(${targetBank})`);
      ensured.add(targetBank);
    },
    async retain(
      items: HindsightMemoryItem[],
      targetBank = bank,
    ): Promise<unknown> {
      await this.ensureBank(targetBank);
      const ans = await httpCall(
        "POST",
        `${root}/v1/default/banks/${encodeURIComponent(targetBank)}/memories`,
        JSON.stringify({ items, async: false }),
        headers,
        retainTimeoutMs,
      );
      return checkHttpAnswer(ans, `retain(${targetBank})`);
    },
    async recall(query, opts = {}): Promise<HindsightRecallResponse> {
      const targetBank = opts.bank ?? bank;
      const payload: Record<string, unknown> = { query };
      if (opts.tags !== undefined && opts.tags.length > 0) {
        payload.tags = opts.tags;
        payload.tags_match = opts.tagsMatch ?? "any_strict";
      }
      if (opts.budget !== undefined) payload.budget = opts.budget;
      if (opts.maxTokens !== undefined) payload.max_tokens = opts.maxTokens;
      const ans = await httpCall(
        "POST",
        `${root}/v1/default/banks/${encodeURIComponent(targetBank)}/memories/recall`,
        JSON.stringify(payload),
        headers,
        timeoutMs,
      );
      if (ans.status === 404) return { results: [] };
      const parsed = checkHttpAnswer(ans, `recall(${targetBank})`) as
        | Partial<HindsightRecallResponse>
        | undefined;
      return { results: Array.isArray(parsed?.results) ? parsed.results : [] };
    },
    async listDocuments(opts = {}): Promise<HindsightListDocumentsResponse> {
      const targetBank = opts.bank ?? bank;
      const params = new URLSearchParams();
      if (opts.limit !== undefined) params.set("limit", String(opts.limit));
      if (opts.offset !== undefined) params.set("offset", String(opts.offset));
      const qs = params.toString();
      const ans = await httpCall(
        "GET",
        `${root}/v1/default/banks/${encodeURIComponent(targetBank)}/documents${qs ? `?${qs}` : ""}`,
        undefined,
        headers,
        timeoutMs,
      );
      if (ans.status === 404)
        return { items: [], total: 0, limit: opts.limit ?? 100, offset: 0 };
      const parsed = checkHttpAnswer(ans, `listDocuments(${targetBank})`) as
        | Partial<HindsightListDocumentsResponse>
        | undefined;
      return {
        items: Array.isArray(parsed?.items) ? parsed.items : [],
        total: typeof parsed?.total === "number" ? parsed.total : 0,
        limit: typeof parsed?.limit === "number" ? parsed.limit : 100,
        offset: typeof parsed?.offset === "number" ? parsed.offset : 0,
      };
    },
    async deleteDocument(documentId: string, targetBank = bank): Promise<void> {
      const ans = await httpCall(
        "DELETE",
        `${root}/v1/default/banks/${encodeURIComponent(targetBank)}/documents/${encodeURIComponent(documentId)}`,
        undefined,
        headers,
        timeoutMs,
      );
      checkHttpAnswer(ans, `deleteDocument(${targetBank}/${documentId})`, true);
    },
  };
}

/**
 * Open a connection to Hindsight: directly on its host Sector (the Mac), or over an SSH tunnel
 * across the Sector link from the PC / ROG. Always call `close()` when done (or use `withHindsight`).
 */
export async function openHindsight(
  o: HindsightOptions = {},
): Promise<HindsightHandle> {
  if (o.handle !== undefined) return o.handle;
  const cfg = readHindsightConfig(o);
  const timeoutMs = o.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retainTimeoutMs = o.retainTimeoutMs ?? RETAIN_TIMEOUT_MS;
  const token = await resolveToken(cfg, o);
  if (isHindsightLocal(cfg, o)) {
    return buildHandle(
      cfg.address,
      cfg.bank,
      token,
      "local",
      () => {},
      timeoutMs,
      retainTimeoutMs,
    );
  }
  const target = await resolveSectorSshTarget(cfg.sector, o);
  const u = new URL(cfg.address);
  const tunnel: Tunnel = await (o.openTunnel ?? openHindsightSshTunnel)(
    target,
    {
      host: u.hostname === "localhost" ? "127.0.0.1" : u.hostname,
      port: Number(u.port || (u.protocol === "https:" ? 443 : 80)),
    },
    { sshProgram: o.sshProgram, timeoutMs },
  );
  return buildHandle(
    tunnel.base,
    cfg.bank,
    token,
    "tunnel",
    tunnel.close,
    timeoutMs,
    retainTimeoutMs,
  );
}

/** Run `fn` with an open Hindsight handle and close it afterwards. */
export async function withHindsight<T>(
  o: HindsightOptions,
  fn: (h: HindsightHandle) => Promise<T>,
): Promise<T> {
  const handle = await openHindsight(o);
  const own = o.handle === undefined;
  try {
    return await fn(handle);
  } finally {
    if (own) handle.close();
  }
}

// ---------------------------------------------------------------------------
// Offline queue

export type HindsightQueueEntry =
  | {
      v: 1;
      id: string;
      ts: string;
      op: "retain";
      bank: string;
      item: HindsightMemoryItem;
    }
  | {
      v: 1;
      id: string;
      ts: string;
      op: "delete";
      bank: string;
      document_id: string;
    };

export function hindsightQueuePath(o: FleetHomeOptions = {}): string {
  return joinPath(native(), getFleetHome(o), "ledger", HINDSIGHT_QUEUE_FILE);
}

function hindsightRejectedPath(o: FleetHomeOptions = {}): string {
  return joinPath(native(), getFleetHome(o), "ledger", HINDSIGHT_REJECTED_FILE);
}

function parseQueueFile(file: string): HindsightQueueEntry[] {
  if (!existsSync(file)) return [];
  const out: HindsightQueueEntry[] = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      const e = JSON.parse(line) as HindsightQueueEntry;
      if (
        e.v === 1 &&
        typeof e.id === "string" &&
        (e.op === "retain" || e.op === "delete")
      )
        out.push(e);
    } catch {
      // ignore half-written last line
    }
  }
  return out;
}

function writeQueueFile(file: string, entries: HindsightQueueEntry[]): void {
  mkdirSync(joinPath(native(), file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  renameSync(tmp, file);
}

/** Queued Hindsight operations waiting to be sent, oldest first. */
export function readHindsightQueue(
  o: FleetHomeOptions = {},
): HindsightQueueEntry[] {
  return parseQueueFile(hindsightQueuePath(o));
}

/** Add a retain operation to the offline queue on disk before sending. */
export async function enqueueHindsightRetain(
  item: HindsightMemoryItem,
  o: HindsightOptions = {},
): Promise<HindsightQueueEntry> {
  if (typeof item.content !== "string" || item.content.trim() === "")
    throw new HindsightError("Hindsight retain item needs non-empty content");
  const cfg = readHindsightConfig(o);
  const entry: HindsightQueueEntry = {
    v: 1,
    id: randomUUID(),
    ts: new Date().toISOString(),
    op: "retain",
    bank: cfg.bank,
    item,
  };
  const file = hindsightQueuePath(o);
  await withLedgerLock(file, {}, () => {
    writeQueueFile(file, [...parseQueueFile(file), entry]);
  });
  return entry;
}

/** Add a document delete operation to the offline queue on disk before sending. */
export async function enqueueHindsightDelete(
  documentId: string,
  o: HindsightOptions = {},
): Promise<HindsightQueueEntry> {
  if (typeof documentId !== "string" || documentId.trim() === "")
    throw new HindsightError("Hindsight delete needs a document id");
  const cfg = readHindsightConfig(o);
  const entry: HindsightQueueEntry = {
    v: 1,
    id: randomUUID(),
    ts: new Date().toISOString(),
    op: "delete",
    bank: cfg.bank,
    document_id: documentId,
  };
  const file = hindsightQueuePath(o);
  await withLedgerLock(file, {}, () => {
    writeQueueFile(file, [...parseQueueFile(file), entry]);
  });
  return entry;
}

export interface HindsightFlushResult {
  sent: string[];
  rejected: { id: string; reason: string }[];
  waiting: number;
  stopped?: string;
}

/**
 * Drain the Hindsight offline queue in order. Stops at the first entry that fails because
 * Hindsight is unreachable or refuses authorization (leaving remaining entries queued in order).
 * Malformed 4xx entries are moved to `hindsight-queue-rejected.jsonl` so they never block later items.
 */
export async function flushHindsightQueue(
  o: HindsightOptions = {},
): Promise<HindsightFlushResult> {
  const file = hindsightQueuePath(o);
  const queued = readHindsightQueue(o);
  if (queued.length === 0) return { sent: [], rejected: [], waiting: 0 };
  const release = takeLock(`${file}.flush.lock`, FLUSH_STALE_MS);
  if (release === undefined)
    return {
      sent: [],
      rejected: [],
      waiting: readHindsightQueue(o).length,
      stopped: "another process is sending the Hindsight queue",
    };
  const result: HindsightFlushResult = { sent: [], rejected: [], waiting: 0 };
  let handle = o.handle;
  const own = handle === undefined;
  try {
    try {
      handle ??= await openHindsight(o);
    } catch (e) {
      if (e instanceof HindsightUnreachable) {
        result.stopped = e.message;
        return { ...result, waiting: readHindsightQueue(o).length };
      }
      throw e;
    }
    for (;;) {
      const e = readHindsightQueue(o)[0];
      if (e === undefined) break;
      try {
        if (e.op === "retain") {
          await handle.retain([e.item], e.bank);
        } else {
          await handle.deleteDocument(e.document_id, e.bank);
        }
        result.sent.push(e.id);
      } catch (err) {
        if (
          err instanceof HindsightRefused &&
          !/authorization/i.test(err.message)
        ) {
          const rf = hindsightRejectedPath(o);
          mkdirSync(joinPath(native(), rf, ".."), { recursive: true });
          refuseRealWrite(rf, "the real fleet home");
          writeFileSync(
            rf,
            `${JSON.stringify({ ...e, reason: err.message })}\n`,
            { flag: "a" },
          );
          result.rejected.push({ id: e.id, reason: err.message });
        } else {
          result.stopped = err instanceof Error ? err.message : String(err);
          break;
        }
      }
      await withLedgerLock(file, {}, () => {
        writeQueueFile(
          file,
          parseQueueFile(file).filter((x) => x.id !== e.id),
        );
      });
    }
  } finally {
    if (own) handle?.close();
    release();
  }
  result.waiting = readHindsightQueue(o).length;
  return result;
}

export interface HindsightSyncOutcome {
  id: string;
  /** True when Hindsight took it immediately; false when it remains queued for retry. */
  sent: boolean;
  waiting: number;
  stopped?: string;
}

/** Retain one item in Hindsight: written to the offline queue first, sent immediately if reachable. */
export async function retainWithQueue(
  item: HindsightMemoryItem,
  o: HindsightOptions = {},
): Promise<HindsightSyncOutcome> {
  const entry = await enqueueHindsightRetain(item, o);
  const r = await flushHindsightQueue(o);
  const sent = r.sent.includes(entry.id);
  const rej = r.rejected.find((x) => x.id === entry.id);
  if (rej !== undefined) throw new HindsightRefused(rej.reason);
  return {
    id: entry.id,
    sent,
    waiting: r.waiting,
    ...(r.stopped === undefined || sent ? {} : { stopped: r.stopped }),
  };
}

/** Delete one document in Hindsight: queued first, sent immediately if reachable. */
export async function deleteWithQueue(
  documentId: string,
  o: HindsightOptions = {},
): Promise<HindsightSyncOutcome> {
  const entry = await enqueueHindsightDelete(documentId, o);
  const r = await flushHindsightQueue(o);
  const sent = r.sent.includes(entry.id);
  const rej = r.rejected.find((x) => x.id === entry.id);
  if (rej !== undefined) throw new HindsightRefused(rej.reason);
  return {
    id: entry.id,
    sent,
    waiting: r.waiting,
    ...(r.stopped === undefined || sent ? {} : { stopped: r.stopped }),
  };
}

/** Recall memories from Hindsight for a query. */
export function recallFromHindsight(
  query: string,
  o: HindsightOptions & {
    tags?: string[];
    tagsMatch?: "any" | "all" | "any_strict" | "all_strict" | "exact";
    budget?: "low" | "mid" | "high";
    maxTokens?: number;
  } = {},
): Promise<HindsightRecallResponse> {
  return withHindsight(o, (h) =>
    h.recall(query, {
      bank: o.bank,
      tags: o.tags,
      tagsMatch: o.tagsMatch,
      budget: o.budget,
      maxTokens: o.maxTokens,
    }),
  );
}

/** List documents stored in Hindsight's lessons bank. */
export function listHindsightDocuments(
  o: HindsightOptions & { limit?: number; offset?: number } = {},
): Promise<HindsightListDocumentsResponse> {
  return withHindsight(o, (h) =>
    h.listDocuments({ bank: o.bank, limit: o.limit, offset: o.offset }),
  );
}
