// Tickets 17-19: the one small FleetView page that lists the repos' tasks and the running agents.
// The page's data is a pure function of `fleetctl` JSON (mods/fleet-view/tasksmodel.js); the page
// itself (tasksview.js) is run against the stand-in Herdr (test/herdr-mod-mock.ts), whose `exec`
// runs the real fleetctl against a throwaway repository and fleet home.
// The same command on macOS and Windows: bun test test/tasks-page.test.ts
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { commission } from "../src/commission.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { acceptItem } from "../src/plan-store.ts";
import {
  type ExecResult,
  notifyCalls,
  openOverlayCalls,
  type RecordedElement,
  type RecordedOp,
  resetReadTextFileHandler,
  resetSharedStore,
  runCalls,
  setExecHandler,
  setPanesList,
  setReadTextFileHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const cliPath = joinPath(p, root, "src", "cli.ts");
const modDir = joinPath(p, root, "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

describe("task states in plain words (ticket 17)", () => {
  let model: Mod;
  beforeAll(async () => {
    model = await load("tasksmodel.js");
  });

  it("names every plan status the way the owner reads it", () => {
    const w = (item: Record<string, unknown>) => model.taskState(item);
    expect(w({ status: "backlog" })).toBe("waiting to start");
    expect(w({ status: "todo" })).toBe("waiting to start");
    expect(w({ status: "doing" })).toBe("started, no agent");
    expect(w({ status: "blocked" })).toBe("blocked, no reason given");
    expect(w({ status: "todo", hold: { state: "open" } })).toBe(
      "waiting on you",
    );
    expect(w({ status: "review" })).toBe("in review");
    expect(
      w({ status: "review", accepted: { words: "ok", at: "2026-11-24" } }),
    ).toBe("accepted");
    expect(
      w({ status: "done", accepted: { words: "ok", at: "2026-11-24" } }),
    ).toBe("done");
  });

  it("makes one row for each task of each repo, in fleetctl's order", () => {
    const rows = model.taskRows([
      {
        name: "app",
        path: "/r/app",
        tasks: [
          { id: "T1", title: "one", status: "doing", level: "task" },
          { id: "T2", title: "two", status: "review", level: "task" },
        ],
      },
    ]);
    expect(rows.map((r: Mod) => [r.repo, r.id, r.title, r.state])).toEqual([
      ["app", "T1", "one", "started, no agent"],
      ["app", "T2", "two", "in review"],
    ]);
  });
});

describe("a plain error instead of an empty list (ticket 18)", () => {
  let model: Mod;
  beforeAll(async () => {
    model = await load("tasksmodel.js");
  });
  const run = (answer: ExecResult | Error) => async (): Promise<ExecResult> => {
    if (answer instanceof Error) throw answer;
    return answer;
  };

  it("says it cannot find fleetctl when the program cannot be started", async () => {
    const page = await model.loadPage(
      run(new Error("cannot run fleetctl: program not found")),
      { bin: "C:/tools/fleetctl.exe" },
    );
    console.log(`  page error: ${page.error}`);
    expect(page.error).toContain("Cannot find fleetctl");
    expect(page.error).toContain("C:/tools/fleetctl.exe");
    expect(page.error).toContain("program not found");
    expect(page.repos).toEqual([]);
  });

  it("says fleetctl is slow when it did not answer in time", async () => {
    const page = await model.loadPage(
      run(new Error("the program took longer than 30000 ms")),
      { bin: "fleetctl" },
    );
    expect(page.error).toContain("did not answer in time");
  });

  it("names the command and fleetctl's own message when it fails", async () => {
    const page = await model.loadPage(
      run({
        code: 1,
        stdout: "",
        stderr:
          '{"error":{"kind":"no_home","message":"the fleet home cannot be read"}}',
      }),
      { bin: "fleetctl" },
    );
    expect(page.error).toBe(
      "fleetctl spacedock ls failed: the fleet home cannot be read",
    );
    const plain = await model.loadPage(
      run({
        code: 1,
        stdout: "",
        stderr: "fleetctl spacedock ls: no fleet home\n",
      }),
      { bin: "fleetctl" },
    );
    expect(plain.error).toBe("fleetctl spacedock ls failed: no fleet home");
  });

  it("says when fleetctl's answer cannot be read", async () => {
    const page = await model.loadPage(
      run({ code: 0, stdout: "Usage: fleetctl ...", stderr: "" }),
      { bin: "fleetctl" },
    );
    expect(page.error).toBe(
      "fleetctl spacedock ls gave an answer the page cannot read",
    );
    const notList = await model.loadPage(
      run({ code: 0, stdout: "{}", stderr: "" }),
      { bin: "fleetctl" },
    );
    expect(notList.error).toBe(
      "fleetctl spacedock ls gave an answer the page cannot read",
    );
  });
});

describe("a spacedock with no plan yet is not a failure (B16, P2.SS1.SH1.T10)", () => {
  let model: Mod;
  beforeAll(async () => {
    model = await load("tasksmodel.js");
  });
  const NO_PLAN =
    "fleetctl task list: no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>\n";
  const page = (taskList: ExecResult) => async (args: string[]) => {
    if (args[0] === "spacedock")
      return {
        code: 0,
        stdout: JSON.stringify([
          { name: "firstmate", path: "/r/firstmate" },
          { name: "broken", path: "/r/broken" },
        ]),
        stderr: "",
      };
    if (args[0] === "task")
      return args.includes("/r/firstmate")
        ? taskList
        : {
            code: 1,
            stdout: "",
            stderr: "fleetctl task list: plan.json is not valid JSON\n",
          };
    return { code: 0, stdout: "[]", stderr: "" };
  };

  it("says 'No plan yet' for a repo whose plan was never started, and 'failed' only for a real failure", async () => {
    const p1 = await model.loadPage(
      page({ code: 1, stdout: "", stderr: NO_PLAN }),
    );
    expect(p1.error).toBeNull();
    const [none, broken] = p1.repos;
    expect(none).toEqual({
      name: "firstmate",
      path: "/r/firstmate",
      noPlan: true,
      tasks: [],
    });
    expect(broken.noPlan).toBeUndefined();
    expect(broken.error).toBe(
      "fleetctl task list failed: plan.json is not valid JSON",
    );
    // The same answer as fleetctl's JSON error line.
    const json = await model.loadPage(
      page({
        code: 1,
        stdout: "",
        stderr:
          '{"error":{"kind":"plan","message":"no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>"}}',
      }),
    );
    expect(json.repos[0].noPlan).toBe(true);
    expect(json.repos[0].error).toBeUndefined();
  });

  it("starts a plan with fleetctl plan init in that repo, and names the cause when it cannot", async () => {
    const calls: string[][] = [];
    const ok = await model.startPlan(async (args: string[]) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "" };
    }, "/r/firstmate");
    expect(ok).toEqual({ ok: true });
    expect(calls).toEqual([["plan", "init", "--root", "/r/firstmate"]]);
    const bad = await model.startPlan(
      async () => ({
        code: 1,
        stdout: "",
        stderr: "fleetctl plan init: the repository is read-only\n",
      }),
      "/r/firstmate",
    );
    expect(bad).toEqual({
      ok: false,
      message: "fleetctl plan init failed: the repository is read-only",
    });
  });
});

