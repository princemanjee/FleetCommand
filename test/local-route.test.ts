// Plan task 123: a harness launched on a local route. The unit tests run against
// a scripted client, a fake secret store and a temporary commissioned repository;
// they check the arguments, the environment, the tunnel, the ledger record and
// that the key's value is in none of them. The proof with a real model server is
// opt-in (test/local-route-proof.test.ts). The same command on macOS and Windows:
//   bun test test/local-route.test.ts
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeAgent, findShipClass, TUNNEL_LABEL } from "../src/adapters.ts";
import { runAgentCommand } from "../src/agent-cli.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { ledgerPath, readLedger } from "../src/ledger.ts";
import {
  checkRoute,
  codexRouteArgs,
  LOCAL_KEY_ENV,
  LOCAL_ROUTES,
  LOCAL_RUN_EVENT,
  type LocalRoute,
  LocalRouteError,
  type LocalRouteLaunch,
  launchLocalAgent,
  opencodeRouteConfig,
  openTunnel,
  parseServer,
  ROUTE_LABEL,
  readRouteSettings,
} from "../src/local-route.ts";
import { runSecretCommand, type SecretBackend } from "../src/secret-store.ts";
import { allowCodexOnWindows } from "./codex-on-windows.ts";

allowCodexOnWindows();

const KEY = "test-value-9f3a7c1d-not-a-real-key";
const codex = findShipClass("codex");

const route: LocalRoute = {
  server: "http://127.0.0.1:8000/v1",
  model: "Qwen3.8-27B-Uncensored-oQ4e-mtp",
  keyName: "local-key",
  program: "/opt/codex/bin/codex",
};

function fakeBackend(): SecretBackend & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    set: async (k, v) => void values.set(k.name, v),
    get: async (k) => values.get(k.name) ?? null,
    remove: async (k) => values.delete(k.name),
  };
}

interface Call {
  method: string;
  params: Record<string, unknown>;
}

/** A scripted core: terminals it was asked to run come back idle (the agent) or live (the tunnel). */
function fakeCore(
  over: { machines?: { name: string; target: string }[] } = {},
) {
  const calls: Call[] = [];
  const terminals = new Map<string, Terminal>();
  let n = 0;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      if (method === "machine.list") return { machines: over.machines ?? [] };
      if (method === "terminal.run") {
        const isAgent = params.argv?.[0] !== "ssh";
        const t = {
          address: `t${++n}`,
          argv: params.argv,
          cols: 200,
          created_ms: 0,
          cwd: params.cwd ?? "/work",
          labels: params.labels ?? {},
          rows: 120,
          screen: "exact",
          state: "live",
          ...(isAgent ? { status: { state: "idle" } } : {}),
        } as unknown as Terminal;
        terminals.set(t.address, t);
        return t;
      }
      if (method === "terminal.get")
        return terminals.get(params.terminal) as Terminal;
      if (method === "terminal.read") return { text: "" };
      if (method === "terminal.list")
        return { terminals: [...terminals.values()], hidden_finished: 0 };
      if (method === "terminal.send") return { started: true, turn: 0 };
      if (method === "terminal.kill") {
        const t = terminals.get(params.terminal) as Terminal;
        (t as { state: string }).state = "finished";
        return t;
      }
      if (method === "terminal.rm") {
        terminals.delete(params.terminal);
        return { removed: params.terminal };
      }
      return {};
    }) as never,
  };
  return { client, calls, terminals };
}

const quick = {
  which: () => "/opt/codex/bin/codex",
  sleep: async () => {},
  now: (() => 0) as () => number,
  freePort: async () => 54321,
  accepts: async () => true,
  sshAlias: () => false,
};

let dir: string;
let repo: string;
let home: string;
let backend: ReturnType<typeof fakeBackend>;
const savedFleetHome = process.env.FLEET_HOME;

