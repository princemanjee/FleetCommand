// `fleetctl dev gate 4` (plan task 92): the phase 4 gate as a command. It exercises routes,
// deflector-shield budgets, the oMLX inference provider, the Subspace Sitrep, report filing
// and concurrent writes from different Sectors — first with a Commander in this fleet using
// a shared StarFleet Command and Memory Alpha running in the other Sector, and again with
// this fleet on its own StarFleet Command.
//
// Everything runs against a private herdr-core (never the default session), throwaway git
// repository and fleet homes, an in-memory secret backend (never the OS keychain / Credential
// Manager), and local-port fakes standing in for StarFleet Command, oMLX and Memory Alpha.
// One PASS or FAIL line is printed per step, with no machine-specific paths on PASS lines
// and `git status --porcelain` checked empty on the Planetary Surface after repo steps.
// Standard library only; every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  connect,
  createServer as createTcpServer,
  type Server as TcpServer,
} from "node:net";
import {
  closeAgent,
  listAgents,
  SESSION_HEADER,
  SHIP_CLASSES,
  type ShipClass,
} from "../src/adapters.ts";
import { readBridgeLog } from "../src/bridge-log.ts";
import { runBriefCommand } from "../src/brief.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { readFleetSettings, writeFleetSettings } from "../src/fleet-home.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import { connectHc, type HcSession } from "../src/herdr/transport.ts";
import { listInbox } from "../src/inbox.ts";
import {
  LABEL_ROUTE,
  LABEL_ROUTE_KEY,
  makeRouting,
  taskUsage,
} from "../src/launch-route.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { resolveRank } from "../src/local-models.ts";
import {
  claimWriter,
  designate,
  MemoryError,
  startHub,
} from "../src/memory-alpha.ts";
import {
  fileTaskReport,
  reportFiler,
  searchStarSector,
  spacedockNameOf,
} from "../src/memory-filing.ts";
import {
  type OpenTunnel,
  fileEntry as remoteFileEntry,
  searchMemory,
  setRoute,
  subspaceSitrep,
} from "../src/memory-remote.ts";
import {
  fsIsFile,
  joinPath,
  type Platform,
  resolveProgram,
} from "../src/paths.ts";
import { readPlan } from "../src/plan-store.ts";
import { addProvider, probeProvider } from "../src/providers.ts";
import {
  ROLE_VALUE,
  runRouteCommand,
  TUNNEL_PORT_LABEL,
  TUNNEL_SERVICE_LABEL,
} from "../src/route.ts";
import { keyName, keySecretName, syncRoutes } from "../src/route-sync.ts";
import { scratchDir } from "../src/scratch.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";
import { selfCommand } from "../src/self-command.ts";
import {
  applyShields,
  BUDGET_KIND,
  recordBudgetRefusal,
} from "../src/shield.ts";
import {
  estimateTokens,
  SITREP_BEGIN,
  SITREP_END,
  SITREP_EVENT,
} from "../src/sitrep.ts";
import { teardownTask } from "../src/teardown.ts";
import { otherSector, sectorOf } from "../src/verify-sectors.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import { firstLine, type GateCore, startCore } from "./dev-gate.ts";
import { commitGateWork } from "./gate-work.ts";

export const GATE4_USAGE = "Usage: fleetctl dev gate 4";

const PLATFORM = process.platform as Platform;
const PLAT = { platform: PLATFORM };
const THIS_SECTOR = sectorOf(PLATFORM) ?? "macos";
const OTHER_SECTOR = otherSector(THIS_SECTOR);
const OTHER_PLATFORM: Platform =
  OTHER_SECTOR === "windows" ? "win32" : "darwin";

const PLANET = "P1";
const STATION = "P1.SS1";
const SHIP = "P1.SS1.SH1";
const T1 = "P1.SS1.SH1.T1";
const T2 = "P1.SS1.SH1.T2";

const OMLX_MODEL = "qwen-gate";
const OMLX_KEY_NAME = "omlx-gate-key";
const OMLX_KEY_VALUE = "sk-omlx-gate-fake-0123456789";
const OMLX_ANSWER = "ready-from-omlx";
const HUB_TOKEN = "gate4-memory-hub-token";
const SITREP_TEXT =
  "Subspace Sitrep: Sector nominal; previous Commander verified conduits.\nAll decks clear.\n";
const REPORT_PHRASE = "subspace relay calibrated";

const SAMPLE_PLAN = {
  title: "Gate 4 sample",
  project: "gate4",
  labels: {
    epic: "Planet",
    feature: "Space Station",
    sprint: "Ship",
    task: "Task",
    item: "Target",
  },
  items: [
    {
      id: PLANET,
      level: "epic",
      parent: null,
      title: "Phase 4 Planet",
      status: "backlog",
      desc: "",
    },
    {
      id: STATION,
      level: "feature",
      parent: PLANET,
      title: "Routes and Memory",
      status: "backlog",
      desc: "",
    },
    {
      id: SHIP,
      level: "sprint",
      parent: STATION,
      title: "Gate 4 Ship",
      status: "backlog",
      desc: "",
    },
    {
      id: T1,
      level: "task",
      parent: SHIP,
      title: "Shared Sector turn",
      status: "backlog",
      desc: "Gate 4 task 1. Do not change anything.",
      ref: 1,
      after: [],
      priority: "normal",
    },
    {
      id: T2,
      level: "task",
      parent: SHIP,
      title: "Own Sector turn",
      status: "backlog",
      desc: "Gate 4 task 2. Do not change anything.",
      ref: 2,
      after: [],
      priority: "normal",
    },
    // Work already done, in a Ship of its own: a running project, which the plan gate lets go on (P30.SS1.SH1.T40).
    {
      id: `${STATION}.S0`,
      level: "sprint",
      parent: STATION,
      title: "Before the gate",
      status: "backlog",
      desc: "",
    },
    {
      id: `${STATION}.S0.T1`,
      level: "task",
      parent: `${STATION}.S0`,
      title: "Built before",
      status: "done",
      desc: "Done before the gate.",
      ref: 3,
      after: [],
      priority: "normal",
    },
  ],
};

// ---------------------------------------------------------------------------
// Routed stand-in harness (`fleetctl dev harness --routed`)

/**
 * Stand-in harness for gate 4: reports idle at once (OSC 7501), and when sent its
 * brief makes one authenticated, session-tagged POST to `ANTHROPIC_BASE_URL/v1/messages`
 * using the environment `routeLaunch` gave it, then reports done.
 */
