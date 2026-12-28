// Task P4.SS1.SH1.T16: the Projects page's rules. The Fleet Admiral, 12 Dec 2026: "Where are we on all projects?
// ... a project dashboard that shows current status on all registered projects with a clear indicator of the
// progress, whats next and what its waiting on if its not actively working". Each project is Working (a Commander
// is live on a Task), Waiting on the Fleet Admiral (an open decision, work ready for sign-off), Waiting on
// something else (a blocked Task, a paused or stopped Commander) or Idle; with its progress, its Ship and what is next.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// biome-ignore lint/suspicious/noExplicitAny: the FleetView mod is plain JS
const model: any = await import(
  pathToFileURL(
    join(import.meta.dir, "..", "mods", "fleet-view", "projectsmodel.js"),
  ).href
);
const {
  ago,
  foldCopies,
  headline,
  holdsFor,
  isOpenHold,
  pageCounts,
  progressOf,
  projectRows,
  projectSummary,
  statusFor,
} = model;

const NOW = Date.parse("2026-12-12T12:00:00.000Z");
// biome-ignore lint/suspicious/noExplicitAny: plain JS plan records
type Any = any;
const task = (id: string, status: string, extra: Any = {}) => ({
  id,
  level: "task",
  parent: id.split(".").slice(0, 3).join("."),
  title: `${id} title`,
  status,
  ...extra,
});
const plan = (...tasks: Any[]) => [
  { id: "P1", level: "epic", parent: null, title: "Planet", status: "doing" },
  {
    id: "P1.SS1",
    level: "feature",
    parent: "P1",
    title: "Station",
    status: "doing",
  },
  {
    id: "P1.SS1.SH1",
    level: "sprint",
    parent: "P1.SS1",
    title: "First Ship",
    status: "doing",
  },
  {
    id: "P1.SS1.SH2",
    level: "sprint",
    parent: "P1.SS1",
    title: "Second Ship",
    status: "todo",
  },
  ...tasks,
];
const dock = (extra: Any = {}) => ({
  name: "Lantern",
  path: "/r/Lantern",
  plan: plan(),
  holds: [],
  berths: [],
  live: [],
  status: null,
  ...extra,
});
const summary = (extra: Any) => projectSummary(dock(extra), NOW);

// Task P30.SS1.SH1.T40: a project with no approved spec or no breakdown says so on its card and its Overview.
test("a project that lacks its plan carries the line, and whether its build Tasks wait", () => {
  const line = "no spec the owner approved: build Tasks do not start";
  const s = summary({ planGate: { held: true, line } });
  expect(s.planGate).toEqual({ held: true, line });
  expect(model.planGateText(s.planGate)).toEqual({
    held: true,
    tag: "Needs its plan",
    text: "No spec the owner approved: build Tasks do not start.",
  });
  expect(model.planGateText({ held: false, line }).tag).toBe("Plan");
  expect(summary({}).planGate).toBeNull();
});

describe("progress counts", () => {
  test("done against every Task; Planets, Stations, Ships and decisions in the plan are not counted", () => {
    const p = plan(
      task("P1.SS1.SH1.T1", "done"),
      task("P1.SS1.SH1.T2", "done"),
      task("P1.SS1.SH1.T3", "doing"),
      task("P1.SS1.SH2.T1", "todo"),
      { ...task("P1.SS1.SH1.T2.D1", "doing"), hold: { state: "open" } },
    );
    expect(progressOf(p)).toEqual({ done: 2, total: 4, pct: 50 });
    expect(summary({ plan: p }).progress).toEqual({
      done: 2,
      total: 4,
      pct: 50,
    });
  });

  test("a plan not read yet is not 'no plan'", () => {
    const s = summary({ plan: [], pending: true });
    expect(s.pending).toBe(true);
    expect(s.noPlan).toBe(false);
  });

  test("no Tasks is 0 of 0, not a division by zero", () => {
    expect(progressOf([])).toEqual({ done: 0, total: 0, pct: 0 });
    expect(summary({ plan: [] }).noPlan).toBe(true);
  });

  test("the Ship in hand is the one being worked on, with its own count", () => {
    const s = summary({
      plan: plan(
        task("P1.SS1.SH1.T1", "done"),
        task("P1.SS1.SH2.T1", "done"),
        task("P1.SS1.SH2.T2", "doing"),
        task("P1.SS1.SH2.T3", "todo"),
      ),
      live: [{ task: "P1.SS1.SH2.T2", name: "cmd-p1.ss1.sh2.t2" }],
    });
    expect(s.ship).toEqual({
      id: "P1.SS1.SH2",
      title: "Second Ship",
      done: 1,
      total: 3,
      pct: 33,
    });
  });

  test("with nothing in hand, the Ship is the first with Tasks left", () => {
    const s = summary({
      plan: plan(
        task("P1.SS1.SH1.T1", "done"),
        task("P1.SS1.SH2.T1", "todo", { after: ["P1.SS1.SH9.T9"] }),
      ),
    });
    expect(s.ship?.title).toBe("Second Ship");
  });
});