describe("running agents with their task and state (ticket 19)", () => {
  let model: Mod;
  beforeAll(async () => {
    model = await load("tasksmodel.js");
  });

  it("names every agent state the way the owner reads it", () => {
    const w = (state: string) => model.agentState(state);
    expect(w("working")).toBe("working");
    expect(w("idle")).toBe("waiting for orders");
    expect(w("blocked")).toBe("asks a question");
    expect(model.agentState("idle", "review")).toBe("finished");
    expect(w("starting")).toBe("starting");
    expect(w("error")).toBe("stopped on an error");
  });

  it("finds each agent's task by its terminal name, leaves out ended agents, and prefers a task fleetctl names", () => {
    const repos = [
      {
        name: "app",
        path: "/r/app",
        tasks: [
          { id: "P1.SS1.SH1.T1", title: "one", status: "doing" },
          { id: "P1.SS1.SH1.T2", title: "two", status: "review" },
        ],
      },
    ];
    const rows = model.agentRows(
      [
        { address: "a", name: "cmd-p1.ss1.sh1.t1", state: "working" },
        { address: "b", name: "x", task: "P1.SS1.SH1.T2", state: "idle" },
        { address: "c", name: "cmd-p1.ss1.sh1.t2", state: "exited" },
        { address: "d", name: "helper", state: "blocked" },
      ],
      repos,
    );
    expect(
      rows.map((r: Mod) => [r.address, r.repo, r.task, r.title, r.state]),
    ).toEqual([
      ["a", "app", "P1.SS1.SH1.T1", "one", "working"],
      ["b", "app", "P1.SS1.SH1.T2", "two", "finished"],
      ["d", null, null, "", "asks a question"],
    ]);
  });

  it("names another machine's agent with its machine and finds its task on that machine first (P1.SS2.SH1.T13)", () => {
    const repos = [
      {
        name: "FleetCommand",
        path: "/r/fc",
        tasks: [{ id: "P8.T1", title: "Mac copy", status: "todo" }],
      },
      {
        name: "FleetCommand",
        machine: "prince-desktop",
        path: "W:\\fc",
        tasks: [{ id: "P8.T1", title: "PC copy", status: "doing" }],
      },
    ];
    const rows = model.agentRows(
      [
        { address: "t1", name: "mac", task: "P8.T1", state: "working" },
        {
          address: "prince-desktop/t7k",
          name: "pc",
          task: "P8.T1",
          state: "working",
        },
      ],
      repos,
    );
    expect(rows.map((r: Mod) => [r.machine, r.repo, r.title])).toEqual([
      [null, "FleetCommand", "Mac copy"],
      ["prince-desktop", "FleetCommand on prince-desktop", "PC copy"],
    ]);
    expect(model.taskRows(repos).map((r: Mod) => r.key)).toEqual([
      "FleetCommand:P8.T1",
      "FleetCommand on prince-desktop:P8.T1",
    ]);
  });
});

