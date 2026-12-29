// Plan task 85: routing at launch for each harness. A fake StarFleet Command on a local
// port keeps the requests it serves (the session header and the key name) and lists them
// by task id or key; a fake core records the launch; a fake value store stands in for the
// operating system's. The "turn" is played by the test as the harness would make it, from
// the very environment and arguments the launch handed over. Nothing here starts a real
// harness, contacts a real service or touches the real secret store. The same on macOS and
// Windows: bun test test/launch-route.test.ts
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
import {
  type LaunchRouting,
  ROUTE_KEY_ENV,
  SESSION_HEADER,
  SHIP_CLASSES,
  type ShipClass,
} from "../src/adapters.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import { getFleetHome, writeFleetSettings } from "../src/fleet-home.ts";
import {
  addressForAgent,
  LABEL_ROUTE_KEY,
  makeRouting,
  ROUTED_HARNESSES,
  routeLaunch,
  routingConfigured,
  taskKeySecretName,
  taskUsage,
} from "../src/launch-route.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { providerKeySecretName } from "../src/providers.ts";
import { runRouteCommand } from "../src/route.ts";
import { keySecretName } from "../src/route-sync.ts";
import type { SecretBackend } from "../src/secret-store.ts";
import { storeSecret } from "../src/secret-store.ts";
import { allowCodexOnWindows } from "./codex-on-windows.ts";

allowCodexOnWindows();

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-lroute-")));
const home = join(base, "home");
mkdirSync(home);
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const SHIP = "P1.SS1.SH2";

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

interface Served {
  path: string;
  session: string | null;
  keyName: string | null;
  bearer: string;
}
interface Fake {
  url: string;
  served: Served[];
  keysMade: { name: string; allowedModels: string[]; expiresAt?: string }[];
  close(): void;
}