describe("the state rules", () => {
  test("working: a Commander is live on a Task, and the Task is named", () => {
    const s = summary({
      plan: plan(task("P1.SS1.SH1.T1", "doing", { title: "Fix the map" })),
      berths: [{ task: "P1.SS1.SH1.T1", state: "in-use" }],
      live: [{ task: "P1.SS1.SH1.T1", name: "cmd-p1.ss1.sh1.t1" }],
    });
    expect(s.state).toBe("working");
    expect(s.stateWords).toBe("Working");
    expect(s.working).toEqual([
      { id: "P1.SS1.SH1.T1", title: "Fix the map", who: "cmd-p1.ss1.sh1.t1" },
    ]);
    expect(s.headline).toBe("Working on Fix the map");
    expect(s.admiral).toEqual([]);
    expect(s.other).toEqual([]);
  });

  test("waiting on the Fleet Admiral: an open decision, named", () => {
    const s = summary({
      plan: plan(task("P1.SS1.SH1.T1", "blocked", { title: "Pick a host" })),
      holds: [
        {
          id: "P1.SS1.SH1.T1.D1",
          prompt: "Which host?",
          state: "open",
          gates: { id: "P1.SS1.SH1.T1", title: "Pick a host" },
        },
      ],
    });
    expect(s.state).toBe("admiral");
    expect(s.stateWords).toBe("Waiting on you");
    expect(s.admiral).toEqual([
      {
        kind: "decision",
        id: "P1.SS1.SH1.T1.D1",
        task: "P1.SS1.SH1.T1",
        text: "Which host?",
        title: "Pick a host",
      },
    ]);
    // The blocked Task is the decision's own: it is not listed a second time as waiting on something else.
    expect(s.other).toEqual([]);
    expect(s.headline).toBe("Waiting on you: 1 decision");
  });

  test("waiting on the Fleet Admiral: work ready for sign-off, named; accepted work is not", () => {
    const s = summary({
      plan: plan(
        task("P1.SS1.SH1.T1", "review", { title: "New logo" }),
        task("P1.SS1.SH1.T2", "review", {
          accepted: { at: "2026-12-11T00:00:00Z" },
        }),
      ),
      proofs: { "P1.SS1.SH1.T1": { state: "held" } },
    });
    expect(s.state).toBe("admiral");
    expect(s.admiral.map((a: Any) => [a.kind, a.task, a.text])).toEqual([
      ["review", "P1.SS1.SH1.T1", "New logo is ready for your sign-off"],
    ]);
    expect(s.headline).toBe("Waiting on you: 1 Task to sign off");
  });

  // Task P29.SS2.SH1.T1: 26 Tasks from before proofs were asked for stood before the owner for a sign-off.
  test("finished work with no proof, or one refused, waits for the First Mate: in one line, in no count of the owner's", () => {
    const s = summary({
      plan: plan(
        task("P1.SS1.SH1.T1", "review"),
        task("P1.SS1.SH1.T2", "review"),
      ),
      proofs: { "P1.SS1.SH1.T2": { state: "refused" } },
    });
    expect(s.admiral).toEqual([]);
    expect(s.state).toBe("waiting");
    expect(s.headline).toBe("Waiting: 2 finished Tasks");
    expect(s.other.map((o: Any) => o.text)).toEqual([
      "With the First Mate: no proof on record shows that they work",
    ]);
    expect(pageCounts([s])).toMatchObject({ admiral: 0, asks: 0, waiting: 1 });
  });

  test("what waits on the Fleet Admiral leads even while a Commander works", () => {
    const s = summary({
      proofs: { "P1.SS1.SH1.T2": { state: "made" } },
      plan: plan(
        task("P1.SS1.SH1.T1", "doing"),
        task("P1.SS1.SH1.T2", "review"),
      ),
      live: [{ task: "P1.SS1.SH1.T1", name: "c1" }],
    });
    expect(s.state).toBe("admiral");
    expect(s.working.map((w: Any) => w.id)).toEqual(["P1.SS1.SH1.T1"]);
  });

  test("a deferred or answered decision does not wait on the Fleet Admiral", () => {
    expect(isOpenHold({ state: "open" }, NOW)).toBe(true);
    expect(isOpenHold({ state: "deferred", until: "2026-12-31" }, NOW)).toBe(
      false,
    );
    expect(isOpenHold({ state: "open", until: "2026-12-31" }, NOW)).toBe(false);
    expect(isOpenHold({ state: "answered" }, NOW)).toBe(false);
    expect(
      summary({
        holds: [
          { id: "D1", prompt: "?", state: "deferred", until: "2026-12-31" },
        ],
      }).state,
    ).toBe("idle");
  });

  test("waiting on something else: a blocked Task with its reason", () => {
    const s = summary({
      plan: plan(
        task("P1.SS1.SH1.T1", "blocked", {
          title: "Ship it",
          blocked_reason: "the build server is down",
        }),
      ),
    });
    expect(s.state).toBe("waiting");
    expect(s.other).toEqual([
      {
        kind: "blocked",
        id: "P1.SS1.SH1.T1",
        title: "Ship it",
        text: "Blocked: the build server is down",
      },
    ]);
    expect(s.headline).toBe("Waiting: Ship it");
  });

  test("waiting on something else: a paused Commander and what it asked for", () => {
    const s = summary({
      plan: plan(task("P1.SS1.SH1.T1", "doing")),
      live: [{ task: "P1.SS1.SH1.T1", name: "c1" }],
      status: {
        inFlight: [
          {
            id: "P1.SS1.SH1.T1",
            open: [
              {
                key: "login",
                state: "paused",
                line: "needs the store login",
                at: "2026-12-12T10:00:00Z",
              },
            ],
          },
        ],
      },
    });
    expect(s.state).toBe("waiting");
    expect(s.working).toEqual([]);
    expect(s.other[0].kind).toBe("paused");
    expect(s.other[0].text).toBe("The Commander paused: needs the store login");
  });

  test("waiting on something else: a Commander that stopped responding, with what it last said", () => {
    const s = summary({
      plan: plan(task("P1.SS1.SH1.T1", "doing")),
      berths: [{ task: "P1.SS1.SH1.T1", state: "in-use" }],
      status: {
        inFlight: [
          {
            id: "P1.SS1.SH1.T1",
            open: [],
            last: {
              state: "working",
              line: "half way",
              at: "2026-12-12T09:00:00Z",
            },
          },
        ],
      },
    });
    expect(s.state).toBe("waiting");
    expect(s.other).toEqual([
      {
        kind: "stopped",
        id: "P1.SS1.SH1.T1",
        title: "P1.SS1.SH1.T1 title",
        text: "Its Commander has ended. Last it said: half way",
      },
    ]);
  });

  test("a Task in progress with no Commander and no copy is named as such", () => {
    const s = summary({ plan: plan(task("P1.SS1.SH1.T1", "doing")) });
    expect(s.state).toBe("waiting");
    expect(s.other[0]).toMatchObject({
      kind: "unstaffed",
      text: "In progress, but no Commander is on it.",
    });
  });

  test("idle: nothing running, nothing held", () => {
    const s = summary({
      plan: plan(task("P1.SS1.SH1.T1", "done"), task("P1.SS1.SH1.T2", "todo")),
    });
    expect(s.state).toBe("idle");
    expect(s.stateWords).toBe("Idle");
    expect(s.headline).toBe("Idle: nothing running, nothing held");
  });
});

