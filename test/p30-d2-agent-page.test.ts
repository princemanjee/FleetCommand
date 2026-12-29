// Task P30.SS2.SH3.T2 (D2): an agent's page tells the truth about that agent. Seen on the First Mate's page on 25 Dec:
// "No task in progress." beside "Working", "default model" over "claude-opus-5-6", two machines of ten, both Degraded with no
// reason, runs with no day and out of order, the First Mate twice in the side list, and ended agents under "Agents with access".
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runAgentCommand } from "../src/agent-cli.ts";
import type { HcSession } from "../src/herdr/transport.ts";
import { allText } from "../src/screen-check-host.ts";
import {
  resetSharedStore,
  setAgentsList,
  setRecordElements,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const lib = await load("lib.js");
const work = await load("workspace.js");
const side = await load("sidebar.js");
const vm = await load("vmview.js");
const views = await load("activityview.js");

const G = globalThis as Any;
const theme = new Proxy({}, { get: () => "#888888" });
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SLUG = "local:Harbor";

const mateTerm = {
  address: "t1",
  name: "first-mate",
  state: "live",
  cwd: "/w",
  argv: ["claude"],
  status: "working",
  labels: {
    "fleet.class": "claude-code",
    "fleet.role": "first-mate",
    "fleet.spacedock": "Harbor",
  },
};
const mate = () => ({
  name: "first-mate",
  address: "t1",
  firstMate: true,
  class: "claude-code",
  role: "First Mate",
  machines: [],
  sudo: [],
});
const machines = () => [
  { name: "alpha", here: true },
  { name: "bravo" },
  { name: "charlie" },
  { name: "delta" },
];
const project = (agents: Any[] = [mate()]) => ({
  name: "Harbor",
  slug: SLUG,
  fleet: "local",
  local: true,
  path: "/w",
  machines: ["alpha", "bravo"],
  agents,
  tasks: [],
  events: [],
});
/** This computer's session logs, as activity.js holds them: newest last. */
function logs(items: Any[]) {
  G.__fvActivity.P[SLUG] = {
    v: 0,
    files: {},
    items,
    days: {},
    models: {},
    tools: {},
    toolDays: {},
    errors: {},
    sessions: { s1: { a: "first-mate", model: "claude-opus-5-6" } },
  };
}
const step = (t: number, l: string, s = "s1") => ({
  t,
  k: "prompt",
  l,
  a: "first-mate",
  s,
  x: "ok",
});
function page(p: Any) {
  const w = Object.create(work.Workspace.prototype);
  Object.assign(w, {
    machines: machines(),
    projects: [p],
    events: [],
    eventsOf: p.slug,
    width: 1200,
    contentW: () => 1100,
    reload: () => {},
  });
  return w;
}
function open(p = project(), items: Any[] = [step(Date.now() - 1000, "Plan")]) {
  setRecordElements(true);
  setTerminalsList([mateTerm]);
  G.__fvLastAll.list = [p];
  logs(items);
  sharedStore.set("mp.vmstats", {
    charlie: { ok: true, cpu: 10, ram: 10, disk: 97 },
  });
  const w = page(p);
  const text = allText(w.agentPage(theme, p, p.agents[0].name)).join(" ");
  return { w, p, text };
}
afterEach(() => {
  setRecordElements(false);
  setTerminalsList([]);
  setAgentsList([]);
  G.__fvLastAll.list = [];
  G.__fvCrewSeen?.clear();
  delete G.__fvActivity.P[SLUG];
});
afterAll(() => resetSharedStore());

describe("the First Mate's page", () => {
  it("names the model its sessions ran, never a default one", () => {
    const { text } = open();
    expect(text).not.toContain("default model");
    expect(text).toContain("Opus 5.6");
    expect(text).not.toContain("claude-opus-5-6");
  });

  it("says what it does now instead of a missing Task", () => {
    const { text } = open(project(), [step(Date.now() - 1000, "Land the fix")]);
    expect(text).not.toContain("No task in progress");
    expect(text).toContain("takes its orders from you");
    expect(text).toContain("Land the fix");
  });

  it("lists every machine of the fleet, with why one is Degraded", () => {
    const { text, w } = open();
    expect(Object.keys(w.agentAccess)).toEqual([
      "alpha",
      "bravo",
      "charlie",
      "delta",
    ]);
    expect(text).toContain("4 (all)");
    expect(text).toContain("disk 97% full");
  });

  it("lists every machine also when its row is the roster's, not marked as the First Mate", () => {
    const { w } = open(
      project([
        { name: "first-mate", address: "t1", machines: [], sudo: [] } as Any,
      ]),
    );
    const on = Object.values(w.agentAccess).filter((x: Any) => x.on);
    expect(on.length).toBe(4);
  });

  it("shows the newest runs first and how many of them it shows", () => {
    const now = Date.now();
    // Seven sessions of one agent; the one begun first is the one still going.
    const items = [
      step(now - 9 * DAY, "long one", "long"),
      ...[6, 5, 4, 3, 2, 1].map((d) =>
        step(now - d * DAY, `day ${d}`, `s${d}`),
      ),
      { ...step(now - 9 * DAY + 1, "tail", "long"), d: 9 * DAY - 1000 },
    ].sort((a, b) => a.t - b.t);
    const { text } = open(project(), items);
    expect(text).toContain("5 latest of");
    expect(text).toContain("Today");
  });
});

describe("a run's line", () => {
  const run = (last: number) => ({
    id: "r",
    a: "first-mate",
    title: "Plan",
    first: last,
    last,
    live: false,
    outcome: ["ended", null, "square"],
    edits: 0,
    cmds: 0,
    errors: 0,
    steps: [],
  });
  const said = (last: number) => {
    setRecordElements(true);
    return allText(views.runRow(theme, run(last), {})).join(" ");
  };
  it("carries its day", () => {
    expect(said(Date.now())).toContain("Today");
    expect(said(Date.now() - DAY)).toContain("Yesterday");
    expect(said(new Date(2025, 2, 4, 9, 45).getTime())).toContain(
      "Mar 4, 2025 09:45",
    );
  });
  it("is ordered by when it was last active", () => {
    const now = Date.now();
    const runs = views.buildRuns(
      [
        { ...step(now - 5 * HOUR, "old start", "a"), d: 5 * HOUR - 1000 },
        { ...step(now - 2 * HOUR, "later start", "b"), a: "other" },
      ],
      { slug: "order", tasks: [] },
    );
    expect(runs.map((r: Any) => r.title)).toEqual(["old start", "later start"]);
  });
});

describe("the First Mate's session logs", () => {
  const home = "/Users/x/Library/Application Support/FleetCommand";
  const dir = `${home}/first-mate`;
  const folder = dir.replace(/[^a-zA-Z0-9]/g, "-");

  it("are asked for, for the spacedock that lists the First Mate", async () => {
    const act = await load("activity.js");
    const sd = { slug: SLUG, path: "/w", agents: [mate()] };
    const { reqProjects } = act.requestProjects([sd], [], act.mateFolder(home));
    expect(reqProjects).toContainEqual({ slug: SLUG, dir });
    const without = act.requestProjects([{ ...sd, agents: [] }], [], dir);
    expect(without.reqProjects).toEqual([{ slug: SLUG, dir: "/w" }]);
  });

  it("are filed under the First Mate, not under unknown, also what was read before", async () => {
    const act = await load("activity.js");
    const P = {
      files: {
        [`/h/.claude/projects/${folder}/s9.jsonl`]: { sid: "s9" },
        "/h/.claude/projects/-w/other.jsonl": { sid: "o1" },
      },
      items: [
        { s: "s9", a: "unknown", t: 1 },
        { s: "o1", a: "unknown", t: 2 },
      ],
      sessions: { s9: { a: "unknown" }, o1: { a: "unknown" } },
    };
    expect(act.adoptMate(P, dir)).toBe(true);
    expect(P.items.map((x) => x.a)).toEqual(["first-mate", "unknown"]);
    expect(P.sessions.s9.a).toBe("first-mate");
    expect(act.adoptMate(P, dir)).toBe(false);
  });
});

describe("`fleetctl agent ls`'s TURN", () => {
  const listed = async (address: string, state: string, turn: number) => {
    const out: string[] = [];
    const session = {
      request: async (method: string) =>
        method === "hello"
          ? { generation: 1, core: {}, features: [], methods: [] }
          : {
              terminals: [
                {
                  address,
                  name: "cmd-x",
                  state: "live",
                  cwd: "/w",
                  argv: ["claude"],
                  turn,
                  status: { state },
                  labels: { "fleet.class": "claude-code" },
                },
              ],
            },
      close: () => {},
    } as unknown as HcSession;
    await runAgentCommand(["ls"], {
      out: (l) => out.push(l),
      err: () => {},
      connect: async () => session,
    });
    const at = (out[0] as string).indexOf("TURN");
    return (out[1] as string).slice(at, at + 4).trim();
  };

  // The core adds a turn only when it ends, so an agent read 0 for the whole of its first one.
  it("is the turn a working agent is on, and the turns ended for one that is not", async () => {
    expect(await listed("t1", "working", 0)).toBe("1");
    expect(await listed("t1", "working", 3)).toBe("4");
    expect(await listed("t1", "idle", 3)).toBe("3");
    expect(await listed("t1", "blocked", 3)).toBe("3");
  });
});

describe("an agent whose model nothing records", () => {
  const a = { name: "cmd-x", class: "claude-code" };
  it("says so in full, and with one mark in a narrow row, so its name keeps its room", () => {
    expect(views.shownTags(SLUG, a, null).model).toBe("model unknown");
    expect(views.shownTags(SLUG, a, null, true).model).toBe("?");
  });
});

describe("the side list", () => {
  it("does not list the First Mate a second time from the window's own agents", () => {
    setTerminalsList([mateTerm]);
    const p = project();
    G.__fvLastAll.list = [p];
    setAgentsList([
      {
        address: "t9",
        tab_name: "First Mate",
        space_name: "First Mate",
        status: "working",
      },
      { address: "t8", tab_name: "helper", space_name: "First Mate" },
    ]);
    const extra = side.herdrAgents([p], [p]);
    expect(extra.map((a: Any) => a.tab_name)).toEqual(["helper"]);
  });
});

describe("Agents with access", () => {
  it("names no agent that has ended", () => {
    setTerminalsList([mateTerm]);
    const p = project([
      mate(),
      { name: "cmd-gone", address: "t7", commander: true, machines: [] },
    ]);
    G.__fvLastAll.list = [p];
    lib.crewBrief();
    const { agents } = vm.machineScope([p], { name: "alpha", here: true });
    expect(agents.map((x: Any) => x.a.name)).toEqual(["first-mate"]);
  });
});
