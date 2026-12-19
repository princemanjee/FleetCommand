// Task P10.SS1.SH1.T168: OpenCode on a local model starts.
// 19 Dec 2026, the Mac: a local-model dispatch with a template's tools ran
// `opencode run ... --agent fleet_local --agent fleet ...`; OpenCode 2.4.3 printed its help and
// exited ("cli process failed: Help requested"), so every Director fallback start failed. And an
// OpenCode worker dispatched with no --model ran on OpenCode's free cloud model and died at
// "Free usage limit reached". Now: one --agent; no model means the charter's local model (the
// Director's fallback_model, else a local entry of the commander's [routes]), and with none the
// dispatch is refused; a start that ends at once names the program's own last error line.
// The same command on macOS and Windows: bun test --timeout 120000 test/t168-opencode-local-start.test.ts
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
import {
  buildArgv,
  findShipClass,
  lastErrorLine,
  launchAgent,
} from "../src/adapters.ts";
import { listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { type LocalRoute, OMNIROUTE_KEY_SECRET } from "../src/local-route.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { runSecretCommand, type SecretBackend } from "../src/secret-store.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-t168-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const HELP_2_4 = `  --agent string            Agent to use
  --auto                    Auto-approve permissions that are not explicitly denied
  --standalone              Run with a private server instead of the background service
  --model string            provider/model#variant`;

const oc = findShipClass("opencode");
const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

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

function fakeCore(end: Partial<Terminal> = {}, screen = "") {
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
            state: "finished",
            exit_code: 0,
            ...end,
          });
          return live;
        case "terminal.get":
          return live as Terminal;
        case "terminal.read":
          return { text: screen };
        default:
          return {};
      }
    }) as never,
  };
  const run = () =>
    calls.find((c) => c.method === "terminal.run")?.params as {
      argv: string[];
      env?: Record<string, string>;
      labels: Record<string, string>;
    };
  return { client, calls, run };
}

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
async function sampleRepo(charter?: string): Promise<string> {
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
  if (charter !== undefined)
    writeFileSync(join(dir, ".fleet", "ops.toml"), charter);
  await importPlan(dir, JSON.stringify(PLAN), { home: base });
  return dir;
}

const DIRECTOR_CHARTER = `schema_version = 1

[director]
start = true
classes = ["claude-code"]
fallback = "opencode"
fallback_model = "omniroute/local-coder"

[director.caps]
claude-code = 1

[[director.machines]]
name = "mac"
min_cloud = 1
min_local = 1
`;

const ROUTES_CHARTER = `schema_version = 1

[routes]
commander = "omniroute/route-coder"
`;

function fakeBackend(): SecretBackend {
  const values = new Map<string, string>();
  return {
    set: async (k, v) => void values.set(k.name, v),
    get: async (k) => values.get(k.name) ?? null,
    remove: async (k) => values.delete(k.name),
  };
}

async function storeWithKey(): Promise<SecretBackend> {
  const backend = fakeBackend();
  await runSecretCommand(["set", OMNIROUTE_KEY_SECRET, "t168-key-value"], {
    out: () => {},
    err: () => {},
    home: base,
    backend,
  });
  return backend;
}

const TEMPLATE_LIMITS = { tools: ["Read", "Edit", "Bash"] };

function agentFlags(argv: string[]): string[] {
  return argv.filter((a) => a === "--agent");
}

async function dispatchOc(
  repo: string,
  extra: { model?: string; localRoute?: LocalRoute; limits?: object },
  core = fakeCore(),
) {
  const backend = await storeWithKey();
  await dispatchTask(
    core.client,
    {
      task: TASK,
      repo,
      kind: "build",
      shipClass: oc,
      ...extra,
    } as never,
    {
      home: base,
      ledger: { home: base, mirrorDir: null },
      local: {
        which: () => "/bin/opencode",
        secrets: { home: base, backend },
      },
      probe: () => HELP_2_4,
      ...noSleep,
    },
  );
  return core;
}