// Task P2.SS1.SH1.T74: on the PC GambitFighters (P1.SS1.SH1.T1, T2) and PRMLLMLibrary (P1.SS1.SH1.T1..T6)
// share task ids. A task is its repo plus its id: an agent shows only under its own repo, and a click on a task
// opens that repo's terminal or says plainly there is none.
describe("two repos with the same task ids (P2.SS1.SH1.T74)", () => {
  const PC = "prince-desktop";
  const repos = [
    {
      name: "GambitFighters",
      machine: PC,
      path: "W:\\Code\\Github\\GambitFighters",
      tasks: [
        { id: "P1.SS1.SH1.T1", title: "Gambit one", status: "doing" },
        { id: "P1.SS1.SH1.T2", title: "Gambit two", status: "review" },
      ],
    },
    {
      name: "PRMLLMLibrary",
      machine: PC,
      path: "W:\\Code\\Github\\PRMLLMLibrary",
      tasks: [1, 2, 3, 4, 5, 6].map((n) => ({
        id: `P1.SS1.SH1.T${n}`,
        title: `Library ${n}`,
        status: n === 5 ? "todo" : "doing",
      })),
    },
  ];
  const agents = [
    {
      address: `${PC}/t147`,
      name: "cmd-p1.ss1.sh1.t1",
      task: "P1.SS1.SH1.T1",
      spacedock: "GambitFighters",
      state: "blocked",
    },
    {
      address: `${PC}/t148`,
      name: "cmd-p1.ss1.sh1.t2",
      task: "P1.SS1.SH1.T2",
      spacedock: "GambitFighters",
      state: "idle",
    },
    {
      address: `${PC}/t14c`,
      name: "cmd-p1.ss1.sh1.t1",
      task: "P1.SS1.SH1.T1",
      spacedock: "PRMLLMLibrary",
      state: "working",
    },
    {
      address: `${PC}/t14d`,
      name: "cmd-p1.ss1.sh1.t2",
      task: "P1.SS1.SH1.T2",
      spacedock: "PRMLLMLibrary",
      state: "working",
    },
    // No spacedock label (an older fleetctl): its berth folder names the repo.
    {
      address: `${PC}/t14f`,
      name: "cmd-p1.ss1.sh1.t3",
      task: "P1.SS1.SH1.T3",
      cwd: "W:\\Code\\Github\\PRMLLMLibrary\\.fleet\\spacedock\\cmd-P1.SS1.SH1.T3",
      state: "working",
    },
    {
      address: `${PC}/t14g`,
      name: "cmd-p1.ss1.sh1.t6",
      task: "P1.SS1.SH1.T6",
      spacedock: "PRMLLMLibrary",
      state: "idle",
    },
  ];
  let model: Mod;
  beforeAll(async () => {
    model = await load("tasksmodel.js");
  });

  it("puts each agent under its own repo with its own repo's title", () => {
    const rows = model.agentRows(agents, repos);
    expect(rows.map((r: Mod) => [r.address, r.repo, r.task, r.title])).toEqual([
      [`${PC}/t147`, `GambitFighters on ${PC}`, "P1.SS1.SH1.T1", "Gambit one"],
      [`${PC}/t148`, `GambitFighters on ${PC}`, "P1.SS1.SH1.T2", "Gambit two"],
      [`${PC}/t14c`, `PRMLLMLibrary on ${PC}`, "P1.SS1.SH1.T1", "Library 1"],
      [`${PC}/t14d`, `PRMLLMLibrary on ${PC}`, "P1.SS1.SH1.T2", "Library 2"],
      [`${PC}/t14f`, `PRMLLMLibrary on ${PC}`, "P1.SS1.SH1.T3", "Library 3"],
      [`${PC}/t14g`, `PRMLLMLibrary on ${PC}`, "P1.SS1.SH1.T6", "Library 6"],
    ]);
  });

  it("never names another repo's task when the agent's repo is unknown and the id is shared", () => {
    const rows = model.agentRows(
      [
        {
          address: `${PC}/t1zz`,
          name: "x",
          task: "P1.SS1.SH1.T1",
          state: "idle",
        },
      ],
      repos,
    );
    expect(rows[0]).toMatchObject({
      repo: null,
      task: "P1.SS1.SH1.T1",
      title: "",
    });
    // An id only one repo has is still found.
    const only = model.agentRows(
      [
        {
          address: `${PC}/t1zy`,
          name: "y",
          task: "P1.SS1.SH1.T6",
          state: "idle",
        },
      ],
      repos,
    );
    expect(only[0]).toMatchObject({
      repo: `PRMLLMLibrary on ${PC}`,
      title: "Library 6",
    });
  });

  it("keys every task row by repo and id, and each row finds only its own repo's agent", () => {
    const rows = model.taskRows(repos);
    const keys = rows.map((r: Mod) => r.key);
    expect(new Set(keys).size).toBe(keys.length);
    const live = model.agentRows(agents, repos);
    const agentOf = (repo: string, id: string) =>
      model.taskAgent(
        rows.find((r: Mod) => r.repo === `${repo} on ${PC}` && r.id === id),
        live,
      )?.address ?? null;
    expect(agentOf("GambitFighters", "P1.SS1.SH1.T1")).toBe(`${PC}/t147`);
    expect(agentOf("PRMLLMLibrary", "P1.SS1.SH1.T1")).toBe(`${PC}/t14c`);
    expect(agentOf("GambitFighters", "P1.SS1.SH1.T2")).toBe(`${PC}/t148`);
    expect(agentOf("PRMLLMLibrary", "P1.SS1.SH1.T2")).toBe(`${PC}/t14d`);
    expect(agentOf("PRMLLMLibrary", "P1.SS1.SH1.T5")).toBeNull();
    // Every agent shows under exactly one repo.
    for (const a of live)
      expect(
        live.filter((x: Mod) => x.address === a.address && x.repo).length,
      ).toBe(1);
  });

  it("a click on a task opens that repo's terminal, or says plainly it has none", async () => {
    const view = await load("tasksview.js");
    const live = model.agentRows(agents, repos);
    const rows = model.taskRows(repos);
    const row = (repo: string, id: string) =>
      rows.find((r: Mod) => r.repo === `${repo} on ${PC}` && r.id === id);
    openOverlayCalls.length = 0;
    expect(
      view.openTaskTerminal(row("PRMLLMLibrary", "P1.SS1.SH1.T1"), live)
        ?.address,
    ).toBe(`${PC}/t14c`);
    expect(
      view.openTaskTerminal(row("GambitFighters", "P1.SS1.SH1.T1"), live)
        ?.address,
    ).toBe(`${PC}/t147`);
    // Another machine's terminal opens as a look-only peek of exactly that terminal.
    expect(openOverlayCalls.map((c: Mod) => c.props?.terminal)).toEqual([
      `${PC}/t14c`,
      `${PC}/t147`,
    ]);
    notifyCalls.length = 0;
    expect(
      view.openTaskTerminal(row("PRMLLMLibrary", "P1.SS1.SH1.T5"), live),
    ).toBeNull();
    expect(notifyCalls.at(-1)).toMatchObject({
      title: "P1.SS1.SH1.T5 has no terminal",
      body: `No agent is running P1.SS1.SH1.T5 in PRMLLMLibrary on ${PC} now, so there is nothing to open.`,
    });
    expect(openOverlayCalls.length).toBe(2);
  });

  it("a click on a window tab with no terminal says so instead of doing nothing", async () => {
    const lib = await load("lib.js");
    setPanesList([
      {
        pane: "p1",
        tab: "GambitFighters:P1.SS1.SH1.T1",
        terminal: `${PC}/t147`,
      },
    ]);
    try {
      runCalls.length = 0;
      notifyCalls.length = 0;
      expect(
        lib.selectTab({
          id: "GambitFighters:P1.SS1.SH1.T1",
          name: "P1.SS1.SH1.T1 Gambit one",
        }),
      ).toBe(true);
      expect(runCalls).toEqual([
        { name: "tab.select", args: { id: "GambitFighters:P1.SS1.SH1.T1" } },
      ]);
      // The empty tab the shared id left in PRMLLMLibrary's space.
      expect(
        lib.selectTab({ id: `${PC}/P1.SS1.SH1.T1`, name: "1", terminals: [] }),
      ).toBe(false);
      expect(runCalls.length).toBe(1);
      expect(notifyCalls.at(-1)).toMatchObject({ title: "1 has no terminal" });
    } finally {
      setPanesList([]);
    }
  });
});

