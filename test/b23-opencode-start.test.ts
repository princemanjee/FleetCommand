// Bug B23 (task P10.SS1.SH1.T27): OpenCode workers could not start on the PC. The class
// launched `opencode run --standalone --auto ...`; the PC has OpenCode 1.19.6 (npm), whose
// `run` has no `--standalone`, so it printed its help and exited 1 at once. The Mac has 2.4.3,
// which needs the flag. Now the flag goes only to an OpenCode whose `run --help` names it.
// A worker on a local model (OmniRoute's `omniroute/<model>`, or a `--local` route) also runs
// as an OpenCode agent with the rea tools off, the limits of the owner's own `local` agent
// (their definitions alone overflow the local model's context), and the OmniRoute key comes
// from the secret store (OMNIROUTE_API_KEY) into the environment only.
// The same command on macOS and Windows: bun test --timeout 120000 test/b23-opencode-start.test.ts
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
  launchAgent,
  probeProgram,
  supportedArgs,
} from "../src/adapters.ts";
import { listBerths } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { dispatchTask } from "../src/dispatch.ts";
import type { Terminal } from "../src/herdr/types.ts";
import {
  LOCAL_AGENT_ID,
  type LocalRoute,
  OMNIROUTE_KEY_SECRET,
} from "../src/local-route.ts";
import { importPlan, type Plan } from "../src/plan-store.ts";
import { runSecretCommand, type SecretBackend } from "../src/secret-store.ts";

setDefaultTimeout(120_000);

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-b23-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

// `opencode run --help` as each version prints it (cut to the lines that matter).
const HELP_1_19 = `opencode run [message..]
  -m, --model        model to use in the format of provider/model   [string]
      --agent        agent to use                                   [string]
      --auto         auto-approve permissions that are not explicitly denied (dangerous!)`;
const HELP_2_4 = `  --agent string            Agent to use
  --auto                    Auto-approve permissions that are not explicitly denied
  --standalone              Run with a private server instead of the background service`;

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
            state: "finished",
            exit_code: 0,
          });
          return live;
        case "terminal.get":
          return live as Terminal;
        case "terminal.read":
          return { text: "" };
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

describe("OpenCode's --standalone goes only to a version that has it", () => {
  test("1.19 (the PC): started without --standalone, which would end it at once", async () => {
    const core = fakeCore();
    await launchAgent(
      core.client,
      oc,
      { model: "omniroute/local-coder", message: "the brief" },
      { ...noSleep, which: () => "/bin/opencode", probe: () => HELP_1_19 },
    );
    const argv = core.run().argv;
    expect(argv).not.toContain("--standalone");
    expect(argv.slice(0, 3)).toEqual(["opencode", "run", "--auto"]);
    expect(argv.at(-1)).toBe("the brief");
  });

  test("2.4 (the Mac): started with --standalone, so it reads this launch's settings", async () => {
    const core = fakeCore();
    await launchAgent(
      core.client,
      oc,
      { message: "the brief" },
      { ...noSleep, which: () => "/bin/opencode", probe: () => HELP_2_4 },
    );
    expect(core.run().argv.slice(0, 4)).toEqual([
      "opencode",
      "run",
      "--standalone",
      "--auto",
    ]);
  });

  test("a help that cannot be read keeps the class's arguments as they are", () => {
    expect(supportedArgs(oc, () => null, "/bin/opencode")).toEqual(oc.args);
    expect(buildArgv(oc).slice(0, 4)).toEqual([
      "opencode",
      "run",
      "--standalone",
      "--auto",
    ]);
  });

  // Bun under x86_64 emulation (the Linux containers on the Mac) reports a program it cannot
  // start as exit 127 with no output, not as ENOENT (P2.SS1.SH1.T53). That is help that cannot
  // be read too, never help that names no flag.
  test("a program that cannot be started (ENOENT, or exit 127 with no output) gives no help", () => {
    expect(probeProgram(["/no/such/opencode-t53", "run", "--help"])).toBeNull();
    const bun = process.execPath;
    expect(probeProgram([bun, "-e", "process.exit(127)"])).toBeNull();
    expect(
      probeProgram([bun, "-e", "console.log('usage'); process.exit(127)"]),
    ).toBe("usage\n");
  });
});

// --- dispatch on the PC's two local-model routes

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";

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

const KEY_VALUE = "omniroute-test-value-4711";

