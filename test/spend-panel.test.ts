// Plan task 95: the Spend and usage panel's data. A fake StarFleet Command on a local port
// serves today's usage; a throwaway commissioned repository gives the Ship its shield; fake
// Claude Code and Codex session logs sit under a temporary home. The check the plan names:
// the panel's total for the day equals `fleetctl spend --period today --json`. Same command
// on macOS and Windows: bun test test/spend-panel.test.ts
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
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { addItem } from "../src/plan-store.ts";
import { launchShip } from "../src/ship.ts";
import { NOT_AUTHORIZED_MESSAGE, runSpendCommand } from "../src/spend.ts";
import {
  agentOfEntry,
  buildSpendPanel,
  markOutsideGateway,
  runSpendPanelCommand,
  type SpendPanel,
  monthStart,
  weekStart,
} from "../src/spend-panel.ts";

const plat = { platform: process.platform as Platform };
const base = realpathSync(mkdtempSync(joinPath(plat, tmpdir(), "fc-panel-")));
const fleetHome = joinPath(plat, base, "fleet-home");
const home = joinPath(plat, base, "home");
const repo = joinPath(plat, base, "gamma");
mkdirSync(fleetHome, { recursive: true });
mkdirSync(home, { recursive: true });

const DAY = "2026-11-20";
const now = new Date(`${DAY}T12:00:00.000Z`);
const ts = (h: number) => `${DAY}T${String(h).padStart(2, "0")}:00:00.000Z`;

const rows = [
  {
    id: "a",
    timestamp: ts(9),
    apiKeyName: "fleet-SH-G1-commander",
    session: "T-G1",
    provider: "anthropic",
    model: "claude-sonnet",
    promptTokens: 1000,
    completionTokens: 200,
    costUsd: 0.0123,
  },
  {
    id: "b",
    timestamp: ts(10),
    apiKeyName: "fleet-SH-G1-captain",
    session: "SH-G1",
    provider: "anthropic",
    model: "claude-opus",
    promptTokens: 500,
    completionTokens: 100,
    costUsd: 0.0377,
  },
  {
    id: "c",
    timestamp: ts(11),
    apiKeyName: "external-key",
    provider: "openai",
    model: "gpt-5",
    promptTokens: 300,
    completionTokens: 50,
    costUsd: 0.005,
  },
  {
    // Yesterday: not in today's panel.
    id: "d",
    timestamp: "2026-11-19T12:00:00.000Z",
    apiKeyName: "fleet-SH-G1-commander",
    session: "T-G1",
    provider: "anthropic",
    model: "claude-sonnet",
    promptTokens: 9000,
    completionTokens: 900,
    costUsd: 9,
  },
];

let server: Server;
let url = "";

