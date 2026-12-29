// Plan task 45: fleetctl dispatch. The unit tests run against a scripted fake client and a
// throwaway repository (git, a commissioned silo and a stored plan). The integration tests
// start a private herdr-core (test/private-core.ts) and launch the fake harness
// (test/fixtures/fake-harness.mjs) in it; they skip where there is no `hc` program. The one
// proof with a real harness is opt-in (test/ship-proof.test.ts style): see below.
// The same command on macOS and Windows: bun test --timeout 120000 test/dispatch.test.ts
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
  existsSync,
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
  CLASS_LABEL,
  findShipClass,
  listAgents,
  SHIP_CLASSES,
  type ShipClass,
} from "../src/adapters.ts";
import { listBerths } from "../src/berth.ts";
import { renderBrief } from "../src/brief.ts";
import { parseCharter } from "../src/charter.ts";
import { commission } from "../src/commission.ts";
import {
  commanderLabels,
  DISPATCH_EVENT,
  DISPATCH_FAILED_EVENT,
  DispatchError,
  dispatchTask,
  herdrAppWindow,
  herdrTabName,
  herdrTabOf,
  shipOf,
  terminalNameOf,
  type WindowNamer,
} from "../src/dispatch.ts";
import { runDispatchCommand } from "../src/dispatch-cli.ts";
import { createHcClient } from "../src/herdr/client.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import type { Terminal } from "../src/herdr/types.ts";
import { readLedger } from "../src/ledger.ts";
import {
  findItem,
  importPlan,
  type Plan,
  requirePlan,
} from "../src/plan-store.ts";
import { allowCodexOnWindows } from "./codex-on-windows.ts";
import { findHc, type PrivateCore, startPrivateCore } from "./private-core.ts";

allowCodexOnWindows();

// git, the ledger lock and a private core are all slow on a loaded machine.
setDefaultTimeout(120_000);

const FAKE = join(import.meta.dir, "fixtures", "fake-harness.mjs");
const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-dispatch-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const PLAN = JSON.parse(
  readFileSync(join(import.meta.dir, "fixtures", "plan-sample.json"), "utf8"),
) as Plan;
const TASK = "P1.SS1.SH2.T1";
const SHIP = "P1.SS1.SH2";

function git(cwd: string, ...args: string[]): void {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
}

let n = 0;
/** A commissioned repository with one commit and the sample plan stored. */
async function sampleRepo(
  opts: { commission?: boolean; plan?: boolean } = {},
): Promise<string> {
  const dir = join(base, `repo${n++}`);
  mkdirSync(dir);
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, ".gitignore"), ".fleet/\n");
  git(dir, "add", "a.txt", ".gitignore");
  git(dir, "commit", "-q", "-m", "init");
  if (opts.commission !== false) {
    commission(dir);
    if (opts.plan !== false)
      await importPlan(dir, JSON.stringify(PLAN), { home: base });
  }
  return dir;
}

const LEDGER = { home: base, mirrorDir: null };
const ledgerKinds = (repo: string) =>
  readLedger(join(repo, ".fleet", "ledger", "events.jsonl")).records.map(
    (r) => r.kind,
  );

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