export async function runRoutedStandInHarness(): Promise<number> {
  const osc = (s: string) => process.stdout.write(`\x1b]7501;${s}\x07`);
  process.stdout.write("fleetctl gate routed stand-in harness ready\n");
  osc("state=idle");
  if (process.stdin.isTTY) process.stdin.setRawMode(true);
  process.stdin.setEncoding("utf8");
  let acted = false;
  process.stdin.on("data", (chunk: string) => {
    if (!chunk.trim() || acted) return;
    acted = true;
    osc("state=working");
    setTimeout(async () => {
      try {
        const base = process.env.ANTHROPIC_BASE_URL;
        const token = process.env.ANTHROPIC_AUTH_TOKEN;
        if (base && token) {
          const headers: Record<string, string> = {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
          };
          for (const line of (process.env.ANTHROPIC_CUSTOM_HEADERS ?? "").split(
            /\r?\n/,
          )) {
            const i = line.indexOf(":");
            if (i > 0)
              headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
          }
          const res = await fetch(`${base.replace(/\/+$/, "")}/v1/messages`, {
            method: "POST",
            headers,
            body: JSON.stringify({
              model: "fleet-commander",
              messages: [{ role: "user", content: "ready" }],
            }),
            signal: AbortSignal.timeout(15_000),
          });
          await res.text().catch(() => "");
          process.stdout.write(`routed-status=${res.status}\n`);
        }
      } catch (e) {
        process.stdout.write(
          `routed-error=${e instanceof Error ? e.message : String(e)}\n`,
        );
      } finally {
        osc("state=done");
      }
    }, 150);
  });
  return new Promise<number>(() => {
    setInterval(() => {}, 1000);
  });
}

/** A Ship Class that runs the routed stand-in harness with Claude Code's routing adapter. */
export function routedStandInClass(): ShipClass {
  const [program, ...args] = [...selfCommand(), "dev", "harness", "--routed"];
  const claude = SHIP_CLASSES.find(
    (c) => c.name === "claude-code",
  ) as ShipClass;
  return {
    name: "gate-routed",
    description: "the gate's routed stand-in harness",
    program: program as string,
    args,
    modelFlag: "--model",
    cheapModel: "none",
    trustPrompts: [],
    routing: claude.routing,
  };
}

// ---------------------------------------------------------------------------
// In-memory secret store (never touches macOS Keychain or Windows Credential Manager)

class MemorySecretBackend implements SecretBackend {
  readonly values = new Map<string, string>();
  async set(k: { service: string; name: string }, v: string): Promise<void> {
    this.values.set(`${k.service}/${k.name}`, v);
  }
  async get(k: { service: string; name: string }): Promise<string | null> {
    return this.values.get(`${k.service}/${k.name}`) ?? null;
  }
  async remove(k: { service: string; name: string }): Promise<boolean> {
    return this.values.delete(`${k.service}/${k.name}`);
  }
  allSecrets(): string[] {
    return [...this.values.values()];
  }
}

// ---------------------------------------------------------------------------
// Local-port fakes: StarFleet Command, oMLX, Memory Alpha hub, TCP forwarder

interface ServedRequest {
  path: string;
  session: string | null;
  keyName: string | null;
  model: string | null;
  provider: string | null;
}

interface FakeKey {
  id: string;
  name: string;
  key: string;
  allowedModels: string[];
  expiresAt?: string;
}

