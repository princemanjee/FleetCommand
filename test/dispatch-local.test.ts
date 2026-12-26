// P9.SS1.SH2.T13: `fleetctl dispatch --local` puts a worker on a local model (oMLX) with a
// berth, a brief and a plan update like any dispatch. A route needs no key when the server
// asks for none, and a machine without the harness is refused plainly before anything is made.
// P8.SS1.SH1.T57: the owner's route runs oMLX only through OpenCode, never Codex; dispatch
// refuses any other class on a local route.
// The same command on macOS and Windows: bun test --timeout 120000 test/dispatch-local.test.ts
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findShipClass } from "../src/adapters.ts";
import { listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { DispatchError, dispatchTask } from "../src/dispatch.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { readLedger } from "../src/ledger.ts";
import {
  LOCAL_KEY_ENV,
  LOCAL_RUN_EVENT,
  type LocalRoute,
} from "../src/local-route.ts";
import {
  findItem,
  importPlan,
  type Plan,
  requirePlan,
  setItem,
} from "../src/plan-store.ts";
import { runSecretCommand, type SecretBackend } from "../src/secret-store.ts";

setDefaultTimeout(120_000);

const base = realpathSync(
  mkdtempSync(join(tmpdir(), "fleetctl-dispatch-local-")),
);
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const codex = findShipClass("codex");
const opencode = findShipClass("opencode");
const MODEL = "Qwen3.8-27B-Uncensored-oQ4e-mtp";
const route: LocalRoute = { server: "http://127.0.0.1:8000/v1", model: MODEL };
const here = () => "/usr/local/bin/opencode";
const away = () => null;
const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function sampleRepo(): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  commission(dir);
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

function fakeBackend(): SecretBackend {
  const values = new Map<string, string>();
  return {
    set: async (k, v) => void values.set(k.name, v),
    get: async (k) => values.get(k.name) ?? null,
    remove: async (k) => values.delete(k.name),
  };
}

function term(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t9",
    argv: [],
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    labels: {},
    rows: 120,
    screen: "exact",
    state: "live",
    ...over,
  };
}

function fakeCore() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let live: Terminal | undefined;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.list":
          return { terminals: [], hidden_finished: 0, machines: [] };
        case "terminal.run":
          live = term({
            name: params.name,
            cwd: params.cwd,
            labels: params.labels,
            status: { state: "idle" } as Terminal["status"],
          });
          return live;
        case "terminal.get":
          return live as Terminal;
        case "terminal.read":
          return { text: "" };
        case "terminal.send":
          return { started: true, turn: 0 };
        case "terminal.kill":
          if (live !== undefined) live = { ...live, state: "finished" };
          return live as Terminal;
        case "terminal.rm":
          live = undefined;
          return { removed: params.terminal };
        default:
          return {};
      }
    }) as never,
  };
  return {
    client,
    calls,
    method: (m: string) => calls.filter((c) => c.method === m),
  };
}

const kinds = (repo: string) =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records.map(
    (r) => r.kind,
  );

describe("Codex on a fresh machine", () => {
  test("a worker never trusts new hooks: it continues without them", () => {
    const p = codex.trustPrompts.find((t) => t.text === "Hooks need review");
    expect(p?.select?.choice).toBe("Continue without trusting");
  });
});

