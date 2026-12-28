// Task P30.SS2.SH4.T6: one plan, one answer to "what waits on you". The pages said 1, 2 and 3 for the same plan: only an open
// question put to the owner waits on them, and a blocked Task about outside work. Any other Task blocked by hand, a finished one and
// one whose proof was refused do not.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const tasks = await load("tasksmodel.js");
const projects = await load("projectsmodel.js");
const notifier = await load("notifier.js");
const dash = await load("dashboard.js");
const counts = await load("counts.js");
const decisions = await load("decisions.js");
const activity = await load("projectactivity.js");
const map = await load("mapview.js");

const hold = (origin: string, more: object = {}) => ({
  state: "open",
  origin,
  prompt: "Which colour?",
  ...more,
});
// The made-up plan of P30.SS1.SH1.T72, with a finished Task and one whose proof was refused.
const PLAN = [
  { id: "T1", title: "Paint", status: "blocked" },
  {
    id: "T2",
    title: "Refit",
    status: "blocked",
    blocked_reason: "the galley parts are late; they come on Friday",
  },
  { id: "T3", title: "Chart", status: "doing" },
  { id: "T4", title: "Choose", status: "todo" },
  { id: "T4.D1", title: "Which colour?", status: "blocked", hold: hold("T4") },
  { id: "T5", title: "Polish", status: "todo" },
  { id: "T6", title: "Lamps", status: "review" },
  { id: "T7", title: "Sail", status: "doing" },
  { id: "T8", title: "Hoist", status: "todo", after: ["T7", "T3"] },
  { id: "T9", title: "Anchor", status: "todo", after: ["T0"] },
  { id: "T0", title: "Chain", status: "done" },
].map((x) => ({ level: "task", ...x }));
const PROOFS = {
  T6: { state: "made", commit: "abcdef1234567" },
  T7: { state: "refused", why: "the test it names fails without the change" },
};

const states = (items = PLAN, proofs: object = PROOFS) =>
  new Map<string, string>(
    tasks
      .taskRows([{ name: "Demo", tasks: items, proofs }])
      .map((r: Mod) => [r.id, tasks.taskNow(r, [])]),
  );

describe("the Tasks page", () => {
  it("says 'waiting on you' for the one open question and for nothing else", () => {
    const s = states();
    expect(
      [...s].filter(([, w]) => w === "waiting on you").map(([id]) => id),
    ).toEqual(["T4.D1"]);
    expect(s.get("T1")).toBe("blocked, no reason given");
    expect(s.get("T2")).toBe("blocked: the galley parts are late");
  });
  it("says what a waiting Task waits for", () => {
    const s = states();
    expect(s.get("T4")).toBe("waiting for the answer to T4.D1");
    expect(s.get("T5")).toBe("waiting to start");
    expect(s.get("T8")).toBe("waiting for T7 and 1 more");
    expect(s.get("T9")).toBe("waiting to start");
  });
  it("names who holds a question that is not the owner's", () => {
    const at = new Date().toISOString();
    const s = states([
      { level: "task", id: "T4", title: "Choose", status: "todo" },
      {
        level: "task",
        id: "T4.D1",
        title: "Which colour?",
        status: "blocked",
        hold: hold("T4", { with: "captain", since: at, woken: at }),
      },
    ] as typeof PLAN);
    expect(s.get("T4")).toContain("waiting for the answer of the ");
    expect([...s.values()]).not.toContain("waiting on you");
  });
  it("says that a proof was refused, and why, when no agent is on the Task", () => {
    expect(states().get("T7")).toBe(
      "proof refused: the test it names fails without the change",
    );
    expect(states().get("T3")).toBe("started, no agent");
  });
});

describe("the Projects page", () => {
  const summary = (more: object = {}) =>
    projects.projectSummary({
      name: "Demo",
      machine: "rog",
      plan: PLAN,
      proofs: PROOFS,
      holds: [
        {
          id: "T4.D1",
          prompt: "Which colour?",
          state: "open",
          gates: { id: "T4", title: "Choose" },
        },
      ],
      ...more,
    });
  it("counts the open question alone; a finished Task waits for the First Mate's check", () => {
    const s = summary();
    expect(s.admiral.map((a: Mod) => a.id)).toEqual(["T4.D1"]);
    expect(s.headline).toBe("Waiting on you: 1 decision");
    const lamps = s.other.find((o: Mod) => o.id === "T6");
    expect(lamps.text).toBe("Finished: waits for the First Mate's check");
  });
  it("says that a Task was reported done and its proof refused, and why", () => {
    const status = {
      inFlight: [
        { id: "T7", open: [], last: { state: "done", line: "T7 is ready" } },
      ],
    };
    const sail = summary({ status }).other.find((o: Mod) => o.id === "T7");
    expect(sail.text).toBe(
      "Reported done, but its proof was refused: the test it names fails without the change",
    );
  });
  it("lists each machine once", () => {
    const s = summary({ copies: [{ machine: "rog" }, { machine: "pc" }] });
    expect(s.machines.map((m: Mod) => m.machine)).toEqual(["rog", "pc"]);
  });
  it("counts one project as one project", () => {
    expect(projects.projectsWord(1)).toBe("1 project");
    expect(projects.projectsWord(3)).toBe("3 projects");
  });
});