interface FakeStarfleet {
  url: string;
  port: number;
  combos: { id: string; name: string; models: string[] }[];
  keys: Map<string, FakeKey>;
  budgets: Map<string, Record<string, number>>;
  spend: Map<string, number>;
  served: ServedRequest[];
  setOmlx(target: { v1Url: string; key: string }): void;
  close(): void;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

async function startFakeStarfleet(label: string): Promise<FakeStarfleet> {
  const combos: FakeStarfleet["combos"] = [];
  const keys = new Map<string, FakeKey>();
  const budgets = new Map<string, Record<string, number>>();
  const spend = new Map<string, number>();
  const served: ServedRequest[] = [];
  let omlx: { v1Url: string; key: string } | undefined;
  let seq = 0;

  const send = (res: ServerResponse, code: number, v: unknown) => {
    res.statusCode = code;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(v));
  };

  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    let data: Record<string, unknown> = {};
    if (raw.trim() !== "") {
      try {
        data = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        data = {};
      }
    }
    if (u.pathname === "/api/health" && req.method === "GET")
      return send(res, 200, { ok: true, label });
    if (u.pathname === "/api/combos" && req.method === "GET")
      return send(res, 200, { combos });
    if (u.pathname === "/api/combos" && req.method === "POST") {
      const c = {
        id: `c-${label}-${++seq}`,
        name: String(data.name ?? ""),
        models: Array.isArray(data.models) ? (data.models as string[]) : [],
      };
      combos.push(c);
      return send(res, 201, c);
    }
    if (u.pathname.startsWith("/api/combos/") && req.method === "PUT") {
      const id = decodeURIComponent(u.pathname.slice("/api/combos/".length));
      const c = combos.find((x) => x.id === id || x.name === id);
      if (c === undefined) return send(res, 404, {});
      if (Array.isArray(data.models)) c.models = data.models as string[];
      return send(res, 200, c);
    }
    if (u.pathname === "/api/keys" && req.method === "GET")
      return send(res, 200, {
        keys: [...keys.values()].map(({ key: _k, ...rest }) => rest),
      });
    if (u.pathname === "/api/keys" && req.method === "POST") {
      const k: FakeKey = {
        id: `k-${label}-${++seq}`,
        name: String(data.name ?? ""),
        key: `sk-gate4-${label}-${seq}-secret`,
        allowedModels: Array.isArray(data.allowedModels)
          ? (data.allowedModels as string[])
          : [],
        ...(typeof data.expiresAt === "string"
          ? { expiresAt: data.expiresAt }
          : {}),
      };
      keys.set(k.id, k);
      return send(res, 201, k);
    }
    if (u.pathname.startsWith("/api/keys/") && req.method === "PUT") {
      const id = decodeURIComponent(u.pathname.slice("/api/keys/".length));
      const k = [...keys.values()].find((x) => x.id === id || x.name === id);
      if (k === undefined) return send(res, 404, {});
      if (Array.isArray(data.allowedModels))
        k.allowedModels = data.allowedModels as string[];
      return send(res, 200, { id: k.id, name: k.name });
    }
    if (u.pathname === "/api/usage/budget" && req.method === "GET") {
      const b = budgets.get(u.searchParams.get("apiKeyId") ?? "");
      return send(res, 200, { budgets: b === undefined ? [] : [b] });
    }
    if (u.pathname === "/api/usage/budget" && req.method === "POST") {
      const id = String(data.apiKeyId ?? "");
      budgets.set(id, data as Record<string, number>);
      return send(res, 200, data);
    }
    if (u.pathname === "/api/usage/requests" && req.method === "GET") {
      const s = u.searchParams.get("session");
      const k = u.searchParams.get("key");
      const hit = served.filter(
        (r) =>
          (s === null || r.session === s) && (k === null || r.keyName === k),
      );
      return send(res, 200, { requests: hit });
    }
    if (
      (u.pathname === "/v1/messages" ||
        u.pathname === "/v1/responses" ||
        u.pathname === "/v1/chat/completions") &&
      req.method === "POST"
    ) {
      const model = typeof data.model === "string" ? data.model : null;
      // Forward oMLX provider requests to the local oMLX fake server.
      if (
        u.pathname === "/v1/chat/completions" &&
        model !== null &&
        model.startsWith("omlx/") &&
        omlx !== undefined
      ) {
        const up = await fetch(`${omlx.v1Url}/chat/completions`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${omlx.key}`,
          },
          body: JSON.stringify({
            ...data,
            model: model.slice("omlx/".length),
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const text = await up.text();
        served.push({
          path: u.pathname,
          session:
            (req.headers[SESSION_HEADER.toLowerCase()] as string) ?? null,
          keyName: null,
          model,
          provider: "omlx",
        });
        res.statusCode = up.status;
        res.setHeader("content-type", "application/json");
        res.end(text);
        return;
      }
      const token = String(req.headers.authorization ?? "").replace(
        /^Bearer /,
        "",
      );
      const k = [...keys.values()].find((x) => x.key === token);
      if (k === undefined) return send(res, 401, {});
      const spent = spend.get(k.id) ?? 0;
      const limit = budgets.get(k.id)?.dailyLimitUsd;
      if (limit !== undefined && spent >= limit)
        return send(res, 429, {
          error: {
            code: "budget_exceeded",
            message: "daily budget limit used up",
          },
        });
      spend.set(k.id, Math.round((spent + 0.01) * 1e6) / 1e6);
      served.push({
        path: u.pathname,
        session: (req.headers[SESSION_HEADER.toLowerCase()] as string) ?? null,
        keyName: k.name,
        model,
        provider: label,
      });
      return send(res, 200, {
        id: `msg-${label}-${served.length}`,
        content: [{ type: "text", text: "ready" }],
        choices: [{ message: { content: "ready" } }],
      });
    }
    send(res, 404, {});
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    combos,
    keys,
    budgets,
    spend,
    served,
    setOmlx: (target) => {
      omlx = target;
    },
    close: () => {
      server.close();
      server.closeAllConnections?.();
    },
  };
}

interface FakeOmlx {
  v1Url: string;
  port: number;
  completions: number;
  close(): void;
}

async function startFakeOmlx(apiKey: string): Promise<FakeOmlx> {
  const state = { completions: 0 };
  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      res.statusCode = 401;
      res.end("{}");
      return;
    }
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/v1/models" && req.method === "GET") {
      res.end(JSON.stringify({ data: [{ id: OMLX_MODEL }] }));
      return;
    }
    if (u.pathname === "/v1/chat/completions" && req.method === "POST") {
      state.completions++;
      let model = OMLX_MODEL;
      try {
        const parsed = JSON.parse(raw) as { model?: unknown };
        if (typeof parsed.model === "string") model = parsed.model;
      } catch {
        // default model name
      }
      res.end(
        JSON.stringify({
          model: `omlx/${model}`,
          choices: [{ message: { content: OMLX_ANSWER } }],
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    v1Url: `http://127.0.0.1:${port}/v1`,
    port,
    get completions() {
      return state.completions;
    },
    close: () => {
      server.close();
      server.closeAllConnections?.();
    },
  };
}

interface FakeMemoryHub {
  url: string;
  port: number;
  drawers: { wing: string; room: string; content: string; added_by: string }[];
  wakeUpWings: string[];
  close(): void;
}

async function startFakeMemoryHub(token: string): Promise<FakeMemoryHub> {
  const drawers: FakeMemoryHub["drawers"] = [];
  const wakeUpWings: string[] = [];
  const server: Server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname === "/healthz" && req.method === "GET") {
      res.end("ok\n");
      return;
    }
    if (u.pathname === "/wake-up" && req.method === "POST") {
      const body = JSON.parse(raw || "{}") as { wing?: string };
      if (typeof body.wing === "string") wakeUpWings.push(body.wing);
      res.setHeader("content-type", "text/plain");
      res.end(SITREP_TEXT);
      return;
    }
    if (u.pathname === "/mcp" && req.method === "POST") {
      if (req.headers.authorization !== `Bearer ${token}`) {
        res.statusCode = 401;
        res.setHeader("content-type", "application/json");
        res.end("{}");
        return;
      }
      const rpc = JSON.parse(raw) as {
        id: number;
        params: { name: string; arguments: Record<string, unknown> };
      };
      const name = rpc.params.name;
      const a = rpc.params.arguments ?? {};
      const reply = (payload: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: rpc.id,
            result: {
              content: [
                {
                  type: "text",
                  text:
                    typeof payload === "string"
                      ? payload
                      : JSON.stringify(payload),
                },
              ],
            },
          }),
        );
      };
      if (name === "mempalace_status")
        return reply({
          total_drawers: drawers.length,
          palace_path: "gate4-sample",
        });
      if (name === "mempalace_add_drawer") {
        // A tiny async yield lets concurrent writers from both Sectors overlap in flight.
        await new Promise((r) => setTimeout(r, 15));
        drawers.push({
          wing: String(a.wing ?? ""),
          room: String(a.room ?? ""),
          content: String(a.content ?? ""),
          added_by: String(a.added_by ?? "fleetctl"),
        });
        return reply({ success: true });
      }
      if (name === "mempalace_search") {
        const q = String(a.query ?? "").toLowerCase();
        const wing = typeof a.wing === "string" ? a.wing : undefined;
        const hits = drawers.filter(
          (d) =>
            (wing === undefined || d.wing === wing) &&
            d.content.toLowerCase().includes(q),
        );
        return reply({
          results: hits.map((d) => ({
            wing: d.wing,
            room: d.room,
            text: d.content,
          })),
        });
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: rpc.id,
          error: { code: -32601, message: `Unknown tool ${name}` },
        }),
      );
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    drawers,
    wakeUpWings,
    close: () => {
      server.close();
      server.closeAllConnections?.();
    },
  };
}

interface LocalForwarder {
  port: number;
  url: string;
  connections: number;
  close(): void;
}

