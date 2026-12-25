// Memory Alpha from every fleet (plan task 116): reach the one hub from a Sector that does not
// host it, by MemPalace's own remote route (a JSON-RPC POST to `/mcp` with a bearer token), and
// queue what a fleet files while the hub cannot be reached. Two routes, chosen in the fleet's
// settings (`memory_alpha.route`), the first being the default:
//   tunnel  the hub stays on its loopback address and an `ssh -L` forward to the hub's Sector
//           (the same ssh host entry herdr-core uses for that Sector) carries the traffic;
//   tls     the hub listens on a network address with TLS (`mempalace serve --tls-cert/--tls-key`)
//           and this fleet reaches that https address directly, trusting a given CA file.
// The queue is `<fleet home>/ledger/memory-queue.jsonl`: one JSON line per entry, written before
// anything is sent, sent in order when the hub answers, removed only once the hub took it.
// Standard library only; no shell, every path from the path module.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type FleetSettings,
  getFleetHome,
  readFleetSettings,
  writeFleetSettings,
} from "./fleet-home.ts";
import { withLedgerLock } from "./ledger.ts";
import {
  HUB_PORT,
  isDesignatedHere,
  MemoryError,
  type MemoryOptions,
  readRecord,
} from "./memory-alpha.ts";
import { joinPath, type Platform } from "./paths.ts";
import { readSecret, type SecretBackend } from "./secret-store.ts";
import { sshDestinationArgs } from "./ssh-target.ts";
import { refuseRealWrite } from "./test-guard.ts";

/** The hub did not answer (nothing listening, timed out, tunnel down): what is filed is kept. */
export class HubUnreachable extends MemoryError {}
/** The hub answered and said no (bad token, bad certificate, a rejected call). */
export class HubRefused extends MemoryError {}

export type RouteMode = "tunnel" | "tls";
/** The route a fleet uses when its settings name none: the hub on loopback behind an ssh forward. */
export const DEFAULT_ROUTE_MODE: RouteMode = "tunnel";
export const DEFAULT_TOKEN_SECRET = "memory-alpha-token";
export const QUEUE_FILE = "memory-queue.jsonl";
export const FILING_HOLD_FILE = "memory-filing-hold.json";
const FLUSH_STALE_MS = 10 * 60_000;
export const REJECTED_FILE = "memory-queue-rejected.jsonl";

export interface RouteRecord {
  mode: RouteMode;
  /** tunnel: the hub's address as its own Sector sees it; tls: the https address. */
  address?: string;
  /** A PEM file the hub's certificate chains to (a private CA or the self-signed certificate). */
  ca_file?: string;
  /** Name of the secret holding the bearer token (default `memory-alpha-token`). */
  token_secret?: string;
}

export interface Route {
  mode: RouteMode;
  address: string;
  ca_file?: string;
  token_secret: string;
  /** True when nothing in the settings named the route and the default applies. */
  default: boolean;
}

export interface RemoteOptions extends MemoryOptions {
  /** A bearer token to use instead of the secret store's (tests). */
  token?: string;
  backend?: SecretBackend;
  timeoutMs?: number;
  openTunnel?: OpenTunnel;
  /** The platform's ssh program; default `ssh`. */
  sshProgram?: string;
}

function native(): { platform: Platform } {
  return { platform: process.platform as Platform };
}

/** The route this fleet uses, from its settings, with the defaults filled in. */
export function readRoute(o: MemoryOptions = {}): Route {
  const rec = readRecord(o) as { route?: Partial<RouteRecord> };
  const r = rec.route;
  const mode: RouteMode = r?.mode === "tls" ? "tls" : DEFAULT_ROUTE_MODE;
  return {
    mode,
    address: r?.address ?? `http://127.0.0.1:${HUB_PORT}`,
    ...(r?.ca_file === undefined ? {} : { ca_file: r.ca_file }),
    token_secret: r?.token_secret ?? DEFAULT_TOKEN_SECRET,
    default: r?.mode === undefined,
  };
}

