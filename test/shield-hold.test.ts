// Plan task 108: shield used up — hold the Ship and resume it.
// Unit tests cover window-reset math, bridge-log hold schema, bearings reporting, ship ls output,
// dispatch refusal while held, scripted-core interrupt & resume, and automatic resume on raised
// limits or window reset. The live acceptance test runs in a private herdr-core with a fake
// StarFleet Command (0.01 USD daily limit), a real watcher, a fake First Mate and two fake
// Commanders, and skips where there is no `hc`.
// The same command in PowerShell and zsh: bun test --timeout 120000 test/shield-hold.test.ts
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { launchAgent, type ShipClass } from "../src/adapters.ts";
import { validateBearings } from "../src/bearings.ts";
import {
  parseBridgeLog,
  readBridgeLog,
  setBudgetHold,
  validateBridgeLog,
  writeBridgeLog,
} from "../src/bridge-log.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import {
  commanderLabels,
  DispatchError,
  dispatchTask,
  LABEL_ROLE,
  LABEL_SHIP,
  LABEL_SPACEDOCK,
} from "../src/dispatch.ts";
import { registerSpacedock } from "../src/fleet-home.ts";
import { createHcClient } from "../src/herdr/client.ts";
import { createTerminalOps } from "../src/herdr/terminal.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import { addItem } from "../src/plan-store.ts";
import { syncRoutes } from "../src/route-sync.ts";
import type { SecretBackend } from "../src/secret-store.ts";
import {
  applyShields,
  BUDGET_KIND,
  BUDGET_RESUMED_KIND,
  inferBudgetWindow,
  recordBudgetRefusal,
  resumeExpiredShips,
  resumeShip,
  ShieldError,
  windowResetAt,
} from "../src/shield.ts";
import { launchShip } from "../src/ship.ts";
import { parseToml } from "../src/toml.ts";
import {
  FIRST_MATE_ROLE,
  listPending,
  ROLE_LABEL,
  wakeQueuePaths,
} from "../src/wake-queue.ts";
import { runWatcher } from "../src/watcher.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-shield-hold-")));
const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) s.close();
  rmSync(base, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

class FakeBackend implements SecretBackend {
  values = new Map<string, string>();
  async set(k: { service: string; name: string }, v: string) {
    this.values.set(`${k.service}/${k.name}`, v);
  }
  async get(k: { service: string; name: string }) {
    return this.values.get(`${k.service}/${k.name}`) ?? null;
  }
  async remove(k: { service: string; name: string }) {
    return this.values.delete(`${k.service}/${k.name}`);
  }
}

interface FakeService {
  url: string;
  keys: Map<
    string,
    { id: string; name: string; key: string; allowedModels: string[] }
  >;
  budgets: Map<string, Record<string, number>>;
  spend: Map<string, number>;
  combos: { id: string; name: string; models: string[] }[];
  requests: { agent: string; status: number; at: number }[];
}

function fakeService(): Promise<FakeService> {
  const f: FakeService = {
    url: "",
    keys: new Map(),
    budgets: new Map(),
    spend: new Map(),
    combos: [],
    requests: [],
  };
  let n = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      const u = new URL(req.url ?? "/", "http://x");
      const send = (code: number, v: unknown) => {
        res.statusCode = code;
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(v));
      };
      const data = body === "" ? {} : JSON.parse(body);
      if (u.pathname === "/api/combos" && req.method === "GET")
        return send(200, { combos: f.combos });
      if (u.pathname === "/api/combos" && req.method === "POST") {
        const c = { id: `c${++n}`, ...data };
        f.combos.push(c);
        return send(201, c);
      }
      if (u.pathname === "/api/keys" && req.method === "GET")
        return send(200, {
          keys: [...f.keys.values()].map(({ key: _k, ...rest }) => rest),
        });
      if (u.pathname === "/api/keys" && req.method === "POST") {
        const k = { id: `k${++n}`, key: `sk-fake-${n}-secretvalue`, ...data };
        f.keys.set(k.id, k);
        return send(201, k);
      }
      if (u.pathname === "/api/usage/budget" && req.method === "GET") {
        const b = f.budgets.get(u.searchParams.get("apiKeyId") ?? "");
        return send(200, { budgets: b === undefined ? [] : [b] });
      }
      if (u.pathname === "/api/usage/budget" && req.method === "POST") {
        f.budgets.set(data.apiKeyId, data);
        return send(200, data);
      }
      if (u.pathname === "/v1/chat/completions" && req.method === "POST") {
        const agent = String(req.headers["x-agent"] ?? "");
        const token = (req.headers.authorization ?? "").replace("Bearer ", "");
        const k = [...f.keys.values()].find((x) => x.key === token);
        if (k === undefined) return send(401, {});
        const spent = f.spend.get(k.id) ?? 0;
        const limit = f.budgets.get(k.id)?.dailyLimitUsd;
        if (limit !== undefined && spent >= limit) {
          f.requests.push({ agent, status: 429, at: Date.now() });
          return send(429, {
            error: { code: "budget_exceeded", message: "daily budget used up" },
          });
        }
        f.spend.set(k.id, spent + 0.01);
        f.requests.push({ agent, status: 200, at: Date.now() });
        return send(200, { choices: [] });
      }
      send(404, {});
    });
  });
  servers.push(server);
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      f.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      resolve(f);
    }),
  );
}