/** A local TCP forwarder standing in for `ssh -N -L` between Sectors. */
async function startForwarder(targetPort: number): Promise<LocalForwarder> {
  const state = { connections: 0 };
  const server: TcpServer = createTcpServer((sock) => {
    state.connections++;
    const up = connect({ host: "127.0.0.1", port: targetPort });
    up.on("error", () => sock.destroy());
    sock.on("error", () => up.destroy());
    sock.pipe(up);
    up.pipe(sock);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    url: `http://127.0.0.1:${port}`,
    get connections() {
      return state.connections;
    },
    close: () => {
      server.close();
    },
  };
}

function filesContaining(dir: string, needle: string): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    if (!existsSync(d)) return;
    for (const entry of readdirSync(d)) {
      const full = joinPath(PLAT, d, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (readFileSync(full, "utf8").includes(needle)) hits.push(full);
    }
  };
  walk(dir);
  return hits;
}

// ---------------------------------------------------------------------------
// The gate

export interface Gate4Options {
  out: (line: string) => void;
}

interface Run {
  code: number;
  out: string;
  err: string;
}

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => setTimeout(r, ms));

/** Run `fleetctl dev gate 4` and return the exit code: 0 only when every step passed. */
export async function runGate4(o: Gate4Options): Promise<number> {
  const root = realpathSync(scratchDir("fleetgate4-"));
  const fleetHome = joinPath(PLAT, root, "fleet-home");
  const otherFleetHome = joinPath(PLAT, root, "other-fleet-home");
  const fakeUserHome = joinPath(PLAT, root, "user-home");
  const repo = joinPath(PLAT, root, "dock");
  const emptyDataDir = joinPath(PLAT, root, "no-omniroute-data");
  mkdirSync(fleetHome, { recursive: true });
  mkdirSync(otherFleetHome, { recursive: true });
  mkdirSync(fakeUserHome, { recursive: true });
  mkdirSync(repo, { recursive: true });

  const savedHome = process.env.FLEET_HOME;
  process.env.FLEET_HOME = fleetHome;

  const backend = new MemorySecretBackend();
  let core: GateCore | undefined;
  let session: HcSession | undefined;
  let client: HcClient | undefined;
  let sharedGateway: FakeStarfleet | undefined;
  let ownGateway: FakeStarfleet | undefined;
  let omlxServer: FakeOmlx | undefined;
  let memoryHub: FakeMemoryHub | undefined;
  let sharedFwd: LocalForwarder | undefined;
  let hubFwd: LocalForwarder | undefined;
  let tunnelTerm = "";
  const activeBerths = new Map<string, string>();

  const hc = resolveProgram("hc", {
    platform: PLATFORM,
    pathEnv: process.env.PATH ?? "",
    isFile: fsIsFile(PLATFORM),
  });

  const git = (cwd: string, ...args: string[]): Run => {
    const r = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    });
    return {
      code: r.status ?? 1,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  };
  const fleetctl = (args: string[], cwd = repo): Run => {
    const [program, ...lead] = selfCommand();
    const r = spawnSync(program as string, [...lead, ...args], {
      cwd,
      env: core?.env ?? process.env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 180_000,
    });
    return {
      code: r.status ?? 1,
      out: (r.stdout ?? "").trim(),
      err: (r.stderr ?? "").trim(),
    };
  };
  const must = (r: Run, what: string): Run => {
    if (r.code !== 0)
      throw new Error(`${what} exited ${r.code}: ${firstLine(r.err || r.out)}`);
    return r;
  };
  const json = (r: Run, what: string): unknown => {
    try {
      return JSON.parse(r.out);
    } catch {
      throw new Error(
        `${what} did not print JSON: ${firstLine(r.out || r.err)}`,
      );
    }
  };
  const cli = (): HcClient => {
    if (client === undefined) throw new Error("no connection to the core");
    return client;
  };
  const surface = (): string => {
    const r = git(repo, "status", "--porcelain");
    return r.code === 0 ? r.out : `git status failed: ${r.err}`;
  };

  let passed = 0;
  let total = 0;
  let broken: string | undefined;
  const step = async (
    name: string,
    detail: string,
    fn: () => void | Promise<void>,
    opts: { surface?: boolean } = {},
  ): Promise<void> => {
    total++;
    let line: string;
    if (broken !== undefined) {
      line = `FAIL ${name}: not run, ${broken} failed`;
    } else {
      try {
        await fn();
        const dirty = opts.surface === false ? "" : surface();
        if (dirty !== "")
          throw new Error(
            `the Planetary Surface is no longer clean: ${firstLine(dirty)}`,
          );
        passed++;
        line = `PASS ${name}: ${detail}`;
      } catch (e) {
        line = `FAIL ${name}: ${firstLine(e instanceof Error ? e.message : String(e))}`;
        broken ??= name;
      }
    }
    o.out(line);
  };

  const waitForTurnAndUsage = async (
    address: string,
    gatewayUrl: string,
    task: string,
  ): Promise<void> => {
    const deadline = Date.now() + 45_000;
    for (;;) {
      const rows = await listAgents(cli());
      const row = rows.find((x) => x.address === address);
      const state = row?.state ?? "gone";
      if (state === "exited" || state === "error" || state === "gone")
        throw new Error(`the Commander went ${state} before finishing`);
      const used = await taskUsage(
        gatewayUrl,
        { task },
        {
          fleetHome,
          home: fakeUserHome,
          backend,
        },
      );
      if (used.length >= 1 && state === "idle") return;
      if (Date.now() > deadline)
        throw new Error(
          `no routed request arrived for ${task} within 45 s (state=${state}, requests=${used.length})`,
        );
      await sleep(200);
    }
  };

  const routeIo = () => {
    const out: string[] = [];
    const err: string[] = [];
    return {
      out,
      err,
      opts: {
        out: (l: string) => out.push(l),
        err: (l: string) => err.push(l),
        home: fakeUserHome,
        env: { FLEET_HOME: fleetHome, PATH: "" },
        connectOptions: { env: core?.env },
        secrets: { fleetHome, home: fakeUserHome, backend },
        probe: { secrets: { fleetHome, home: fakeUserHome, backend } },
        dataDir: emptyDataDir,
      },
    };
  };

  const memoryRemoteTunnel: OpenTunnel = async (_sector, remote) => {
    const fwd = await startForwarder(remote.port);
    return { base: fwd.url, close: () => fwd.close() };
  };

  o.out("fleetctl dev gate 4");
  try {
    await step(
      "core",
      "a private herdr-core and local fake services are running, the default session untouched",
      async () => {
        if (hc === undefined) throw new Error("no `hc` program on PATH");
        core = startCore(hc, fleetHome);
        session = await connectHc({
          env: core.env,
          timeoutMs: 60_000,
        });
        client = createHcClient(session);
        await client.hello();
        sharedGateway = await startFakeStarfleet("shared");
        ownGateway = await startFakeStarfleet("own");
        omlxServer = await startFakeOmlx(OMLX_KEY_VALUE);
        ownGateway.setOmlx({ v1Url: omlxServer.v1Url, key: OMLX_KEY_VALUE });
        memoryHub = await startFakeMemoryHub(HUB_TOKEN);
        sharedFwd = await startForwarder(sharedGateway.port);
        hubFwd = await startForwarder(memoryHub.port);
      },
      { surface: false },
    );

    await step(
      "spacedock",
      "a sample spacedock is commissioned with routes, a Ship with a 0.01 dollar shield, and remote Memory Alpha settings",
      async () => {
        must(git(repo, "init", "-q"), "git init");
        git(repo, "config", "user.email", "gate@example.invalid");
        git(repo, "config", "user.name", "gate");
        writeFileSync(joinPath(PLAT, repo, "a.txt"), "a\n");
        writeFileSync(joinPath(PLAT, repo, ".gitignore"), "node_modules/\n");
        must(git(repo, "add", "a.txt", ".gitignore"), "git add");
        must(git(repo, "commit", "-q", "-m", "init"), "git commit");
        must(fleetctl(["commission", repo]), "fleetctl commission");
        appendFileSync(
          joinPath(PLAT, repo, ".fleet", "ops.toml"),
          [
            "",
            "[routes]",
            'captain = "starfleet/captain"',
            `commander = "omlx/${OMLX_MODEL},starfleet/commander"`,
            'lieutenant = "starfleet/lieutenant"',
            "",
          ].join("\n"),
        );
        const planFile = joinPath(PLAT, root, "plan.json");
        writeFileSync(planFile, JSON.stringify(SAMPLE_PLAN));
        must(fleetctl(["plan", "import", planFile]), "fleetctl plan import");
        must(
          fleetctl(["ship", "launch", SHIP, "--budget", "0.01"]),
          "fleetctl ship launch",
        );

        // Configure this fleet to use Memory Alpha hosted in the other Sector, and set up
        // the other Sector's fleet home as the designated Sector holding the one hub.
        const hub = memoryHub as FakeMemoryHub;
        const hFwd = hubFwd as LocalForwarder;
        await designate(OTHER_SECTOR, { fleetHome, home: fakeUserHome });
        const cur = readFleetSettings(fleetHome);
        if (cur === null) throw new Error("fleet settings missing");
        writeFleetSettings(fleetHome, {
          ...cur,
          memory_alpha: {
            ...(cur.memory_alpha ?? {}),
            hub: { address: hub.url, public_address: hFwd.url },
          },
        });
        setRoute(
          { mode: "tunnel", address: hub.url },
          { fleetHome, home: fakeUserHome },
        );

        await designate(OTHER_SECTOR, {
          fleetHome: otherFleetHome,
          home: fakeUserHome,
          platform: OTHER_PLATFORM,
        });
        await startHub(async () => ({ address: "hub-term" }), {
          fleetHome: otherFleetHome,
          home: fakeUserHome,
          platform: OTHER_PLATFORM,
          port: hub.port,
          publicAddress: hFwd.url,
        });
      },
    );

    await step(
      "sitrep",
      "the Subspace Sitrep from the other Sector's Memory Alpha appears in the brief and its estimate is in the ledger",
      async () => {
        const out: string[] = [];
        const err: string[] = [];
        const code = await runBriefCommand(
          ["render", "--task", T1, "--root", repo],
          {
            out: (l) => out.push(l),
            err: (l) => err.push(l),
            home: fakeUserHome,
            fleetHome,
            ledger: { home: fakeUserHome, mirrorDir: null },
          },
        );
        if (code !== 0)
          throw new Error(`brief render failed: ${firstLine(err.join("\n"))}`);
        const text = out.join("\n");
        if (!text.includes(SITREP_BEGIN) || !text.includes(SITREP_END))
          throw new Error("brief is missing Subspace Sitrep markers");
        if (!text.includes("Subspace Sitrep: Sector nominal"))
          throw new Error("brief is missing the hub's wake-up text");
        if (text.indexOf(SITREP_BEGIN) >= text.indexOf("Rules"))
          throw new Error("Subspace Sitrep is not placed near the top");
        const sd = spacedockNameOf(repo, { fleetHome, home: fakeUserHome });
        const expectedWing = `${sd}-p1`;
        if (!memoryHub?.wakeUpWings.includes(expectedWing))
          throw new Error(`hub did not receive wake-up for ${expectedWing}`);
        const records = readLedger(
          ledgerPath(repo, { home: fakeUserHome }),
        ).records;
        const sitrepRec = records
          .filter((r) => r.kind === SITREP_EVENT && r.data?.task === T1)
          .at(-1);
        if (sitrepRec?.data?.tokens_estimate !== estimateTokens(SITREP_TEXT))
          throw new Error("brief.sitrep token estimate missing from ledger");
        if ((hubFwd?.connections ?? 0) < 1)
          throw new Error("Sitrep did not traverse the cross-Sector forwarder");
        // Remote Memory Alpha sitrep over tunnel with bearer auth.
        const remoteStatus = (await subspaceSitrep({
          fleetHome,
          home: fakeUserHome,
          token: HUB_TOKEN,
          openTunnel: memoryRemoteTunnel,
        })) as { palace_path?: string };
        if (remoteStatus.palace_path !== "gate4-sample")
          throw new Error("remote memory sitrep returned unexpected payload");
      },
    );

    await step(
      "shared-route",
      "requests appear under the Commander's key in the other Sector's shared StarFleet Command through its tunnel",
      async () => {
        const shared = sharedGateway as FakeStarfleet;
        const fwd = sharedFwd as LocalForwarder;
        const useIo = routeIo();
        const useCode = await runRouteCommand(
          ["use", OTHER_SECTOR, "--url", shared.url],
          useIo.opts,
        );
        if (useCode !== 0)
          throw new Error(
            `route use ${OTHER_SECTOR} failed: ${firstLine(useIo.err.join("\n"))}`,
          );

        // Register a live tunnel terminal in the private core carrying the forwarded port.
        const ops = createTerminalOps(cli());
        const [prog, ...hArgs] = [...selfCommand(), "dev", "harness"];
        const t = await ops.run([prog as string, ...hArgs], {
          name: "gate4-tunnel",
          no_parent: true,
          no_notify: true,
          labels: {
            [TUNNEL_SERVICE_LABEL]: ROLE_VALUE,
            "fleet.sector": OTHER_SECTOR,
            [TUNNEL_PORT_LABEL]: String(fwd.port),
          },
        });
        tunnelTerm = t.address;

        // Provision rank combos and Ship keys on the shared StarFleet Command through the forwarder.
        const synced = await syncRoutes({
          root: repo,
          url: fwd.url,
          fleetHome,
          home: fakeUserHome,
          backend,
        });
        if (synced.problems.length > 0)
          throw new Error(`route sync problems: ${synced.problems.join("; ")}`);
        const repeat = await syncRoutes({
          root: repo,
          url: fwd.url,
          fleetHome,
          home: fakeUserHome,
          backend,
          dryRun: true,
        });
        if (repeat.changes.length !== 0)
          throw new Error("second route sync was not idempotent");

        // Dispatch Commander T1 routed through the shared StarFleet Command (via tunnel).
        const dispatched = await dispatchTask(
          cli(),
          { task: T1, repo, kind: "build", shipClass: routedStandInClass() },
          {
            home: fakeUserHome,
            ledger: { home: fakeUserHome, mirrorDir: null },
            routing: makeRouting({
              client: cli(),
              fleetHome,
              home: fakeUserHome,
              backend,
              allowed: { "gate-routed": { modelPrefix: "", keySecret: "" } },
            }),
          },
        );
        activeBerths.set(T1, dispatched.berth.path);
        if (dispatched.labels[LABEL_ROUTE] !== "starfleet")
          throw new Error("Commander terminal missing fleet.route=starfleet");
        if (
          dispatched.labels[LABEL_ROUTE_KEY] !==
          keySecretName(SHIP, "commander")
        )
          throw new Error("Commander terminal missing Ship key secret label");
        // Verify no raw key value leaked into labels.
        const labelJson = JSON.stringify(dispatched.labels);
        for (const secret of backend.allSecrets())
          if (labelJson.includes(secret))
            throw new Error("a secret key value leaked into terminal labels");

        await waitForTurnAndUsage(dispatched.address, fwd.url, T1);
        if (fwd.connections < 1)
          throw new Error(
            "shared StarFleet Command traffic did not use tunnel",
          );

        // Verify via `route usage --task` and `route usage --key`.
        const byTaskIo = routeIo();
        if (
          (await runRouteCommand(
            ["usage", "--task", T1, "--json"],
            byTaskIo.opts,
          )) !== 0
        )
          throw new Error("route usage --task found no requests");
        const byTask = JSON.parse(byTaskIo.out[0] as string) as {
          requests: number;
        };
        if (byTask.requests < 1)
          throw new Error("route usage --task reported 0 requests");

        const cmdKey = keyName(SHIP, "commander");
        const byKeyIo = routeIo();
        if (
          (await runRouteCommand(
            ["usage", "--key", cmdKey, "--json"],
            byKeyIo.opts,
          )) !== 0
        )
          throw new Error("route usage --key found no requests");
        if (
          !shared.served.some((r) => r.keyName === cmdKey && r.session === T1)
        )
          throw new Error(
            "shared StarFleet Command has no request under Commander key and task",
          );
      },
    );

    await step(
      "filing",
      "a Commander's finished report is filed in Memory Alpha on teardown and found by search once",
      async () => {
        const berthPath = activeBerths.get(T1);
        if (berthPath === undefined) throw new Error("no active berth for T1");
        commitGateWork(berthPath, T1);
        must(
          fleetctl(["report", "done", REPORT_PHRASE], berthPath),
          "fleetctl report done",
        );
        const torn = await teardownTask(
          cli(),
          { task: T1, repo },
          {
            home: fakeUserHome,
            ledger: { home: fakeUserHome, mirrorDir: null },
            fileReport: reportFiler({
              fleetHome,
              home: fakeUserHome,
              token: HUB_TOKEN,
            }),
          },
        );
        activeBerths.delete(T1);
        if (torn.action !== "torn_down" || torn.warnings.length > 0)
          throw new Error(
            `teardown had warnings: ${torn.warnings.join("; ") || torn.action}`,
          );
        const sd = spacedockNameOf(repo, { fleetHome, home: fakeUserHome });
        const starSector = `${sd}-p1`;
        const hit = await searchStarSector(starSector, REPORT_PHRASE, {
          fleetHome,
          home: fakeUserHome,
          token: HUB_TOKEN,
        });
        if (!hit.includes(REPORT_PHRASE) || !hit.includes("Captain's Log"))
          throw new Error("report not found by Memory Alpha search");
        if (!hit.includes(`${sd}-p1-ss1`))
          throw new Error("report was not filed on the Space Station Deck");
        // Idempotent: filing the same report again stores it once.
        const kept = JSON.parse(
          readFileSync(
            joinPath(PLAT, repo, ".fleet", "reports", `${T1}.json`),
            "utf8",
          ),
        ) as { reports: { ts: string; state: string; line: string }[] };
        const again = await fileTaskReport(repo, T1, kept.reports, {
          fleetHome,
          home: fakeUserHome,
          token: HUB_TOKEN,
          plan: readPlan(repo, { home: fakeUserHome }),
        });
        if (again !== "already")
          throw new Error(`expected idempotent "already", got ${again}`);
      },
    );

    await step(
      "concurrent-writes",
      "a second direct writer is refused and two writers from different Sectors file concurrently through the one hub",
      async () => {
        // Direct writer claims from the non-designated Sector or non-hub holder are refused.
        let remoteRefused = false;
        try {
          claimWriter("hub", { fleetHome, home: fakeUserHome });
        } catch (e) {
          remoteRefused = e instanceof MemoryError;
        }
        if (!remoteRefused)
          throw new Error(
            "non-designated Sector was allowed to claim the direct writer seat",
          );
        let secondRefused = false;
        try {
          claimWriter("commander", {
            fleetHome: otherFleetHome,
            home: fakeUserHome,
            platform: OTHER_PLATFORM,
          });
        } catch (e) {
          secondRefused = e instanceof MemoryError;
        }
        if (!secondRefused)
          throw new Error(
            "non-hub writer was allowed to claim the writer seat",
          );

        // Concurrent writes from two different Sectors through the single Memory Alpha hub at once.
        const thisOpts = {
          fleetHome,
          home: fakeUserHome,
          platform: PLATFORM,
          token: HUB_TOKEN,
          openTunnel: memoryRemoteTunnel,
        };
        const otherOpts = {
          fleetHome: otherFleetHome,
          home: fakeUserHome,
          platform: OTHER_PLATFORM,
          token: HUB_TOKEN,
        };
        for (const round of [1, 2]) {
          const results = await Promise.all([
            remoteFileEntry(
              {
                wing: "gate4-concurrent",
                room: "deck-a",
                content: `concurrent-from-${THIS_SECTOR}-${round}`,
              },
              thisOpts,
            ),
            remoteFileEntry(
              {
                wing: "gate4-concurrent",
                room: "deck-b",
                content: `concurrent-from-${OTHER_SECTOR}-${round}`,
              },
              otherOpts,
            ),
          ]);
          if (!results.every((r) => r.filed && r.waiting === 0))
            throw new Error(
              `concurrent writes round ${round} did not file cleanly: ${results.map((r) => r.stopped ?? "ok").join(", ")}`,
            );
        }

        const foundThis = (await searchMemory(
          `concurrent-from-${THIS_SECTOR}`,
          thisOpts,
        )) as { results?: { text: string }[] };
        const foundOther = (await searchMemory(
          `concurrent-from-${OTHER_SECTOR}`,
          otherOpts,
        )) as { results?: { text: string }[] };
        if ((foundThis.results?.length ?? 0) !== 2)
          throw new Error(
            `expected 2 entries from ${THIS_SECTOR}, found ${foundThis.results?.length ?? 0}`,
          );
        if ((foundOther.results?.length ?? 0) !== 2)
          throw new Error(
            `expected 2 entries from ${OTHER_SECTOR}, found ${foundOther.results?.length ?? 0}`,
          );
      },
    );

    await step(
      "own-route",
      "switching to the fleet's own StarFleet Command routes requests under the Commander's key directly",
      async () => {
        const own = ownGateway as FakeStarfleet;
        const shared = sharedGateway as FakeStarfleet;
        const sharedCountBefore = shared.served.length;

        // Close the tunnel to the other Sector before switching to own StarFleet Command.
        const stopIo = routeIo();
        if ((await runRouteCommand(["tunnel", "stop"], stopIo.opts)) !== 0)
          throw new Error(
            `route tunnel stop failed: ${firstLine(stopIo.err.join("\n"))}`,
          );
        tunnelTerm = "";

        const useOwnIo = routeIo();
        if (
          (await runRouteCommand(
            ["use", "own", "--url", own.url],
            useOwnIo.opts,
          )) !== 0
        )
          throw new Error(
            `route use own failed: ${firstLine(useOwnIo.err.join("\n"))}`,
          );

        const synced = await syncRoutes({
          root: repo,
          url: own.url,
          fleetHome,
          home: fakeUserHome,
          backend,
        });
        if (synced.problems.length > 0)
          throw new Error(
            `own route sync failed: ${synced.problems.join("; ")}`,
          );

        const dispatched = await dispatchTask(
          cli(),
          { task: T2, repo, kind: "build", shipClass: routedStandInClass() },
          {
            home: fakeUserHome,
            ledger: { home: fakeUserHome, mirrorDir: null },
            routing: makeRouting({
              client: cli(),
              fleetHome,
              home: fakeUserHome,
              backend,
              allowed: { "gate-routed": { modelPrefix: "", keySecret: "" } },
            }),
          },
        );
        activeBerths.set(T2, dispatched.berth.path);
        await waitForTurnAndUsage(dispatched.address, own.url, T2);

        const cmdKey = keyName(SHIP, "commander");
        const usageIo = routeIo();
        if (
          (await runRouteCommand(
            ["usage", "--key", cmdKey, "--json"],
            usageIo.opts,
          )) !== 0
        )
          throw new Error("route usage --key on own StarFleet Command failed");
        if (!own.served.some((r) => r.keyName === cmdKey && r.session === T2))
          throw new Error(
            "own StarFleet Command has no request under Commander key and task",
          );
        if (shared.served.length !== sharedCountBefore)
          throw new Error(
            "own-mode request leaked to shared StarFleet Command",
          );

        // Tear down T2 cleanly so no berth or terminal remains for the budget/clean checks.
        commitGateWork(dispatched.berth.path, T2);
        must(
          fleetctl(
            ["report", "done", "own StarFleet Command turn done"],
            dispatched.berth.path,
          ),
          "fleetctl report done for T2",
        );
        const torn = await teardownTask(
          cli(),
          { task: T2, repo },
          {
            home: fakeUserHome,
            ledger: { home: fakeUserHome, mirrorDir: null },
            fileReport: reportFiler({
              fleetHome,
              home: fakeUserHome,
              token: HUB_TOKEN,
            }),
          },
        );
        activeBerths.delete(T2);
        if (torn.action !== "torn_down")
          throw new Error(`T2 teardown did not complete (${torn.action})`);
      },
    );

    await step(
      "budget",
      "a 0.01 dollar deflector shield refuses the next request with budget_exceeded and holds the Ship",
      async () => {
        const own = ownGateway as FakeStarfleet;
        const shield = await applyShields({
          root: repo,
          url: own.url,
          fleetHome,
          home: fakeUserHome,
          backend,
          client: cli(),
        });
        if (shield.problems.length > 0 || shield.changes.length !== 3)
          throw new Error(
            `applyShields unexpected result: ${shield.changes.length} changes, ${shield.problems.join("; ")}`,
          );
        const repeat = await applyShields({
          root: repo,
          url: own.url,
          fleetHome,
          home: fakeUserHome,
          backend,
          client: cli(),
        });
        if (repeat.changes.length !== 0)
          throw new Error("second applyShields was not idempotent");

        // Fresh rank key (lieutenant): first request passes, next is refused with 429 budget_exceeded.
        const ltKey = [...own.keys.values()].find(
          (k) => k.name === keyName(SHIP, "lieutenant"),
        );
        if (ltKey === undefined) throw new Error("lieutenant key missing");
        const ask = (key: string) =>
          fetch(`${own.url}/v1/chat/completions`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${key}`,
            },
            body: JSON.stringify({ model: "fleet-lieutenant", messages: [] }),
          });
        if ((await ask(ltKey.key)).status !== 200)
          throw new Error("first request under 0.01 shield was not allowed");
        const ltRefused = await ask(ltKey.key);
        if (ltRefused.status !== 429)
          throw new Error(
            `expected 429 on second lieutenant request, got ${ltRefused.status}`,
          );
        await ltRefused.text().catch(() => "");

        // Commander's key already spent 0.01 in own-route: the next request is refused.
        const cmdKey = [...own.keys.values()].find(
          (k) => k.name === keyName(SHIP, "commander"),
        );
        if (cmdKey === undefined) throw new Error("commander key missing");
        const cmdRefused = await ask(cmdKey.key);
        const refusalText = await cmdRefused.text();
        if (
          cmdRefused.status !== 429 ||
          !refusalText.includes("budget_exceeded")
        )
          throw new Error(
            `expected 429 budget_exceeded on Commander key, got ${cmdRefused.status}`,
          );

        const rec = await recordBudgetRefusal(
          {
            root: repo,
            ship: SHIP,
            rank: "commander",
            text: refusalText,
          },
          { fleetHome, home: fakeUserHome, backend, client: cli() },
        );
        if (!rec.recorded || !rec.held || !rec.woke)
          throw new Error("budget refusal did not hold Ship and queue wake");
        if (
          readBridgeLog(repo, SHIP, { home: fakeUserHome })?.hold?.reason !==
          "budget"
        )
          throw new Error("Ship bridge log is not marked held for budget");
        const budgetEvents = readLedger(
          ledgerPath(repo, { home: fakeUserHome }),
        ).records.filter((r) => r.kind === BUDGET_KIND);
        if (budgetEvents.length !== 1)
          throw new Error(
            `expected 1 budget.exceeded event, got ${budgetEvents.length}`,
          );
        if (
          rec.messaged !== undefined &&
          listInbox(repo, rec.messaged, { home: fakeUserHome }).length < 1
        )
          throw new Error(
            "commanding officer was not messaged on budget refusal",
          );
        if (listPending(wakeQueuePaths(fleetHome)).length !== 1)
          throw new Error("expected 1 wake queued for the First Mate");
        // Duplicate refusal adds nothing.
        const dup = await recordBudgetRefusal(
          { root: repo, ship: SHIP, rank: "commander", text: refusalText },
          { fleetHome, home: fakeUserHome, backend, client: cli() },
        );
        if (dup.recorded)
          throw new Error("duplicate budget refusal recorded a second time");
      },
    );

    await step(
      "omlx",
      "the oMLX provider is probed, resolved as local, answers a request through StarFleet Command, and leaks no key",
      async () => {
        const own = ownGateway as FakeStarfleet;
        const omlx = omlxServer as FakeOmlx;
        await storeSecret(OMLX_KEY_NAME, OMLX_KEY_VALUE, {
          fleetHome,
          home: fakeUserHome,
          backend,
          kind: "key",
        });
        addProvider(
          { name: "omlx", server: omlx.v1Url, key: OMLX_KEY_NAME },
          { fleetHome, home: fakeUserHome },
        );
        const probed = await probeProvider(
          {
            name: "omlx",
            kind: "openai-compatible",
            server: omlx.v1Url,
            key: OMLX_KEY_NAME,
          },
          { secrets: { fleetHome, home: fakeUserHome, backend } },
        );
        if (!probed.reachable || !probed.models.includes(OMLX_MODEL))
          throw new Error(`oMLX probe failed: ${probed.detail}`);

        const statusIo = routeIo();
        if (
          (await runRouteCommand(
            ["status", "--json", "--url", own.url],
            statusIo.opts,
          )) !== 0
        )
          throw new Error("route status failed against own StarFleet Command");
        const statusBody = JSON.parse(statusIo.out[0] as string) as {
          providers: { name: string; reachable: boolean; models: string[] }[];
        };
        const pRow = statusBody.providers.find((p) => p.name === "omlx");
        if (!pRow?.reachable || !pRow.models.includes(OMLX_MODEL))
          throw new Error(
            "route status did not report oMLX provider reachable",
          );

        const resolved = await resolveRank(repo, "commander", {
          fleetHome,
          home: fakeUserHome,
          ship: SHIP,
          ledger: { home: fakeUserHome, mirrorDir: null },
          probe: { secrets: { fleetHome, home: fakeUserHome, backend } },
        });
        if (
          resolved.status !== "local" ||
          resolved.use !== `omlx/${OMLX_MODEL}`
        )
          throw new Error(
            `expected local omlx/${OMLX_MODEL}, got ${resolved.status} ${resolved.use}`,
          );

        const compIo = routeIo();
        const compCode = await runRouteCommand(
          [
            "complete",
            "--json",
            "--provider",
            "omlx",
            "--model",
            OMLX_MODEL,
            "--url",
            own.url,
          ],
          compIo.opts,
        );
        if (compCode !== 0)
          throw new Error(
            `route complete failed: ${firstLine(compIo.err.join("\n") || compIo.out.join("\n"))}`,
          );
        const comp = JSON.parse(compIo.out[0] as string) as {
          ok: boolean;
          answer: string | null;
        };
        if (!comp.ok || comp.answer !== OMLX_ANSWER || omlx.completions < 1)
          throw new Error(
            `oMLX did not answer the completion (answer=${comp.answer}, hits=${omlx.completions})`,
          );

        // No key value (oMLX or StarFleet Command) may appear anywhere on disk in fleetHome.
        for (const secret of backend.allSecrets()) {
          const hits = filesContaining(fleetHome, secret);
          if (hits.length > 0)
            throw new Error("a secret key value was written to the fleet home");
        }
      },
    );

    await step(
      "clean",
      "no Commander terminal or berth is left, and git worktree list shows only the repository",
      () => {
        const terms = json(
          must(
            fleetctl(["agent", "ls", "--all", "--json"]),
            "fleetctl agent ls",
          ),
          "agent ls",
        ) as unknown[];
        if (terms.length > 0)
          throw new Error(`${terms.length} agent terminal(s) are left`);
        const berths = json(
          must(fleetctl(["berth", "ls", "--json"]), "fleetctl berth ls"),
          "berth ls",
        ) as unknown[];
        if (berths.length > 0)
          throw new Error(`${berths.length} berth(s) are left`);
        const wt = must(git(repo, "worktree", "list"), "git worktree list")
          .out.split(/\r?\n/)
          .filter(Boolean);
        if (wt.length !== 1)
          throw new Error(`git worktree list shows ${wt.length} worktrees`);
      },
    );
  } finally {
    if (core !== undefined) {
      for (const task of activeBerths.keys()) {
        try {
          fleetctl(["teardown", task, "--force"]);
        } catch {
          // private core is stopped next
        }
      }
      if (client !== undefined && tunnelTerm !== "")
        await closeAgent(client, tunnelTerm).catch(() => undefined);
    }
    session?.close();
    core?.stop();
    sharedFwd?.close();
    hubFwd?.close();
    sharedGateway?.close();
    ownGateway?.close();
    omlxServer?.close();
    memoryHub?.close();
    if (savedHome === undefined) delete process.env.FLEET_HOME;
    else process.env.FLEET_HOME = savedHome;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // temporary folder is left for system cleanup
    }
  }

  o.out(
    passed === total
      ? `gate 4: PASS (${passed} of ${total} steps)`
      : `gate 4: FAIL (${passed} of ${total} steps passed)`,
  );
  return passed === total ? 0 : 1;
}

/** `fleetctl dev gate 4`. */
export async function runGate4Command(
  args: string[],
  o: { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  if (args.length > 0) {
    o.err(GATE4_USAGE);
    return 1;
  }
  try {
    return await runGate4({ out: o.out });
  } catch (e) {
    o.err(`fleetctl dev gate: ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  }
}
