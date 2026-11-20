// Plan task 122: local models for coding tasks. A fake oMLX server, a fake StarFleet Command
// that records usage under the Ship's key, and a stand-in harness (test/fixtures/fake-coder.mjs)
// stand for the real ones; nothing here reaches a real server or key. The same command on
// macOS and Windows: bun test test/local-models.test.ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { readLedger } from "../src/ledger.ts";
import {
  commanderGate,
  LOCAL_DOWN_EVENT,
  LOCAL_UP_EVENT,
  parseRoute,
  resolveRank,
  runLocalCommand,
} from "../src/local-models.ts";
import { proveHarness, readProofs, runProofCheck } from "../src/local-proof.ts";
import { addProvider } from "../src/providers.ts";
import { type SecretBackend, storeSecret } from "../src/secret-store.ts";
import { buildSpend, readEntry, runSpendCommand } from "../src/spend.ts";
import { SHIP_CLASSES } from "../src/adapters.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";

const OMLX_KEY = "sk-omlx-local-0123456789";
const SHIP_KEY = "sk-ship-s1-commander-0123456789";
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-local-")));
const store = new Map<string, string>();
const backend: SecretBackend = {
  set: async (k, v) => void store.set(k.name, v),
  get: async (k) => store.get(k.name) ?? null,
  remove: async (k) => store.delete(k.name),
};
const sopts = { home: base, fleetHome: base, backend };

let omlx: Server;
let omlxUp = false;
let omlxPort = 0;
let gateway: Server;
let gatewayUrl = "";
const usage: Record<string, unknown>[] = [];

function listen(s: Server): Promise<number> {
  return new Promise((r) =>
    s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)),
  );
}
const body = (req: import("node:http").IncomingMessage): Promise<string> =>
  new Promise((r) => {
    let t = "";
    req.on("data", (c) => {
      t += c;
    });
    req.on("end", () => r(t));
  });

beforeAll(async () => {
  omlx = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.headers.authorization !== `Bearer ${OMLX_KEY}`) {
      res.statusCode = 401;
      return void res.end("{}");
    }
    if (req.url === "/v1/models")
      return void res.end(JSON.stringify({ data: [{ id: "qwen-test" }] }));
    if (req.url === "/v1/chat/completions") {
      await body(req);
      return void res.end(
        JSON.stringify({
          choices: [{ message: { content: "ok" } }],
          usage: { prompt_tokens: 120, completion_tokens: 30 },
        }),
      );
    }
    res.statusCode = 404;
    res.end("{}");
  });
  omlxPort = await listen(omlx);
  omlxUp = true;
  gateway = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/usage/history")
      return void res.end(JSON.stringify({ requests: usage }));
    if (req.url === "/v1/chat/completions") {
      if (req.headers.authorization !== `Bearer ${SHIP_KEY}`) {
        res.statusCode = 401;
        return void res.end("{}");
      }
      const { model } = JSON.parse(await body(req)) as { model: string };
      if (model.startsWith("omlx/")) {
        const up = await fetch(
          `http://127.0.0.1:${omlxPort}/v1/chat/completions`,
          {
            method: "POST",
            headers: { authorization: `Bearer ${OMLX_KEY}` },
            body: "{}",
          },
        );
        const j = (await up.json()) as {
          usage: { prompt_tokens: number; completion_tokens: number };
        };
        usage.push({
          apiKeyName: "fleet-s1-commander",
          provider: "omlx",
          model: model.slice(5),
          promptTokens: j.usage.prompt_tokens,
          completionTokens: j.usage.completion_tokens,
          cost: 0,
        });
      } else
        usage.push({
          apiKeyName: "fleet-s1-commander",
          provider: "hosted",
          model,
          promptTokens: 1000,
          completionTokens: 200,
          cost: 0.02,
        });
      return void res.end('{"choices":[{"message":{"content":"ok"}}]}');
    }
    res.statusCode = 404;
    res.end("{}");
  });
  gatewayUrl = `http://127.0.0.1:${await listen(gateway)}`;
  await storeSecret("omlx-key", OMLX_KEY, sopts);
  await storeSecret("ship-key", SHIP_KEY, sopts);
  addProvider(
    {
      name: "omlx",
      server: `http://127.0.0.1:${omlxPort}/v1`,
      key: "omlx-key",
    },
    { fleetHome: base },
  );
});
afterAll(() => {
  omlx.closeAllConnections();
  omlx.close();
  gateway.closeAllConnections();
  gateway.close();
  rmSync(base, { recursive: true, force: true });
});