describe("the other machines' repos (P1.SS2.SH1.T13)", () => {
  it("adds them after this computer's repos, tasks only, and keeps an unreadable one as its sentence", async () => {
    const model = await load("tasksmodel.js");
    const run = async (args: string[]) => {
      if (args[0] === "spacedock")
        return {
          code: 0,
          stdout: JSON.stringify([{ name: "here", path: "/r/here" }]),
          stderr: "",
        };
      if (args[0] === "task")
        return {
          code: 0,
          stdout: JSON.stringify([{ id: "T1", title: "a", status: "todo" }]),
          stderr: "",
        };
      return { code: 0, stdout: "[]", stderr: "" };
    };
    const page = await model.loadPage(run, {
      others: async () => [
        {
          name: "there",
          machine: "pc",
          tasks: [
            { id: "P1", level: "epic", title: "epic", status: "doing" },
            { id: "P1.T1", level: "task", title: "pc task", status: "doing" },
          ],
        },
        { name: "gone", machine: "pc", error: "could not be read" },
      ],
    });
    expect(page.error).toBeNull();
    expect(
      model.taskRows(page.repos).map((r: Mod) => [r.repo, r.id, r.state]),
    ).toEqual([
      ["here", "T1", "waiting to start"],
      ["there on pc", "P1.T1", "started, no agent"],
    ]);
    expect(page.repos[2]).toMatchObject({
      name: "gone",
      error: "could not be read",
    });
  });
});