/** A StarFleet Command stand-in: keys by value, requests kept, usage listed by session or key name. */
async function fakeStarfleet(
  shipKeys: Record<string, string> = {},
): Promise<Fake> {
  const keyNames = new Map<string, string>(Object.entries(shipKeys));
  const served: Served[] = [];
  const keysMade: Fake["keysMade"] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
    });
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      const u = new URL(req.url ?? "/", "http://x");
      const bearer = String(req.headers.authorization ?? "").replace(
        /^Bearer /,
        "",
      );
      if (u.pathname === "/api/keys" && req.method === "POST") {
        const b = JSON.parse(body);
        keysMade.push(b);
        const key = `sk-task-${keysMade.length}`;
        keyNames.set(key, b.name);
        res.end(JSON.stringify({ key, id: b.name }));
        return;
      }
      if (u.pathname === "/api/usage/requests") {
        const s = u.searchParams.get("session");
        const k = u.searchParams.get("key");
        const hit = served.filter(
          (r) =>
            (s === null || r.session === s) && (k === null || r.keyName === k),
        );
        res.end(JSON.stringify({ requests: hit }));
        return;
      }
      if (u.pathname === "/v1/messages" || u.pathname === "/v1/responses") {
        const name = keyNames.get(bearer) ?? null;
        if (name === null) {
          res.statusCode = 401;
          res.end("{}");
          return;
        }
        served.push({
          path: u.pathname,
          session:
            (req.headers[SESSION_HEADER.toLowerCase()] as string) ?? null,
          keyName: name,
          bearer: "",
        });
        res.end("{}");
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`,
    served,
    keysMade,
    close: () => server.close(),
  };
}

/** One model request, made the way each harness makes it from the launch it was given. */
async function harnessTurn(
  cls: ShipClass,
  r: Pick<LaunchRouting, "env" | "extraArgs">,
): Promise<number> {
  if (cls.name === "claude-code") {
    const headers: Record<string, string> = {
      authorization: `Bearer ${r.env.ANTHROPIC_AUTH_TOKEN}`,
    };
    for (const line of (r.env.ANTHROPIC_CUSTOM_HEADERS ?? "").split("\n")) {
      const i = line.indexOf(":");
      if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return (
      await fetch(`${r.env.ANTHROPIC_BASE_URL}/v1/messages`, {
        method: "POST",
        headers,
        body: "{}",
      })
    ).status;
  }
  // codex: the provider is in `-c key=value` pairs; the key is the named environment variable.
  const cfg = new Map<string, string>();
  for (let i = 0; i < r.extraArgs.length; i++)
    if (r.extraArgs[i] === "-c") {
      const kv = r.extraArgs[i + 1] as string;
      cfg.set(kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1));
    }
  const baseUrl = JSON.parse(
    cfg.get("model_providers.starfleet.base_url") as string,
  );
  const headers: Record<string, string> = {
    authorization: `Bearer ${r.env[ROUTE_KEY_ENV]}`,
  };
  const h = cfg.get("model_providers.starfleet.http_headers");
  if (h !== undefined) {
    const m = /"([^"]+)"\s*=\s*"([^"]*)"/.exec(h);
    if (m !== null) headers[m[1] as string] = m[2] as string;
  }
  return (
    await fetch(`${baseUrl}/responses`, {
      method: "POST",
      headers,
      body: "{}",
    })
  ).status;
}

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

async function sampleRepo(name = "repo"): Promise<string> {
  const dir = join(base, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(PLAN), { home });
  return dir;
}

/** A core that only knows the calls a launch makes; `terminal.run` is recorded. */
function fakeCore(extra: Record<string, unknown> = {}) {
  const runs: Record<string, unknown>[] = [];
  let live: Record<string, unknown> | undefined;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      if (method in extra) return extra[method];
      switch (method) {
        case "terminal.list":
          return {
            terminals: live === undefined ? [] : [live],
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run":
          runs.push(params);
          live = {
            address: "t1",
            argv: params.argv,
            cwd: params.cwd,
            labels: params.labels,
            state: "live",
            status: { state: "idle" },
          };
          return live;
        case "terminal.get":
          return live;
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        default:
          return {};
      }
    }) as never,
  };
  return { client, runs };
}

const CLAUDE = SHIP_CLASSES.find((c) => c.name === "claude-code") as ShipClass;
const CODEX = SHIP_CLASSES.find((c) => c.name === "codex") as ShipClass;
/** A harness that cannot send a custom header. */
const NO_HEADER: ShipClass = {
  ...CLAUDE,
  name: "no-header",
  routing: (o) => ({
    env: { ANTHROPIC_BASE_URL: o.baseUrl, ANTHROPIC_AUTH_TOKEN: o.key },
    extraArgs: [],
    taggedByHeader: false,
  }),
};

let fake: Fake;
const backend = new FakeBackend();
const secrets = { home, backend, env: {} };
beforeAll(async () => {
  fake = await fakeStarfleet({
    "sk-ship-commander": "fleet-P1.SS1.SH2-commander",
    "sk-ship-lieutenant": "fleet-P1.SS1.SH2-lieutenant",
  });
  writeFleetSettings(getFleetHome({ home, env: {} }), {
    schema_version: 1,
    fleet_name: "testfleet",
    starfleet_command: fake.url,
    memory_alpha_sector: "windows",
  });
  await storeSecret(keySecretName(SHIP, "commander"), "sk-ship-commander", {
    ...secrets,
    kind: "key",
  });
  await storeSecret(keySecretName(SHIP, "lieutenant"), "sk-ship-lieutenant", {
    ...secrets,
    kind: "key",
  });
});
afterAll(() => fake.close());

function opts(client: ReturnType<typeof fakeCore>["client"]) {
  return { client: client as never, home, backend, fetch, env: {} };
}

describe("routing at launch", () => {
  test("a fleet with no StarFleet Command setting is not routed", () => {
    const empty = join(base, "empty-home");
    mkdirSync(empty);
    expect(routingConfigured({ home: empty, env: {} })).toBe(false);
    expect(
      makeRouting({ client: fakeCore().client as never, home: empty, env: {} }),
    ).toBeUndefined();
    expect(routingConfigured({ home, env: {} })).toBe(true);
  });

  test("Claude Code: address, the Ship's key and the task id as the session header", async () => {
    const r = await routeLaunch(
      { cls: CLAUDE, rank: "commander", ship: SHIP, task: TASK },
      opts(fakeCore().client),
    );
    expect(r.env.ANTHROPIC_BASE_URL).toBe(fake.url);
    expect(r.env.ANTHROPIC_AUTH_TOKEN).toBe("sk-ship-commander");
    expect(r.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`${SESSION_HEADER}: ${TASK}`);
    expect(r.extraArgs).toEqual([]);
    // The key's name is a label; its value is in the environment only.
    expect(r.labels[LABEL_ROUTE_KEY]).toBe(keySecretName(SHIP, "commander"));
    expect(JSON.stringify(r.labels)).not.toContain("sk-ship");
    expect(r.extraArgs.join(" ")).not.toContain("sk-ship");
    // One turn: StarFleet Command's usage for the task id shows the request.
    expect(await harnessTurn(CLAUDE, r)).toBe(200);
    const used = await taskUsage(fake.url, { task: TASK });
    expect(used.length).toBeGreaterThanOrEqual(1);
    expect(used[0]?.keyName).toBe("fleet-P1.SS1.SH2-commander");
  });

  test("Codex, as a Lieutenant: provider settings, the header in them and the key in the environment", async () => {
    const r = await routeLaunch(
      { cls: CODEX, rank: "lieutenant", ship: SHIP, task: "T-lt" },
      opts(fakeCore().client),
    );
    const args = r.extraArgs.join(" ");
    expect(args).toContain(
      `model_providers.starfleet.base_url="${fake.url}/v1"`,
    );
    expect(args).toContain(`"${SESSION_HEADER}" = "T-lt"`);
    expect(args).not.toContain("sk-ship");
    expect(r.env[ROUTE_KEY_ENV]).toBe("sk-ship-lieutenant");
    expect(await harnessTurn(CODEX, r)).toBe(200);
    expect(
      (await taskUsage(fake.url, { task: "T-lt" })).length,
    ).toBeGreaterThanOrEqual(1);
  });

  test("Codex on Windows adds the sandbox setting that needs no administrator", () => {
    const r = CODEX.routing?.({ baseUrl: "http://h", key: "k" }, "win32");
    expect(r?.extraArgs.join(" ")).toContain("windows.sandbox");
    expect(
      CODEX.routing?.(
        { baseUrl: "http://h", key: "k" },
        "darwin",
      )?.extraArgs.join(" "),
    ).not.toContain("windows.sandbox");
  });

  test("a harness that cannot set a header gets a short-lived key for the task", async () => {
    const task = "T-nohdr";
    const r = await routeLaunch(
      { cls: NO_HEADER, rank: "commander", ship: SHIP, task },
      { ...opts(fakeCore().client), keyHours: 2 },
    );
    expect(r.env.ANTHROPIC_CUSTOM_HEADERS).toBeUndefined();
    expect(r.env.ANTHROPIC_AUTH_TOKEN).not.toBe("sk-ship-commander");
    expect(r.labels[LABEL_ROUTE_KEY]).toBe(taskKeySecretName(task));
    const made = fake.keysMade.find((k) => k.name === `fleet-task-${task}`);
    expect(made?.allowedModels).toEqual(["fleet-commander"]);
    const ttl = Date.parse(made?.expiresAt as string) - Date.now();
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(2 * 3_600_000);
    // Told apart by key: usage for the key's name shows the turn, and none for the task id.
    expect(await harnessTurn(CLAUDE, r)).toBe(200);
    expect(
      (await taskUsage(fake.url, { key: `fleet-task-${task}` })).length,
    ).toBeGreaterThanOrEqual(1);
    // A second launch for the task reuses the key.
    const before = fake.keysMade.length;
    await routeLaunch(
      { cls: NO_HEADER, rank: "commander", ship: SHIP, task },
      opts(fakeCore().client),
    );
    expect(fake.keysMade.length).toBe(before);
  });

  test("a Task with no Ship, or a Ship with no key stored, falls back to a key for the task", async () => {
    const r = await routeLaunch(
      { cls: CLAUDE, rank: "commander", ship: null, task: "T-noship" },
      opts(fakeCore().client),
    );
    // The header still goes: the key is the task's, the task id is the session.
    expect(r.env.ANTHROPIC_CUSTOM_HEADERS).toBe(`${SESSION_HEADER}: T-noship`);
    expect(r.labels[LABEL_ROUTE_KEY]).toBe(taskKeySecretName("T-noship"));
    expect(await harnessTurn(CLAUDE, r)).toBe(200);
    expect(
      (await taskUsage(fake.url, { task: "T-noship" })).length,
    ).toBeGreaterThanOrEqual(1);
  });

  test("a class with no routing is refused", async () => {
    const { routing: _r, ...bare } = CLAUDE;
    await expect(
      routeLaunch(
        { cls: bare as ShipClass, rank: "commander", ship: SHIP, task: TASK },
        opts(fakeCore().client),
      ),
    ).rejects.toThrow("no routing");
  });
});

describe("the address from the agent's Sector", () => {
  test("another Sector's StarFleet Command is reached through the forwarded port in the agent's core", async () => {
    const h = join(base, "home-ssh");
    mkdirSync(h);
    writeFleetSettings(getFleetHome({ home: h, env: {} }), {
      schema_version: 1,
      fleet_name: "testfleet",
      starfleet_command: "http://127.0.0.1:20128",
      starfleet_command_sector: "some-other-sector",
      starfleet_command_transport: "ssh",
      memory_alpha_sector: "windows",
    });
    const { client } = fakeCore({
      "terminal.list": {
        terminals: [
          {
            address: "t7",
            state: "live",
            labels: {
              "fleet.service": "starfleet-command",
              "fleet.sector": "some-other-sector",
              "fleet.tunnel_port": "45678",
            },
          },
        ],
      },
    });
    const a = await addressForAgent({
      client: client as never,
      home: h,
      env: {},
    });
    expect(a.url).toBe("http://127.0.0.1:45678");
    expect(a.tunnel).toBe("t7");
    expect(a.route.transport).toBe("ssh");
  });

  test("its own Sector's, or a listening one, is the address as written", async () => {
    const a = await addressForAgent({
      client: fakeCore().client as never,
      home,
      env: {},
    });
    expect(a.url).toBe(fake.url);
    expect(a.tunnel).toBeNull();
    const h = join(base, "home-listen");
    mkdirSync(h);
    writeFleetSettings(getFleetHome({ home: h, env: {} }), {
      schema_version: 1,
      fleet_name: "testfleet",
      starfleet_command: "http://10.0.0.5:20128/",
      starfleet_command_sector: "some-other-sector",
      starfleet_command_transport: "listen",
      memory_alpha_sector: "windows",
    });
    expect(
      (
        await addressForAgent({
          client: fakeCore().client as never,
          home: h,
          env: {},
        })
      ).url,
    ).toBe("http://10.0.0.5:20128");
  });
});

describe("a Commander launched by dispatch", () => {
  test("is started with the route and its turn shows in StarFleet Command's usage for the task", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const dispatched = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CODEX },
      {
        home,
        ledger: { home, mirrorDir: null },
        sleep: async () => {},
        now: () => 0,
        routing: makeRouting({
          client: core.client as never,
          home,
          backend,
          fetch,
          env: {},
          // The routing machinery, tested with a harness the owner does not route today.
          allowed: { codex: { modelPrefix: "", keySecret: "" } },
        }),
      },
    );
    const run = core.runs[0] as {
      env: Record<string, string>;
      argv: string[];
      labels: Record<string, string>;
    };
    expect(run.argv.join(" ")).toContain(fake.url);
    expect(run.labels["fleet.task"]).toBe(TASK);
    expect(dispatched.labels["fleet.route"]).toBe("starfleet");
    expect(run.argv.join(" ")).not.toContain("sk-ship");
    const before = (await taskUsage(fake.url, { task: TASK })).length;
    expect(
      await harnessTurn(CODEX, { env: run.env, extraArgs: run.argv }),
    ).toBe(200);
    expect((await taskUsage(fake.url, { task: TASK })).length).toBe(before + 1);

    // The command that reads it back.
    const out: string[] = [];
    const code = await runRouteCommand(["usage", "--task", TASK], {
      out: (l) => out.push(l),
      err: () => {},
      home,
      env: {},
      fetch,
      secrets: { backend },
    });
    expect(code).toBe(0);
    expect(out.join("\n")).toContain(`task ${TASK}`);
  });

  test("a Claude Code Commander dispatched on a routed fleet launches on its own login", async () => {
    const repo = await sampleRepo("repo-own-login");
    const core = fakeCore();
    const dispatched = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLAUDE },
      {
        home,
        ledger: { home, mirrorDir: null },
        sleep: async () => {},
        now: () => 0,
        routing: makeRouting({
          client: core.client as never,
          home,
          backend,
          fetch,
          env: {},
        }),
      },
    );
    const run = core.runs[0] as {
      env: Record<string, string>;
      labels: Record<string, string>;
    };
    expect(run.env.ANTHROPIC_BASE_URL).toBeUndefined();
    expect(run.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(dispatched.labels["fleet.route"]).toBeUndefined();
    expect(run.labels["fleet.task"]).toBe(TASK);
  });

  test("Claude Code and Antigravity keep their own login, even when a test allows them", async () => {
    const routing = makeRouting({
      client: fakeCore().client as never,
      home,
      backend,
      fetch,
      env: {},
      allowed: {
        "claude-code": { modelPrefix: "", keySecret: "" },
        antigravity: { modelPrefix: "", keySecret: "" },
      },
    });
    expect(routing).toBeDefined();
    for (const name of ["claude-code", "antigravity", "codex"]) {
      const cls = SHIP_CLASSES.find((c) => c.name === name) as ShipClass;
      const r = await (routing as NonNullable<typeof routing>)({
        cls,
        rank: "commander",
        ship: SHIP,
        task: `own-${name}`,
        model: "omlx/qwen-test",
      });
      expect(r).toEqual({ env: {}, extraArgs: [], labels: {} });
    }
  });

  test("by default only OpenCode on an oMLX model goes through StarFleet Command, with the oMLX key", async () => {
    const OPENCODE = SHIP_CLASSES.find(
      (c) => c.name === "opencode",
    ) as ShipClass;
    expect(Object.keys(ROUTED_HARNESSES)).toEqual(["opencode", "pi"]);
    const routing = makeRouting({
      client: fakeCore().client as never,
      home,
      backend,
      fetch,
      env: {},
    }) as NonNullable<ReturnType<typeof makeRouting>>;
    // Another model: OpenCode launches on its own.
    expect(
      await routing({
        cls: OPENCODE,
        rank: "commander",
        ship: SHIP,
        task: "oc-free",
        model: "opencode/big-pickle",
      }),
    ).toEqual({ env: {}, extraArgs: [], labels: {} });
    // An oMLX model with no oMLX key in the store: refused with what to run.
    await expect(
      routing({
        cls: OPENCODE,
        rank: "commander",
        ship: SHIP,
        task: "oc-nokey",
        model: "omlx/qwen-test",
      }),
    ).rejects.toThrow("route provider add omlx --through starfleet");
    await storeSecret(providerKeySecretName("omlx"), "sk-omlx-provider", {
      ...secrets,
      kind: "key",
    });
    const r = await routing({
      cls: OPENCODE,
      rank: "commander",
      ship: SHIP,
      task: "oc-omlx",
      model: "omlx/qwen-test",
    });
    expect(r.model).toBe("starfleet/omlx/qwen-test");
    expect(r.labels["fleet.route"]).toBe("starfleet");
    expect(r.labels["fleet.route_key"]).toBe(providerKeySecretName("omlx"));
    expect(r.env[ROUTE_KEY_ENV]).toBe("sk-omlx-provider");
    const cfg = JSON.parse(r.env.OPENCODE_CONFIG_CONTENT as string);
    expect(cfg.provider.starfleet.options.baseURL).toBe(`${fake.url}/v1`);
    expect(cfg.provider.starfleet.options.apiKey).toBe(
      `{env:${ROUTE_KEY_ENV}}`,
    );
    expect(cfg.provider.starfleet.options.headers["X-Session-Id"]).toBe(
      "oc-omlx",
    );
    expect(Object.keys(cfg.provider.starfleet.models)).toEqual([
      "omlx/qwen-test",
    ]);
    // The key value is in the environment only, never an argument or a label.
    expect(JSON.stringify([r.extraArgs, r.labels])).not.toContain(
      "sk-omlx-provider",
    );
  });

  test("Pi: any OmniRoute model, through the Task's own key, with a provider file in the Berth", async () => {
    const PI = {
      ...(SHIP_CLASSES.find((c) => c.name === "pi") as ShipClass),
      requireProgram: false,
    };
    const repo = await sampleRepo("repo-pi");
    const core = fakeCore();
    await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: PI,
        model: "omniroute/local-coder",
        brief: "do the small thing",
      } as never,
      {
        home,
        ledger: { home, mirrorDir: null },
        sleep: async () => {},
        now: () => 0,
        routing: makeRouting({
          client: core.client as never,
          home,
          backend,
          fetch,
          env: {},
        }),
      },
    );
    const run = core.runs[0] as {
      env: Record<string, string>;
      argv: string[];
      cwd: string;
      labels: Record<string, string>;
    };
    // The key is the Task's own, in the environment only.
    const key = run.env[ROUTE_KEY_ENV] as string;
    expect(key).toMatch(/^sk-task-/);
    expect(run.labels["fleet.route_key"]).toBe(taskKeySecretName(TASK));
    expect(run.argv.join(" ")).not.toContain(key);
    expect(run.argv).toContain("starfleet/local-coder");
    expect(run.env.PI_CODING_AGENT_DIR).toBe(
      join(run.cwd, ".fleet", "pi-agent"),
    );
    // The provider file names OmniRoute's OpenAI-compatible endpoint and the key's variable.
    const dir = run.env.PI_CODING_AGENT_DIR as string;
    const models = JSON.parse(readFileSync(join(dir, "models.json"), "utf8"));
    expect(models.providers.starfleet.baseUrl).toBe(`${fake.url}/v1`);
    expect(models.providers.starfleet.api).toBe("openai-completions");
    expect(models.providers.starfleet.apiKey).toBe(ROUTE_KEY_ENV);
    expect(models.providers.starfleet.models).toEqual([{ id: "local-coder" }]);
    expect(
      readFileSync(join(dir, "extensions", "fleet-status.ts"), "utf8"),
    ).toContain("7501");
    // No key in any file the route wrote, and git in the Berth sees none of them.
    for (const f of ["models.json", join("extensions", "fleet-status.ts")])
      expect(readFileSync(join(dir, f), "utf8")).not.toContain("sk-");
    const status = spawnSync("git", ["status", "--porcelain"], {
      cwd: run.cwd,
      encoding: "utf8",
    });
    expect(status.stdout).not.toContain("pi-agent");
  });

  test("Pi without a model is refused", async () => {
    const PI = SHIP_CLASSES.find((c) => c.name === "pi") as ShipClass;
    await expect(
      routeLaunch(
        { cls: PI, rank: "commander", ship: SHIP, task: "pi-nomodel" },
        opts(fakeCore().client),
      ),
    ).rejects.toThrow("OmniRoute model");
  });

  test("route usage exits 1 when the task has no request, and wants one of --task or --key", async () => {
    const out: string[] = [];
    const err: string[] = [];
    const o = {
      out: (l: string) => out.push(l),
      err: (l: string) => err.push(l),
      home,
      env: {},
      fetch,
      secrets: { backend },
    };
    expect(await runRouteCommand(["usage", "--task", "nothing"], o)).toBe(1);
    expect(out.join("\n")).toContain("0 requests");
    expect(await runRouteCommand(["usage"], o)).toBe(1);
    expect(err.join("\n")).toContain("--task");
  });
});
