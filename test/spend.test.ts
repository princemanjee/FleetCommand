// Plan task 86: spend read-back. A fake StarFleet Command on a local port serves usage
// history (`/api/usage/history`), request lookup (`/api/usage/requests`), key metadata
// (`/api/keys`) and analytics (`/api/usage/analytics`); two throwaway git repositories in
// a temporary directory stand in for registered spacedocks. Nothing contacts a real
// service or touches the real fleet home. Same command on macOS and Windows:
// bun test test/spend.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { addItem } from "../src/plan-store.ts";
import { addProvider } from "../src/providers.ts";
import { ADMIN_SECRET } from "../src/route-sync.ts";
import {
  type SecretBackend,
  dropSecret,
  storeSecret,
} from "../src/secret-store.ts";
import { launchShip } from "../src/ship.ts";
import {
  ANALYTICS_PATH,
  buildSpendBy,
  inPeriod,
  NOT_AUTHORIZED_MESSAGE,
  parsePeriodBound,
  probeUsageRead,
  readAnalytics,
  readEntry,
  readUsageByKey,
  readUsageByTask,
  reconcileSpend,
  resolvePeriod,
  runSpendCommand,
  toCents,
  UNATTRIBUTED,
  USAGE_PATH,
} from "../src/spend.ts";

const plat = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(plat, tmpdir(), "fc-spend-")));
const fleetHome = joinPath(plat, base, "fleet-home");
const home = joinPath(plat, base, "home");
mkdirSync(fleetHome, { recursive: true });
mkdirSync(home, { recursive: true });

const ADMIN_TOKEN = ["admin", "token", "spend", "test", "01"].join("-");
const secretStore = new Map<string, string>();
const backend: SecretBackend = {
  set: async (k, v) => void secretStore.set(k.name, v),
  get: async (k) => secretStore.get(k.name) ?? null,
  remove: async (k) => secretStore.delete(k.name),
};
const sopts = { home, fleetHome, backend, env: {} };

interface RawUsageRow {
  id: string;
  timestamp: string;
  apiKeyName: string;
  session?: string;
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

interface FakeService {
  url: string;
  rows: RawUsageRow[];
  keys: { id: string; name: string; allowedModels: string[] }[];
  calls: string[];
  seenAuth: (string | undefined)[];
  requireAdmin: boolean;
  /** The status the service answers when `requireAdmin` is on and the key is missing. */
  authStatus: number;
  serveHistory: boolean;
  serveAnalytics: boolean;
  /** Optional override for the analytics total (e.g. to simulate a cent mismatch or cent rounding). */
  analyticsOverrideUsd: number | null;
  close(): Promise<void>;
}

function startFakeService(): Promise<FakeService> {
  const svc: FakeService = {
    url: "",
    rows: [],
    keys: [],
    calls: [],
    seenAuth: [],
    requireAdmin: false,
    authStatus: 401,
    serveHistory: true,
    serveAnalytics: true,
    analyticsOverrideUsd: null,
    close: () => Promise.resolve(),
  };
  const server: Server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    svc.calls.push(`${req.method} ${u.pathname}${u.search}`);
    svc.seenAuth.push(req.headers.authorization);
    res.setHeader("content-type", "application/json");

    if (
      svc.requireAdmin &&
      req.headers.authorization !== `Bearer ${ADMIN_TOKEN}`
    ) {
      res.statusCode = svc.authStatus;
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }

    const filterRows = (): RawUsageRow[] => {
      const since = u.searchParams.get("since");
      const until = u.searchParams.get("until");
      const key = u.searchParams.get("key");
      const session = u.searchParams.get("session");
      return svc.rows.filter((r) => {
        if (key !== null && r.apiKeyName !== key) return false;
        if (session !== null && r.session !== session) return false;
        const ms = Date.parse(r.timestamp);
        if (since !== null && ms < Date.parse(since)) return false;
        if (until !== null && ms > Date.parse(until)) return false;
        return true;
      });
    };

    if (u.pathname === USAGE_PATH) {
      if (!svc.serveHistory) {
        res.statusCode = 404;
        res.end("{}");
        return;
      }
      res.end(JSON.stringify({ history: filterRows() }));
      return;
    }

    if (u.pathname === "/api/usage/requests") {
      res.end(JSON.stringify({ requests: filterRows() }));
      return;
    }

    if (u.pathname === "/api/keys") {
      res.end(JSON.stringify({ keys: svc.keys }));
      return;
    }

    if (u.pathname === ANALYTICS_PATH) {
      if (!svc.serveAnalytics) {
        res.statusCode = 404;
        res.end("{}");
        return;
      }
      const matched = filterRows();
      const rawTotal = matched.reduce((sum, r) => sum + r.costUsd, 0);
      const totalCostUsd =
        svc.analyticsOverrideUsd !== null ? svc.analyticsOverrideUsd : rawTotal;
      res.end(
        JSON.stringify({
          summary: {
            totalCostUsd: Math.round(totalCostUsd * 1e6) / 1e6,
            totalRequests: matched.length,
            promptTokens: matched.reduce((s, r) => s + r.promptTokens, 0),
            completionTokens: matched.reduce(
              (s, r) => s + r.completionTokens,
              0,
            ),
          },
        }),
      );
      return;
    }

    res.statusCode = 404;
    res.end("{}");
  });

  svc.close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      svc.url = `http://127.0.0.1:${port}`;
      resolve(svc);
    });
  });
}