/** A fake core: one terminal at a time, made by `terminal.run`, idle at once. */
function fakeCore(opts: { runFails?: boolean; sendFails?: boolean } = {}) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  let live: Terminal | undefined;
  const client = {
    // biome-ignore lint/suspicious/noExplicitAny: a test double for the generic client
    call: (async (method: string, params: any) => {
      calls.push({ method, params });
      switch (method) {
        case "terminal.list":
          return {
            terminals:
              live === undefined ||
              Object.entries(params?.labels ?? {}).some(
                ([k, v]) => live?.labels[k] !== v,
              )
                ? []
                : [live],
            hidden_finished: 0,
            machines: [],
          };
        case "terminal.run":
          if (opts.runFails) throw new Error("the core refused to run it");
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
          if (opts.sendFails) throw new Error("the paste was refused");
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
    get live() {
      return live;
    },
    /** Pretend a Commander for the Task is already running. */
    seed: (t: Terminal) => {
      live = t;
    },
  };
}

const CLASS = SHIP_CLASSES[0] as ShipClass;
const noSleep = { sleep: async () => {}, now: (() => 0) as () => number };

describe("pure helpers", () => {
  test("the Ship of a Task is its Sprint", () => {
    const item = PLAN.items.find((i) => i.id === TASK);
    expect(shipOf(PLAN, item as never)).toBe(SHIP);
    const epic = PLAN.items.find((i) => i.level === "epic");
    expect(shipOf(PLAN, epic as never)).toBeNull();
  });

  test("terminal names stay in the core's alphabet and length", () => {
    expect(terminalNameOf(TASK)).toBe("cmd-p1.ss1.sh2.t1");
    expect(terminalNameOf("A B/C")).toBe("cmd-a-b-c");
    expect(terminalNameOf("x".repeat(80))).toHaveLength(32);
  });

  test("the labels name the Task, Ship, spacedock, space and tab", () => {
    expect(
      commanderLabels({
        task: TASK,
        ship: SHIP,
        spacedock: "dock",
        kind: "build",
        space: "dock",
        tab: TASK,
      }),
    ).toEqual({
      "fleet.task": TASK,
      "fleet.ship": SHIP,
      "fleet.spacedock": "dock",
      "fleet.role": "commander",
      "fleet.kind": "build",
      "fleet.space": "dock",
      "fleet.tab": TASK,
    });
    // Task P10.SS1.SH1.T171: the window's labels only when the agent is to be shown.
    expect(
      commanderLabels({
        task: TASK,
        ship: SHIP,
        spacedock: "dock",
        kind: "build",
        space: "dock",
        tab: TASK,
        show: true,
      }),
    ).toMatchObject({
      "fleet.space": "dock",
      "fleet.tab": TASK,
      "herdr.space": "dock",
      "herdr.tab": TASK,
    });
    expect(
      commanderLabels({
        task: TASK,
        ship: null,
        spacedock: "dock",
        kind: "scout",
        space: "dock",
        tab: TASK,
      })["fleet.ship"],
    ).toBeUndefined();
  });
});

describe("dispatch against a fake core", () => {
  // Task P2.SS1.SH1.T74: the Herdr window keeps one list of tab ids for every space, so two repos'
  // P1.SS1.SH1.T1 shared one tab and the other repo showed an empty one. Each repo's tab is its own.
  test("two repos with the same task id get two tabs, each in its own repo's space", async () => {
    const one = await sampleRepo();
    const two = await sampleRepo();
    const tabs: { space: string; tab: string }[] = [];
    const window: WindowNamer = async (req) => {
      tabs.push({ space: req.space.id, tab: req.tab.id });
      return [];
    };
    const a = await dispatchTask(
      fakeCore().client,
      { task: TASK, repo: one, kind: "build", shipClass: CLASS, show: true },
      { home: base, ledger: LEDGER, window, ...noSleep },
    );
    const b = await dispatchTask(
      fakeCore().client,
      { task: TASK, repo: two, kind: "build", shipClass: CLASS, show: true },
      { home: base, ledger: LEDGER, window, ...noSleep },
    );
    expect(a.spacedock).not.toBe(b.spacedock);
    expect(a.labels["herdr.tab"]).toBe(`${a.spacedock}:${TASK}`);
    expect(b.labels["herdr.tab"]).toBe(`${b.spacedock}:${TASK}`);
    expect(a.labels["herdr.tab"]).not.toBe(b.labels["herdr.tab"] as string);
    expect(a.tab).toBe(`${a.spacedock}:${TASK}`);
    expect(tabs).toEqual([
      { space: a.spacedock, tab: `${a.spacedock}:${TASK}` },
      { space: b.spacedock, tab: `${b.spacedock}:${TASK}` },
    ]);
    // The task id stays the task: what the supervisor and the screens match on.
    expect(a.labels["fleet.task"]).toBe(TASK);
    expect(herdrTabName(a.labels["herdr.tab"] as string, a.spacedock)).toBe(
      TASK,
    );
  });

  test("herdrTabOf puts the repo in the tab id; herdrTabName reads old and new labels", () => {
    expect(herdrTabOf("GambitFighters", "P1.SS1.SH1.T1")).toBe(
      "GambitFighters:P1.SS1.SH1.T1",
    );
    expect(herdrTabOf("PRMLLMLibrary", "P1.SS1.SH1.T1")).not.toBe(
      herdrTabOf("GambitFighters", "P1.SS1.SH1.T1"),
    );
    expect(herdrTabName("GambitFighters:P1.SS1.SH1.T1", "GambitFighters")).toBe(
      "P1.SS1.SH1.T1",
    );
    // A terminal labelled before this change keeps its bare id.
    expect(herdrTabName("P1.SS1.SH1.T1", "GambitFighters")).toBe(
      "P1.SS1.SH1.T1",
    );
    expect(herdrTabName("Other:P1.SS1.SH1.T1", "GambitFighters")).toBe(
      "Other:P1.SS1.SH1.T1",
    );
  });

  // Task P10.SS1.SH1.T171: by default the Commander is headless: no window label, so no tab and
  // no window; the core keeps it; the window is never asked to name anything.
  test("a Commander runs headless by default: no window labels, kept by the core, the window untouched", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const seenByWindow: unknown[] = [];
    const window: WindowNamer = async (req) => {
      seenByWindow.push(req);
      return [];
    };
    const r = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, window, ...noSleep },
    );
    const spacedock = repo.split(/[\\/]/).pop() as string;
    expect(r.labels["herdr.space"]).toBeUndefined();
    expect(r.labels["herdr.tab"]).toBeUndefined();
    expect(r.labels).toMatchObject({
      "fleet.space": spacedock,
      "fleet.tab": `${spacedock}:${TASK}`,
    });
    const run = core.method("terminal.run")[0]?.params as Record<
      string,
      unknown
    >;
    expect(run.keep).toBe(true);
    expect(seenByWindow).toEqual([]);
    expect(r.space).toBe(spacedock);
    expect(r.tab).toBe(`${spacedock}:${TASK}`);
  });

  test("with a rule card the brief carries it, the global instructions are off and the record says so, never its text; with none the launch is as it was (task P29.SS5.SH1.T1)", async () => {
    const CARD = [
      "Rule card (Commander: the owner's standing rules for your level)",
      "  - A made-up rule for a Task agent.",
    ];
    const launch = async (ruleCard: () => string[] | null) => {
      const repo = await sampleRepo();
      const core = fakeCore();
      const r = await dispatchTask(
        core.client,
        { task: TASK, repo, kind: "build", shipClass: CLASS, model: "haiku" },
        { home: base, ledger: LEDGER, ruleCard, ...noSleep },
      );
      const run = core.method("terminal.run")[0]?.params as Record<
        string,
        unknown
      >;
      const ledger = readFileSync(
        join(repo, ".fleet", "ledger", "events.jsonl"),
        "utf8",
      );
      const record = readLedger(
        join(repo, ".fleet", "ledger", "events.jsonl"),
      ).records.find((x) => x.id === r.event);
      return {
        argv: run.argv as string[],
        sent: core.method("terminal.send")[0]?.params.text as string,
        ledger,
        data: record?.data as Record<string, unknown>,
      };
    };
    const asked: string[] = [];
    const withCard = await launch(((rank: string) => {
      asked.push(rank);
      return CARD;
    }) as () => string[]);
    expect(asked).toEqual(["commander"]);
    expect(withCard.sent).toContain(`\n\n${CARD.join("\n")}\n\nRules\n`);
    const at = withCard.argv.indexOf("--setting-sources");
    expect(at).toBeGreaterThan(-1);
    expect(withCard.argv[at + 1]).toBe("project,local");
    expect(withCard.data.rule_card).toBe(true);
    expect(withCard.ledger).not.toContain("A made-up rule");

    const without = await launch(() => null);
    expect(without.sent).not.toContain("Rule card");
    expect(without.argv).not.toContain("--setting-sources");
    expect(without.argv).not.toContain("--settings");
    expect(without.data.rule_card).toBeUndefined();
  });

  test("takes a berth, starts the harness there with the brief, labels it, records it", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const seenByWindow: unknown[] = [];
    const window: WindowNamer = async (req) => {
      seenByWindow.push(req);
      return ["window warning"];
    };
    const r = await dispatchTask(
      core.client,
      {
        task: TASK,
        repo,
        kind: "build",
        shipClass: CLASS,
        model: "haiku",
        show: true,
      },
      {
        home: base,
        ledger: LEDGER,
        window,
        makeSession: () => "11111111-2222-4333-8444-555555555555",
        ...noSleep,
      },
    );
    const spacedock = repo.split(/[\\/]/).pop() as string;
    expect(r.task).toBe(TASK);
    expect(r.ship).toBe(SHIP);
    expect(r.spacedock).toBe(spacedock);
    expect(r.address).toBe("t9");
    expect(r.berth.action).toBe("created");
    expect(existsSync(r.berth.path)).toBe(true);
    expect(r.berth.branch).toBe(`fleet/cmd/${TASK}`);
    expect(r.warnings).toContain("window warning");
    // Ticket 28: the task's Ship is not launched, and starting from the default branch is the
    // normal case, so nothing warns about it.
    expect(r.warnings.join(" ")).not.toContain("not launched");
    // Ticket 23: the plan shows the task as working.
    expect(findItem(requirePlan(repo, { home: base }), TASK).status).toBe(
      "doing",
    );

    // The harness: an argument list, in the berth, named and labelled.
    const run = core.method("terminal.run")[0]?.params as Record<
      string,
      unknown
    >;
    // ...then the ask tool's MCP server (task P21.SS1.SH1.T1), nothing else.
    expect((run.argv as string[]).slice(0, 6)).toEqual([
      "claude",
      "--model",
      "haiku",
      "--session-id",
      "11111111-2222-4333-8444-555555555555",
      "--mcp-config",
    ]);
    expect(run.argv as string[]).toHaveLength(7);
    expect((run.argv as string[])[6]).toContain("fleet-ask");
    expect(run.cwd).toBe(r.berth.path);
    expect(run.name).toBe("cmd-p1.ss1.sh2.t1");
    expect(run.line).toBeUndefined();
    expect(r.labels).toMatchObject({
      "fleet.task": TASK,
      "fleet.ship": SHIP,
      "fleet.spacedock": spacedock,
      "herdr.space": spacedock,
      "herdr.tab": `${spacedock}:${TASK}`,
      [CLASS_LABEL]: "claude-code",
    });

    // The first message is the brief, rendered from the stored plan and charter.
    const plan = PLAN;
    const item = plan.items.find((i) => i.id === TASK);
    const brief = renderBrief({
      kind: "build",
      plan,
      item: item as never,
      charter: parseCharter("schema_version = 1\n"),
    });
    expect(core.method("terminal.send")[0]?.params.text).toBe(brief);
    expect(seenByWindow).toEqual([
      {
        terminal: "t9",
        space: { id: spacedock, name: spacedock },
        tab: { id: `${spacedock}:${TASK}`, name: `${TASK} Build the tool` },
      },
    ]);

    // The ledger holds the dispatch.
    const events = readLedger(
      join(repo, ".fleet", "ledger", "events.jsonl"),
    ).records.filter((x) => x.kind === DISPATCH_EVENT);
    expect(events).toHaveLength(1);
    expect(events[0]?.id).toBe(r.event);
    expect(events[0]?.data).toMatchObject({
      task: TASK,
      ship: SHIP,
      spacedock,
      class: "claude-code",
      terminal: "t9",
      berth: r.berth.path,
      model: "haiku",
    });
    // Task P10.SS1.SH1.T84: the run's agent, harness, worktree, branch, model and start are recorded on the task.
    const done = findItem(requirePlan(repo, { home: base }), TASK);
    expect(done.detail).toMatchObject({
      agent: "cmd-p1.ss1.sh2.t1",
      agent_class: "claude-code",
      harness: "Claude Code",
      worktree: r.berth.path,
      branch: `fleet/cmd/${TASK}`,
      models: ["haiku"],
      started: events[0]?.ts,
    });
    expect(done.detail_sources?.agent).toBe("recorded");
  });

  test("task P16.SS1.SH1.T1: dispatch appends ship.session with the id the program is given or found", async () => {
    const sessionOf = async (
      shipClass: ShipClass,
      deps: Record<string, unknown> = {},
    ) => {
      const repo = await sampleRepo();
      const core = fakeCore();
      const r = await dispatchTask(
        core.client,
        {
          task: TASK,
          repo,
          kind: "build",
          shipClass,
          // An OpenCode worker needs a model (task P10.SS1.SH1.T168); this charter names none.
          ...(shipClass.name === "opencode"
            ? { model: "opencode/big-pickle" }
            : {}),
        },
        {
          home: base,
          ledger: LEDGER,
          machine: "mac",
          // Stand-in programs: the result must not depend on which agent programs
          // (claude, codex, opencode, gemini) this machine has installed.
          local: { which: (p: string) => `/stand-in/${p}` },
          probe: () => null,
          ...deps,
          ...noSleep,
        },
      );
      const events = readLedger(
        join(repo, ".fleet", "ledger", "events.jsonl"),
      ).records.filter((x) => x.kind === "ship.session");
      return { r, events, core };
    };
    // Claude Code: the id it is launched with is the id recorded.
    const claude = await sessionOf(CLASS, { makeSession: () => "sess-claude" });
    const argv = claude.core.method("terminal.run")[0]?.params.argv as string[];
    expect(argv.slice(argv.indexOf("--session-id"))[1]).toBe("sess-claude");
    expect(claude.events).toHaveLength(1);
    expect(claude.events[0]?.data).toEqual({
      task: TASK,
      class: "claude-code",
      session: "sess-claude",
      berth: claude.r.berth.path,
      sector: "mac",
    });
    // Codex and OpenCode: found after the start, in the berth, since the launch.
    for (const [name, find, id] of [
      ["codex", "codex-rollout", "rollout-id"],
      ["opencode", "opencode-session", "ses_x"],
    ] as const) {
      let asked: unknown;
      const f = await sessionOf(findShipClass(name), {
        findSession: async (kind: string, o: unknown) => {
          asked = { kind, o };
          return id;
        },
      });
      expect((asked as { kind: string }).kind).toBe(find);
      expect((asked as { o: { cwd: string } }).o.cwd).toBe(f.r.berth.path);
      expect(f.events[0]?.data).toMatchObject({ class: name, session: id });
    }
    // A session that never shows is said, not invented.
    const none = await sessionOf(findShipClass("codex"), {
      findSession: async () => null,
    });
    expect(none.events).toHaveLength(0);
    expect(none.r.warnings.join(" ")).toContain("not found");
    // A class without resume records nothing and says so.
    const gem = await sessionOf(findShipClass("gemini"));
    expect(gem.events).toHaveLength(0);
    expect(gem.r.warnings.join(" ")).toContain("no resume entry");
  });

  test("a Task that already has a live Commander is refused before anything is made", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const spacedock = repo.split(/[\\/]/).pop() as string;
    core.seed(
      term({
        address: "t4",
        labels: { "fleet.task": TASK, "fleet.spacedock": spacedock },
      }),
    );
    const err = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, ...noSleep },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(DispatchError);
    expect(err.kind).toBe("already_dispatched");
    expect(listBerths(repo)).toEqual([]);
    expect(core.method("terminal.run")).toEqual([]);
    expect(ledgerKinds(repo)).toEqual([]);
  });

  test("bug B1: a live Commander on the same Task id in another project does not block this one", async () => {
    const repo = await sampleRepo();
    const spacedock = repo.split(/[\\/]/).pop() as string;
    const core = fakeCore();
    // Another project's Commander on the same id, holding the plain terminal name.
    core.seed(
      term({
        address: "t9k",
        name: terminalNameOf(TASK),
        labels: { "fleet.task": TASK, "fleet.spacedock": "Design Systems" },
      }),
    );
    const r = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, ...noSleep },
    );
    expect(r.task).toBe(TASK);
    expect(r.spacedock).toBe(spacedock);
    // The plain name is taken in the core, so this Commander's name carries its project.
    expect(r.name).toBe(terminalNameOf(TASK, spacedock));
    expect(r.name).not.toBe(terminalNameOf(TASK));
    expect(core.method("terminal.run")[0]?.params.name).toBe(r.name);
  });

  test("terminal names can carry the spacedock and stay within 32", () => {
    expect(terminalNameOf("P1.SS1.SH1.T1", "wipEout")).toBe(
      "cmd-p1.ss1.sh1.t1-wipeout",
    );
    expect(terminalNameOf("P1.SS1.SH1.T1", "princerehman.com")).toHaveLength(
      32,
    );
  });

  test("an item that is not a Task, a missing Task and an uncommissioned repository change nothing", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const dispatch = (task: string, r = repo) =>
      dispatchTask(
        core.client,
        { task, repo: r, kind: "build", shipClass: CLASS },
        { home: base, ledger: LEDGER, ...noSleep },
      ).catch((e) => e);
    expect((await dispatch(SHIP)).kind).toBe("not_a_task");
    expect((await dispatch("nope")).kind).toBe("plan");
    const bare = await sampleRepo({ commission: false });
    expect((await dispatch(TASK, bare)).kind).toBe("not_commissioned");
    expect(listBerths(repo)).toEqual([]);
    expect(core.method("terminal.run")).toEqual([]);
  });

  test("a launch that fails returns the berth, leaves no terminal and records the failure", async () => {
    const repo = await sampleRepo();
    const core = fakeCore({ runFails: true });
    const err = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, ...noSleep },
    ).catch((e) => e);
    expect(err).toBeInstanceOf(DispatchError);
    expect(err.kind).toBe("launch");
    expect(err.message).toContain("the core refused to run it");
    expect(err.message).toContain("discarded berth");
    expect(listBerths(repo)).toEqual([]);
    expect(core.live).toBeUndefined();
    expect(ledgerKinds(repo)).toEqual([DISPATCH_FAILED_EVENT]);
  });

  test("a brief that cannot be sent closes the terminal it started", async () => {
    const repo = await sampleRepo();
    const core = fakeCore({ sendFails: true });
    const err = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, ...noSleep },
    ).catch((e) => e);
    expect(err.kind).toBe("launch");
    expect(err.message).toContain("the paste was refused");
    expect(core.live).toBeUndefined();
    expect(core.method("terminal.kill")).toHaveLength(1);
    expect(listBerths(repo)).toEqual([]);
    expect(ledgerKinds(repo)).toEqual([DISPATCH_FAILED_EVENT]);
  });

  test("a ledger that cannot be written undoes the dispatch and says the failure is unrecorded", async () => {
    const repo = await sampleRepo();
    // A folder where the ledger file should be: every append fails.
    mkdirSync(join(repo, ".fleet", "ledger", "events.jsonl"), {
      recursive: true,
    });
    const core = fakeCore();
    const err = await dispatchTask(
      core.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, ...noSleep },
    ).catch((e) => e);
    expect(err.kind).toBe("ledger");
    expect(err.message).toContain("not recorded in the ledger");
    expect(core.live).toBeUndefined();
    expect(listBerths(repo)).toEqual([]);
  });

  test("a berth returned earlier is reused, and returned again when the dispatch fails", async () => {
    const repo = await sampleRepo();
    const ok = fakeCore();
    const first = await dispatchTask(
      ok.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, ...noSleep },
    );
    await closeBerthTerminal(ok);
    const { returnBerth } = await import("../src/berth.ts");
    returnBerth(repo, TASK, { home: base });
    const bad = fakeCore({ runFails: true });
    const err = await dispatchTask(
      bad.client,
      { task: TASK, repo, kind: "build", shipClass: CLASS },
      { home: base, ledger: LEDGER, ...noSleep },
    ).catch((e) => e);
    expect(err.message).toContain("returned berth");
    const [berth] = listBerths(repo);
    expect(berth?.state).toBe("free");
    expect(existsSync(first.berth.path)).toBe(true);
  });
});