describe("what is next", () => {
  test("the ready Task with the highest priority; one waiting on an unfinished Task is not ready", () => {
    const s = summary({
      plan: plan(
        task("P1.SS1.SH1.T1", "done"),
        task("P1.SS1.SH1.T2", "todo", { priority: "normal" }),
        task("P1.SS1.SH1.T3", "todo", {
          priority: "urgent",
          after: ["P1.SS1.SH1.T5"],
        }),
        task("P1.SS1.SH1.T4", "backlog", {
          priority: "high",
          after: ["P1.SS1.SH1.T1"],
        }),
        task("P1.SS1.SH1.T5", "doing"),
      ),
    });
    expect(s.next).toEqual({
      id: "P1.SS1.SH1.T4",
      title: "P1.SS1.SH1.T4 title",
      priority: "high",
    });
    expect(s.blockedByOthers).toBe(1);
  });

  test("equal priority goes in plan order; a Task a Commander already has is not next", () => {
    const s = summary({
      plan: plan(task("P1.SS1.SH1.T1", "todo"), task("P1.SS1.SH1.T2", "todo")),
      live: [{ task: "P1.SS1.SH1.T1", name: "c1" }],
    });
    expect(s.next?.id).toBe("P1.SS1.SH1.T2");
  });

  test("nothing ready is null", () => {
    expect(
      summary({ plan: plan(task("P1.SS1.SH1.T1", "done")) }).next,
    ).toBeNull();
  });
});