async function storeWithKey(): Promise<SecretBackend> {
  const backend = fakeBackend();
  await runSecretCommand(["set", OMNIROUTE_KEY_SECRET, KEY_VALUE], {
    out: () => {},
    err: () => {},
    home: base,
    backend,
  });
  return backend;
}

/** The agent the launch's own OpenCode settings define, by the id it is run as. */
function launchAgentDef(env: Record<string, string> | undefined) {
  const content = JSON.parse(env?.OPENCODE_CONFIG_CONTENT ?? "{}") as {
    agent?: Record<string, { tools?: Record<string, boolean> }>;
  };
  return content.agent?.[LOCAL_AGENT_ID];
}

describe("dispatch --class opencode --model omniroute/local-coder", () => {
  test("starts as the local agent (rea tools off) with the key from the secret store", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const backend = await storeWithKey();
    await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: oc,
        model: "omniroute/local-coder",
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: {
          which: () => "/bin/opencode",
          secrets: { home: base, backend },
        },
        probe: () => HELP_1_19,
        ...noSleep,
      },
    );
    const run = core.run();
    expect(run.argv).not.toContain("--standalone");
    const at = run.argv.indexOf("--model");
    expect(run.argv[at + 1]).toBe("omniroute/local-coder");
    expect(run.labels).toMatchObject({
      "fleet.class": "opencode",
      "fleet.model": "omniroute/local-coder",
      "fleet.route": "starfleet",
    });
    const ag = run.argv.indexOf("--agent");
    expect(ag).toBeGreaterThan(0);
    expect(run.argv[ag + 1]).toBe(LOCAL_AGENT_ID);
    expect(launchAgentDef(run.env)?.tools).toEqual({ "rea_*": false });
    // The key: in the environment under the name the owner's settings read, nowhere else.
    expect(run.env?.[OMNIROUTE_KEY_SECRET]).toBe(KEY_VALUE);
    expect(JSON.stringify(run.argv)).not.toContain(KEY_VALUE);
    expect(JSON.stringify(run.labels)).not.toContain(KEY_VALUE);
    expect(run.env?.OPENCODE_CONFIG_CONTENT).not.toContain(KEY_VALUE);
  });

  test("no OmniRoute key in the secret store: refused before a berth is made", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const err = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: oc,
        model: "omniroute/local-coder",
      },
      {
        home: join(base, "empty-home"),
        ledger: { home: base, mirrorDir: null },
        local: {
          which: () => "/bin/opencode",
          secrets: { home: join(base, "empty-home"), backend: fakeBackend() },
        },
        probe: () => HELP_1_19,
        ...noSleep,
      },
    ).then(
      () => new Error("dispatched"),
      (e: unknown) => e as Error,
    );
    expect(err).toBeInstanceOf(Error);
    expect(String(err.message)).toContain(OMNIROUTE_KEY_SECRET);
    expect(String(err.message)).toContain("fleetctl secret set");
    expect(listBerths(repo)).toEqual([]);
    expect(core.calls.some((c) => c.method === "terminal.run")).toBe(false);
  });

  test("a model that is not a local one is launched as before: no agent, no key", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: oc,
        model: "opencode/big-pickle",
      },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: () => "/bin/opencode" },
        probe: () => HELP_2_4,
        ...noSleep,
      },
    );
    const run = core.run();
    expect(run.argv).not.toContain("--agent");
    expect(run.env?.[OMNIROUTE_KEY_SECRET]).toBeUndefined();
    expect(run.argv).toContain("--standalone");
  });
});

describe("dispatch --local with OpenCode", () => {
  test("starts on the local route as the local agent, without --standalone on 1.19", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const route: LocalRoute = {
      server: "https://10.0.0.214:20128/v1",
      model: "local-coder",
    };
    await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: oc, localRoute: route },
      {
        home: base,
        ledger: { home: base, mirrorDir: null },
        local: { which: () => "/bin/opencode" },
        probe: () => HELP_1_19,
        ...noSleep,
      },
    );
    const run = core.run();
    expect(run.argv).not.toContain("--standalone");
    const ag = run.argv.indexOf("--agent");
    expect(run.argv[ag + 1]).toBe(LOCAL_AGENT_ID);
    expect(launchAgentDef(run.env)?.tools).toEqual({ "rea_*": false });
    expect(run.env?.OPENCODE_CONFIG_CONTENT).toContain(
      "https://10.0.0.214:20128/v1",
    );
  });
});