async function closeBerthTerminal(core: ReturnType<typeof fakeCore>) {
  const call = core.client.call as unknown as (
    m: string,
    p: object,
  ) => Promise<unknown>;
  await call("terminal.kill", { terminal: "t9" });
  await call("terminal.rm", { terminal: "t9" });
}

describe("the Herdr window namer", () => {
  const listing = (spaceName: string, tabName: string, terminal = "t9") =>
    JSON.stringify({
      spaces: [
        {
          id: "dock",
          name: spaceName,
          tabs: [{ id: "T1", name: tabName, terminals: [{ terminal }] }],
        },
      ],
    });
  const req = {
    terminal: "t9",
    space: { id: "dock", name: "dock" },
    tab: { id: "T1", name: "T1 Build it" },
  };

  test("renames the space and the tab the dispatch's own ids name", async () => {
    const calls: string[][] = [];
    const namer = herdrAppWindow({
      run: (args) => {
        calls.push(args);
        return args[0] === "ls" ? listing("cmd-t1", "1") : "{}";
      },
    }) as WindowNamer;
    expect(await namer(req)).toEqual([]);
    expect(calls).toEqual([
      ["ls"],
      ["do", "space.rename", "--id", "dock", "--name", "dock"],
      ["do", "tab.rename", "--id", "T1", "--name", "T1 Build it"],
    ]);
  });

  test("does nothing when the names are already right, or the ids are not ours", async () => {
    const calls: string[][] = [];
    const right = herdrAppWindow({
      run: (args) => {
        calls.push(args);
        return listing("dock", "T1 Build it");
      },
    }) as WindowNamer;
    expect(await right(req)).toEqual([]);
    const other = herdrAppWindow({
      run: (args) => {
        calls.push(args);
        return listing("elsewhere", "x");
      },
    }) as WindowNamer;
    expect(
      await other({
        ...req,
        space: { id: "other", name: "other" },
        tab: { id: "T2", name: "T2" },
      }),
    ).toEqual([]);
    expect(calls.every((c) => c[0] === "ls")).toBe(true);
  });

  test("with no window it warns and gives up after the wait", async () => {
    let t = 0;
    const namer = herdrAppWindow({
      run: () => {
        throw new Error("no window is open");
      },
      waitMs: 1000,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    }) as WindowNamer;
    const w = await namer(req);
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("no window is open");
  });

  test("a terminal the window never shows is reported, not renamed", async () => {
    let t = 0;
    const namer = herdrAppWindow({
      run: () => listing("x", "y", "t1"),
      waitMs: 1000,
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    }) as WindowNamer;
    expect((await namer(req))[0]).toContain("does not show t9 yet");
  });

  test("there is no namer where there is no herdr-app program", () => {
    const saved = process.env.PATH;
    process.env.PATH = "";
    try {
      expect(herdrAppWindow()).toBeUndefined();
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe("fleetctl dispatch (fake session)", () => {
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
  async function run(args: string[], core = fakeCore()) {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runDispatchCommand(args, {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      home: base,
      connect: async () => session(core),
      window: null,
    });
    return { code, out, err };
  }

  test("bad usage exits 1 with the usage line", async () => {
    for (const args of [
      [],
      ["a", "b"],
      ["x", "--nope"],
      ["x", "--kind"],
      ["x", "--kind", "fly"],
      ["x", "--ready-timeout", "soon"],
    ]) {
      const r = await run(args);
      expect(r.code).toBe(1);
      expect(r.err.join("\n")).toMatch(
        /Usage|kind|ready-timeout|needs a value/,
      );
    }
  });

  test("an unknown class names the known ones", async () => {
    const r = await run([TASK, "--class", "nope"]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toContain(
      "known: claude-code, codex, antigravity, opencode, gemini",
    );
  });

  test("dispatches with the charter's default class and prints the result", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const r = await run([TASK, "--repo", repo, "--json"], core);
    expect(r.err.join(" ")).not.toContain("failed");
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out.join("\n"));
    expect(body.task).toBe(TASK);
    expect(body.class).toBe("claude-code");
    // Headless by default (task P10.SS1.SH1.T171).
    expect(body.labels["fleet.tab"]).toBe(`${body.spacedock}:${TASK}`);
    expect(body.labels["herdr.tab"]).toBeUndefined();
    const text = await run([TASK, "--repo", repo], core);
    expect(text.code).toBe(1);
    expect(text.err.join(" ")).toContain("already_dispatched");
  });

  test("--show puts the Commander in the Herdr window (task P10.SS1.SH1.T171)", async () => {
    const repo = await sampleRepo();
    const r = await run([TASK, "--repo", repo, "--show", "--json"]);
    expect(r.code).toBe(0);
    const body = JSON.parse(r.out.join("\n"));
    expect(body.labels["herdr.space"]).toBe(body.spacedock);
    expect(body.labels["herdr.tab"]).toBe(`${body.spacedock}:${TASK}`);
  });

  test("bug B1: dispatch from outside the repository accepts --root", async () => {
    const repo = await sampleRepo();
    const core = fakeCore();
    const r = await run([TASK, "--root", repo, "--json"], core);
    expect(r.err.join(" ")).not.toContain("unknown option");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out.join("\n")).task).toBe(TASK);
    const inline = await run([TASK, `--root=${repo}`], core);
    expect(inline.err.join(" ")).toContain("already_dispatched");
  });

  test("a failure prints the kind and exits 1", async () => {
    const repo = await sampleRepo();
    const r = await run(["nope", "--repo", repo, "--json"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.err.join("\n")).error.kind).toBe("plan");
  });
});

describe.skipIf(findHc() === undefined)(
  "dispatch in a private herdr-core with a fake harness",
  () => {
    let core: PrivateCore;
    let session: HcSession | undefined;
    const fake = (args: string[] = []): ShipClass => ({
      name: "claude-code",
      description: "fake harness",
      program: process.execPath,
      args: [FAKE, ...args],
      modelFlag: "--model",
      cheapModel: "x",
      trustPrompts: [],
    });
    beforeAll(() => {
      core = startPrivateCore(findHc() as string);
    });
    afterAll(() => {
      session?.close();
      core?.stop();
    });

    function hcJson(args: string[]): unknown {
      const r = spawnSync(findHc() as string, [...args, "--json"], {
        env: core.env,
        encoding: "utf8",
        windowsHide: true,
        timeout: 60_000,
      });
      if (r.status !== 0) throw new Error(`hc ${args.join(" ")}: ${r.stderr}`);
      return JSON.parse(r.stdout);
    }

    test("the Commander is up in its berth, `hc get` shows the labels, and it closes clean", async () => {
      const repo = await sampleRepo();
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const r = await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: fake() },
        { home: base, ledger: LEDGER },
      );
      try {
        const got = hcJson(["get", r.address]) as Terminal;
        const spacedock = repo.split(/[\\/]/).pop() as string;
        expect(got.labels).toMatchObject({
          "fleet.task": TASK,
          "fleet.ship": SHIP,
          "fleet.spacedock": spacedock,
          "fleet.space": spacedock,
          "fleet.tab": `${spacedock}:${TASK}`,
        });
        // Task P10.SS1.SH1.T171: headless, and kept by the core itself.
        expect(got.labels?.["herdr.space"]).toBeUndefined();
        expect(got.keep).toBe(true);
        // `fleetctl agent show` gives it the window's labels on request, nothing restarted.
        const { showAgent } = await import("../src/agent-window.ts");
        const shown = await showAgent(client, r.address);
        expect(shown).toEqual({
          address: r.address,
          outcome: "shown",
          space: spacedock,
          tab: `${spacedock}:${TASK}`,
        });
        const after = hcJson(["get", r.address]) as Terminal;
        expect(after.labels).toMatchObject({
          "herdr.space": spacedock,
          "herdr.tab": `${spacedock}:${TASK}`,
        });
        expect(after.created_ms).toBe(got.created_ms);
        expect((await showAgent(client, r.address)).outcome).toBe("already");
        expect(got.name).toBe("cmd-p1.ss1.sh2.t1");
        expect(realpathSync(got.cwd)).toBe(realpathSync(r.berth.path));
        expect((await listAgents(client)).map((a) => a.address)).toEqual([
          r.address,
        ]);
        // A second dispatch of the same Task is refused while this one lives.
        const again = await dispatchTask(
          client,
          { task: TASK, repo, kind: "build", shipClass: fake() },
          { home: base, ledger: LEDGER },
        ).catch((e) => e);
        expect(again.kind).toBe("already_dispatched");
      } finally {
        const { closeAgent } = await import("../src/adapters.ts");
        await closeAgent(client, r.address);
      }
      expect(await listAgents(client, { all: true })).toEqual([]);
      expect(ledgerKinds(repo)).toEqual([DISPATCH_EVENT]);
    });

    test("bug B1: two projects' Tasks of the same id run at once in one core", async () => {
      const repoA = await sampleRepo();
      const repoB = await sampleRepo();
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const { closeAgent } = await import("../src/adapters.ts");
      const a = await dispatchTask(
        client,
        { task: TASK, repo: repoA, kind: "build", shipClass: fake() },
        { home: base, ledger: LEDGER },
      );
      try {
        const b = await dispatchTask(
          client,
          { task: TASK, repo: repoB, kind: "build", shipClass: fake() },
          { home: base, ledger: LEDGER },
        );
        try {
          expect(b.address).not.toBe(a.address);
          expect(a.name).toBe("cmd-p1.ss1.sh2.t1");
          expect(b.name).not.toBe(a.name);
          const got = hcJson(["get", b.address]) as Terminal;
          expect(got.labels["fleet.spacedock"]).toBe(
            repoB.split(/[\\/]/).pop() as string,
          );
          // Each project still refuses a second Commander on its own Task.
          const again = await dispatchTask(
            client,
            { task: TASK, repo: repoB, kind: "build", shipClass: fake() },
            { home: base, ledger: LEDGER },
          ).catch((e) => e);
          expect(again.kind).toBe("already_dispatched");
        } finally {
          await closeAgent(client, b.address);
        }
      } finally {
        await closeAgent(client, a.address);
      }
      expect(await listAgents(client, { all: true })).toEqual([]);
    });

    test("a harness that dies at start leaves no terminal, no berth and a failure record", async () => {
      const repo = await sampleRepo();
      session ??= await core.connect(60_000);
      const client = createHcClient(session);
      const err = await dispatchTask(
        client,
        { task: TASK, repo, kind: "build", shipClass: fake(["--crash"]) },
        { home: base, ledger: LEDGER },
      ).catch((e) => e);
      expect(err).toBeInstanceOf(DispatchError);
      expect(err.kind).toBe("launch");
      expect(await listAgents(client, { all: true })).toEqual([]);
      expect(listBerths(repo)).toEqual([]);
      expect(ledgerKinds(repo)).toEqual([DISPATCH_FAILED_EVENT]);
    });
  },
);