function git(cwd: string, args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

async function makeSpacedock(
  name: string,
  ships: { id: string; tasks: string[]; budget?: number }[],
): Promise<string> {
  const dir = joinPath(plat, base, name);
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.invalid"]);
  git(dir, ["config", "user.name", "Test"]);
  writeFileSync(joinPath(plat, dir, "README.md"), `# ${name}\n`);
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-q", "-m", "init"]);
  commission(dir, { home, fleetHome });
  writeFileSync(
    joinPath(plat, dir, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: name,
      project: name,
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
  await addItem(dir, { level: "epic", id: "P1", title: "Planet" }, { home });
  await addItem(
    dir,
    { level: "feature", id: "P1.SS1", parent: "P1", title: "Station" },
    { home },
  );
  for (const s of ships) {
    await addItem(
      dir,
      { level: "sprint", id: s.id, parent: "P1.SS1", title: s.id },
      { home },
    );
    for (const t of s.tasks) {
      await addItem(
        dir,
        { level: "task", id: t, parent: s.id, title: t },
        { home },
      );
    }
    await launchShip(dir, s.id, { home, budgetUsd: s.budget });
  }
  return dir;
}

let svc: FakeService;

beforeAll(async () => {
  await makeSpacedock("alpha", [
    { id: "SH-A1", tasks: ["T-A1", "T-A2"], budget: 10 },
    { id: "SH-A2", tasks: ["T-A3"], budget: 5 },
  ]);
  await makeSpacedock("beta", [{ id: "SH-B1", tasks: ["T-B1"], budget: 8 }]);

  addProvider(
    { name: "omlx", server: "http://127.0.0.1:1/v1", key: "omlx-key" },
    { fleetHome },
  );
  await storeSecret(ADMIN_SECRET, ADMIN_TOKEN, sopts);

  svc = await startFakeService();
  svc.keys = [
    {
      id: "k1",
      name: "fleet-SH-A1-captain",
      allowedModels: ["fleet-captain"],
    },
    {
      id: "k2",
      name: "fleet-SH-A1-commander",
      allowedModels: ["fleet-commander"],
    },
    {
      id: "k3",
      name: "fleet-SH-A1-lieutenant",
      allowedModels: ["fleet-lieutenant"],
    },
    {
      id: "k4",
      name: "fleet-task-T-A2",
      allowedModels: ["fleet-commander"],
    },
    {
      id: "k5",
      name: "fleet-SH-A2-commander",
      allowedModels: ["fleet-commander"],
    },
    {
      id: "k6",
      name: "fleet-SH-B1-commander",
      allowedModels: ["fleet-commander"],
    },
  ];
  // Dataset spans two periods:
  // - Before period: 2026-10-15 (must be excluded when querying November)
  // - Period 2026-11-01..2026-11-20:
  //   - r2: alpha / SH-A1 / captain    / SH-A1    = $0.1234
  //   - r3: alpha / SH-A1 / commander  / T-A1     = $0.0456
  //   - r4: alpha / SH-A1 / lieutenant / T-A1     = $0.0040 (sub-cent)
  //   - r5: alpha / SH-A1 / commander  / T-A2     = $0.0040 (task-key only, no session header)
  //   - r6: alpha / SH-A2 / commander  / T-A3     = $0.0040 (sub-cent)
  //   - r7: alpha / SH-A1 / commander  / T-A1     = $0.0000 (local oMLX, 500 in + 100 out)
  //   - r8: beta  / SH-B1 / commander  / T-B1     = $0.2190
  //   - r9: unattributed external key             = $0.0500
  //   Period hosted total = 0.1234 + 0.0456 + 0.0040 + 0.0040 + 0.0040 + 0.2190 + 0.0500 = $0.4500 (45 cents)
  // - After period: 2026-12-01 (must be excluded when querying November)
  svc.rows = [
    {
      id: "r1",
      timestamp: "2026-10-15T10:00:00.000Z",
      apiKeyName: "fleet-SH-A1-commander",
      session: "T-A1",
      provider: "anthropic",
      model: "claude-sonnet",
      promptTokens: 2000,
      completionTokens: 500,
      costUsd: 1.5,
    },
    {
      id: "r2",
      timestamp: "2026-11-02T09:00:00.000Z",
      apiKeyName: "fleet-SH-A1-captain",
      session: "SH-A1",
      provider: "anthropic",
      model: "claude-opus",
      promptTokens: 3000,
      completionTokens: 800,
      costUsd: 0.1234,
    },
    {
      id: "r3",
      timestamp: "2026-11-05T12:30:00.000Z",
      apiKeyName: "fleet-SH-A1-commander",
      session: "T-A1",
      provider: "anthropic",
      model: "claude-sonnet",
      promptTokens: 1500,
      completionTokens: 400,
      costUsd: 0.0456,
    },
    {
      id: "r4",
      timestamp: "2026-11-06T14:00:00.000Z",
      apiKeyName: "fleet-SH-A1-lieutenant",
      session: "T-A1",
      provider: "openai",
      model: "gpt-5-mini",
      promptTokens: 600,
      completionTokens: 200,
      costUsd: 0.004,
    },
    {
      id: "r5",
      timestamp: "2026-11-10T16:15:00.000Z",
      apiKeyName: "fleet-task-T-A2",
      provider: "anthropic",
      model: "claude-sonnet",
      promptTokens: 700,
      completionTokens: 150,
      costUsd: 0.004,
    },
    {
      id: "r6",
      timestamp: "2026-11-12T08:45:00.000Z",
      apiKeyName: "fleet-SH-A2-commander",
      session: "T-A3",
      provider: "anthropic",
      model: "claude-sonnet",
      promptTokens: 500,
      completionTokens: 100,
      costUsd: 0.004,
    },
    {
      id: "r7",
      timestamp: "2026-11-13T11:00:00.000Z",
      apiKeyName: "fleet-SH-A1-commander",
      session: "T-A1",
      provider: "omlx",
      model: "qwen3-coder",
      promptTokens: 500,
      completionTokens: 100,
      costUsd: 0,
    },
    {
      id: "r8",
      timestamp: "2026-11-18T19:20:00.000Z",
      apiKeyName: "fleet-SH-B1-commander",
      session: "T-B1",
      provider: "openai",
      model: "codex",
      promptTokens: 4000,
      completionTokens: 1200,
      costUsd: 0.219,
    },
    {
      id: "r9",
      timestamp: "2026-11-20T23:59:59.000Z",
      apiKeyName: "external-manual-key",
      provider: "anthropic",
      model: "claude-sonnet",
      promptTokens: 1000,
      completionTokens: 250,
      costUsd: 0.05,
    },
    {
      id: "r10",
      timestamp: "2026-12-01T00:00:00.000Z",
      apiKeyName: "fleet-SH-B1-commander",
      session: "T-B1",
      provider: "openai",
      model: "codex",
      promptTokens: 2000,
      completionTokens: 600,
      costUsd: 0.99,
    },
  ];
});

afterAll(async () => {
  await svc.close();
  rmSync(base, { recursive: true, force: true });
});

describe("period and cent arithmetic", () => {
  test("parses dates, ISO timestamps and relative periods, and rejects bad bounds", () => {
    expect(parsePeriodBound("2026-11-01", "start")).toBe(
      "2026-11-01T00:00:00.000Z",
    );
    expect(parsePeriodBound("2026-11-20", "end")).toBe(
      "2026-11-20T23:59:59.999Z",
    );
    expect(() => parsePeriodBound("2026-02-30", "start")).toThrow(
      "invalid date",
    );
    expect(() => parsePeriodBound("not-a-date", "start")).toThrow("invalid");

    const now = new Date("2026-11-20T12:00:00.000Z");
    expect(resolvePeriod({ period: "7d", now })).toEqual({
      since: "2026-11-13T12:00:00.000Z",
      until: "2026-11-20T12:00:00.000Z",
    });
    expect(resolvePeriod({ period: "today", now })).toEqual({
      since: "2026-11-20T00:00:00.000Z",
      until: "2026-11-20T23:59:59.999Z",
    });
    expect(resolvePeriod({ period: "all", now })).toEqual({
      since: null,
      until: null,
    });
    expect(() =>
      resolvePeriod({ since: "2026-11-20", until: "2026-11-01" }),
    ).toThrow("after");
    expect(() => resolvePeriod({ period: "7d", since: "2026-11-01" })).toThrow(
      "combine",
    );

    const p = resolvePeriod({ since: "2026-11-01", until: "2026-11-20" });
    expect(inPeriod("2026-11-01T00:00:00.000Z", p)).toBe(true);
    expect(inPeriod("2026-11-20T23:59:59.999Z", p)).toBe(true);
    expect(inPeriod("2026-10-31T23:59:59.999Z", p)).toBe(false);
    expect(inPeriod(null, p)).toBe(false);
    expect(inPeriod(null, { since: null, until: null })).toBe(true);
  });

  test("converts dollars to cents accurately including half-cent floats and sub-cent sums", () => {
    expect(toCents(1.005)).toBe(101);
    expect(toCents(0.1 + 0.2)).toBe(30);
    // Three sub-cent tasks ($0.004 each) sum to $0.012 (1 cent), not 0 cents.
    const rep = buildSpendBy(
      [
        {
          key: "fleet-s1-commander",
          task: "T1",
          provider: "p",
          model: "m",
          input: 10,
          output: 5,
          costUsd: 0.004,
        },
        {
          key: "fleet-s1-commander",
          task: "T2",
          provider: "p",
          model: "m",
          input: 10,
          output: 5,
          costUsd: 0.004,
        },
        {
          key: "fleet-s1-commander",
          task: "T3",
          provider: "p",
          model: "m",
          input: 10,
          output: 5,
          costUsd: 0.004,
        },
      ],
      "task",
      { analyticsUsd: 0.012 },
    );
    expect(rep.total.cost_usd).toBe(0.012);
    expect(rep.total.cost_cents).toBe(1);
    expect(rep.reconciliation?.matched).toBe(true);
    expect(rep.reconciliation?.diff_cents).toBe(0);
  });

  test("reconcileSpend detects cent matches and 1-cent mismatches", () => {
    expect(reconcileSpend(0.454, 0.45)).toMatchObject({
      spend_cents: 45,
      analytics_cents: 45,
      diff_cents: 0,
      matched: true,
    });
    expect(reconcileSpend(0.45, 0.46)).toMatchObject({
      spend_cents: 45,
      analytics_cents: 46,
      diff_cents: -1,
      matched: false,
    });
  });

  test("readEntry extracts task from headers, session fields and task keys", () => {
    expect(
      readEntry({
        key: "fleet-s1-commander",
        headers: { "X-Session-Id": "T-hdr" },
        model: "m",
        cost_usd: 0.02,
        created_at: "2026-11-05T00:00:00Z",
      }),
    ).toMatchObject({
      key: "fleet-s1-commander",
      task: "T-hdr",
      ship: "s1",
      rank: "commander",
      costUsd: 0.02,
      ts: "2026-11-05T00:00:00.000Z",
    });
    expect(
      readEntry({ keyName: "fleet-task-T-only", cost: 0.03 }),
    ).toMatchObject({
      key: "fleet-task-T-only",
      task: "T-only",
      costUsd: 0.03,
    });
  });
});

describe("querying StarFleet Command by key and by task id", () => {
  test("queries usage by key and by task id (both session header and task key, deduplicated)", async () => {
    const period = resolvePeriod({ since: "2026-11-01", until: "2026-11-20" });
    const byKey = await readUsageByKey(
      svc.url,
      "fleet-SH-A1-commander",
      period,
      sopts,
    );
    expect(byKey.map((e) => e.id)).toEqual(["r3", "r7"]);

    // Header-tagged task (T-A1 across commander, lieutenant, and local oMLX).
    const tA1 = await readUsageByTask(svc.url, "T-A1", period, sopts);
    expect(tA1.map((e) => e.id).sort()).toEqual(["r3", "r4", "r7"]);

    // Task-key-only task (T-A2 had no session header, only key fleet-task-T-A2).
    const tA2 = await readUsageByTask(svc.url, "T-A2", period, sopts);
    expect(tA2.map((e) => e.id)).toEqual(["r5"]);

    // A request carrying BOTH session and task key is counted once.
    const dupRow: RawUsageRow = {
      id: "r-both",
      timestamp: "2026-11-15T10:00:00.000Z",
      apiKeyName: "fleet-task-T-BOTH",
      session: "T-BOTH",
      provider: "anthropic",
      model: "claude-sonnet",
      promptTokens: 100,
      completionTokens: 50,
      costUsd: 0.01,
    };
    svc.rows.push(dupRow);
    try {
      const both = await readUsageByTask(svc.url, "T-BOTH", period, sopts);
      expect(both).toHaveLength(1);
      expect(both[0]?.costUsd).toBe(0.01);
    } finally {
      svc.rows.pop();
    }
  });

  test("falls back to /api/usage/requests when /api/usage/history answers 404", async () => {
    const period = resolvePeriod({ since: "2026-11-01", until: "2026-11-20" });
    svc.serveHistory = false;
    try {
      const rows = await readUsageByKey(
        svc.url,
        "fleet-SH-B1-commander",
        period,
        sopts,
      );
      expect(rows.map((e) => e.id)).toEqual(["r8"]);
    } finally {
      svc.serveHistory = true;
    }
  });

  test("sends the admin bearer token from the secret store without leaking it", async () => {
    svc.requireAdmin = true;
    svc.seenAuth = [];
    try {
      const lines: string[] = [];
      const code = await runSpendCommand(
        [
          "--by",
          "ship",
          "--since",
          "2026-11-01",
          "--until",
          "2026-11-20",
          "--reconcile",
          "--url",
          svc.url,
          "--json",
        ],
        {
          out: (l) => lines.push(l),
          err: (l) => lines.push(l),
          home,
          fleetHome,
          env: {},
          secrets: sopts,
        },
      );
      expect(code).toBe(0);
      expect(svc.seenAuth.every((a) => a === `Bearer ${ADMIN_TOKEN}`)).toBe(
        true,
      );
      expect(lines.join("\n")).not.toContain(ADMIN_TOKEN);
    } finally {
      svc.requireAdmin = false;
    }
  });
});

describe("fleetctl spend --by spacedock|ship|rank|task --json and reconciliation", () => {
  async function runJson(extra: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSpendCommand(
      [
        "--since",
        "2026-11-01",
        "--until",
        "2026-11-20",
        "--url",
        svc.url,
        "--json",
        ...extra,
      ],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        home,
        fleetHome,
        env: {},
        secrets: sopts,
      },
    );
    return {
      code,
      err,
      json: out[0] ? JSON.parse(out[0]) : null,
    };
  }

  test("all four --by dimensions reconcile to the cent with StarFleet Command analytics", async () => {
    const analytics = await readAnalytics(
      svc.url,
      resolvePeriod({ since: "2026-11-01", until: "2026-11-20" }),
      sopts,
    );
    expect(analytics?.cost_usd).toBe(0.45);

    // 1. By spacedock
    const bySpacedock = await runJson(["--by", "spacedock", "--reconcile"]);
    expect(bySpacedock.code).toBe(0);
    expect(bySpacedock.json.by).toBe("spacedock");
    expect(bySpacedock.json.total).toMatchObject({
      requests: 8,
      cost_usd: 0.45,
      cost_cents: 45,
      local_requests: 1,
      local_tokens: 600,
    });
    expect(bySpacedock.json.reconciliation).toEqual({
      spend_usd: 0.45,
      analytics_usd: 0.45,
      spend_cents: 45,
      analytics_cents: 45,
      diff_usd: 0,
      diff_cents: 0,
      matched: true,
    });
    expect(
      bySpacedock.json.groups.map(
        (g: { id: string; cost_usd: number; attributed: boolean }) => [
          g.id,
          g.cost_usd,
          g.attributed,
        ],
      ),
    ).toEqual([
      ["alpha", 0.181, true],
      ["beta", 0.219, true],
      [UNATTRIBUTED, 0.05, false],
    ]);

    // 2. By Ship
    const byShip = await runJson(["--by", "ship", "--reconcile"]);
    expect(byShip.code).toBe(0);
    expect(byShip.json.total.cost_cents).toBe(45);
    expect(byShip.json.reconciliation.matched).toBe(true);
    expect(
      byShip.json.groups.map((g: { id: string; cost_usd: number }) => [
        g.id,
        g.cost_usd,
      ]),
    ).toEqual([
      // SH-A1 includes r2 (captain), r3 (commander), r4 (lieutenant), r5 (task key T-A2 via plan!), r7 (local)
      ["SH-A1", 0.177],
      ["SH-A2", 0.004],
      ["SH-B1", 0.219],
      [UNATTRIBUTED, 0.05],
    ]);

    // 3. By rank (fleet-task-T-A2 resolved to commander via /api/keys allowedModels)
    const byRank = await runJson(["--by", "rank", "--reconcile"]);
    expect(byRank.code).toBe(0);
    expect(byRank.json.total.cost_cents).toBe(45);
    expect(byRank.json.reconciliation.matched).toBe(true);
    expect(
      byRank.json.groups.map((g: { id: string; cost_usd: number }) => [
        g.id,
        g.cost_usd,
      ]),
    ).toEqual([
      ["captain", 0.1234],
      ["commander", 0.2726],
      ["lieutenant", 0.004],
      [UNATTRIBUTED, 0.05],
    ]);

    // 4. By task
    const byTask = await runJson(["--by", "task", "--reconcile"]);
    expect(byTask.code).toBe(0);
    expect(byTask.json.total.cost_cents).toBe(45);
    expect(byTask.json.reconciliation.matched).toBe(true);
    expect(
      byTask.json.groups.map((g: { id: string; cost_usd: number }) => [
        g.id,
        g.cost_usd,
      ]),
    ).toEqual([
      ["SH-A1", 0.1234],
      ["T-A1", 0.0496],
      ["T-A2", 0.004],
      ["T-A3", 0.004],
      ["T-B1", 0.219],
      [UNATTRIBUTED, 0.05],
    ]);

    // Every dimension's groups sum to the exact period total.
    for (const rep of [
      bySpacedock.json,
      byShip.json,
      byRank.json,
      byTask.json,
    ]) {
      const sum = rep.groups.reduce(
        (s: number, g: { cost_usd: number }) => s + g.cost_usd,
        0,
      );
      expect(toCents(sum)).toBe(toCents(analytics?.cost_usd ?? -1));
    }
  });

  test("detects a 1-cent mismatch against analytics and exits 1 with --reconcile", async () => {
    svc.analyticsOverrideUsd = 0.46;
    try {
      const soft = await runJson(["--by", "spacedock"]);
      expect(soft.code).toBe(0);
      expect(soft.json.reconciliation).toMatchObject({
        spend_cents: 45,
        analytics_cents: 46,
        diff_cents: -1,
        matched: false,
      });

      const strict = await runJson(["--by", "spacedock", "--reconcile"]);
      expect(strict.code).toBe(1);
      expect(strict.json.reconciliation.matched).toBe(false);
      expect(strict.err.join("\n")).toContain("does not match");
    } finally {
      svc.analyticsOverrideUsd = null;
    }
  });

  test("handles absent /api/usage/analytics cleanly (null normally, exit 1 with --reconcile)", async () => {
    svc.serveAnalytics = false;
    try {
      const soft = await runJson(["--by", "ship"]);
      expect(soft.code).toBe(0);
      expect(soft.json.reconciliation).toBeNull();

      const strict = await runJson(["--by", "ship", "--reconcile"]);
      expect(strict.code).toBe(1);
      expect(strict.err.join("\n")).toContain(ANALYTICS_PATH);
    } finally {
      svc.serveAnalytics = true;
    }
  });

  test("supports --task and --key filters, human output, CLI wiring and rejects bad flags", async () => {
    const byTaskFilter = await runJson(["--by", "rank", "--task", "T-A1"]);
    expect(byTaskFilter.code).toBe(0);
    expect(byTaskFilter.json.total.cost_usd).toBe(0.0496);
    expect(byTaskFilter.json.groups.map((g: { id: string }) => g.id)).toEqual([
      "commander",
      "lieutenant",
    ]);

    const human: string[] = [];
    const code = await runSpendCommand(
      [
        "--by",
        "spacedock",
        "--since",
        "2026-11-01",
        "--until",
        "2026-11-20",
        "--url",
        svc.url,
      ],
      {
        out: (l) => human.push(l),
        err: (l) => human.push(l),
        home,
        fleetHome,
        env: {},
        secrets: sopts,
      },
    );
    expect(code).toBe(0);
    expect(human.join("\n")).toContain("spacedock alpha:");
    expect(human.join("\n")).toContain("matched StarFleet Command analytics");

    // End-to-end through src/cli.ts `main` using a clean fleet home with no OS keychain lookup.
    const cliFleetHome = joinPath(plat, base, "cli-fleet-home");
    mkdirSync(cliFleetHome, { recursive: true });
    const prevFleetHome = process.env.FLEET_HOME;
    process.env.FLEET_HOME = cliFleetHome;
    try {
      const cliOut: string[] = [];
      const cliErr: string[] = [];
      const cliCode = await main(
        [
          "spend",
          "--by",
          "ship",
          "--since",
          "2026-11-01",
          "--until",
          "2026-11-20",
          "--url",
          svc.url,
          "--json",
        ],
        (l) => cliOut.push(l),
        (l) => cliErr.push(l),
      );
      expect(cliErr).toEqual([]);
      expect(cliCode).toBe(0);
      expect(JSON.parse(cliOut[0] as string).reconciliation.matched).toBe(true);
    } finally {
      if (prevFleetHome === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = prevFleetHome;
    }

    const bad = await runJson(["--by", "planet"]);
    expect(bad.code).toBe(1);
    expect(bad.err.join("\n")).toContain("--by must be one of");
  });
});

describe("fleetctl spend when the read is not authorised", () => {
  test("a 401 or 403 is said plainly, with the setup command; the key fixes it", async () => {
    svc.requireAdmin = true;
    // No admin key at all: the name is in neither the registry nor the store.
    await dropSecret(ADMIN_SECRET, sopts);
    try {
      for (const status of [401, 403]) {
        svc.authStatus = status;
        const err: string[] = [];
        const code = await runSpendCommand(["--url", svc.url, "--json"], {
          out: () => {},
          err: (l) => err.push(l),
          home,
          fleetHome,
          env: {},
          secrets: sopts,
        });
        expect(code).not.toBe(0);
        const text = err.join("\n");
        expect(text).toContain(
          "StarFleet Command is running but FleetCommand is not authorised to read usage",
        );
        expect(text).toContain("fleetctl secret set starfleet-admin -");
        expect(text).not.toContain(`answered ${status}`);
      }
      // With the key set, the same service answers.
      await storeSecret(ADMIN_SECRET, ADMIN_TOKEN, sopts);
      const ok: string[] = [];
      const code2 = await runSpendCommand(
        [
          "--url",
          svc.url,
          "--since",
          "2026-11-01",
          "--until",
          "2026-11-20",
          "--json",
        ],
        {
          out: (l) => ok.push(l),
          err: () => {},
          home,
          fleetHome,
          env: {},
          secrets: sopts,
        },
      );
      expect(code2).toBe(0);
      expect(
        (JSON.parse(ok[0] as string) as { total: { requests: number } }).total
          .requests,
      ).toBeGreaterThan(0);
    } finally {
      svc.requireAdmin = false;
      svc.authStatus = 401;
      await storeSecret(ADMIN_SECRET, ADMIN_TOKEN, sopts);
    }
  });

  test("probeUsageRead tells readable from not authorised, and never throws", async () => {
    svc.requireAdmin = true;
    await dropSecret(ADMIN_SECRET, sopts);
    try {
      await expect(probeUsageRead(svc.url, sopts)).resolves.toEqual({
        readable: false,
        status: 401,
        detail: NOT_AUTHORIZED_MESSAGE,
      });
      await storeSecret(ADMIN_SECRET, ADMIN_TOKEN, sopts);
      await expect(probeUsageRead(svc.url, sopts)).resolves.toMatchObject({
        readable: true,
        status: 200,
      });
    } finally {
      svc.requireAdmin = false;
      await storeSecret(ADMIN_SECRET, ADMIN_TOKEN, sopts);
    }
  });
});

describe("fleetctl spend when StarFleet Command is not running", () => {
  test("says plainly that it is not reachable and how to start it", async () => {
    const err: string[] = [];
    const code = await runSpendCommand(
      ["--url", "http://127.0.0.1:9", "--json"],
      {
        out: () => {},
        err: (l) => err.push(l),
        home,
        fleetHome,
        env: {},
        secrets: sopts,
        fetch: (async () => {
          throw new Error("Unable to connect");
        }) as unknown as typeof fetch,
      },
    );
    expect(code).not.toBe(0);
    const text = err.join("\n");
    expect(text).toContain(
      "StarFleet Command is not reachable at http://127.0.0.1:9",
    );
    expect(text).toContain("fleetctl route start");
  });
});