describe("the page", () => {
  test("projects waiting on the Fleet Admiral lead, then working, waiting and idle", () => {
    const rows = projectRows(
      [
        dock({ name: "Idle", path: "/i" }),
        dock({
          name: "Busy",
          path: "/b",
          plan: plan(task("P1.SS1.SH1.T1", "doing")),
          live: [{ task: "P1.SS1.SH1.T1", name: "c" }],
        }),
        dock({
          name: "Stuck",
          path: "/s",
          plan: plan(task("P1.SS1.SH1.T1", "blocked")),
        }),
        dock({
          name: "Asks",
          path: "/a",
          plan: plan(task("P1.SS1.SH1.T1", "review")),
          proofs: { "P1.SS1.SH1.T1": { state: "held" } },
        }),
      ],
      NOW,
    );
    expect(rows.map((r: Any) => r.name)).toEqual([
      "Asks",
      "Busy",
      "Stuck",
      "Idle",
    ]);
    expect(pageCounts(rows)).toEqual({
      admiral: 1,
      working: 1,
      waiting: 1,
      idle: 1,
      asks: 1,
      total: 4,
      unread: 0,
    });
    // A project that works and waits on the Fleet Admiral at once is counted in both.
    const both = projectRows(
      [
        dock({
          plan: plan(
            task("P1.SS1.SH1.T1", "doing"),
            task("P1.SS1.SH1.T2", "review"),
          ),
          live: [{ task: "P1.SS1.SH1.T1", name: "c" }],
          proofs: { "P1.SS1.SH1.T2": { state: "held" } },
        }),
      ],
      NOW,
    );
    expect(pageCounts(both)).toMatchObject({
      admiral: 1,
      working: 1,
      total: 1,
    });
  });

  test("two machines' copies of one project are two rows, each named with its machine", () => {
    const rows = projectRows(
      [dock(), dock({ machine: "prince-desktop" })],
      NOW,
    );
    expect(rows.map((r: Any) => r.key).sort()).toEqual([
      "local:/r/Lantern",
      "prince-desktop:/r/Lantern",
    ]);
  });

  test("the last change is the newest of the plan, a Task, a report or a decision", () => {
    const s = summary({
      planAt: "2026-12-10T00:00:00.000Z",
      plan: plan(
        task("P1.SS1.SH1.T1", "done", {
          completed: "2026-12-11T00:00:00.000Z",
        }),
      ),
      status: {
        inFlight: [
          { id: "X", open: [], last: { at: "2026-12-12T08:00:00.000Z" } },
        ],
      },
    });
    expect(s.changedAt).toBe("2026-12-12T08:00:00.000Z");
    expect(ago(s.changedAt, NOW)).toBe("4 h ago");
    expect(ago(null, NOW)).toBe("never");
  });

  test("a spacedock's status entry is found by its folder, else by a name only one entry has", () => {
    const list = [
      { spacedock: "wipEout", path: "/a/wipEout" },
      { spacedock: "wipEout", path: "/b/wipEout" },
      { spacedock: "REA", path: "/x/REA" },
    ];
    expect(statusFor(list, { name: "wipEout", path: "/b/wipEout/" })).toBe(
      list[1],
    );
    expect(statusFor(list, { name: "REA", path: "/elsewhere/REA" })).toBe(
      list[2],
    );
    expect(statusFor(list, { name: "wipEout", path: "/c/wipEout" })).toBeNull();
  });

  test("decisions come from the Sector's bearings, with the snapshot's own added once", () => {
    const bearings = {
      decisions: [
        {
          spacedock: "Lantern",
          path: "/r/Lantern",
          holds: [{ id: "D1", state: "open" }],
        },
        { spacedock: "Other", path: "/r/Other", holds: [{ id: "D9" }] },
      ],
    };
    expect(
      holdsFor(bearings, { name: "Lantern", path: "/r/Lantern" }, [
        { id: "D1" },
        { id: "D2" },
      ]).map((h: Any) => h.id),
    ).toEqual(["D1", "D2"]);
    expect(
      holdsFor(null, { name: "Lantern", path: "/r/Lantern" }, [
        { id: "D2" },
      ]).map((h: Any) => h.id),
    ).toEqual(["D2"]);
  });

  test("headlines are plain words", () => {
    expect(
      headline("admiral", {
        admiral: [
          { kind: "decision" },
          { kind: "decision" },
          { kind: "review" },
        ],
      }),
    ).toBe("Waiting on you: 2 decisions and 1 Task to sign off");
    expect(
      headline("working", {
        working: [{ title: "A" }, { title: "B" }, { title: "C" }],
      }),
    ).toBe("Working on A and 2 more Tasks");
  });
});