describe("finished tasks fold into one line (P1.SS2.SH1.T13)", () => {
  it("keeps open tasks as rows and done or accepted ones apart", async () => {
    const model = await load("tasksmodel.js");
    const rows = [
      { id: "T1", state: "done" },
      { id: "T2", state: "waiting on you" },
      { id: "T3", state: "accepted" },
      { id: "T4", state: "working" },
    ];
    const { open, finished } = model.splitFinished(rows);
    expect(open.map((x: Mod) => x.id)).toEqual(["T2", "T4"]);
    expect(finished.map((x: Mod) => x.id)).toEqual(["T1", "T3"]);
  });
});

describe("the page against the stand-in Herdr and the real fleetctl", () => {
  let base: string;
  let home: string;
  let repo: string;
  let view: Mod;

  const fleetctl = (args: string[]): ExecResult => {
    const r = spawnSync(process.execPath, [cliPath, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        FLEET_HOME: home,
        HC_SESSION: "fc-tasks-page-none",
      },
      stdio: ["ignore", "pipe", "pipe"],
      cwd: repo,
    });
    return {
      code: r.status ?? 1,
      stdout: r.stdout ?? "",
      stderr: r.stderr ?? "",
    };
  };
  const must = (args: string[]): string => {
    const r = fleetctl(args);
    if (r.code !== 0)
      throw new Error(`fleetctl ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  // What the page answers to: the real fleetctl. `agent ls` needs a running core, which this test never
  // starts: while `agents` is null the real fleetctl answers it (and says no core is running), otherwise
  // the stand-in answers with these rows in `fleetctl agent ls --json`'s shape.
  let agents: unknown[] | null = null;
  const answer = async (_cmd: string, args: string[] = []) => {
    if (agents !== null && args[0] === "agent" && args[1] === "ls")
      return { code: 0, stdout: JSON.stringify(agents), stderr: "" };
    return fleetctl(args);
  };
  // A stand-in for the window's context: spawn runs at once, timers are recorded.
  const timers: number[] = [];
  const spawned: unknown[] = [];
  const cx = {
    spawn: (body: (c: unknown) => unknown) => {
      spawned.push(body(cx));
    },
    notify: () => {},
    timer: {
      after: (ms: number) => {
        timers.push(ms);
      },
    },
  };
  const theme = { foreground: "#fff", dim: "#777", border: "#333" };

  beforeAll(async () => {
    base = realpathSync(mkdtempSync(joinPath(p, tmpdir(), "fc-tasks-page-")));
    home = joinPath(p, base, "fleet");
    repo = joinPath(p, base, "app");
    mkdirSync(repo, { recursive: true });
    const git = (...a: string[]) => {
      const r = spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
      if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
    };
    git("init", "-q");
    writeFileSync(joinPath(p, repo, "README.md"), "x\n");
    git("add", "README.md");
    git(
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-q",
      "-m",
      "i",
    );
    commission(repo, { fleetHome: home });
    must(["plan", "init", "--root", repo]);
    must(["plan", "add", "--level", "epic", "--title", "e", "--root", repo]);
    must([
      "plan",
      "add",
      "--level",
      "feature",
      "--parent",
      "P1",
      "--title",
      "f",
      "--root",
      repo,
    ]);
    must([
      "plan",
      "add",
      "--level",
      "sprint",
      "--parent",
      "P1.SS1",
      "--title",
      "s",
      "--root",
      repo,
    ]);
    const add = (title: string, status?: string) =>
      must([
        "task",
        "add",
        "--title",
        title,
        "--parent",
        "P1.SS1.SH1",
        ...(status ? ["--status", status] : []),
        "--root",
        repo,
      ]);
    add("waits");
    add("works", "doing");
    add("asks", "blocked");
    add("finished", "review");
    resetSharedStore();
    setReadTextFileHandler(async () => null); // no recorded fleetctl.json: "fleetctl" is run
    view = await load("tasksview.js");
    setExecHandler(answer);
  });

  afterAll(() => {
    resetReadTextFileHandler();
    rmSync(base, { recursive: true, force: true });
  });

  const tasksOf = () =>
    JSON.parse(must(["task", "list", "--json", "--root", repo])) as Array<{
      id: string;
      title: string;
    }>;

  it("shows the same tasks as fleetctl task list --json, with their states", async () => {
    await view.refreshTasksPage();
    const rows = view.tasksPage().tasks;
    const listed = tasksOf();
    expect(listed.length).toBe(4);
    expect(rows.map((r: Mod) => [r.id, r.title])).toEqual(
      listed.map((t) => [t.id, t.title]),
    );
    expect(rows.map((r: Mod) => r.state)).toEqual([
      "waiting to start",
      "started, no agent",
      "blocked, no reason given",
      "in review",
    ]);
    expect(view.tasksPage().error).toBeNull();
    // Drawn while the answer is fresh, the page reads nothing and asks to be drawn again within a few seconds.
    const at = view.tasksPage().at as number;
    timers.length = 0;
    spawned.length = 0;
    expect(() => view.tasksView({}, theme, cx, at + 1)).not.toThrow();
    expect(spawned.length).toBe(0);
    expect(timers.length).toBe(1);
    expect(timers[0]).toBeLessThanOrEqual(5000);
  });

  it("shows an accepted task as accepted at its next refresh, a few seconds on", async () => {
    const finished = tasksOf()[3]?.id as string;
    await acceptItem(repo, finished, "looks right");
    const at = view.tasksPage().at as number;
    spawned.length = 0;
    // Drawn once the answer is older than the refresh time, it reads fleetctl again.
    view.tasksView({}, theme, cx, at + view.REFRESH_MS + 1);
    expect(spawned.length).toBe(1);
    await spawned[0];
    const row = view.tasksPage().tasks.find((r: Mod) => r.id === finished);
    expect(row?.state).toBe("accepted");
  });

  it("shows why it cannot read fleetctl, and recovers without a reload when fleetctl is back", async () => {
    setExecHandler(async () => {
      throw new Error("cannot run fleetctl: program not found");
    });
    await view.refreshTasksPage();
    const broken = view.tasksPage();
    console.log(`  page error: ${broken.error}`);
    expect(broken.error).toContain("Cannot find fleetctl");
    expect(broken.tasks).toEqual([]);
    expect(() => view.tasksView({}, theme, cx)).not.toThrow();
    // fleetctl is back: the next refresh shows the tasks again, in the same loaded page.
    setExecHandler(answer);
    await view.refreshTasksPage();
    expect(view.tasksPage().error).toBeNull();
    expect(view.tasksPage().tasks.map((r: Mod) => r.id)).toEqual(
      tasksOf().map((t) => t.id),
    );
  });

  it("says plainly why no agents can be listed when no Herdr core is running", async () => {
    agents = null;
    await view.refreshTasksPage();
    const page = view.tasksPage();
    console.log(`  agents error: ${page.agentsError}`);
    expect(page.agentsError).toContain("fleetctl agent ls failed");
    expect(page.agentsError).toContain("no herdr-core is running");
    expect(page.agents).toEqual([]);
    // The tasks still show.
    expect(page.tasks.length).toBe(4);
  });

  it("lists each running agent with its task and state, and a click opens its terminal every time", async () => {
    const working = tasksOf()[1] as { id: string; title: string };
    const name = `cmd-${working.id}`
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, "-");
    agents = [
      {
        address: "w1:t7",
        name,
        class: "claude-code",
        state: "working",
        status: "working",
        turn: 3,
        cwd: repo,
      },
      {
        address: "w1:t9",
        name: "first-mate",
        class: "claude-code",
        state: "idle",
        status: null,
        turn: 0,
        cwd: repo,
      },
      {
        address: "w1:t2",
        name: "cmd-old",
        class: "claude-code",
        state: "exited",
        status: null,
        turn: 1,
        cwd: repo,
      },
    ];
    await view.refreshTasksPage();
    const page = view.tasksPage();
    expect(page.agentsError).toBeNull();
    expect(
      page.agents.map((a: Mod) => [a.address, a.task, a.title, a.state]),
    ).toEqual([
      ["w1:t7", working.id, working.title, "working"],
      ["w1:t9", null, "", "waiting for orders"],
    ]);
    expect(() => view.tasksView({}, theme, cx)).not.toThrow();

    const opened = () =>
      runCalls.filter(
        (c) =>
          c.name === "agent.focus" ||
          (c.name === "layout.select" &&
            (c.args as { stack?: string }).stack === "mp-center"),
      );
    runCalls.length = 0;
    view.openAgentTerminal(page.agents[0].address);
    expect(opened()).toEqual([
      { name: "agent.focus", args: { terminal: "w1:t7" } },
      {
        name: "layout.select",
        args: { stack: "mp-center", child: "mp-terms" },
      },
    ]);
    // Switch page and back: the page shows its view again, and a click opens the same terminal again.
    const sidebar = await load("sidebar.js");
    await sidebar.openMode("dash");
    expect(sharedStore.get("mp.view")).toEqual({ kind: "dashboard" });
    await sidebar.openMode("tasks-page");
    expect(sharedStore.get("mp.view")).toEqual({ kind: "tasks-page" });
    expect(sharedStore.get("mp.center")).toBe("mp-view");
    await view.refreshTasksPage();
    expect(() => view.tasksView({}, theme, cx)).not.toThrow();
    runCalls.length = 0;
    view.openAgentTerminal(view.tasksPage().agents[0].address);
    expect(opened()).toEqual([
      { name: "agent.focus", args: { terminal: "w1:t7" } },
      {
        name: "layout.select",
        args: { stack: "mp-center", child: "mp-terms" },
      },
    ]);
  });

  it("shows a registered repo with no plan as 'No plan yet', and Start a plan runs fleetctl plan init there (B16)", async () => {
    const bare = joinPath(p, base, "bare");
    mkdirSync(bare, { recursive: true });
    const r = spawnSync("git", ["-C", bare, "init", "-q"], {
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git init: ${r.stderr}`);
    commission(bare, { fleetHome: home });
    await view.refreshTasksPage();
    const page = view.tasksPage();
    expect(page.error).toBeNull();
    const none = page.repos.find((x: Mod) => x.path === bare);
    expect(none?.noPlan).toBe(true);
    expect(none?.error).toBeUndefined();
    expect(
      page.repos.some((x: Mod) => /failed/.test(String(x.error ?? ""))),
    ).toBe(false);
    expect(page.tasks.length).toBe(4);
    expect(() => view.tasksView({}, theme, cx)).not.toThrow();
    // Start a plan: the write is intercepted here; only the plan init call is recorded, nothing is written.
    const writes: string[][] = [];
    setExecHandler(async (_cmd: string, args: string[] = []) => {
      if (args[0] === "plan") {
        writes.push(args);
        return { code: 0, stdout: "", stderr: "" };
      }
      return fleetctl(args);
    });
    try {
      const started = await view.startRepoPlan(bare);
      expect(started).toEqual({ ok: true });
      expect(writes.length).toBe(1);
      expect(writes[0]?.slice(0, 2)).toEqual(["plan", "init"]);
      expect(writes[0]).toContain(bare);
    } finally {
      setExecHandler(answer);
    }
  });
});