describe("dispatchTask with a local route", () => {
  test("makes the berth, gives the brief and starts OpenCode on the local model with no key", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const r = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: opencode,
        localRoute: route,
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: here },
        ...noSleep,
      },
    );
    const run = core.method("terminal.run")[0]?.params as Record<
      string,
      unknown
    >;
    const argv = run.argv as string[];
    expect(argv[0]).toMatch(/opencode(.exe)?$/);
    expect(argv).toContain("--model");
    expect(argv).toContain(`fleet_local/${MODEL}`);
    const env = (run.env ?? {}) as Record<string, string>;
    expect(env.OPENCODE_CONFIG_CONTENT).toContain("http://127.0.0.1:8000/v1");
    // no key is set, so none is sent and the provider names no key
    expect(env.OPENCODE_CONFIG_CONTENT).not.toContain("apiKey");
    expect(env).not.toHaveProperty(LOCAL_KEY_ENV);
    expect(run.cwd).toBe(r.berth.path);
    expect(r.labels).toMatchObject({
      "fleet.task": TASK,
      "fleet.route": "local",
      "fleet.class": "opencode",
    });
    expect(argv.at(-1)).toContain(TASK);
    expect(listBerths(repo)).toHaveLength(1);
    expect(findItem(requirePlan(repo, { home: base }), TASK).status).toBe(
      "doing",
    );
    const events = readLedger(
      join(repo, ".fleet", "ledger", "events.jsonl"),
    ).records;
    expect(events.map((e) => e.kind)).toContain("ship.dispatch");
    const local = events.find((e) => e.kind === LOCAL_RUN_EVENT);
    expect(local?.data).toMatchObject({
      model: MODEL,
      key_name: null,
      outside_starfleet_command: true,
    });
  });

  test("a route with a key name sends the key in the environment only", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const backend = fakeBackend();
    await runSecretCommand(["set", "mykey", "secret-value-123"], {
      out: () => {},
      err: () => {},
      home: base,
      backend,
    });
    await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: opencode,
        localRoute: { ...route, keyName: "mykey" },
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: here, secrets: { home: base, backend } },
        ...noSleep,
      },
    );
    const run = core.method("terminal.run")[0]?.params as Record<
      string,
      unknown
    >;
    expect((run.env as Record<string, string>)[LOCAL_KEY_ENV]).toBe(
      "secret-value-123",
    );
    expect(JSON.stringify(run.argv)).not.toContain("secret-value-123");
    expect(JSON.stringify(run.labels)).not.toContain("secret-value-123");
  });

  test("OpenCode missing on the machine is refused plainly before a berth is made", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const err = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: opencode,
        localRoute: route,
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: away },
        ...noSleep,
      },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).toMatch(
      /opencode program was not found on PATH/,
    );
    expect(listBerths(repo)).toEqual([]);
    expect(core.method("terminal.run")).toEqual([]);
    expect(kinds(repo)).toEqual([]);
  });

  test("a harness that is not OpenCode is refused by the owner's route", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const err = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: findShipClass("claude-code"),
        localRoute: route,
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: here },
        ...noSleep,
      },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(DispatchError);
    expect(err.kind).toBe("provider_route");
    expect(String(err.message)).toMatch(/only through OpenCode/);
    expect(listBerths(repo)).toEqual([]);
  });

  test("Codex on a local route is refused: oMLX runs only through OpenCode (P8.SS1.SH1.T57)", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const err = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: codex, localRoute: route },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: () => "/usr/local/bin/codex" },
        ...noSleep,
      },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(DispatchError);
    expect(err.kind).toBe("provider_route");
    expect(String(err.message)).toMatch(/never Codex/);
    expect(listBerths(repo)).toEqual([]);
    expect(core.method("terminal.run")).toEqual([]);
    expect(kinds(repo)).toEqual([]);
  });

  test("a launch that fails undoes the berth like any dispatch", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const failing = {
      call: async (m: string, p: unknown) => {
        if (m === "terminal.run") throw new Error("the core refused to run it");
        return (
          core.client.call as (m: string, p: unknown) => Promise<unknown>
        )(m, p);
      },
    };
    const err = await dispatchTask(
      failing as never,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: opencode,
        localRoute: route,
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: here },
        ...noSleep,
      },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(DispatchError);
    expect(listBerths(repo)).toEqual([]);
  });
});

