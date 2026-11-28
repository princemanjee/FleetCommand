// Plan task 84: deflector shields. A fake StarFleet Command on a
// local port stands in for OmniRoute and a fake value store for the operating
// system's; nothing here touches a real service or secret store. The same
// command on macOS and Windows: bun test test/shield.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commission } from "../src/commission.ts";
import { addItem } from "../src/plan-store.ts";
import { runRouteCommand } from "../src/route.ts";
import { syncRoutes } from "../src/route-sync.ts";
import {
  applyShields,
  BUDGET_KIND,
  recordBudgetRefusal,
  splitLimits,
} from "../src/shield.ts";
import { readBridgeLog, writeBridgeLog } from "../src/bridge-log.ts";
import { readLedger, ledgerPath } from "../src/ledger.ts";
import { listInbox } from "../src/inbox.ts";
import { listPending, wakeQueuePaths } from "../src/wake-queue.ts";
import type { SecretBackend } from "../src/secret-store.ts";
import { launchShip } from "../src/ship.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-shield-")));
const home = join(base, "home");
mkdirSync(home);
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

interface Fake {
  url: string;
  keys: Map<
    string,
    { id: string; name: string; key: string; allowedModels: string[] }
  >;
  budgets: Map<string, Record<string, number>>;
  spend: Map<string, number>;
  combos: { id: string; name: string; models: string[] }[];
}

