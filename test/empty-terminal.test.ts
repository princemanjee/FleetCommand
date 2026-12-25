// Task P30.SS1.SH1.T25: herdr-core gives a kept terminal whose program was lost (a core restart, a
// kill) a plain shell in place, with its fleet labels still on it. Such a terminal has no agent
// inside: `agent ls` and `recover` call it stopped responding, `inbox send` says so, `resume` takes
// its place, and the watcher resumes the Task into its own conversation.
// The same command on macOS and Windows: bun test test/empty-terminal.test.ts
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
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  agentMissing,
  agentState,
  launchAgent,
  type ShipClass,
} from "../src/adapters.ts";
import { runAgentCommand } from "../src/agent-cli.ts";
import { getBerth } from "../src/berth.ts";
import { commission } from "../src/commission.ts";
import { commanderLabels, DISPATCH_EVENT } from "../src/dispatch.ts";
import { readSpacedockRegistry } from "../src/fleet-home.ts";
import { createHcClient, type HcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { type InboxCore, runInboxCommand } from "../src/inbox.ts";
import { appendEvent, ledgerPath, readLedger } from "../src/ledger.ts";
import { runPlanCommand } from "../src/plan-command.ts";
import { addItem } from "../src/plan-store.ts";
import { resumeTask } from "../src/resume.ts";
import {
  createSupervisorRuntime,
  runSupervisorPass,
} from "../src/supervisor.ts";
import { rebuildTaskMap } from "../src/teardown.ts";
import { wakeQueuePaths } from "../src/wake-queue.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

setDefaultTimeout(120_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-empty-")));
const savedHome = process.env.FLEET_HOME;
afterAll(() => {
  if (savedHome === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = savedHome;
  rmSync(base, { recursive: true, force: true });
});

const TASK = "T1";
const SID = "11111111-2222-3333-4444-555555555555";
const ZSH = ["/bin/zsh", "-l"];
// What herdr-core starts on Windows, as the PC and the ROG show it.
const PWSH = [
  "C:\\Users\\x\\AppData\\Local\\Microsoft\\WindowsApps\\pwsh.exe",
  "-NoExit",
  "-Command",
  "$global:__hc_prompt = $function:prompt; function global:prompt { }",
];

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

const fg = (...argv: string[]) => ({
  argv,
  cwd: "/work",
  name: argv[0] as string,
  pid: 7,
});

/** A live terminal labelled as the Task's agent, holding only a shell unless told otherwise. */
function terminal(over: Partial<Terminal> = {}): Terminal {
  return {
    address: "t1",
    argv: ZSH,
    cols: 200,
    created_ms: 0,
    cwd: "/work",
    foreground: fg(...ZSH),
    keep: true,
    labels: { "fleet.class": "claude-code", "fleet.task": TASK },
    rows: 120,
    screen: "exact",
    state: "live",
    status: null,
    ...over,
  };
}

describe("a terminal with no agent inside", () => {
  test("a bare shell where the agent was is missing its agent and counts as exited", () => {
    for (const t of [
      terminal(),
      terminal({ foreground: null }),
      terminal({ argv: PWSH, foreground: fg(...PWSH) }),
      terminal({
        argv: ["powershell.exe", ...PWSH.slice(1)],
        foreground: fg("powershell.exe", ...PWSH.slice(1)),
      }),
      terminal({ argv: ["/bin/sh"], foreground: fg("-sh") }),
      terminal({ argv: ["/usr/bin/fish"], foreground: null }),
    ]) {
      expect(agentMissing(t)).toBe(true);
      expect(agentState(t)).toBe("exited");
    }
  });

  test("an agent that is there, or may be, is never called missing", () => {
    const cases: [string, Terminal][] = [
      [
        "just started, no status and no foreground yet",
        terminal({ argv: ["claude", "--model", "haiku"], foreground: null }),
      ],
      [
        "a program that reports no status",
        terminal({
          argv: ["opencode", "run", "x"],
          foreground: fg("opencode"),
        }),
      ],
      [
        "an agent a person started in the shell",
        terminal({ foreground: fg("claude"), status: { state: "idle" } }),
      ],
      [
        "an agent started in the shell that has not reported yet",
        terminal({ foreground: fg("opencode") }),
      ],
      [
        "an agent wrapped in a shell script",
        terminal({
          argv: ["/bin/sh", "-c", "exec claude"],
          foreground: fg("claude"),
        }),
      ],
      [
        "a wrapper script on Windows",
        terminal({
          argv: ["powershell.exe", "-NoProfile", "-File", "launch.ps1"],
          foreground: null,
        }),
      ],
      [
        "a shell opened for the Task",
        terminal({ labels: { "fleet.role": "shell", "fleet.task": TASK } }),
      ],
      ["a plain shell of the owner's", terminal({ labels: {} })],
      ["a finished terminal", terminal({ state: "finished" })],
    ];
    for (const [what, t] of cases)
      expect([what, agentMissing(t)]).toEqual([what, false]);
  });
});

/** A core holding the given terminals: kill finishes one, rm removes it. */
function core(initial: Terminal[]) {
  let terminals = [...initial];
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
  const call = async (method: string, params: any): Promise<unknown> => {
    calls.push({ method, params });
    const one = terminals.find((t) => t.address === params?.terminal);
    switch (method) {
      case "hello":
        return { generation: 1, core: {}, features: [], methods: [] };
      case "terminal.list":
        return {
          terminals: terminals.filter(
            (t) =>
              (params?.all === true || t.state === "live") &&
              Object.entries(params?.labels ?? {}).every(
                ([k, v]) => t.labels[k] === v,
              ),
          ),
          hidden_finished: 0,
          machines: [],
        };
      case "terminal.get":
        return one;
      case "terminal.kill":
        if (one) one.state = "finished";
        return one;
      case "terminal.rm":
        terminals = terminals.filter((t) => t !== one);
        return { removed: params.terminal };
      case "terminal.read":
        return { complete: true, how: "screen", text: "" };
      default:
        return {};
    }
  };
  return {
    client: { call } as unknown as HcClient,
    session: { request: call, close: () => {} } as unknown as HcSession,
    did: (method: string) =>
      calls.filter((c) => c.method === method).map((c) => c.params.terminal),
  };
}

const LEDGER = { home: base, mirrorDir: null };
let n = 0;
/** A repo with one Task in progress, dispatched, whose native session is on disk. */
async function dispatched() {
  const id = n++;
  const home = join(base, `home${id}`);
  const user = join(base, `user${id}`);
  const repo = join(base, `dock${id}`);
  mkdirSync(home);
  mkdirSync(repo);
  process.env.FLEET_HOME = home;
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.invalid");
  git(repo, "config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", "a.txt");
  git(repo, "commit", "-q", "-m", "init");
  commission(repo, { fleetHome: home });
  await runPlanCommand("plan", ["init", "--root", repo], {
    out: () => {},
    err: () => {},
  });
  await addItem(repo, { level: "epic", id: "P1", title: "E" });
  await addItem(repo, { level: "feature", id: "F1", parent: "P1", title: "F" });
  await addItem(repo, { level: "sprint", id: "S1", parent: "F1", title: "S" });
  await addItem(repo, {
    level: "task",
    id: TASK,
    parent: "S1",
    title: "T",
    status: "doing",
  });
  const dock = readSpacedockRegistry(home)[0]?.name as string;
  const berth = getBerth(repo, TASK, { ship: "S1" }).berth.path;
  await appendEvent(
    repo,
    {
      kind: DISPATCH_EVENT,
      data: {
        task: TASK,
        ship: "S1",
        spacedock: dock,
        class: "claude-code",
        kind: "build",
        terminal: "t1",
        name: "cmd-t1",
        berth,
      },
    },
    LEDGER,
  );
  await appendEvent(
    repo,
    {
      kind: "ship.session",
      data: {
        task: TASK,
        class: "claude-code",
        session: SID,
        berth,
        sector: "here",
      },
    },
    LEDGER,
  );
  const folder = join(
    user,
    ".claude",
    "projects",
    berth.replace(/[^A-Za-z0-9]/g, "-"),
  );
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, `${SID}.jsonl`),
    `${JSON.stringify({ type: "user" })}\n${JSON.stringify({ type: "assistant" })}\n`,
  );
  const labels: Record<string, string> = commanderLabels({
    task: TASK,
    ship: "S1",
    spacedock: dock,
    kind: "build",
    space: dock,
    tab: `${dock}:${TASK}`,
    show: false,
  });
  return { home, user, repo, berth, labels };
}

const mapOf = async (client: HcClient, repo: string) =>
  (
    await rebuildTaskMap(client, repo, {
      ledger: LEDGER,
      preflight: { machine: "here" },
    })
  )[0];

describe("every reader sees that the agent is gone", () => {
  test("agent ls says stopped responding", async () => {
    const c = core([
      terminal({ name: "cmd-t1" }),
      terminal({
        address: "t2",
        argv: ["claude"],
        foreground: fg("claude"),
        status: { state: "working" },
      }),
    ]);
    const run = async (...flags: string[]) => {
      const out: string[] = [];
      await runAgentCommand(["ls", ...flags], {
        out: (l) => out.push(l),
        err: () => {},
        connect: async () => c.session,
        asleep: () => [],
      });
      return out;
    };
    const lines = await run();
    expect(lines.find((l) => l.startsWith("t1 "))).toContain(
      "stopped responding",
    );
    expect(lines.find((l) => l.startsWith("t2 "))).toContain("working");
    expect(JSON.parse((await run("--json")).join("\n"))).toMatchObject([
      { address: "t1", state: "exited", agent_missing: true },
      { address: "t2", state: "working" },
    ]);
  });

  test("recover names the Task stopped responding; a shell opened for the Task is no agent either", async () => {
    const d = await dispatched();
    const state = (...ts: Terminal[]) => mapOf(core(ts).client, d.repo);
    const at = { cwd: d.berth, labels: d.labels };
    const gone = await state(terminal(at));
    expect(gone?.state).toBe("stopped responding");
    expect(gone?.terminals[0]).toMatchObject({
      address: "t1",
      state: "live",
      agent_missing: true,
    });
    const shell = terminal({
      address: "t5",
      cwd: d.berth,
      labels: { "fleet.role": "shell", "fleet.task": TASK },
    });
    expect((await state(shell))?.state).toBe("stopped responding");
    const there = terminal({
      ...at,
      argv: ["claude"],
      foreground: fg("claude"),
    });
    expect((await state(there, shell))?.state).toBe("running");
  });

  test("inbox send says the agent stopped responding and types nothing; now is refused", async () => {
    const d = await dispatched();
    const c = core([terminal({ cwd: d.berth, labels: d.labels })]);
    const run = async (...args: string[]) => {
      const said: string[] = [];
      const code = await runInboxCommand([...args, "--root", d.repo], {
        out: (l) => said.push(l),
        err: (l) => said.push(l),
        core: async (): Promise<InboxCore> => ({
          client: c.client,
          close: () => {},
        }),
      });
      return { code, text: said.join("\n") };
    };
    for (const extra of [[], ["--now"]]) {
      const r = await run("send", TASK, "steer left", ...extra);
      expect(r.code).toBe(0);
      expect(r.text).toContain("stopped responding");
      expect(r.text).toContain("t1");
      expect(r.text).not.toMatch(/mid-turn|busy/);
    }
    const now = await run("now", TASK, "1");
    expect(now.code).toBe(1);
    expect(now.text).toContain("stopped responding");
    expect(c.did("terminal.send")).toEqual([]);
    expect(c.did("terminal.interrupt")).toEqual([]);
  });
});

describe("the Task comes back in place of the empty terminal", () => {
  test("resume closes the empty terminal and starts the agent; one on another machine is left alone", async () => {
    const d = await dispatched();
    const run = (address: string) => {
      const c = core([
        terminal({ address, name: "cmd-t1", cwd: d.berth, labels: d.labels }),
      ]);
      const args: string[][] = [];
      const done = resumeTask(
        c.client,
        { task: TASK, repo: d.repo },
        {
          home: d.user,
          ledger: LEDGER,
          preflight: { machine: "here" },
          launch: async (_c, cls, opts) => {
            args.push(opts.extraArgs ?? []);
            return {
              address: "t9",
              class: cls.name,
              terminal: terminal({ address: "t9" }),
              answered: [],
            };
          },
        },
      );
      return { c, args, done };
    };
    const here = run("t1");
    expect((await here.done).how).toBe("resume");
    // The owner's global instructions are off on a resume too (task P29.SS5.SH1.T1).
    expect(here.args[0]).toEqual([
      "--resume",
      SID,
      "--setting-sources",
      "project,local",
      "--settings",
      expect.any(String),
    ]);
    expect(here.c.did("terminal.kill")).toEqual(["t1"]);
    expect(here.c.did("terminal.rm")).toEqual(["t1"]);

    const far = run("rog/t1");
    await expect(far.done).rejects.toMatchObject({ kind: "already_running" });
    expect(far.c.did("terminal.kill")).toEqual([]);
  });

  test("a supervisor pass resumes it, and leaves a live one and another machine's alone", async () => {
    const d = await dispatched();
    const pass = async (t: Terminal) => {
      const c = core([t]);
      const resumed: string[] = [];
      const actions = await runSupervisorPass(
        c.client,
        createSupervisorRuntime(0),
        {
          fleetHome: d.home,
          wakes: wakeQueuePaths(d.home),
          preflight: { home: d.user, machine: "here" },
          getProviderLeftPct: () => 80,
          resumeLaunch: async (_c, input) => {
            resumed.push(
              `${input.task} ${input.by}, closed ${c.did("terminal.rm")}`,
            );
            return { how: "resume", reason: null };
          },
          restartLaunch: async () => {
            resumed.push("fresh");
          },
        },
      );
      return { c, resumed, details: actions.map((a) => a.detail).join("\n") };
    };
    const at = { name: "cmd-t1", cwd: d.berth, labels: d.labels };
    const lost = await pass(terminal({ ...at, argv: PWSH, foreground: null }));
    // The name is free before the program is started again.
    expect(lost.resumed).toEqual([`${TASK} supervisor, closed t1`]);
    expect(lost.details).toContain("resumed T1 into its own conversation");
    expect(lost.c.did("terminal.send")).toEqual([]);

    for (const t of [
      terminal({ ...at, argv: ["claude"], foreground: fg("claude") }),
      terminal({ ...at, address: "rog/t1" }),
    ]) {
      const r = await pass(t);
      expect(r.resumed).toEqual([]);
      expect(r.c.did("terminal.kill")).toEqual([]);
    }
  });
});

const hc = findHc();
describe.skipIf(hc === undefined)("on a real private core", () => {
  let own: PrivateCore;
  beforeAll(() => {
    own = startPrivateCore(hc as string);
  });
  afterAll(() => own?.stop());

  test("an agent lost in a core restart is stopped responding, and a supervisor pass starts it again under its name", async () => {
    const d = await dispatched();
    const fake: ShipClass = {
      name: "claude-code",
      description: "test harness",
      program: process.execPath,
      args: [join(import.meta.dir, "fixtures", "fake-harness.mjs")],
      modelFlag: "--model",
      cheapModel: "none",
      trustPrompts: [],
    };
    const start = (c: HcClient) =>
      launchAgent(c, fake, {
        name: "cmd-t1",
        cwd: d.berth,
        labels: d.labels,
        readyTimeoutMs: 40_000,
      });

    let s = await own.connect(60_000);
    let client = createHcClient(s);
    try {
      const first = await start(client);
      expect((await mapOf(client, d.repo))?.state).toBe("running");
      s.close();
      own.restart();
      s = await own.connect(60_000);
      client = createHcClient(s);
      const deadline = Date.now() + 20_000;
      while (
        (await mapOf(client, d.repo))?.state === "running" &&
        Date.now() < deadline
      )
        await sleep(100);
      expect((await mapOf(client, d.repo))?.state).toBe("stopped responding");
      const back = await client.call("terminal.get", {
        terminal: first.address,
      });
      expect(back.state).toBe("live"); // the case: a live terminal, no agent
      expect(agentMissing(back)).toBe(true);

      await runSupervisorPass(client, createSupervisorRuntime(0), {
        fleetHome: d.home,
        wakes: wakeQueuePaths(d.home),
        preflight: { home: d.user, machine: "here" },
        getProviderLeftPct: () => 80,
        resumeLaunch: async () => {
          await start(client);
          return { how: "resume", reason: null };
        },
      });
      const { terminals } = await client.call("terminal.list", { all: true });
      expect(terminals.map((t) => [t.name, agentState(t)])).toEqual([
        ["cmd-t1", "idle"],
      ]);
      expect((await mapOf(client, d.repo))?.state).toBe("running");
      expect(
        readLedger(ledgerPath(d.repo)).records.find(
          (r) => r.kind === "supervisor.retried",
        )?.data,
      ).toMatchObject({ task: TASK, how: "resume" });
    } finally {
      s.close();
    }
  });
});