describe("the notice", () => {
  const proj = { name: "Demo", slug: "local:Demo" };
  const blocked = {
    id: "b",
    kind: "task",
    status: "blocked",
    from: "unassigned",
    taskId: "T2",
    text: "#T2 Refit",
    proj,
  };
  const ask = { id: "a", kind: "ask", from: "cmd-t4", text: "May I?", proj };
  it("counts only what waits for an answer as needing you", () => {
    expect(notifier.newsTitle([ask, blocked])).toBe(
      "1 new item needs you · 1 Task blocked",
    );
    expect(notifier.newsTitle([blocked, { ...blocked, id: "c" }])).toBe(
      "2 Tasks blocked",
    );
  });
  it("says what is blocked, never who is not there", () => {
    expect(notifier.oneTitle(blocked)).toBe("A Task is blocked");
    expect(notifier.oneTitle({ ...blocked, from: "cmd-t2" })).toBe(
      "cmd-t2 is blocked",
    );
    expect(notifier.oneTitle(ask)).toBe("cmd-t4 asks you");
  });
});

// The rule of P10.SS1.SH1.T74: a blocked Task about outside work waits on the owner, on every page as on Decisions.
describe("a blocked Task about outside work", () => {
  const release = {
    level: "task",
    id: "T10",
    title: "Release the charts",
    status: "blocked",
    blocked_reason: "the printer waits for your go; it closes at six",
  };
  const items = [...PLAN, release] as typeof PLAN;
  const P = [
    {
      slug: "local:Demo",
      name: "Demo",
      fleet: "local",
      path: "/d",
      agents: [],
      tasks: items,
      planItems: items,
    },
  ];
  const waits = (list: Mod[]) =>
    list.filter((x) => counts.waitsOnOwner(x, list)).map((x) => x.id);

  it("is one of the two things the one rule holds", () => {
    expect(waits(items)).toEqual(["T4.D1", "T10"]);
  });
  it("is counted once when an open question is about it", () => {
    const asked = {
      level: "task",
      id: "T10.D1",
      title: "Release now?",
      status: "blocked",
      hold: hold("T10"),
    };
    expect(waits([release, asked])).toEqual(["T10.D1"]);
  });
  it("says so on Tasks, with the reason", () => {
    expect(states(items).get("T10")).toBe(
      "waiting on you: the printer waits for your go",
    );
  });
  it("is counted on Projects and Decisions alike", () => {
    const s = projects.projectSummary({
      name: "Demo",
      machine: "rog",
      plan: items,
      holds: [{ id: "T4.D1", prompt: "?", state: "open", gates: { id: "T4" } }],
    });
    expect(s.admiral.map((a: Mod) => a.id)).toEqual(["T4.D1", "T10"]);
    expect(s.headline).toBe("Waiting on you: 1 decision, 1 blocked Task");
    // The Decisions page finds the open question in the bearings, not here: this is the blocked Task alone.
    const own = decisions
      .decisionsWaiting(P, "all")
      .groups.flatMap((g: Mod) => g.plan.map((it: Mod) => it.x.id));
    expect(own).toEqual(["T10"]);
  });
  it("needs you in the notice", () => {
    const it = { id: "b", kind: "task", status: "blocked", from: "unassigned" };
    expect(notifier.newsTitle([{ ...it, owner: true }, it])).toBe(
      "1 new item needs you · 1 Task blocked",
    );
    expect(notifier.oneTitle({ ...it, owner: true })).toBe(
      "A blocked Task waits on you",
    );
  });
});

describe("the map without a running agent", () => {
  it("says how many ended, and 'No agents yet' only when it knows that", () => {
    expect(activity.noneRunningText(3)).toBe("None running, 3 ended.");
    expect(activity.noneRunningText(3, false)).toBe(
      "None running, at least 3 ended.",
    );
    expect(activity.noneRunningText(0)).toBe("No agents yet.");
    expect(activity.noneRunningText(0, false)).toBe("No agent is running.");
  });
  it("counts the agents the messages it has read name", () => {
    const at = new Date(Date.now() - 3_600_000).toISOString();
    const say = (id: string, from: string) => ({
      id,
      ts: at,
      type: "message",
      from,
      to: "ty",
      text: "It is done.",
    });
    const P = { slug: "local:Ended", name: "Ended", agents: [], tasks: [] };
    const kept = (globalThis as Mod).__fvLastEvents;
    expect(map.endedAgents([P])).toEqual({ n: 0, all: false });
    kept.set(P.slug, [say("1", "first-mate"), say("2", "cmd-t6")]);
    expect(map.endedAgents([P])).toEqual({ n: 2, all: true });
    kept.delete(P.slug);
  });
});

describe("the Dashboard", () => {
  it("does not list a Task with an open question as ready", () => {
    const P = [
      {
        slug: "local:Demo",
        name: "Demo",
        fleet: "local",
        path: "/d",
        agents: [],
        tasks: PLAN,
        planItems: PLAN,
      },
    ];
    const ready = dash.dashboardRows(P, [], new Set(), []).ready;
    expect(ready.map((r: Mod) => r.key).sort()).toEqual([
      "t:local:Demo:T5",
      "t:local:Demo:T9",
    ]);
  });
});