function runGit(...args: string[]) {
  const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "fc-local-"));
  repo = join(dir, "repo");
  home = join(dir, "home");
  mkdirSync(repo);
  mkdirSync(home);
  runGit("init", "-q", ".");
  mkdirSync(join(repo, ".fleet", "ledger"), { recursive: true });
  process.env.FLEET_HOME = home;
  backend = fakeBackend();
  await runSecretCommand(["set", "local-key", KEY], {
    out: () => {},
    err: () => {},
    home,
    backend,
  });
});

afterEach(() => {
  if (savedFleetHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedFleetHome;
  rmSync(dir, { recursive: true, force: true });
});

function opts(extra: object = {}) {
  return {
    cwd: repo,
    name: "local1",
    secrets: { home, backend },
    ledger: { home, mirrorDir: join(dir, "mirror") },
    ...extra,
  };
}

/** Every file under `root`, read as text, joined: to look for the key in. */
function everything(root: string): string {
  let all = "";
  for (const name of readdirSync(root)) {
    const p = join(root, name);
    if (name === ".git") continue;
    all += statSync(p).isDirectory() ? everything(p) : readFileSync(p, "utf8");
  }
  return all;
}

describe("the settings", () => {
  test("Codex gets the server as a Responses-format provider, with the key by variable name", () => {
    const args = codexRouteArgs("http://127.0.0.1:8000/v1", "darwin");
    expect(args.filter((a) => a === "-c")).toHaveLength(6);
    const values = args.filter((a) => a !== "-c");
    expect(values).toContain('model_provider="fleet_local"');
    // the harness must not copy its environment, which holds the key, into a file
    expect(values).toContain("features.shell_snapshot=false");
    expect(values).toContain(
      'model_providers.fleet_local.base_url="http://127.0.0.1:8000/v1"',
    );
    expect(values).toContain(
      'model_providers.fleet_local.wire_api="responses"',
    );
    expect(values).toContain(
      `model_providers.fleet_local.env_key="${LOCAL_KEY_ENV}"`,
    );
  });

  test("on Windows Codex is told to use the sandbox that needs no administrator", () => {
    const args = codexRouteArgs("http://127.0.0.1:8000/v1", "win32");
    expect(args).toContain('windows.sandbox="unelevated"');
    expect(
      codexRouteArgs("http://127.0.0.1:8000/v1", "linux").join(" "),
    ).not.toContain("windows.sandbox");
  });

  test("another OpenAI-compatible server is a settings change", () => {
    const ollama = codexRouteArgs("http://127.0.0.1:11434/v1");
    expect(ollama.join(" ")).toContain("http://127.0.0.1:11434/v1");
  });

  test("a bad server, model or key name is refused", () => {
    expect(() => parseServer("not an address")).toThrow(LocalRouteError);
    expect(() => parseServer("ftp://x/v1")).toThrow(/http or https/);
    expect(() => parseServer("http://user:pw@127.0.0.1:8000/v1")).toThrow(
      /credentials/,
    );
    expect(() => checkRoute({ ...route, model: " " })).toThrow(/model/);
    expect(() => checkRoute({ ...route, keyName: "a b" })).toThrow(/key name/);
    expect(() => checkRoute(route)).not.toThrow();
  });

  test("the fleet home can hold the route; the file names the key, never its value", () => {
    expect(readRouteSettings()).toBeNull();
    writeFileSync(
      join(home, "local-route.json"),
      JSON.stringify({ server: route.server, model: "m", key: "local-key" }),
    );
    expect(readRouteSettings()).toEqual({
      server: route.server,
      model: "m",
      keyName: "local-key",
    });
    writeFileSync(join(home, "local-route.json"), '{"key":7}');
    expect(() => readRouteSettings()).toThrow(/must be a string/);
  });
});

describe("launching on this machine", () => {
  test("the harness gets the server and model as arguments and the key only in its environment", async () => {
    const { client, calls } = fakeCore();
    const r = await launchLocalAgent(client, codex, route, opts(), quick);
    const run = calls.find((c) => c.method === "terminal.run") as Call;
    const argv = run.params.argv as string[];
    expect(argv[0]).toBe("/opt/codex/bin/codex");
    expect(argv).toContain("--model");
    expect(argv).toContain(route.model);
    expect(argv.join(" ")).toContain("http://127.0.0.1:8000/v1");
    expect((run.params.env as Record<string, string>)[LOCAL_KEY_ENV]).toBe(KEY);
    expect(run.params.labels).toMatchObject({
      "fleet.class": "codex",
      [ROUTE_LABEL]: "local",
    });
    // the value is nowhere a record is kept
    expect(JSON.stringify(argv)).not.toContain(KEY);
    expect(JSON.stringify(run.params.labels)).not.toContain(KEY);
    expect(JSON.stringify(r)).not.toContain(KEY);
    expect(r.tunnel).toBeNull();
    expect(calls.some((c) => c.method === "machine.list")).toBe(false);
  });

  test("the ledger records that the run used a local model outside StarFleet Command", async () => {
    const { client } = fakeCore();
    const r = await launchLocalAgent(client, codex, route, opts(), quick);
    const { records } = readLedger(ledgerPath(repo, { home }));
    expect(records).toHaveLength(1);
    const rec = records[0];
    expect(rec?.kind).toBe(LOCAL_RUN_EVENT);
    expect(rec?.id).toBe(r.ledgerId);
    expect(rec?.data).toMatchObject({
      class: "codex",
      route: "local",
      outside_starfleet_command: true,
      model: route.model,
      server: route.server,
      key_name: "local-key",
      sector: null,
    });
  });

  test("each run is its own record", async () => {
    const { client } = fakeCore();
    await launchLocalAgent(client, codex, route, opts({ name: "a1" }), quick);
    await launchLocalAgent(client, codex, route, opts({ name: "a2" }), quick);
    const { records } = readLedger(ledgerPath(repo, { home }));
    expect(records.map((x) => x.actor)).toEqual(["a1", "a2"]);
  });

  test("the key's value is in no file the run wrote", async () => {
    const { client } = fakeCore();
    await launchLocalAgent(client, codex, route, opts(), quick);
    expect(everything(dir).includes(KEY)).toBe(false);
  });

  test("a harness that does not speak the OpenAI API is refused before anything starts", async () => {
    const { client, calls } = fakeCore();
    await expect(
      launchLocalAgent(
        client,
        findShipClass("claude-code"),
        route,
        opts(),
        quick,
      ),
    ).rejects.toThrow(/OpenAI API/);
    expect(calls).toHaveLength(0);
  });

  test("a key that is not in the secret store stops the launch before a terminal starts", async () => {
    const { client, calls } = fakeCore();
    await expect(
      launchLocalAgent(
        client,
        codex,
        { ...route, keyName: "missing" },
        opts(),
        quick,
      ),
    ).rejects.toThrow(/cannot be read/);
    expect(calls).toHaveLength(0);
  });

  test("a repository that is not commissioned stops it too: the run must be recorded", async () => {
    rmSync(join(repo, ".fleet"), { recursive: true });
    const { client, calls } = fakeCore();
    await expect(
      launchLocalAgent(client, codex, route, opts(), quick),
    ).rejects.toThrow(/not commissioned/);
    expect(calls).toHaveLength(0);
  });

  test("when the ledger cannot be written the agent is closed again", async () => {
    const { client, terminals } = fakeCore();
    // a file where the ledger folder should be makes the append fail
    rmSync(join(repo, ".fleet", "ledger"), { recursive: true });
    writeFileSync(join(repo, ".fleet", "ledger"), "x");
    await expect(
      launchLocalAgent(client, codex, route, opts(), quick),
    ).rejects.toThrow();
    expect(terminals.size).toBe(0);
  });
});

describe("launching with the server on another Sector", () => {
  const machines = [{ name: "mac", target: "someone@mac.local" }];

  test("an ssh tunnel to the Sector's own destination carries the traffic and is tied to the agent", async () => {
    const { client, calls, terminals } = fakeCore({ machines });
    const r = await launchLocalAgent(
      client,
      codex,
      { ...route, on: "mac" },
      opts(),
      quick,
    );
    const runs = calls.filter((c) => c.method === "terminal.run");
    expect(runs).toHaveLength(2);
    const ssh = runs[0]?.params.argv as string[];
    expect(ssh[0]).toBe("ssh");
    expect(ssh).toContain("BatchMode=yes");
    expect(ssh).toContain("127.0.0.1:54321:127.0.0.1:8000");
    expect(ssh[ssh.length - 1]).toBe("someone@mac.local");
    const agentArgv = runs[1]?.params.argv as string[];
    expect(agentArgv.join(" ")).toContain("http://127.0.0.1:54321/v1");
    expect(runs[1]?.params.labels).toMatchObject({ [TUNNEL_LABEL]: "t1" });
    expect(r.tunnel).toBe("t1");
    // the tunnel's command line holds no key
    expect(JSON.stringify(ssh)).not.toContain(KEY);
    const rec = readLedger(ledgerPath(repo, { home })).records[0];
    expect(rec?.data).toMatchObject({ sector: "mac", tunnel: "t1" });

    await closeAgent(client, r.address);
    expect(terminals.size).toBe(0);
  });

  test("the Sector list may come from another core than the one running the agent", async () => {
    const agentCore = fakeCore();
    const sectorCore = fakeCore({ machines });
    await launchLocalAgent(
      agentCore.client,
      codex,
      { ...route, on: "mac" },
      opts(),
      { ...quick, sectors: sectorCore.client },
    );
    expect(agentCore.calls.some((c) => c.method === "machine.list")).toBe(
      false,
    );
    expect(sectorCore.calls.some((c) => c.method === "machine.list")).toBe(
      true,
    );
  });

  test("a Sector that does not exist is named with the known ones", async () => {
    const { client } = fakeCore({ machines });
    await expect(
      openTunnel(client, { ...route, on: "nope" }, quick),
    ).rejects.toThrow(/no Sector named "nope"; known: mac/);
  });

  test("only a server on the Sector's loopback address is reached", async () => {
    const { client, calls } = fakeCore({ machines });
    await expect(
      openTunnel(
        client,
        { ...route, on: "mac", server: "http://192.168.1.9:8000/v1" },
        quick,
      ),
    ).rejects.toThrow(/loopback/);
    expect(calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("a destination that could be read as an ssh option is refused", async () => {
    const { client } = fakeCore({
      machines: [{ name: "mac", target: "-oProxyCommand=evil" }],
    });
    await expect(
      openTunnel(client, { ...route, on: "mac" }, quick),
    ).rejects.toThrow(/no destination/);
  });

  test("a tunnel that never comes up is closed and reported", async () => {
    const { client, terminals } = fakeCore({ machines });
    let clock = 0;
    await expect(
      openTunnel(
        client,
        { ...route, on: "mac" },
        {
          ...quick,
          accepts: async () => false,
          now: () => {
            clock += 10_000;
            return clock;
          },
          tunnelTimeoutMs: 15_000,
        },
      ),
    ).rejects.toThrow(/did not come up/);
    expect(terminals.size).toBe(0);
  });

  test("a tunnel that ends at once says ssh must reach the Sector without a password", async () => {
    const { client, terminals } = fakeCore({ machines });
    const base = client.call as unknown as (
      m: string,
      p: unknown,
    ) => Promise<{ address: string }>;
    // biome-ignore lint/suspicious/noExplicitAny: a test double
    (client as any).call = async (m: string, p: any) => {
      const r = await base(m, p);
      if (m === "terminal.run")
        (terminals.get(r.address) as { state: string }).state = "finished";
      return r;
    };
    await expect(
      openTunnel(
        client,
        { ...route, on: "mac" },
        { ...quick, accepts: async () => false },
      ),
    ).rejects.toThrow(/without a password/);
  });
});

describe("Codex on a local route on Windows (plan task P8.SS1.SH1.T50)", () => {
  test("runs without its sandbox and approvals on Windows only", () => {
    const pointed = (platform: string) =>
      (LOCAL_ROUTES.codex as LocalRouteLaunch)({
        baseUrl: "http://127.0.0.1:8000/v1",
        model: "m",
        withKey: false,
        platform,
      }).extraArgs;
    expect(pointed("win32")).toContain(
      "--dangerously-bypass-approvals-and-sandbox",
    );
    expect(pointed("darwin")).not.toContain(
      "--dangerously-bypass-approvals-and-sandbox",
    );
  });
});

describe("opencode on a local route (plan task P8.SS1.SH1.T50)", () => {
  test("the server is a provider in this launch's settings, the model is provider/model, the key only in the environment", async () => {
    const { client, calls } = fakeCore();
    await launchLocalAgent(
      client,
      findShipClass("opencode"),
      { ...route, program: "/opt/opencode/bin/opencode" },
      opts({ message: "the brief" }),
      { ...quick, which: () => "/opt/opencode/bin/opencode" },
    );
    const run = calls.find((c) => c.method === "terminal.run") as Call;
    const argv = run.params.argv as string[];
    expect(argv).toEqual([
      "/opt/opencode/bin/opencode",
      "run",
      "--standalone",
      "--auto",
      "--model",
      `fleet_local/${route.model}`,
      // Bug B23: the local agent, with the rea tools off (they overflow a local model's context).
      "--agent",
      "fleet_local",
      "the brief",
    ]);
    expect(
      JSON.parse(
        (run.params.env as Record<string, string>)
          .OPENCODE_CONFIG_CONTENT as string,
      ).agent.fleet_local.tools,
    ).toEqual({ "rea_*": false });
    const env = run.params.env as Record<string, string>;
    const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT as string);
    expect(config.model).toBe(`fleet_local/${route.model}`);
    expect(config.provider.fleet_local.options).toEqual({
      baseURL: "http://127.0.0.1:8000/v1",
      apiKey: `{env:${LOCAL_KEY_ENV}}`,
    });
    expect(Object.keys(config.provider.fleet_local.models)).toEqual([
      route.model,
    ]);
    expect(env[LOCAL_KEY_ENV]).toBe(KEY);
    expect(env.OPENCODE_CONFIG_CONTENT).not.toContain(KEY);
    expect(JSON.stringify(argv)).not.toContain(KEY);
  });

  test("a route with no key gives the provider no key", () => {
    const config = JSON.parse(
      opencodeRouteConfig("http://127.0.0.1:9/v1", "m", false),
    );
    expect(config.provider.fleet_local.options).toEqual({
      baseURL: "http://127.0.0.1:9/v1",
    });
  });
});

describe("the tunnel's ssh destination (plan task P8.SS1.SH1.T50)", () => {
  const machines = [{ name: "mac", target: "someone@mac.local" }];

  test("the Sector's own name is used when this machine's ssh settings name it", async () => {
    const { client, calls } = fakeCore({ machines });
    const asked: string[] = [];
    await openTunnel(
      client,
      { ...route, on: "mac" },
      {
        ...quick,
        sshAlias: (n) => {
          asked.push(n);
          return true;
        },
      },
    );
    const ssh = calls.find((c) => c.method === "terminal.run")?.params
      .argv as string[];
    expect(asked).toEqual(["mac"]);
    expect(ssh.at(-1)).toBe("mac");
    expect(ssh).toContain("ConnectTimeout=15");
  });

  test("without such a setting the core's destination is used", async () => {
    const { client, calls } = fakeCore({ machines });
    await openTunnel(client, { ...route, on: "mac" }, quick);
    const ssh = calls.find((c) => c.method === "terminal.run")?.params
      .argv as string[];
    expect(ssh.at(-1)).toBe("someone@mac.local");
  });

  test("a tunnel that ends at once carries ssh's own words", async () => {
    const { client, terminals } = fakeCore({ machines });
    const base = client.call as unknown as (
      m: string,
      p: unknown,
    ) => Promise<{ address: string }>;
    // biome-ignore lint/suspicious/noExplicitAny: a test double
    (client as any).call = async (m: string, p: any) => {
      if (m === "terminal.read")
        return {
          text: "ssh: Could not resolve hostname mac.local: No such host is known.\n",
        };
      const r = await base(m, p);
      if (m === "terminal.run")
        (terminals.get(r.address) as { state: string }).state = "finished";
      return r;
    };
    await expect(
      openTunnel(
        client,
        { ...route, on: "mac" },
        { ...quick, accepts: async () => false },
      ),
    ).rejects.toThrow(
      /\(ssh someone@mac\.local\) ended at once .*Could not resolve hostname mac\.local/,
    );
  });
});

describe("fleetctl agent launch --local", () => {
  function connectTo(client: unknown) {
    return async () =>
      ({
        // biome-ignore lint/suspicious/noExplicitAny: a test double for the session
        ...(client as any),
        close() {},
      }) as never;
  }

  test("needs a server and a model", async () => {
    const errs: string[] = [];
    const code = await runAgentCommand(["launch", "opencode", "--local"], {
      out: () => {},
      err: (l) => errs.push(l),
      connect: connectTo(fakeCore().client),
    });
    expect(code).toBe(1);
    expect(errs.join("\n")).toMatch(/needs a server and a model/);
  });

  test("codex with --local-server is refused by the owner's route, nothing started (P8.SS1.SH1.T57)", async () => {
    const core = fakeCore();
    const errs: string[] = [];
    const code = await runAgentCommand(
      [
        "launch",
        "codex",
        "--local-server",
        "http://127.0.0.1:8000/v1",
        "--local-model",
        "m",
      ],
      {
        out: () => {},
        err: (l) => errs.push(l),
        connect: connectTo(core.client),
      },
    );
    expect(code).toBe(1);
    const msg = errs.join("\n");
    expect(msg).toContain("provider_route: fleetctl agent launch codex");
    expect(msg).toContain("only through OpenCode, never Codex");
    expect(msg).toContain("Use fleetctl agent launch opencode");
    expect(core.calls).toEqual([]);
  });

  test("every other non-OpenCode class with --local is refused the same way", async () => {
    for (const cls of ["claude-code", "antigravity", "perplexity", "gemini"]) {
      const core = fakeCore();
      const errs: string[] = [];
      const code = await runAgentCommand(["launch", cls, "--local"], {
        out: () => {},
        err: (l) => errs.push(l),
        connect: connectTo(core.client),
      });
      expect(code).toBe(1);
      expect(errs.join("\n")).toContain(
        `provider_route: fleetctl agent launch ${cls}`,
      );
      expect(core.calls).toEqual([]);
    }
  });
});

describe("fleetctl secret set <name> -", () => {
  test("takes the value from standard input and stores it without printing it", async () => {
    const out: string[] = [];
    const be = fakeBackend();
    const code = await runSecretCommand(["set", "piped", "-"], {
      out: (l) => out.push(l),
      err: (l) => out.push(l),
      home,
      backend: be,
      stdin: async () => `${KEY}\n`,
    });
    expect(code).toBe(0);
    expect(be.values.get("piped")).toBe(KEY);
    expect(out.join("\n")).not.toContain(KEY);
  });
});