/** A fake StarFleet Command: keys, combos, a budget API and one chat endpoint that enforces it. */
function fakeService(): Promise<Fake> {
  const f: Fake = {
    url: "",
    keys: new Map(),
    budgets: new Map(),
    spend: new Map(),
    combos: [],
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
        const token = (req.headers.authorization ?? "").replace("Bearer ", "");
        const k = [...f.keys.values()].find((x) => x.key === token);
        if (k === undefined) return send(401, {});
        const spent = f.spend.get(k.id) ?? 0;
        const limit = f.budgets.get(k.id)?.dailyLimitUsd;
        if (limit !== undefined && spent >= limit)
          return send(429, {
            error: { code: "budget_exceeded", message: "daily budget used up" },
          });
        f.spend.set(k.id, spent + 0.01); // every request costs one cent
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

let n = 0;
async function repoWithShips(routes: string[]): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git(dir, "add", "a.txt");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  appendFileSync(
    join(dir, ".fleet", "ops.toml"),
    `\n[routes]\n${routes.join("\n")}\n`,
  );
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
  for (const s of ["s1", "s2"]) {
    await addItem(dir, { level: "sprint", id: s, parent: "SS1", title: s });
    await addItem(dir, { level: "task", id: `${s}t`, parent: s, title: "T" });
  }
  return dir;
}

const ROUTES = [
  'first_mate = "fm-model"',
  'captain = "cap-model"',
  'commander = "cmd-model"',
  'lieutenant = "lt-model"',
];

describe("deflector shields", () => {
  test("splits a Ship's limits equally across its keys", () => {
    expect(splitLimits({ daily: 0.01, weekly: 3, monthly: 9 }, 3)).toEqual({
      daily: 0.003333,
      weekly: 1,
      monthly: 3,
    });
  });

  test("with a 0.01 dollar daily limit the next request is refused and one budget record follows", async () => {
    const repo = await repoWithShips(ROUTES);
    process.env.FLEET_HOME = home;
    await launchShip(repo, "s1", { budgetUsd: 5 });
    const log = readBridgeLog(repo, "s1");
    if (!log?.budget) throw new Error("no budget");
    writeBridgeLog(repo, {
      ...log,
      budget: { ...log.budget, daily_usd: 0.01 },
    });
    const svc = await fakeService();
    const backend = new FakeBackend();
    const o = { root: repo, url: svc.url, home, backend };
    await syncRoutes(o);

    const dry = await applyShields({ ...o, dryRun: true });
    expect(dry.changes.length).toBe(3);
    expect(svc.budgets.size).toBe(0);
    const first = await applyShields(o);
    expect(first.problems).toEqual([]);
    expect(svc.budgets.size).toBe(3);
    expect((await applyShields(o)).changes).toEqual([]);
    expect(readBridgeLog(repo, "s1")?.budget?.shielded_at).toBeString();
    expect(readBridgeLog(repo, "s1")?.budget?.daily_usd).toBe(0.01);

    // the Commander's key: the first request is let through, the next is refused
    const cmd = [...svc.keys.values()].find(
      (k) => k.name === "fleet-s1-commander",
    );
    if (!cmd) throw new Error("no commander key");
    const ask = () =>
      fetch(`${svc.url}/v1/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${cmd.key}` },
        body: "{}",
      });
    expect((await ask()).status).toBe(200);
    const refused = await ask();
    expect(refused.status).toBe(429);
    const text = await refused.text();
    expect(text).toContain("budget_exceeded");

    const r = await recordBudgetRefusal(
      { root: repo, ship: "s1", rank: "commander", text },
      { home, backend },
    );
    expect(r.recorded).toBe(true);
    expect(r.messaged).toBe("s1"); // the Captain in command: every Ship has one (decision D18)
    const budgetRecords = () =>
      readLedger(ledgerPath(repo)).records.filter(
        (x) => x.kind === BUDGET_KIND,
      );
    expect(budgetRecords().length).toBe(1);
    expect(listInbox(repo, "s1").length).toBe(1);
    const wakes = listPending(wakeQueuePaths(home));
    expect(wakes.length).toBe(1);
    expect(wakes[0]?.ship).toBe("s1");

    // a retry the same day adds nothing
    const again = await recordBudgetRefusal(
      { root: repo, ship: "s1", rank: "commander", text },
      { home, backend },
    );
    expect(again.recorded).toBe(false);
    expect(budgetRecords().length).toBe(1);
    expect(listPending(wakeQueuePaths(home)).length).toBe(1);

    // other failures are not budget refusals
    expect(
      (
        await recordBudgetRefusal(
          { root: repo, ship: "s1", rank: "captain", text: "timeout" },
          { home, backend },
        )
      ).recorded,
    ).toBe(false);
  });

  test("route shield and route refused run from the command line", async () => {
    const repo = await repoWithShips(ROUTES);
    process.env.FLEET_HOME = home;
    await launchShip(repo, "s2", { budgetUsd: 3 });
    const svc = await fakeService();
    const backend = new FakeBackend();
    await syncRoutes({ root: repo, url: svc.url, home, backend });
    const out: string[] = [];
    const err: string[] = [];
    const io = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      home,
    };
    expect(
      await runRouteCommand(["shield", "--root", repo, "--url", svc.url], io),
    ).toBe(0);
    expect(out.join("\n")).toContain("set budget fleet-s2-captain");
    expect(svc.budgets.size).toBe(3);
    expect(
      await runRouteCommand(
        [
          "refused",
          "--root",
          repo,
          "--ship",
          "s2",
          "--rank",
          "lieutenant",
          "--",
          "429 budget_exceeded",
        ],
        io,
      ),
    ).toBe(0);
    expect(out.join("\n")).toContain("recorded the budget refusal for s2");
  });

  // B24r: with no rank routes the command fails; it does not also say `no changes`.
  test("a charter with no rank routes fails without `no changes`", async () => {
    const repo = await repoWithShips([]);
    process.env.FLEET_HOME = home;
    const svc = await fakeService();
    const out: string[] = [];
    const err: string[] = [];
    const code = await runRouteCommand(
      ["shield", "--dry-run", "--root", repo, "--url", svc.url],
      {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        home,
      },
    );
    expect(code).toBe(1);
    expect(out.join("\n")).not.toContain("no changes");
    expect(err.join("\n")).toContain(
      "the charter has no route for any rank, so no keys",
    );
  });
});