function git(cwd: string, args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

beforeAll(async () => {
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "-q", "-b", "main"]);
  git(repo, ["config", "user.email", "test@example.invalid"]);
  git(repo, ["config", "user.name", "Test"]);
  writeFileSync(joinPath(plat, repo, "README.md"), "# gamma\n");
  git(repo, ["add", "README.md"]);
  git(repo, ["commit", "-q", "-m", "init"]);
  commission(repo, { home, fleetHome });
  writeFileSync(
    joinPath(plat, repo, ".fleet", "ledger", "plan.json"),
    `${JSON.stringify({
      title: "gamma",
      project: "gamma",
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
  await addItem(repo, { level: "epic", id: "P1", title: "Planet" }, { home });
  await addItem(
    repo,
    { level: "feature", id: "P1.SS1", parent: "P1", title: "Station" },
    { home },
  );
  await addItem(
    repo,
    { level: "sprint", id: "SH-G1", parent: "P1.SS1", title: "SH-G1" },
    { home },
  );
  await addItem(
    repo,
    { level: "task", id: "T-G1", parent: "SH-G1", title: "T-G1" },
    { home },
  );
  await launchShip(repo, "SH-G1", { home, budgetUsd: 5 });

  // Session logs: Claude Code used 2,000 tokens today (1,500 through the gateway); Codex none.
  const dir = joinPath(plat, home, ".claude", "projects", "p");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    joinPath(plat, dir, "s.jsonl"),
    `${JSON.stringify({
      type: "assistant",
      timestamp: ts(12),
      message: {
        id: "m1",
        model: "claude-sonnet-4",
        usage: { input_tokens: 1800, output_tokens: 200 },
      },
    })}\n`,
  );

  server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    res.setHeader("content-type", "application/json");
    if (u.pathname === "/api/usage/history") {
      const since = u.searchParams.get("since");
      const until = u.searchParams.get("until");
      res.end(
        JSON.stringify({
          history: rows.filter((r) => {
            const ms = Date.parse(r.timestamp);
            return (
              (since === null || ms >= Date.parse(since)) &&
              (until === null || ms <= Date.parse(until))
            );
          }),
        }),
      );
      return;
    }
    if (u.pathname === "/api/keys") {
      res.end(JSON.stringify({ keys: [] }));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(base, { recursive: true, force: true });
});

const common = {
  home,
  fleetHome,
  env: {},
  now,
  cwd: repo,
  secrets: { home, fleetHome, env: {} },
};

async function run(
  fn: typeof runSpendCommand,
  args: string[],
): Promise<{ code: number; json: unknown; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await fn([...args, "--url", url, "--repo", repo, "--json"], {
    ...common,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  });
  return { code, json: out[0] ? JSON.parse(out[0]) : null, err };
}

describe("spend panel", () => {
  test("the panel's total for today equals fleetctl spend --period today --json", async () => {
    const spend = await run(runSpendCommand, ["--period", "today"]);
    const panel = await run(runSpendPanelCommand, []);
    expect(spend.code).toBe(0);
    expect(panel.code).toBe(0);
    const s = spend.json as { total: SpendPanel["total"] };
    const p = panel.json as SpendPanel;
    expect(p.total).toEqual(s.total);
    expect(p.total).toMatchObject({
      requests: 3,
      cost_usd: 0.055,
      cost_cents: 6,
    });
    expect(p.day).toBe(DAY);
  });

  test("this week (P8.SS1.SH1.T42): the 7 days to today, yesterday included, equal fleetctl spend --since/--until", async () => {
    const p = (await run(runSpendPanelCommand, [])).json as SpendPanel;
    expect(weekStart(DAY)).toBe("2026-11-14");
    expect(p.week?.since).toBe("2026-11-14");
    expect(p.week?.until).toBe(DAY);
    const s = await run(runSpendCommand, [
      "--since",
      "2026-11-14",
      "--until",
      DAY,
    ]);
    expect(p.week?.total).toEqual(
      (s.json as { total: SpendPanel["total"] }).total,
    );
    expect(p.week?.total.requests).toBe(4);
    expect(p.week?.total.cost_usd).toBe(9.055);
  });

  test("this month (P8.SS1.SH1.T47): the month to today equals fleetctl spend --period month", async () => {
    const p = (await run(runSpendPanelCommand, [])).json as SpendPanel;
    expect(monthStart(DAY)).toBe("2026-11-01");
    expect(p.month?.since).toBe("2026-11-01");
    expect(p.month?.until).toBe(DAY);
    const s = await run(runSpendCommand, ["--period", "month"]);
    expect(p.month?.total).toEqual(
      (s.json as { total: SpendPanel["total"] }).total,
    );
    expect(p.month?.total.requests).toBeGreaterThanOrEqual(
      p.week?.total.requests ?? 0,
    );
  });

  test("totals by spacedock, Ship, rank and task each add up to the total, with the Ship's shield", async () => {
    const p = await buildSpendPanel({ ...common, url, repo });
    for (const d of ["spacedock", "ship", "rank", "task"] as const) {
      const sum = p.by[d].reduce((a, g) => a + g.cost_usd, 0);
      expect(Math.round(sum * 1e4) / 1e4).toBe(p.total.cost_usd);
    }
    expect(p.by.spacedock.map((g) => g.id)).toContain("gamma");
    expect(p.by.ship.find((g) => g.id === "SH-G1")?.cost_usd).toBe(0.05);
    expect(p.by.rank.map((g) => g.id).sort()).toContain("commander");
    expect(p.by.task.find((g) => g.id === "T-G1")?.requests).toBe(1);
    expect(p.ships).toEqual([
      expect.objectContaining({
        ship: "SH-G1",
        shield_usd: 5,
        spent_usd: 0.05,
        remaining_usd: 4.95,
      }),
    ]);
  });

  test("Claude Code usage from the logs sits beside the gateway's, and the part outside it is marked", async () => {
    const p = await buildSpendPanel({ ...common, url, repo });
    const claude = p.agents.find((a) => a.agent === "claude");
    expect(claude).toMatchObject({
      log_tokens: 2000,
      gateway_tokens: 1800,
      outside_tokens: 200,
      outside_gateway: true,
    });
    expect(p.agents.find((a) => a.agent === "codex")).toMatchObject({
      log_tokens: 0,
      gateway_tokens: 350,
      outside_gateway: false,
    });
  });

  test("markOutsideGateway and agentOfEntry", () => {
    const e = (provider: string, model: string) => ({
      key: "k",
      provider,
      model,
      input: 10,
      output: 5,
      costUsd: null,
    });
    expect(agentOfEntry(e("anthropic", "claude-opus"))).toBe("claude");
    expect(agentOfEntry(e("openai", "gpt-5"))).toBe("codex");
    expect(agentOfEntry(e("omlx", "qwen"))).toBeNull();
    const [claude, codex] = markOutsideGateway(
      { codex: { tokens: 100, costUsd: 1 } },
      [e("anthropic", "claude-opus")],
    );
    expect(claude).toMatchObject({
      outside_gateway: false,
      gateway_tokens: 15,
    });
    expect(codex).toMatchObject({ outside_gateway: true, outside_tokens: 100 });
  });

  test("a bad option is refused", async () => {
    const r = await run(runSpendPanelCommand, ["--nope"]);
    expect(r.code).toBe(1);
  });

  test("a 401 is answered as not authorised, with the setup command, in the JSON the page reads", async () => {
    const auth = createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.statusCode = 401;
      res.end(JSON.stringify({ error: "unauthorized" }));
    });
    await new Promise<void>((resolve) =>
      auth.listen(0, "127.0.0.1", () => resolve()),
    );
    const ref = `http://127.0.0.1:${(auth.address() as { port: number }).port}`;
    try {
      const out: string[] = [];
      const err: string[] = [];
      const code = await runSpendPanelCommand(["--json", "--url", ref], {
        ...common,
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      });
      expect(code).toBe(1);
      // The line the page reads, and the JSON it is answered with, say the same words.
      expect(err.join("\n")).toBe(
        `fleetctl spend panel: ${NOT_AUTHORIZED_MESSAGE}`,
      );
      const body = JSON.parse(out[0] as string);
      expect(body.status).toBe("unauthorised");
      expect(body.day).toBe(DAY);
      expect(body.message).toContain(
        "StarFleet Command is running but FleetCommand is not authorised to read usage",
      );
      expect(body.message).toBe(NOT_AUTHORIZED_MESSAGE);
      expect(body.error.message).toBe(NOT_AUTHORIZED_MESSAGE);
    } finally {
      auth.closeAllConnections();
      auth.close();
    }
  });

  test("a service that does not answer is answered as down, with the start command", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSpendPanelCommand(["--json", "--url", url], {
      ...common,
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      fetch: (async () => {
        throw new Error("Unable to connect");
      }) as unknown as typeof fetch,
    });
    expect(code).toBe(1);
    expect(err.join("\n")).toContain("StarFleet Command is not reachable");
    const body = JSON.parse(out[0] as string);
    expect(body.status).toBe("down");
    expect(body.message).toContain("StarFleet Command is not reachable");
    expect(body.message).toContain("fleetctl route start");
  });

  test("a day with no requests is an answer, not an error: no spend yet", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSpendPanelCommand(
      ["--json", "--date", "2026-11-18", "--url", url],
      { ...common, out: (l) => out.push(l), err: (l) => err.push(l) },
    );
    expect(code).toBe(0);
    expect(err).toEqual([]);
    const body = JSON.parse(out[0] as string) as SpendPanel;
    expect(body.day).toBe("2026-11-18");
    expect(body.total.requests).toBe(0);
  });
});