function stopOmlx(): Promise<void> {
  return new Promise((r) => {
    omlx.closeAllConnections();
    omlx.close(() => r());
  });
}

let n = 0;
/** A directory with a charter holding the given routes; no git needed for the route logic. */
function repoWith(routes: string): string {
  const dir = join(base, `repo${n++}`);
  mkdirSync(join(dir, ".fleet"), { recursive: true });
  writeFileSync(
    join(dir, ".fleet", "ops.toml"),
    `schema_version = 1\n${routes}`,
  );
  return dir;
}
const LEDGER = { home: base, mirrorDir: null };
const events = (repo: string, kind: string) =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records.filter(
    (r) => r.kind === kind,
  );
const ropts = {
  home: base,
  fleetHome: base,
  ledger: LEDGER,
  probe: { secrets: sopts, timeoutMs: 1500 },
};

describe("naming a local model in a route", () => {
  test("an entry that names a provider is local, a hosted one is not", () => {
    const e = parseRoute("omlx/qwen3-coder, starfleet/commander", [
      { name: "omlx" },
    ]);
    expect(e).toEqual([
      { entry: "omlx/qwen3-coder", provider: "omlx", model: "qwen3-coder" },
      {
        entry: "starfleet/commander",
        provider: null,
        model: "starfleet/commander",
      },
    ]);
    expect(parseRoute("omlx/", [{ name: "omlx" }])[0]?.provider).toBeNull();
  });

  test("the charter takes routes.local_down and refuses another word", () => {
    expect(
      parseCharter(
        'schema_version = 1\n[routes]\ncommander = "omlx/a"\nlocal_down = "hold"\n',
      ).local_down,
    ).toBe("hold");
    expect(parseCharter("schema_version = 1\n").local_down).toBeUndefined();
    expect(() =>
      parseCharter('schema_version = 1\n[routes]\nlocal_down = "wait"\n'),
    ).toThrow("routes.local_down");
  });
});