const ROUTES = [
  'first_mate = "fm-model"',
  'captain = "cap-model"',
  'commander = "cmd-model"',
  'lieutenant = "lt-model"',
];

let repoNum = 0;
async function makeRepo(fleetHome: string, dockName?: string): Promise<string> {
  const dir = join(base, `repo${repoNum++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir, { fleetHome });
  const extra = [
    ...(dockName ? [`name = "${dockName}"`] : []),
    "",
    "[routes]",
    ...ROUTES,
    "",
  ].join("\n");
  appendFileSync(join(dir, ".fleet", "ops.toml"), `\n${extra}`);
  writeFileSync(
    join(dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "t",
      project: "p",
      labels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      items: [],
    })}\n`,
  );
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" });
  await addItem(dir, { level: "feature", id: "SS1", parent: "P1", title: "S" });
  await addItem(dir, { level: "sprint", id: "s1", parent: "SS1", title: "S1" });
  await addItem(dir, { level: "task", id: "t1", parent: "s1", title: "T1" });
  await addItem(dir, { level: "task", id: "t2", parent: "s1", title: "T2" });
  registerSpacedock({
    fleetHome,
    spacedock: { name: dockName ?? `repo${repoNum - 1}`, path: dir },
  });
  return dir;
}

function makeTerminal(over: Partial<Terminal>): Terminal {
  return {
    address: "t1",
    argv: [],
    cols: 80,
    created_ms: 0,
    cwd: "/",
    labels: {},
    rows: 24,
    screen: "exact",
    state: "live",
    ...over,
  } as Terminal;
}

function scriptedCore(terminals: Terminal[]) {
  const interrupted: string[] = [];
  const sent: { terminal: string; text: string; force?: boolean }[] = [];
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: test double for the typed client
    call: (async (method: string, params: any) => {
      if (method === "terminal.list") {
        const want = (params?.labels ?? {}) as Record<string, string>;
        const matched = terminals.filter((t) =>
          Object.entries(want).every(([k, v]) => t.labels?.[k] === v),
        );
        return { terminals: matched, hidden_finished: 0, machines: [] };
      }
      if (method === "terminal.interrupt") {
        interrupted.push(params.terminal);
        const found = terminals.find((t) => t.address === params.terminal);
        if (found) found.status = { state: "idle" } as never;
        return { key: "esc", outcome: "stopped" };
      }
      // What a real idle agent shows: its empty prompt.
      if (method === "terminal.read")
        return { text: "──────────────────────\n❯ \n──────────────────────" };
      if (method === "terminal.send") {
        sent.push({
          terminal: params.terminal,
          text: params.text,
          force: params.force,
        });
        return { turn: 1 };
      }
      return {};
    }) as never,
  };
  return { client, interrupted, sent };
}