/** Record the route in this fleet's settings. TLS needs an https address; a tunnel a loopback one. */
export function setRoute(route: RouteRecord, o: MemoryOptions = {}): Route {
  if (route.mode !== "tunnel" && route.mode !== "tls")
    throw new MemoryError("route must be tunnel or tls");
  if (route.address !== undefined) {
    let u: URL;
    try {
      u = new URL(route.address);
    } catch {
      throw new MemoryError(`not an address: ${route.address}`);
    }
    if (route.mode === "tls" && u.protocol !== "https:")
      throw new MemoryError("the tls route needs an https:// address");
    if (route.mode === "tunnel" && u.protocol !== "http:")
      throw new MemoryError(
        "the tunnel route keeps the hub on loopback: use an http://127.0.0.1:<port> address",
      );
  } else if (route.mode === "tls")
    throw new MemoryError(
      "the tls route needs --address https://<host>:<port>",
    );
  const home = getFleetHome(o);
  const s = readFleetSettings(home);
  if (s === null)
    throw new MemoryError(
      "no fleet settings yet: run fleetctl memory designate",
    );
  const rec = (s.memory_alpha ?? {}) as Record<string, unknown>;
  const clean: RouteRecord = {
    mode: route.mode,
    ...(route.address === undefined ? {} : { address: route.address }),
    ...(route.ca_file === undefined ? {} : { ca_file: route.ca_file }),
    ...(route.token_secret === undefined
      ? {}
      : { token_secret: route.token_secret }),
  };
  const next: FleetSettings = {
    ...s,
    memory_alpha: { ...rec, route: clean },
  };
  writeFleetSettings(home, next);
  return readRoute(o);
}

// ---------------------------------------------------------------------------
// One JSON-RPC call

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

function postJson(
  url: string,
  body: string,
  headers: Record<string, string>,
  o: { timeoutMs: number; ca?: string },
): Promise<HttpAnswer> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const send = u.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(
      u,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(body)),
          ...headers,
        },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      },
      (res) => {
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
            new HubUnreachable(`the hub's answer was cut off: ${e.message}`),
          ),
        );
      },
    );
    req.setTimeout(o.timeoutMs, () => {
      req.destroy(new Error("timed out"));
    });
    req.on("error", (e: NodeJS.ErrnoException) => {
      const code = e.code ?? "";
      if (UNREACHABLE_CODES.has(code) || e.message === "timed out")
        reject(new HubUnreachable(`the hub did not answer: ${e.message}`));
      else reject(new HubRefused(`the hub could not be trusted: ${e.message}`));
    });
    req.end(body);
  });
}

let rpcId = 0;

/**
 * Call one MemPalace tool on the hub at `base` (`http(s)://host:port`) with a bearer token.
 * Returns the tool's result, parsed from its text content when that is JSON.
 */
export async function callHub(
  base: string,
  tool: string,
  args: Record<string, unknown>,
  o: { token?: string; timeoutMs?: number; ca?: string } = {},
): Promise<unknown> {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id: ++rpcId,
    method: "tools/call",
    params: { name: tool, arguments: args },
  });
  const answer = await postJson(
    `${base.replace(/\/+$/, "")}/mcp`,
    body,
    o.token === undefined ? {} : { Authorization: `Bearer ${o.token}` },
    { timeoutMs: o.timeoutMs ?? 30_000, ca: o.ca },
  );
  if (answer.status === 401 || answer.status === 403)
    throw new HubRefused(
      `the hub refused the bearer token (HTTP ${answer.status})`,
    );
  if (answer.status >= 500 || answer.status === 0)
    throw new HubUnreachable(`the hub is not serving (HTTP ${answer.status})`);
  if (answer.status < 200 || answer.status >= 300)
    throw new HubRefused(`the hub answered HTTP ${answer.status}`);
  let msg: {
    result?: { content?: { text?: string }[]; isError?: boolean };
    error?: { message?: string };
  };
  try {
    msg = JSON.parse(answer.text);
  } catch {
    throw new HubRefused("the hub's answer is not JSON-RPC");
  }
  if (msg.error !== undefined)
    throw new HubRefused(
      `the hub rejected ${tool}: ${msg.error.message ?? "error"}`,
    );
  const text = msg.result?.content?.[0]?.text;
  if (text === undefined) return msg.result;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ---------------------------------------------------------------------------
// The tunnel