describe("the sample Ship on a local model", () => {
  test("a route with no local model calls nothing", async () => {
    const repo = repoWith('[routes]\ncommander = "starfleet/commander"\n');
    const r = await resolveRank(repo, "commander", ropts);
    expect(r).toMatchObject({ status: "hosted", use: "starfleet/commander" });
  });

  test("the harness finishes the task, its requests show against oMLX with tokens and no cost, and the shield is untouched", async () => {
    const repo = repoWith(
      '[routes]\ncommander = "omlx/qwen-test,starfleet/commander"\n',
    );
    const r = await resolveRank(repo, "commander", { ...ropts, ship: "s1" });
    expect(r).toMatchObject({
      status: "local",
      use: "omlx/qwen-test",
      recorded: null,
    });

    const result = await proveHarness({
      shipClass: "claude-code",
      model: "omlx/qwen-test",
      url: gatewayUrl,
      keyName: "ship-key",
      secrets: sopts,
      fleetHome: base,
      program: process.execPath,
      argv: [join(import.meta.dir, "fixtures", "fake-coder.mjs")],
      timeoutMs: 60_000,
    });
    expect(result).toMatchObject({
      passed: true,
      exit_code: 0,
      class: "claude-code",
    });
    expect(readProofs({ fleetHome: base }).at(-1)?.model).toBe(
      "omlx/qwen-test",
    );

    // The Ship also spent a hosted request that does cost.
    await fetch(`${gatewayUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${SHIP_KEY}` },
      body: JSON.stringify({ model: "starfleet/commander" }),
    });
    const lines: string[] = [];
    const code = await runSpendCommand(
      ["--url", gatewayUrl, "--json", "--repo", repo],
      {
        out: (l) => lines.push(l),
        err: (l) => lines.push(l),
        home: base,
        fleetHome: base,
        secrets: sopts,
      },
    );
    expect(code).toBe(0);
    const rep = JSON.parse(lines[0] as string);
    const local = rep.rows.find(
      (x: { provider: string }) => x.provider === "omlx",
    );
    expect(local).toMatchObject({
      key: "fleet-s1-commander",
      ship: "s1",
      model: "qwen-test",
      local: true,
      requests: 1,
      input: 120,
      output: 30,
      cost_usd: null,
    });
    expect(rep.ships[0]).toMatchObject({
      ship: "s1",
      spent_usd: 0.02,
      local_requests: 1,
      local_tokens: 150,
    });
  });

  test("local requests never count against a shield", () => {
    const entries = [
      {
        key: "fleet-s2-commander",
        provider: "omlx",
        model: "q",
        input: 5000,
        output: 900,
        costUsd: 3,
      },
      {
        key: "fleet-s2-commander",
        provider: "hosted",
        model: "h",
        input: 10,
        output: 10,
        costUsd: 0.5,
      },
    ];
    const r = buildSpend(entries, ["omlx"], new Map([["s2", 1]]));
    expect(r.ships[0]).toMatchObject({
      shield_usd: 1,
      spent_usd: 0.5,
      remaining_usd: 0.5,
    });
    expect(r.rows.find((x) => x.local)?.cost_usd).toBeNull();
  });

  test("a usage row is read under the field names a service may use", () => {
    expect(
      readEntry({
        apiKey: { name: "k" },
        model: "omlx/q",
        tokens: { input: 3, output: 4 },
      }),
    ).toMatchObject({
      key: "k",
      provider: "omlx",
      input: 3,
      output: 4,
      costUsd: null,
    });
    expect(readEntry({})).toBeNull();
  });

  test("the check fails on the unfixed file and a harness that does not edit it does not pass", async () => {
    const r = await proveHarness({
      shipClass: "codex",
      model: "omlx/qwen-test",
      url: gatewayUrl,
      fleetHome: base,
      program: process.execPath,
      argv: ["-e", "process.exit(0)"],
      timeoutMs: 30_000,
    });
    expect(r.passed).toBe(false);
    expect(r.detail).toContain("slugify");
    const dir = mkdtempSync(join(base, "chk-"));
    writeFileSync(join(dir, "slug.mjs"), "export const slugify = (s) => s;\n");
    expect((await runProofCheck(dir)).passed).toBe(false);
  });
});