// Bug B13: in demo mode the page listed the real fleet (real `fleetctl task list --json` calls mixed into a
// demo session). It must show only the demo project's tasks and agents, and run no fleetctl at all.
describe("demo mode shows only the demo project (bug B13)", () => {
  let view: Mod;
  let demoData: Mod;
  const calls: string[][] = [];
  const cx = {
    spawn: () => {},
    notify: () => {},
    timer: { after: () => {} },
  };
  const theme = { foreground: "#fff", dim: "#777", border: "#333" };

  beforeAll(async () => {
    resetSharedStore();
    sharedStore.set("mp.demo", true);
    setReadTextFileHandler(async () => null);
    // Every fleetctl call is recorded and answered with the "real fleet", which must never reach the page.
    setExecHandler(async (_cmd: string, args: string[] = []) => {
      calls.push(args);
      if (args[0] === "spacedock")
        return {
          code: 0,
          stdout: JSON.stringify([{ name: "FleetCommand", path: "/real" }]),
          stderr: "",
        };
      if (args[0] === "agent")
        return {
          code: 0,
          stdout: JSON.stringify([
            { address: "w1:t1", name: "first-mate", state: "working" },
          ]),
          stderr: "",
        };
      return {
        code: 0,
        stdout: JSON.stringify([
          { id: "P10.SS1.SH1.T12", title: "real task", status: "doing" },
        ]),
        stderr: "",
      };
    });
    view = await load("tasksview.js");
    demoData = await load("demo.js");
  });

  afterAll(() => {
    resetSharedStore();
    resetReadTextFileHandler();
  });

  it("lists the demo project's tasks and agents and runs no fleetctl", async () => {
    calls.length = 0;
    await view.refreshTasksPage();
    const page = view.tasksPage();
    expect(calls).toEqual([]);
    expect(page.error).toBeNull();
    expect(page.agentsError).toBeNull();
    expect(page.repos.map((r: Mod) => r.name)).toEqual([
      demoData.DEMO_PROJECT.name,
    ]);
    const demoTasks = demoData.DEMO_PROJECT.tasks.filter(
      (t: Mod) => t.kind !== "epic",
    );
    expect(page.tasks.map((r: Mod) => [r.id, r.title])).toEqual(
      demoTasks.map((t: Mod) => [String(t.id), t.title]),
    );
    expect(page.tasks.map((r: Mod) => r.title)).not.toContain("real task");
    expect(page.agents.map((a: Mod) => a.name)).toEqual(
      demoData.DEMO_PROJECT.agents.map((a: Mod) => a.name),
    );
    expect(page.agents.map((a: Mod) => a.name)).not.toContain("first-mate");
    const deploy = page.agents.find((a: Mod) => a.name === "deploy-agent");
    expect(deploy.state).toBe("working");
    expect(deploy.task).toBe("1");
    expect(deploy.title).toBe("Deploy to staging");
    expect(() => view.tasksView({}, theme, cx, page.at + 1)).not.toThrow();
  });

  it("a click on a demo agent focuses no real terminal", () => {
    runCalls.length = 0;
    view.openAgentTerminal(view.tasksPage().agents[0].address);
    expect(runCalls.filter((c) => c.name === "agent.focus")).toEqual([]);
  });
});