// Task P10.SS1.SH1.T175: the Fleet Admiral, 19 Dec: "the proijects pagee keeps showinjg this shit when there are NO
// DECISAONS to be made". Four "FleetCommand on fc-debian / fc-fedora / fc-rocky / fc-ubuntu" cards each said
// "Waiting on you: The manuals changed: publish the docs update?". A project is listed once, by its plan home's
// copy; the containers' copies fold under it and their decisions are not counted.
describe("one card per project: copies fold under the plan home", () => {
  const docsHold = {
    id: "P3.SS1.SH1.T2.D51",
    origin: "P3.SS1.SH1.T2",
    prompt: "The manuals changed: publish the docs update?",
    state: "open",
  };
  const fc = (fleet: string, extra: Any = {}) =>
    dock({
      name: "FleetCommand",
      path: `/r/${fleet}/FleetCommand`,
      fleet,
      machine: fleet === "local" ? "macstudios-mac-studio" : fleet,
      ...extra,
    });
  const boxes = ["fc-debian", "fc-fedora", "fc-rocky", "fc-ubuntu"].map((f) =>
    fc(f, { hosted: true, holds: [docsHold] }),
  );

  test("the containers' copies fold under the plan home's card; their docs questions are not counted", () => {
    const docks = foldCopies(
      [...boxes, fc("local"), fc("prince-desktop")],
      "prince-desktop",
    );
    const rows = projectRows(docks, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].machine).toBe("prince-desktop");
    expect(rows[0].state).not.toBe("admiral");
    expect(rows[0].admiral).toEqual([]);
    expect(rows[0].copies.map((c: Any) => c.machine).sort()).toEqual([
      "fc-debian",
      "fc-fedora",
      "fc-rocky",
      "fc-ubuntu",
      "macstudios-mac-studio",
    ]);
    expect(pageCounts(rows)).toMatchObject({ admiral: 0, total: 1, asks: 0 });
  });

  test("with no plan home known, containers still fold under a real machine; real machines keep their own cards", () => {
    const rows = projectRows(
      foldCopies([...boxes, fc("local"), fc("prince-desktop")], null),
      NOW,
    );
    expect(rows.map((r: Any) => r.machine).sort()).toEqual([
      "macstudios-mac-studio",
      "prince-desktop",
    ]);
    expect(rows.every((r: Any) => r.admiral.length === 0)).toBe(true);
    const local = rows.find((r: Any) => r.machine === "macstudios-mac-studio");
    expect(local.copies).toHaveLength(4);
  });

  test("a Commander working in a folded real machine's copy still shows on the plan home's card", () => {
    const p = plan(task("P1.SS1.SH1.T1", "doing"));
    const rows = projectRows(
      foldCopies(
        [
          fc("prince-desktop", { plan: p }),
          fc("local", {
            plan: p,
            live: [{ task: "P1.SS1.SH1.T1", name: "c" }],
          }),
        ],
        "prince-desktop",
      ),
      NOW,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe("working");
    expect(rows[0].working.map((w: Any) => w.who)).toEqual(["c"]);
  });

  test("the plan home's own open decision still shows", () => {
    const rows = projectRows(
      foldCopies(
        [...boxes, fc("prince-desktop", { holds: [docsHold] })],
        "prince-desktop",
      ),
      NOW,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].state).toBe("admiral");
    expect(rows[0].admiral).toHaveLength(1);
  });

  test("different projects are not folded together", () => {
    const rows = projectRows(
      foldCopies([fc("local"), dock({ fleet: "local" })], "local"),
      NOW,
    );
    expect(rows).toHaveLength(2);
  });
});