describe("the server being away", () => {
  test("it falls back to the next model, with one ledger record however often it is asked", async () => {
    const repo = repoWith(
      '[routes]\ncommander = "omlx/qwen-test,starfleet/commander"\nlocal_down = "fallback"\n',
    );
    await stopOmlx();
    omlxUp = false;
    const a = await resolveRank(repo, "commander", { ...ropts, ship: "s1" });
    expect(a).toMatchObject({ status: "fallback", use: "starfleet/commander" });
    expect(a.recorded).not.toBeNull();
    const b = await resolveRank(repo, "commander", { ...ropts, ship: "s1" });
    expect(b.status).toBe("fallback");
    expect(b.recorded).toBeNull();
    const rec = events(repo, LOCAL_DOWN_EVENT);
    expect(rec).toHaveLength(1);
    expect(rec[0]?.data).toMatchObject({
      ship: "s1",
      rank: "commander",
      provider: "omlx",
      action: "fallback",
      use: "starfleet/commander",
    });
    expect(JSON.stringify(rec)).not.toContain(OMLX_KEY);
  });

  test("it holds the Ship when the charter says hold, with one record", async () => {
    const repo = repoWith(
      '[routes]\ncommander = "omlx/qwen-test,starfleet/commander"\nlocal_down = "hold"\n',
    );
    const lines: string[] = [];
    const run = () =>
      runLocalCommand(
        "resolve",
        ["commander", "--repo", repo, "--ship", "s1", "--json"],
        {
          ...ropts,
          out: (l) => lines.push(l),
          err: (l) => lines.push(l),
          gatewayUrl: () => gatewayUrl,
        },
      );
    // findRepoRoot needs git.
    spawnSync("git", ["init", "-q"], { cwd: repo });
    expect(await run()).toBe(3);
    expect(await run()).toBe(3);
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      status: "hold",
      use: null,
    });
    expect(events(repo, LOCAL_DOWN_EVENT)).toHaveLength(1);
    expect(events(repo, LOCAL_DOWN_EVENT)[0]?.data).toMatchObject({
      action: "hold",
    });
  });

  test("a local model alone in a route holds the Ship even when the charter says fallback", async () => {
    const repo = repoWith('[routes]\ncommander = "omlx/qwen-test"\n');
    const r = await resolveRank(repo, "commander", ropts);
    expect(r).toMatchObject({ status: "hold", use: null });
    expect(events(repo, LOCAL_DOWN_EVENT)).toHaveLength(1);
  });

  test("a held Ship is not dispatched, and a fallback only notes it", async () => {
    const repo = repoWith(
      '[routes]\ncommander = "omlx/qwen-test"\nlocal_down = "hold"\n',
    );
    const charter = parseCharter(
      readFileSync(join(repo, ".fleet", "ops.toml"), "utf8"),
    );
    const gate = commanderGate({ ...ropts });
    const g = await gate({ repo, ship: "s1", charter });
    expect(g.hold).toContain("held");

    const calls: string[] = [];
    const client = {
      call: async (m: string) => (calls.push(m), { terminals: [] }),
    };
    const PLAN = JSON.parse(
      readFileSync(
        join(import.meta.dir, "fixtures", "plan-sample.json"),
        "utf8",
      ),
    ) as Plan;
    const git = join(base, "disp");
    mkdirSync(git);
    for (const a of [
      ["init", "-q"],
      ["config", "user.email", "t@example.invalid"],
      ["config", "user.name", "t"],
      ["commit", "-q", "--allow-empty", "-m", "i"],
    ])
      spawnSync("git", a, { cwd: git });
    commission(git);
    await importPlan(git, JSON.stringify(PLAN), { home: base });
    writeFileSync(
      join(git, ".fleet", "ops.toml"),
      readFileSync(join(repo, ".fleet", "ops.toml")),
    );
    await expect(
      dispatchTask(
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
        client as any,
        {
          task: "P1.SS1.SH2.T1",
          repo: git,
          kind: "build",
          shipClass: SHIP_CLASSES[0] as (typeof SHIP_CLASSES)[number],
        },
        { home: base, ledger: LEDGER, routeGate: gate },
      ),
    ).rejects.toThrow("held");
    expect(calls).toEqual([]);
  });

  test("when the server answers again that is written once as well", async () => {
    const repo = repoWith(
      '[routes]\ncommander = "omlx/qwen-test,starfleet/commander"\n',
    );
    // Down first (the server is stopped), then back up on the same port.
    expect((await resolveRank(repo, "commander", ropts)).status).toBe(
      "fallback",
    );
    omlx.listen(omlxPort, "127.0.0.1");
    await new Promise((r) => setTimeout(r, 100));
    omlxUp = true;
    const up = await resolveRank(repo, "commander", ropts);
    expect(up).toMatchObject({ status: "local", use: "omlx/qwen-test" });
    expect(up.recorded).not.toBeNull();
    expect(events(repo, LOCAL_DOWN_EVENT)).toHaveLength(1);
    expect(events(repo, LOCAL_UP_EVENT)).toHaveLength(1);
    expect(omlxUp).toBe(true);
  });
});