// Task P33.SS1.SH2.T11.
describe("small faults on the Tasks tab and the Tasks page", () => {
  const GPUI: string = "gpui-base";
  let tasks: Mod;
  let Workspace: Mod;
  let oldPopup: Mod;
  let plain: () => unknown;
  const cx: Mod = {
    notify() {},
    stop_propagation() {},
    spawn: (f: Mod) => f(cx),
    timer: { after: () => {} },
  };
  const t = new Proxy({}, { get: () => "#000000" });
  const ops = (e: unknown): RecordedOp[] =>
    (e as RecordedElement | undefined)?.__ops ?? [];
  const arg = (e: unknown, name: string) =>
    ops(e)
      .filter(([n]) => n === name)
      .at(-1)?.[1][0];
  const children = (e: unknown): unknown[] =>
    ops(e)
      .filter(([n]) => n === "child" || n === "children")
      .flatMap(([n, a]) => (n === "children" ? (a[0] as unknown[]) : [a[0]]));
  const byId = (e: unknown, id: string): unknown =>
    arg(e, "id") === id
      ? e
      : children(e)
          .map((c) => (c && typeof c !== "string" ? byId(c, id) : undefined))
          .find(Boolean);
  const texts = (e: unknown): string[] =>
    children(e).flatMap((c) =>
      typeof c === "string" ? [c] : c ? texts(c) : [],
    );

  beforeAll(async () => {
    const base = (await import(GPUI)) as Mod;
    // A Popup that keeps its content, so the open menu can be read and pressed.
    oldPopup = base.Popup.new;
    base.Popup.new = (id: string) => {
      const el = base.v_flex().id(id);
      const over = new Proxy(el, {
        get: (_x, k) =>
          k === "content"
            ? (c: unknown) => {
                el.child(c);
                return over;
              }
            : k === "anchor"
              ? () => over
              : el[k],
      });
      return over;
    };
    plain = () => base.v_flex();
    tasks = await load("tasksview.js");
    Workspace = (await load("workspace.js")).Workspace;
    resetSharedStore();
    setRecordElements(true);
  });
  afterAll(async () => {
    setRecordElements(false);
    ((await import(GPUI)) as Mod).Popup.new = oldPopup;
  });

  it("By agent lists the tickets nobody has under No agent", () => {
    const ws = new Workspace();
    ws.taskMode = "agents";
    const tickets = [
      { id: "T1", title: "nobody's one", status: "todo" },
      { id: "T2", title: "nobody's two", status: "done" },
    ];
    const p = { slug: "local:none", name: "none", tasks: tickets, agents: [] };
    const said = texts(ws.tasksTab(t, p, cx));
    expect(said).not.toContain("No tasks match.");
    expect(said).toContain("No agent");
    expect(said).toContain("nobody's one");
    expect(said).toContain("1 open · 1 done");
  });

  it("a row says Saved after Start work", async () => {
    setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
    const id = "P1.SS1.SH1.T1";
    const sd = {
      slug: "local:s",
      name: "s",
      path: "C:/saved",
      fleet: "local",
      planItems: [
        { id: "P1", level: "epic", parent: null, title: "e" },
        { id, level: "task", parent: "P1", title: "t", status: "backlog" },
      ],
    };
    const ws = new Workspace();
    ws.reload = () => {};
    const draw = () => tasks.ticketMenu(ws, t, cx, sd, "saved", plain(), id);
    const right = ops(draw()).find(
      ([n, a]) => n === "on_mouse_down" && a[0] === "right",
    )?.[1][1] as Mod;
    right({ button: "right", local_position: { x: 1, y: 1 } }, cx);
    const start = byId(draw(), "mp-pe-saved-ctx-start");
    (arg(start, "on_click") as Mod)({}, cx);
    await Bun.sleep(30);
    expect(texts(draw())).toContain("Saved");
    const real = Date.now;
    Date.now = () => real() + 60_000;
    try {
      expect(texts(draw())).not.toContain("Saved");
    } finally {
      Date.now = real;
    }
  });

  it("the project header shows the whole path on hover", async () => {
    const { Header } = await load("toolbar.js");
    const path = "C:/a/very/long/folder/of/a/project";
    const header = new Header();
    header.project = { slug: "local:x", name: "x", path };
    sharedStore.set("mp.view", { kind: "project", slug: "local:x" });
    const drawn = header.frame(t, plain(), null, null, `This fleet · ${path}`);
    const sub = byId(drawn, "mp-header-sub");
    expect(arg(sub, "tooltip")).toBe(path);
    sharedStore.delete("mp.view");
  });

  // Task P32.SS1.SH2.T29.
  it("names a machine on an agent's chip as its heading does", () => {
    const S = tasks.tasksPage();
    const was = { ...S };
    const now = Date.now();
    try {
      for (const machine of ["prince-desktop", null]) {
        Object.assign(S, {
          at: now,
          error: null,
          agentsError: null,
          tasks: [],
          repos: [{ name: "app", machine, path: "/r/app", tasks: [] }],
          agents: [{ key: "a1", name: "a1", machine, state: "working" }],
        });
        const page = tasks.tasksView(new Workspace(), t, cx, now);
        const row = byId(page, "mp-tasks-agent-a1");
        // The row's one child with a background of its own is the machine's chip.
        const chip = children(row).find((c) => arg(c, "bg"));
        const heading = tasks.repoTitle({ name: "app", machine });
        expect(texts(chip)).toEqual([heading.slice("app on ".length)]);
      }
    } finally {
      Object.assign(S, was);
    }
  });

  it("names a machine in the offline lines as its heading does", () => {
    const machine = "prince-desktop";
    const heading = tasks.repoTitle({ name: "app", machine });
    expect(heading).toBe(`app on ${machine}`);
    const rows = [{ name: "a1" }];
    expect(tasks.awayLine({ machine, since: null, rows, old: false })).toBe(
      `${machine} is not heard from: 1 agent not counted (a1)`,
    );
    expect(tasks.awayLine({ machine, since: null, rows: [], old: false })).toBe(
      `${machine} is not heard from`,
    );
  });
});