describe("one --agent for OpenCode on a local model", () => {
  test("--model omniroute/local-coder with a template's tools: one --agent", async () => {
    const repo = await sampleRepo();
    const core = await dispatchOc(repo, {
      model: "omniroute/local-coder",
      limits: TEMPLATE_LIMITS,
    });
    const argv = core.run().argv;
    expect(agentFlags(argv)).toHaveLength(1);
    const content = JSON.parse(core.run().env?.OPENCODE_CONFIG_CONTENT ?? "{}");
    const agent = argv[argv.indexOf("--agent") + 1] as string;
    // The agent it is run as is defined in the launch's settings, with the rea tools off.
    expect(content.agent?.[agent]).toBeDefined();
    expect(content.agent[agent].tools["rea_*"] ?? false).toBe(false);
  });

  test("--local route with a template's tools: one --agent", async () => {
    const repo = await sampleRepo();
    const core = await dispatchOc(repo, {
      localRoute: {
        server: "https://10.0.0.214:20128/v1",
        model: "local-coder",
      },
      limits: TEMPLATE_LIMITS,
    });
    expect(agentFlags(core.run().argv)).toHaveLength(1);
  });

  test("buildArgv keeps the last of two --agent pairs", () => {
    const argv = buildArgv(oc, {
      extraArgs: ["--agent", "fleet_local", "--x", "--agent", "fleet"],
      message: "brief",
    });
    expect(agentFlags(argv)).toHaveLength(1);
    expect(argv[argv.indexOf("--agent") + 1]).toBe("fleet");
    expect(argv).toContain("--x");
  });
});

describe("an OpenCode dispatch with no model runs on the charter's local model", () => {
  test("the Director's fallback_model", async () => {
    const repo = await sampleRepo(DIRECTOR_CHARTER);
    const run = (await dispatchOc(repo, {})).run();
    expect(run.argv[run.argv.indexOf("--model") + 1]).toBe(
      "omniroute/local-coder",
    );
    expect(run.env?.[OMNIROUTE_KEY_SECRET]).toBe("t168-key-value");
    expect(agentFlags(run.argv)).toHaveLength(1);
    expect(run.labels["fleet.model"]).toBe("omniroute/local-coder");
  });

  test("else the commander's [routes] local entry", async () => {
    const repo = await sampleRepo(ROUTES_CHARTER);
    const run = (await dispatchOc(repo, { limits: TEMPLATE_LIMITS })).run();
    expect(run.argv[run.argv.indexOf("--model") + 1]).toBe(
      "omniroute/route-coder",
    );
    expect(agentFlags(run.argv)).toHaveLength(1);
  });

  test("no local model in the charter: refused before a berth, never OpenCode's free cloud model", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const err = await dispatchOc(repo, {}, core).then(
      () => new Error("dispatched"),
      (e: unknown) => e as Error,
    );
    expect(err.message).not.toBe("dispatched");
    expect(err.message).toContain("fallback_model");
    expect(err.message).toContain("--model");
    expect(listBerths(repo)).toEqual([]);
    expect(core.calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("an explicit --model still wins", async () => {
    const repo = await sampleRepo(DIRECTOR_CHARTER);
    const run = (await dispatchOc(repo, { model: "omniroute/other" })).run();
    expect(run.argv[run.argv.indexOf("--model") + 1]).toBe("omniroute/other");
  });
});

describe("a start that ends at once names the program's own error", () => {
  const HELP_SCREEN = `opencode run [message..]
  --agent string   Agent to use
  --model string   provider/model

Error: cli process failed: Help requested
`;

  test("lastErrorLine picks the error line, else the last line", () => {
    expect(lastErrorLine(HELP_SCREEN)).toBe(
      "Error: cli process failed: Help requested",
    );
    expect(lastErrorLine("one\ntwo\n\n")).toBe("two");
    expect(lastErrorLine("\n  \n")).toBeNull();
  });

  test("launchAgent's failure carries it", async () => {
    const core = fakeCore({ exit_code: 1, reason: "exited" }, HELP_SCREEN);
    const err = await launchAgent(
      core.client,
      oc,
      { model: "omniroute/local-coder", message: "the brief" },
      { ...noSleep, which: () => "/bin/opencode", probe: () => HELP_2_4 },
    ).then(
      () => new Error("launched"),
      (e: unknown) => e as Error,
    );
    expect(err.message).toContain("cli process failed: Help requested");
  });
});
