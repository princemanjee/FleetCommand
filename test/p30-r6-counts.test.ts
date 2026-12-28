// Task P30.SS2.SH4.T6: one plan, one answer to "what waits on you". The pages said 1, 2 and 3 for the same plan: only an open
// question put to the owner waits on him. A Task blocked by hand, a finished one and one whose proof was refused do not.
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