export interface Tunnel {
  /** The loopback address on this machine that now reaches the hub. */
  base: string;
  close(): void;
}
export type OpenTunnel = (
  sector: string,
  remote: { host: string; port: number },
  o: { sshProgram?: string; timeoutMs?: number },
) => Promise<Tunnel>;

/** The ssh command that forwards a free local port to the hub's loopback port on the Sector. */
export function sshTunnelArgv(
  sector: string,
  localPort: number,
  remote: { host: string; port: number },
  program = "ssh",
): string[] {
  return [
    program,
    "-N",
    "-o",
    "ExitOnForwardFailure=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    "ServerAliveInterval=15",
    "-L",
    `127.0.0.1:${localPort}:${remote.host}:${remote.port}`,
    ...sshDestinationArgs(sector),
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

/** Open the ssh forward as a child process; it lives until `close`. */
export const openSshTunnel: OpenTunnel = async (sector, remote, o) => {
  const port = await freePort();
  const [program, ...rest] = sshTunnelArgv(
    sector,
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
  throw new HubUnreachable(
    `no ssh connection to ${sector}: ${gone ?? "timed out"}${stderr.trim() === "" ? "" : ` (${stderr.trim().split(/\r?\n/)[0]})`}`,
  );
};

// ---------------------------------------------------------------------------
// The hub, from here

export interface HubHandle {
  base: string;
  token?: string;
  ca?: string;
  route: "local" | RouteMode;
  call(tool: string, args: Record<string, unknown>): Promise<unknown>;
  close(): void;
}

async function tokenFor(
  name: string,
  required: boolean,
  o: RemoteOptions,
): Promise<string | undefined> {
  if (o.token !== undefined) return o.token;
  try {
    return await readSecret(name, o);
  } catch (e) {
    if (!required) return undefined;
    throw new MemoryError(
      `no bearer token for Memory Alpha: store it with fleetctl secret set ${name} - (${e instanceof Error ? e.message : String(e)})`,
    );
  }
}

/**
 * Reach the hub: directly on the designated Sector, through the ssh forward (the default route)
 * from another Sector, or at its https address. Always close the handle.
 */
export async function openHub(o: RemoteOptions = {}): Promise<HubHandle> {
  const route = readRoute(o);
  const timeoutMs = o.timeoutMs ?? 30_000;
  if (isDesignatedHere(o)) {
    const hub = readRecord(o).hub;
    if (hub === undefined)
      throw new HubUnreachable(
        "no hub is recorded on this Sector: start it with fleetctl memory hub start",
      );
    const base = hub.address;
    const token = await tokenFor(route.token_secret, false, o);
    return handle(base, token, undefined, "local", () => {}, timeoutMs);
  }
  const token = await tokenFor(route.token_secret, true, o);
  if (route.mode === "tls") {
    let ca: string | undefined;
    if (route.ca_file !== undefined) {
      try {
        ca = readFileSync(route.ca_file, "utf8");
      } catch {
        throw new MemoryError(`cannot read the CA file ${route.ca_file}`);
      }
    }
    return handle(route.address, token, ca, "tls", () => {}, timeoutMs);
  }
  const sector = (readFleetSettings(getFleetHome(o)) ?? undefined)
    ?.memory_alpha_sector;
  if (sector === undefined) throw new MemoryError("no designated Sector");
  const u = new URL(route.address);
  const tunnel = await (o.openTunnel ?? openSshTunnel)(
    sector,
    {
      host: u.hostname === "localhost" ? "127.0.0.1" : u.hostname,
      port: Number(u.port || 80),
    },
    { sshProgram: o.sshProgram },
  );
  return handle(
    tunnel.base,
    token,
    undefined,
    "tunnel",
    tunnel.close,
    timeoutMs,
  );
}

function handle(
  base: string,
  token: string | undefined,
  ca: string | undefined,
  route: HubHandle["route"],
  close: () => void,
  timeoutMs: number,
): HubHandle {
  return {
    base,
    token,
    ca,
    route,
    close,
    call: (tool, args) => callHub(base, tool, args, { token, ca, timeoutMs }),
  };
}

/** Run `fn` with a hub handle and close it after. */
export async function withHub<T>(
  o: RemoteOptions,
  fn: (hub: HubHandle) => Promise<T>,
): Promise<T> {
  const hub = await openHub(o);
  try {
    return await fn(hub);
  } finally {
    hub.close();
  }
}

/** The Subspace Sitrep: the hub's own status report (`mempalace_status`). */
export function subspaceSitrep(o: RemoteOptions = {}): Promise<unknown> {
  return withHub(o, (h) => h.call("mempalace_status", {}));
}

/** Search Memory Alpha (`mempalace_search`). */
export function searchMemory(
  query: string,
  o: RemoteOptions & { limit?: number; wing?: string; room?: string } = {},
): Promise<unknown> {
  return withHub(o, (h) =>
    h.call("mempalace_search", {
      query,
      limit: o.limit ?? 5,
      ...(o.wing === undefined ? {} : { wing: o.wing }),
      ...(o.room === undefined ? {} : { room: o.room }),
    }),
  );
}

// ---------------------------------------------------------------------------
// The queue

export interface QueueEntry {
  v: 1;
  id: string;
  ts: string;
  tool: "mempalace_add_drawer";
  args: {
    wing: string;
    room: string;
    content: string;
    source_file?: string;
    added_by?: string;
  };
}

export function queuePath(o: MemoryOptions = {}): string {
  return joinPath(native(), getFleetHome(o), "ledger", QUEUE_FILE);
}

export interface FilingHold {
  reason: string;
  since: string;
  to?: string;
}

export function filingHoldPath(o: MemoryOptions = {}): string {
  return joinPath(native(), getFleetHome(o), "ledger", FILING_HOLD_FILE);
}

/** The active filing hold, when Memory Alpha is being moved and entries must queue. */
export function readFilingHold(o: MemoryOptions = {}): FilingHold | null {
  const file = filingHoldPath(o);
  if (!existsSync(file)) return null;
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as Partial<FilingHold>;
    if (typeof v.reason !== "string" || typeof v.since !== "string")
      return null;
    return {
      reason: v.reason,
      since: v.since,
      ...(typeof v.to === "string" ? { to: v.to } : {}),
    };
  } catch {
    return null;
  }
}

/** Hold filing in this fleet so new entries queue on disk instead of hitting the hub. */
export function holdFiling(
  reason: string,
  o: MemoryOptions & { to?: string } = {},
): FilingHold {
  const hold: FilingHold = {
    reason,
    since: new Date().toISOString(),
    ...(o.to === undefined ? {} : { to: o.to }),
  };
  const file = filingHoldPath(o);
  mkdirSync(joinPath(native(), file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify(hold)}\n`);
  renameSync(tmp, file);
  return hold;
}

/** Release the filing hold so queued entries can be sent to the hub. */
export function releaseFilingHold(o: MemoryOptions = {}): boolean {
  const file = filingHoldPath(o);
  if (!existsSync(file)) return false;
  try {
    unlinkSync(file);
    return true;
  } catch {
    return false;
  }
}

function rejectedPath(o: MemoryOptions): string {
  return joinPath(native(), getFleetHome(o), "ledger", REJECTED_FILE);
}

function parseLines(file: string): QueueEntry[] {
  if (!existsSync(file)) return [];
  const out: QueueEntry[] = [];
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      const e = JSON.parse(line) as QueueEntry;
      if (e.v === 1 && typeof e.id === "string") out.push(e);
    } catch {
      // a half-written last line is not an entry yet
    }
  }
  return out;
}

/** The entries waiting for the hub, oldest first. */
export function readQueue(o: MemoryOptions = {}): QueueEntry[] {
  return parseLines(queuePath(o));
}

function writeQueue(file: string, entries: QueueEntry[]): void {
  mkdirSync(joinPath(native(), file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  renameSync(tmp, file);
}

/** Add an entry to the end of the queue; it is on disk before anything is sent. */
export async function enqueue(
  args: QueueEntry["args"],
  o: MemoryOptions = {},
): Promise<QueueEntry> {
  for (const k of ["wing", "room", "content"] as const)
    if (typeof args[k] !== "string" || args[k].trim() === "")
      throw new MemoryError(`an entry needs a ${k}`);
  const entry: QueueEntry = {
    v: 1,
    id: randomUUID(),
    ts: new Date().toISOString(),
    tool: "mempalace_add_drawer",
    args: { added_by: "fleetctl", ...args },
  };
  const file = queuePath(o);
  await withLedgerLock(file, {}, () => {
    writeQueue(file, [...parseLines(file), entry]);
  });
  return entry;
}

export interface FlushResult {
  sent: string[];
  rejected: { id: string; reason: string }[];
  waiting: number;
  /** Why sending stopped before the queue was empty. */
  stopped?: string;
}

/**
 * Send the queue in order. Stops at the first entry the hub cannot take because it is away or
 * refuses the token (the rest wait, order kept); an entry the hub rejects for its own content is
 * moved to the rejected file so it cannot block those behind it.
 */
export async function flushQueue(
  o: RemoteOptions & { hub?: HubHandle } = {},
): Promise<FlushResult> {
  const file = queuePath(o);
  const queued = readQueue(o);
  if (queued.length === 0) return { sent: [], rejected: [], waiting: 0 };
  const hold = readFilingHold(o);
  if (hold !== null)
    return {
      sent: [],
      rejected: [],
      waiting: queued.length,
      stopped: hold.reason,
    };
  const release = takeFlushLock(file);
  if (release === undefined)
    return {
      sent: [],
      rejected: [],
      waiting: readQueue(o).length,
      stopped: "another process is sending the queue",
    };
  const result: FlushResult = { sent: [], rejected: [], waiting: 0 };
  let hub = o.hub;
  const own = hub === undefined;
  try {
    try {
      hub ??= await openHub(o);
    } catch (e) {
      if (e instanceof HubUnreachable) {
        result.stopped = e.message;
        return { ...result, waiting: readQueue(o).length };
      }
      throw e;
    }
    for (;;) {
      const e = readQueue(o)[0];
      if (e === undefined) break;
      try {
        await hub.call(e.tool, e.args);
        result.sent.push(e.id);
      } catch (err) {
        if (
          err instanceof HubRefused &&
          /rejected/.test(err.message) &&
          !/bearer token/.test(err.message)
        ) {
          const rf = rejectedPath(o);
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
      // Only this entry leaves the queue; entries filed meanwhile stay (re-read under the lock).
      await withLedgerLock(file, {}, () => {
        writeQueue(
          file,
          parseLines(file).filter((x) => x.id !== e.id),
        );
      });
    }
  } finally {
    if (own) hub?.close();
    release();
  }
  result.waiting = readQueue(o).length;
  return result;
}

/** One sender at a time: an exclusive-create lock file, taken over when its holder is long gone. */
function takeFlushLock(queue: string): (() => void) | undefined {
  return takeLock(`${queue}.flush.lock`, FLUSH_STALE_MS);
}

/** Take an exclusive-create lock file; undefined while someone younger than `staleMs` holds it. */
export function takeLock(
  lock: string,
  staleMs: number,
): (() => void) | undefined {
  mkdirSync(joinPath(native(), lock, ".."), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      refuseRealWrite(lock, "the real fleet home");
      const fd = openSync(lock, "wx");
      writeSync(fd, `${process.pid}\n`);
      closeSync(fd);
      return () => {
        try {
          unlinkSync(lock);
        } catch {
          // already gone
        }
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let age = 0;
      try {
        age = Date.now() - statSync(lock).mtimeMs;
      } catch {
        continue;
      }
      if (age < staleMs) return undefined;
      try {
        unlinkSync(lock);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

export interface FileOutcome {
  id: string;
  /** True when the hub took it now; false when it waits in the queue. */
  filed: boolean;
  waiting: number;
  stopped?: string;
}

/** File an entry in Memory Alpha: queued first, sent now if the hub answers. */
export async function fileEntry(
  args: QueueEntry["args"],
  o: RemoteOptions = {},
): Promise<FileOutcome> {
  const entry = await enqueue(args, o);
  const r = await flushQueue(o);
  const filed = r.sent.includes(entry.id);
  const rej = r.rejected.find((x) => x.id === entry.id);
  if (rej !== undefined) throw new HubRefused(rej.reason);
  return {
    id: entry.id,
    filed,
    waiting: r.waiting,
    ...(r.stopped === undefined || filed ? {} : { stopped: r.stopped }),
  };
}