describe("fleetctl dispatch --local", () => {
  function session(core: ReturnType<typeof fakeCore>): HcSession {
    return {
      request: (method: string, params?: object) =>
        method === "hello"
          ? Promise.resolve({
              generation: 1,
              core: {},
              features: [],
              methods: [],
            })
          : (
              core.client.call as unknown as (
                m: string,
                p?: object,
              ) => Promise<unknown>
            )(method, params),
      close: () => {},
    } as unknown as HcSession;
  }
  async function run(args: string[], settings?: object) {
    const home = join(base, `home${n++}`);
    mkdirSync(home);
    if (settings !== undefined)
      writeFileSync(join(home, "local-route.json"), JSON.stringify(settings));
    const core = fakeCore();
    const out: string[] = [];
    const err: string[] = [];
    const saved = process.env.FLEET_HOME;
    process.env.FLEET_HOME = home;
    let code: number;
    try {
      code = await runDispatchCommand(args, {
        out: (l) => out.push(l),
        err: (l) => err.push(l),
        home: base,
        connect: async () => session(core),
        window: null,
        local: { which: here },
      });
    } finally {
      if (saved === undefined) delete process.env.FLEET_HOME;
      else process.env.FLEET_HOME = saved;
    }
    return { code, out, err, core };
  }

  test("--local-model picks the model and local-route.json supplies the server", async () => {
    const repo = await sampleRepo();
    // Without a list of files dispatch asks for one on stderr (task P30.SS1.SH1.T92).
    await setItem(repo, TASK, { desc: "Files: a.txt" }, { home: base });
    const r = await run(
      [
        TASK,
        "--repo",
        repo,
        "--class",
        "opencode",
        "--local",
        "--local-model",
        "GLM-4.7-Flash",
      ],
      { server: "http://127.0.0.1:8000/v1", model: "other" },
    );
    // OpenCode makes its own session id; this fake run never makes one (task P16.SS1.SH1.T1).
    expect(r.err.filter((l) => !l.includes("native session"))).toEqual([]);
    expect(r.code).toBe(0);
    const argv = r.core.method("terminal.run")[0]?.params.argv as string[];
    expect(argv).toContain("fleet_local/GLM-4.7-Flash");
    expect(argv).not.toContain("fleet_local/other");
    expect(r.out.join("\n")).toContain("local model GLM-4.7-Flash");
  });

  test("--local with no server anywhere says what is missing", async () => {
    const repo = await sampleRepo();
    const r = await run([TASK, "--repo", repo, "--local"]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toMatch(/server/);
    expect(listBerths(repo)).toEqual([]);
  });

  test("--local with no class named uses OpenCode", async () => {
    const repo = await sampleRepo();
    const r = await run([TASK, "--repo", repo, "--local"], {
      server: "http://127.0.0.1:8000/v1",
      model: MODEL,
    });
    expect(r.code).toBe(0);
    const argv = r.core.method("terminal.run")[0]?.params.argv as string[];
    expect(argv[0]).toMatch(/opencode(.exe)?$/);
    expect(argv).toContain(`fleet_local/${MODEL}`);
  });

  test("--class codex with --local-server is refused with the owner's route, nothing made (P8.SS1.SH1.T57)", async () => {
    const repo = await sampleRepo();
    const r = await run([
      TASK,
      "--repo",
      repo,
      "--class",
      "codex",
      "--local-server",
      "http://127.0.0.1:8000/v1",
      "--local-model",
      MODEL,
    ]);
    expect(r.code).toBe(1);
    const msg = r.err.join("\n");
    expect(msg).toContain("fleetctl dispatch: provider_route:");
    expect(msg).toContain("--class codex");
    expect(msg).toContain("only through OpenCode, never Codex");
    expect(msg).toContain("--class opencode");
    expect(r.core.calls).toEqual([]);
    expect(listBerths(repo)).toEqual([]);
  });

  test("every other class on a local route is refused the same way", async () => {
    for (const cls of ["claude-code", "antigravity", "perplexity", "gemini"]) {
      const repo = await sampleRepo();
      const r = await run([TASK, "--repo", repo, "--class", cls, "--local"], {
        server: "http://127.0.0.1:8000/v1",
        model: MODEL,
      });
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toContain(`provider_route: --class ${cls}`);
      expect(listBerths(repo)).toEqual([]);
    }
  });
});