async function cli(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(
    args,
    (l) => out.push(l),
    (l) => err.push(l),
  );
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("budget window helpers and bridge log hold schema", () => {
  test("infers daily, weekly and monthly windows and computes UTC reset times", () => {
    expect(inferBudgetWindow("daily budget used up")).toBe("daily");
    expect(inferBudgetWindow("weekly limit reached")).toBe("weekly");
    expect(inferBudgetWindow("monthly cap exceeded")).toBe("monthly");
    expect(inferBudgetWindow("429 budget_exceeded")).toBe("daily");

    const fri = new Date("2026-11-20T06:30:00.000Z");
    expect(windowResetAt("daily", fri)).toBe("2026-11-21T00:00:00.000Z");
    expect(windowResetAt("weekly", fri)).toBe("2026-11-23T00:00:00.000Z");
    expect(windowResetAt("monthly", fri)).toBe("2026-12-01T00:00:00.000Z");

    // Sunday -> next day Monday; Monday -> +7 days next Monday; December -> next year January
    expect(windowResetAt("weekly", new Date("2026-11-22T23:59:59.000Z"))).toBe(
      "2026-11-23T00:00:00.000Z",
    );
    expect(windowResetAt("weekly", new Date("2026-11-23T00:00:00.000Z"))).toBe(
      "2026-11-30T00:00:00.000Z",
    );
    expect(windowResetAt("monthly", new Date("2026-12-15T12:00:00.000Z"))).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  test("bridge log validates and rejects malformed [hold] tables", () => {
    const good = `schema_version = 1
sprint = "s1"
branch = "fleet/ship/sprint-s1"
base = "abc"
ship_class = "claude-code"
launched_at = "2026-11-20T00:00:00.000Z"
active_commanders = ["t1"]

[commanding_officer]
rank = "commander"
task = "t1"

[hold]
reason = "budget"
limit = "daily"
limit_usd = 0.01
rank = "commander"
key = "fleet-s1-commander"
held_at = "2026-11-20T06:00:00.000Z"
resets_at = "2026-11-21T00:00:00.000Z"
held_agents = ["t1", "t2"]
`;
    const parsed = parseBridgeLog(good);
    expect(parsed.hold).toEqual({
      reason: "budget",
      limit: "daily",
      limit_usd: 0.01,
      rank: "commander",
      key: "fleet-s1-commander",
      held_at: "2026-11-20T06:00:00.000Z",
      resets_at: "2026-11-21T00:00:00.000Z",
      held_agents: ["t1", "t2"],
    });

    const bad = parseToml(
      good
        .replace('reason = "budget"', 'reason = "other"')
        .replace('limit = "daily"', 'limit = "hourly"')
        .replace("limit_usd = 0.01", "limit_usd = 0\nextra = 1")
        .replace('["t1", "t2"]', '["t1", "t1"]'),
    );
    const problems = validateBridgeLog(bad).join("\n");
    expect(problems).toContain("hold.reason");
    expect(problems).toContain("hold.limit");
    expect(problems).toContain("hold.limit_usd");
    expect(problems).toContain("hold.extra: unknown key");
    expect(problems).toContain("hold.held_agents: duplicate t1");
  });
});

describe("hold and resume against a scripted core", () => {
  test("first refusal holds the Ship, interrupts working agents, surfaces in ship ls and bearings, blocks dispatch, and raising the limit resumes once", async () => {
    const fleetHome = join(base, "home-scripted");
    mkdirSync(fleetHome, { recursive: true });
    process.env.FLEET_HOME = fleetHome;
    const repo = await makeRepo(fleetHome, "dock-alpha");
    await launchShip(repo, "s1", { budgetUsd: 5 });
    const log = readBridgeLog(repo, "s1");
    if (!log?.budget) throw new Error("missing budget");
    writeBridgeLog(repo, {
      ...log,
      budget: { ...log.budget, daily_usd: 0.01 },
    });

    const svc = await fakeService();
    const backend = new FakeBackend();
    await syncRoutes({ root: repo, url: svc.url, fleetHome, backend });
    await applyShields({
      root: repo,
      url: svc.url,
      fleetHome,
      backend,
      connect: null,
    });

    const core = scriptedCore([
      makeTerminal({
        address: "cmd1",
        status: { state: "working" } as never,
        labels: {
          [LABEL_SHIP]: "s1",
          [LABEL_SPACEDOCK]: "dock-alpha",
          [LABEL_ROLE]: "commander",
        },
      }),
      makeTerminal({
        address: "cmd2",
        status: { state: "blocked" } as never,
        labels: {
          [LABEL_SHIP]: "s1",
          [LABEL_SPACEDOCK]: "dock-alpha",
          [LABEL_ROLE]: "commander",
        },
      }),
      // Another spacedock's Ship s1 and a tunnel must never be touched.
      makeTerminal({
        address: "other-dock",
        status: { state: "working" } as never,
        labels: {
          [LABEL_SHIP]: "s1",
          [LABEL_SPACEDOCK]: "dock-other",
          [LABEL_ROLE]: "commander",
        },
      }),
      makeTerminal({
        address: "tunnel1",
        status: { state: "working" } as never,
        labels: {
          [LABEL_SHIP]: "s1",
          [LABEL_SPACEDOCK]: "dock-alpha",
          [LABEL_ROLE]: "tunnel",
        },
      }),
    ]);

    const now = new Date("2026-11-20T06:00:00.000Z");
    const r1 = await recordBudgetRefusal(
      {
        root: repo,
        ship: "s1",
        rank: "commander",
        text: '{"error":{"code":"budget_exceeded","message":"daily budget used up"}}',
      },
      { fleetHome, backend, client: core.client, now },
    );
    expect(r1.recorded).toBe(true);
    expect(r1.held).toBe(true);
    expect(r1.hold?.limit).toBe("daily");
    expect(r1.hold?.limit_usd).toBe(0.01);
    expect(r1.hold?.resets_at).toBe("2026-11-21T00:00:00.000Z");
    expect(r1.hold?.held_agents).toEqual(["cmd1", "cmd2"]);
    // Only the working agent of this Ship in this spacedock was interrupted.
    expect(core.interrupted).toEqual(["cmd1"]);
    expect(listPending(wakeQueuePaths(fleetHome))).toHaveLength(1);

    // A second refusal on another key of the same Ship while held adds nothing.
    const r2 = await recordBudgetRefusal(
      {
        root: repo,
        ship: "s1",
        rank: "lieutenant",
        text: "429 budget_exceeded",
      },
      { fleetHome, backend, client: core.client, now },
    );
    expect(r2.recorded).toBe(false);
    expect(r2.held).toBe(true);
    expect(core.interrupted).toEqual(["cmd1"]);
    expect(listPending(wakeQueuePaths(fleetHome))).toHaveLength(1);

    // `fleetctl ship ls --json` shows it held for budget with limit and reset time.
    const ls = await cli(["ship", "ls", "--json", "--repo", repo]);
    expect(ls.code).toBe(0);
    const ships = JSON.parse(ls.out);
    expect(ships[0].hold).toMatchObject({
      reason: "budget",
      limit: "daily",
      limit_usd: 0.01,
      resets_at: "2026-11-21T00:00:00.000Z",
      held_agents: ["cmd1", "cmd2"],
    });

    // `fleetctl bearings --json` and plain text name the limit reached and when its window resets.
    const bj = await cli(["bearings", "--json", "--root", repo]);
    expect(bj.code).toBe(0);
    const bearings = JSON.parse(bj.out);
    expect(validateBearings(bearings)).toEqual([]);
    expect(bearings.heldShips).toHaveLength(1);
    expect(bearings.heldShips[0].ships[0]).toMatchObject({
      ship: "s1",
      reason: "budget",
      limit: "daily",
      limit_usd: 0.01,
      resets_at: "2026-11-21T00:00:00.000Z",
    });
    const bt = await cli(["bearings", "--root", repo]);
    expect(bt.code).toBe(0);
    expect(bt.out).toContain("Ship s1");
    expect(bt.out).toContain("daily limit $0.01 reached");
    expect(bt.out).toContain("2026-11-21T00:00:00.000Z");

    // Dispatch onto a held Ship is refused.
    await expect(
      dispatchTask(core.client, {
        task: "t1",
        repo,
        kind: "build",
        shipClass: {
          name: "fake",
          description: "fake",
          program: "fake",
          args: [],
          modelFlag: "--model",
          cheapModel: "none",
          trustPrompts: [],
        },
      }),
    ).rejects.toThrow(DispatchError);

    // Resuming without raising the limit or reaching the reset window is refused.
    await expect(
      resumeShip(
        { root: repo, ship: "s1" },
        { fleetHome, backend, client: core.client, now },
      ),
    ).rejects.toThrow(ShieldError);

    // Raising the daily limit syncs StarFleet Command, clears the hold and sends each held agent
    // exactly one message (with force: true for the blocked agent).
    const resumed = await resumeShip(
      { root: repo, ship: "s1", budget: { daily_usd: 5 } },
      { fleetHome, backend, url: svc.url, client: core.client, now },
    );
    expect(resumed.resumed).toBe(true);
    expect(resumed.reason).toBe("limit_raised");
    expect(resumed.newLimitUsd).toBe(5);
    expect(resumed.resumedAgents.sort()).toEqual(["cmd1", "cmd2"]);
    expect(core.sent).toHaveLength(2);
    expect(core.sent.find((s) => s.terminal === "cmd1")?.text).toContain(
      "daily limit raised to $5",
    );
    expect(core.sent.find((s) => s.terminal === "cmd2")?.force).toBe(true);

    // Hold is gone from ship ls and bearings, and StarFleet Command has the raised limit.
    expect(readBridgeLog(repo, "s1")?.hold).toBeUndefined();
    const afterLs = JSON.parse(
      (await cli(["ship", "ls", "--json", "--repo", repo])).out,
    );
    expect(afterLs[0].hold).toBeUndefined();
    const afterBearings = JSON.parse(
      (await cli(["bearings", "--json", "--root", repo])).out,
    );
    expect(afterBearings.heldShips).toEqual([]);
    const cmdKey = [...svc.keys.values()].find(
      (k) => k.name === "fleet-s1-commander",
    );
    expect(svc.budgets.get(cmdKey?.id ?? "")?.dailyLimitUsd).toBeCloseTo(
      5 / 3,
      5,
    );

    // A second resume changes nothing and sends no second message.
    const again = await resumeShip(
      { root: repo, ship: "s1" },
      { fleetHome, backend, client: core.client, now },
    );
    expect(again.resumed).toBe(false);
    expect(core.sent).toHaveLength(2);

    // Ledger has one budget.exceeded and one budget.resumed.
    const recs = readLedger(ledgerPath(repo)).records;
    expect(recs.filter((r) => r.kind === BUDGET_KIND)).toHaveLength(1);
    expect(recs.filter((r) => r.kind === BUDGET_RESUMED_KIND)).toHaveLength(1);

    // If the raised limit is hit again later the same day, the Ship can be held again.
    const r3 = await recordBudgetRefusal(
      {
        root: repo,
        ship: "s1",
        rank: "commander",
        text: "429 budget_exceeded daily",
      },
      {
        fleetHome,
        backend,
        client: core.client,
        now: new Date("2026-11-20T12:00:00.000Z"),
      },
    );
    expect(r3.recorded).toBe(true);
    expect(r3.hold?.limit_usd).toBe(5);
  });

  test("a held agent whose terminal is left with only a shell is typed nothing (P30.SS1.SH1.T30)", async () => {
    const fleetHome = join(base, "home-shell");
    mkdirSync(fleetHome, { recursive: true });
    process.env.FLEET_HOME = fleetHome;
    const repo = await makeRepo(fleetHome, "dock-shell");
    await launchShip(repo, "s1", { budgetUsd: 5 });
    const zsh = ["/bin/zsh", "-l"];
    const shell = {
      argv: zsh,
      foreground: { argv: zsh, cwd: "/", name: "zsh", pid: 7 },
      status: null,
    };
    const labels = {
      [LABEL_SHIP]: "s1",
      [LABEL_SPACEDOCK]: "dock-shell",
      [LABEL_ROLE]: "commander",
      "fleet.class": "claude-code",
    };
    const core = scriptedCore([
      // One found by its Ship's labels, one only by its address in the hold.
      makeTerminal({ address: "shell1", labels, ...shell }),
      makeTerminal({
        address: "shell2",
        labels: { "fleet.class": "claude-code" },
        ...shell,
      }),
      makeTerminal({
        address: "agent1",
        labels,
        status: { state: "idle" } as never,
      }),
    ]);
    setBudgetHold(repo, "s1", {
      reason: "budget",
      limit: "daily",
      rank: "commander",
      key: "k",
      held_at: "2026-11-20T10:00:00.000Z",
      resets_at: "2026-11-21T00:00:00.000Z",
      held_agents: ["shell1", "shell2", "agent1"],
    });
    const r = await resumeShip(
      { root: repo, ship: "s1" },
      { fleetHome, client: core.client, now: new Date("2026-11-21T00:00:01Z") },
    );
    expect(r.resumedAgents).toEqual(["agent1"]);
    expect(core.sent.map((s) => s.terminal)).toEqual(["agent1"]);
  });

  test("applyShields resumes a held Ship when its bridge log limit is raised, and resumeExpiredShips resumes on window reset", async () => {
    const fleetHome = join(base, "home-auto");
    mkdirSync(fleetHome, { recursive: true });
    process.env.FLEET_HOME = fleetHome;
    const repo = await makeRepo(fleetHome, "dock-auto");
    await launchShip(repo, "s1", { budgetUsd: 5 });
    const log = readBridgeLog(repo, "s1");
    if (!log?.budget) throw new Error("missing budget");
    writeBridgeLog(repo, {
      ...log,
      budget: { ...log.budget, daily_usd: 0.01 },
    });

    const svc = await fakeService();
    const backend = new FakeBackend();
    await syncRoutes({ root: repo, url: svc.url, fleetHome, backend });
    await applyShields({
      root: repo,
      url: svc.url,
      fleetHome,
      backend,
      connect: null,
    });

    const core = scriptedCore([
      makeTerminal({
        address: "cmd1",
        status: { state: "working" } as never,
        labels: {
          [LABEL_SHIP]: "s1",
          [LABEL_SPACEDOCK]: "dock-auto",
          [LABEL_ROLE]: "commander",
        },
      }),
    ]);

    const t0 = new Date("2026-11-20T10:00:00.000Z");
    await recordBudgetRefusal(
      { root: repo, ship: "s1", rank: "commander", text: "budget_exceeded" },
      { fleetHome, backend, client: core.client, now: t0 },
    );
    expect(readBridgeLog(repo, "s1")?.hold?.reason).toBe("budget");

    // Raise daily_usd in bridge log and run applyShields -> auto-resumes.
    const heldLog = readBridgeLog(repo, "s1");
    if (!heldLog?.budget) throw new Error("missing budget");
    writeBridgeLog(repo, {
      ...heldLog,
      budget: { ...heldLog.budget, daily_usd: 2 },
    });
    const applied = await applyShields({
      root: repo,
      url: svc.url,
      fleetHome,
      backend,
      client: core.client,
      now: t0,
    });
    expect(applied.resumed).toEqual(["s1"]);
    expect(readBridgeLog(repo, "s1")?.hold).toBeUndefined();
    expect(core.sent).toHaveLength(1);

    // Hold again, then test window reset via resumeExpiredShips.
    await recordBudgetRefusal(
      { root: repo, ship: "s1", rank: "commander", text: "budget_exceeded" },
      {
        fleetHome,
        backend,
        client: core.client,
        now: new Date("2026-11-20T15:00:00.000Z"),
      },
    );
    // Before midnight UTC: stays held.
    const before = await resumeExpiredShips({
      fleetHome,
      client: core.client,
      now: new Date("2026-11-20T23:59:59.000Z"),
    });
    expect(before).toEqual([]);
    expect(readBridgeLog(repo, "s1")?.hold?.reason).toBe("budget");

    // At UTC midnight reset: automatically resumed!
    const after = await resumeExpiredShips({
      fleetHome,
      client: core.client,
      now: new Date("2026-11-21T00:00:00.000Z"),
    });
    expect(after).toHaveLength(1);
    expect(after[0]?.reason).toBe("window_reset");
    expect(readBridgeLog(repo, "s1")?.hold).toBeUndefined();
    expect(core.sent).toHaveLength(2);
    expect(core.sent[1]?.text).toContain("window reset");
  });

  test("fleetctl ship resume works from the command line", async () => {
    const fleetHome = join(base, "home-cli");
    mkdirSync(fleetHome, { recursive: true });
    process.env.FLEET_HOME = fleetHome;
    const repo = await makeRepo(fleetHome, "dock-cli");
    await launchShip(repo, "s1", { budgetUsd: 5 });
    const log = readBridgeLog(repo, "s1");
    if (!log?.budget) throw new Error("missing budget");
    writeBridgeLog(repo, {
      ...log,
      budget: { ...log.budget, daily_usd: 0.01 },
    });

    // Not held yet: clean no-op.
    const noop = await cli(["ship", "resume", "s1", "--repo", repo]);
    expect(noop.code).toBe(0);
    expect(noop.out).toContain("not held for budget");

    // Bad dollar value is refused.
    const bad = await cli([
      "ship",
      "resume",
      "s1",
      "--daily",
      "abc",
      "--repo",
      repo,
    ]);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain("--daily must be a number of dollars");

    // Hold the Ship, then refuse resume without raising the limit, then resume with `--daily`.
    setBudgetHold(repo, "s1", {
      reason: "budget",
      limit: "daily",
      limit_usd: 0.01,
      rank: "commander",
      key: "fleet-s1-commander",
      held_at: "2026-11-20T06:00:00.000Z",
      resets_at: "2099-01-01T00:00:00.000Z",
      held_agents: [],
    });
    const blocked = await cli(["ship", "resume", "s1", "--repo", repo]);
    expect(blocked.code).toBe(1);
    expect(blocked.err).toContain("still held for budget");

    const ok = await cli([
      "ship",
      "resume",
      "s1",
      "--daily",
      "3",
      "--json",
      "--repo",
      repo,
    ]);
    expect(ok.code).toBe(0);
    const parsed = JSON.parse(ok.out);
    expect(parsed.resumed).toBe(true);
    expect(parsed.reason).toBe("limit_raised");
    expect(parsed.newLimitUsd).toBe(3);
    expect(readBridgeLog(repo, "s1")?.hold).toBeUndefined();
    expect(readBridgeLog(repo, "s1")?.budget?.daily_usd).toBe(3);
  });
});

/**
 * Waits until no request has reached the fake service for `quietMs`, or `limitMs` has passed.
 * A Commander that keeps calling never goes quiet, so the check after it still fails.
 */
async function untilQuiet(
  svc: FakeService,
  quietMs: number,
  limitMs: number,
): Promise<void> {
  const end = Date.now() + limitMs;
  while (Date.now() < end) {
    const last = svc.requests.at(-1)?.at ?? 0;
    if (Date.now() - last >= quietMs) return;
    await sleep(100);
  }
}

const hc = findHc();

describe.skipIf(hc === undefined)(
  "end-to-end budget hold and resume in a private core (skipped without hc)",
  () => {
    let core: PrivateCore;
    const FAKE_HARNESS = join(import.meta.dir, "fixtures", "fake-harness.mjs");
    const FAKE_COMMANDER = join(
      import.meta.dir,
      "fixtures",
      "fake-commander.mjs",
    );
    const CLI = join(import.meta.dir, "..", "src", "cli.ts");
    const fakeMate: ShipClass = {
      name: "fake",
      description: "fake First Mate",
      program: process.execPath,
      args: [FAKE_HARNESS],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [],
    };
    const fakeCommander: ShipClass = {
      name: "fake",
      description: "fake Commander",
      program: process.execPath,
      args: [FAKE_COMMANDER],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [],
    };

    beforeAll(() => {
      core = startPrivateCore(hc as string);
    });
    afterAll(() => core?.stop());

    test("0.01 daily limit holds Ship, stops Commanders, sends one wake to First Mate, and raising limit resumes them", async () => {
      const fleetHome = join(base, "home-e2e");
      mkdirSync(fleetHome, { recursive: true });
      process.env.FLEET_HOME = fleetHome;
      const repo = await makeRepo(fleetHome, "dock-e2e");
      await launchShip(repo, "s1", { budgetUsd: 5 });
      const log = readBridgeLog(repo, "s1");
      if (!log?.budget) throw new Error("missing budget");
      writeBridgeLog(repo, {
        ...log,
        budget: { ...log.budget, daily_usd: 0.01 },
      });

      const svc = await fakeService();
      const backend = new FakeBackend();
      await syncRoutes({ root: repo, url: svc.url, fleetHome, backend });
      await applyShields({
        root: repo,
        url: svc.url,
        fleetHome,
        backend,
        connect: null,
      });
      const cmdKey = [...svc.keys.values()].find(
        (k) => k.name === "fleet-s1-commander",
      );
      if (!cmdKey) throw new Error("missing commander key");

      const session = await core.connect(60_000);
      const client = createHcClient(session);
      await client.hello();
      const ops = createTerminalOps(client);

      const mate = await launchAgent(client, fakeMate, {
        name: "mate-e2e",
        labels: { [ROLE_LABEL]: FIRST_MATE_ROLE },
        readyTimeoutMs: 40_000,
      });
      const mateTurn = async (): Promise<number> =>
        (await client.call("terminal.get", { terminal: mate.address })).turn ??
        0;

      const stop = new AbortController();
      const watching = runWatcher({
        fleetHome,
        pollMs: 100,
        wakeIdleMs: 0,
        budgetCheckMs: 500,
        verifyMs: null,
        monitorMs: null,
        providerMs: null,
        connect: { env: core.env },
        signal: stop.signal,
      });

      try {
        const baseEnv: Record<string, string> = {};
        for (const [k, v] of Object.entries(core.env))
          if (v !== undefined) baseEnv[k] = v;
        baseEnv.FLEET_HOME = fleetHome;
        baseEnv.FAKE_SVC_URL = svc.url;
        baseEnv.FAKE_API_KEY = cmdKey.key;
        baseEnv.FAKE_CLI = CLI;
        baseEnv.FAKE_REPO = repo;
        baseEnv.FAKE_SHIP = "s1";

        const c1 = await launchAgent(client, fakeCommander, {
          name: "cmd-e2e-1",
          env: { ...baseEnv, FAKE_AGENT_NAME: "c1" },
          labels: commanderLabels({
            task: "t1",
            ship: "s1",
            spacedock: "dock-e2e",
            kind: "build",
            space: "dock-e2e",
            tab: "t1",
          }),
          readyTimeoutMs: 40_000,
        });
        const c2 = await launchAgent(client, fakeCommander, {
          name: "cmd-e2e-2",
          env: { ...baseEnv, FAKE_AGENT_NAME: "c2" },
          labels: commanderLabels({
            task: "t2",
            ship: "s1",
            spacedock: "dock-e2e",
            kind: "build",
            space: "dock-e2e",
            tab: "t2",
          }),
          readyTimeoutMs: 40_000,
        });

        // Start both Commanders working on their Tasks at the same time.
        await Promise.all([
          ops.send(c1.address, "start task t1"),
          ops.send(c2.address, "start task t2"),
        ]);

        // Wait until the 0.01 daily limit is hit, the Ship is held and both Commanders are idle.
        const deadline = Date.now() + 90_000;
        let heldAndIdle = false;
        while (!heldAndIdle && Date.now() < deadline) {
          const cur = readBridgeLog(repo, "s1");
          if (cur?.hold?.reason === "budget") {
            const t1 = await client.call("terminal.get", {
              terminal: c1.address,
            });
            const t2 = await client.call("terminal.get", {
              terminal: c2.address,
            });
            heldAndIdle =
              t1.status?.state === "idle" && t2.status?.state === "idle";
          }
          if (!heldAndIdle) await sleep(100);
        }
        expect(heldAndIdle).toBe(true);

        // 1. `fleetctl ship ls --json` shows the Ship held for budget with limit and reset time.
        const ls = await cli(["ship", "ls", "--json", "--repo", repo]);
        expect(ls.code).toBe(0);
        const ships = JSON.parse(ls.out);
        expect(ships[0].hold).toMatchObject({
          reason: "budget",
          limit: "daily",
          limit_usd: 0.01,
        });
        expect(ships[0].hold.resets_at).toBeString();
        expect(ships[0].hold.held_agents.sort()).toEqual(
          [c1.address, c2.address].sort(),
        );

        // Bearings also names the limit reached and reset time.
        const bj = await cli(["bearings", "--json", "--root", repo]);
        expect(bj.code).toBe(0);
        const bearings = JSON.parse(bj.out);
        expect(validateBearings(bearings)).toEqual([]);
        expect(bearings.heldShips[0].ships[0]).toMatchObject({
          ship: "s1",
          reason: "budget",
          limit: "daily",
          limit_usd: 0.01,
        });

        // 2. Commanders make NO further requests while the Ship is held.
        // A request a Commander sent just before its interrupt can land late on a slow or loaded
        // machine (G12, P2.SS1.SH1.T44), so wait for one quiet second instead of a fixed pause,
        // then verify zero new requests.
        await untilQuiet(svc, 1000, 30_000);
        const countWhileHeld = svc.requests.length;
        expect(countWhileHeld).toBeGreaterThanOrEqual(2);
        await sleep(1500);
        expect(svc.requests.length).toBe(countWhileHeld);

        // 3. Exactly ONE wake reaches the First Mate.
        const wakeDeadline = Date.now() + 60_000;
        while ((await mateTurn()) < 1 && Date.now() < wakeDeadline)
          await sleep(100);
        expect(await mateTurn()).toBe(1);
        await sleep(1500);
        expect(await mateTurn()).toBe(1);
        expect(listPending(wakeQueuePaths(fleetHome))).toHaveLength(0);

        // 4. Raising the limit clears the hold and resumes BOTH Commanders.
        const beforeResume = svc.requests.length;
        const res = await resumeShip(
          { root: repo, ship: "s1", budget: { daily_usd: 5 } },
          {
            fleetHome,
            backend,
            url: svc.url,
            connectOptions: { env: core.env },
          },
        );
        expect(res.resumed).toBe(true);
        expect(res.reason).toBe("limit_raised");
        expect(res.resumedAgents.sort()).toEqual(
          [c1.address, c2.address].sort(),
        );

        // Hold is cleared in `fleetctl ship ls --json`.
        const afterLs = JSON.parse(
          (await cli(["ship", "ls", "--json", "--repo", repo])).out,
        );
        expect(afterLs[0].hold).toBeUndefined();

        // Both Commanders resume making successful (200) requests to StarFleet Command.
        const resumeDeadline = Date.now() + 60_000;
        let okAgents = new Set<string>();
        while (Date.now() < resumeDeadline) {
          okAgents = new Set(
            svc.requests
              .slice(beforeResume)
              .filter((r) => r.status === 200)
              .map((r) => r.agent),
          );
          if (okAgents.has("c1") && okAgents.has("c2")) break;
          await sleep(100);
        }
        expect(okAgents.has("c1")).toBe(true);
        expect(okAgents.has("c2")).toBe(true);

        // Interrupt both before testing watcher auto-resume on window reset.
        await ops.interrupt(c1.address, 5);
        await ops.interrupt(c2.address, 5);
        await sleep(300);

        // 5. Window reset: a held Ship whose `resets_at` has passed is resumed automatically by
        // the watcher, sending each held agent one message to continue.
        const beforeReset = svc.requests.length;
        setBudgetHold(repo, "s1", {
          reason: "budget",
          limit: "daily",
          limit_usd: 5,
          rank: "commander",
          key: "fleet-s1-commander",
          held_at: "2026-11-19T00:00:00.000Z",
          resets_at: "2026-11-20T00:00:00.000Z",
          held_agents: [c1.address, c2.address],
        });
        const resetDeadline = Date.now() + 60_000;
        let resetOk = new Set<string>();
        while (Date.now() < resetDeadline) {
          if (readBridgeLog(repo, "s1")?.hold === undefined) {
            resetOk = new Set(
              svc.requests
                .slice(beforeReset)
                .filter((r) => r.status === 200)
                .map((r) => r.agent),
            );
            if (resetOk.has("c1") && resetOk.has("c2")) break;
          }
          await sleep(100);
        }
        expect(readBridgeLog(repo, "s1")?.hold).toBeUndefined();
        expect(resetOk.has("c1")).toBe(true);
        expect(resetOk.has("c2")).toBe(true);

        // Clean up the test terminals cleanly.
        await ops.interrupt(c1.address, 5);
        await ops.interrupt(c2.address, 5);
      } finally {
        stop.abort();
        await watching;
        session.close();
      }
    }, 300_000);
  },
);
