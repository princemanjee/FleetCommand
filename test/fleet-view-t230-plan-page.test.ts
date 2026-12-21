// Task P10.SS1.SH1.T230: the Plans page drew "0 Planets · 0 Space Stations · 0 Ships · 0 Tasks" and an empty tree for
// every project on every machine. A project built from the live store's values has planItems [] when the store did not
// send its tasks (the window's first read never finished), and the Plan tab took [] for the whole plan. It must read the
// plan from the project's copy then (`plan ls`), draw its epics down to its tasks with their states, open a task's
// detail on a click, and never let an empty snapshot replace the plan it read.
// The plan is FleetCommand's real one (test/fixtures/livestore/fleetcommand.plan.json, free text scrubbed).
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  type RecordedElement,
  type RecordedOp,
  setExecHandler,
  setRecordElements,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const plan: Mod = await import(
  pathToFileURL(joinPath(p, modDir, "planview.js")).href
);

const fixture = JSON.parse(
  readFileSync(
    joinPath(
      p,
      import.meta.dir,
      "fixtures",
      "livestore",
      "fleetcommand.plan.json",
    ),
    "utf8",
  ),
) as {
  labels: unknown;
  items: Array<{ id: string; level: string; parent?: string }>;
};
const count = (level: string) =>
  fixture.items.filter((x) => x.level === level).length;

// ------------------------------------------------------------ reading a recorded render
const ops = (e: unknown): RecordedOp[] =>
  (e as RecordedElement | undefined)?.__ops ?? [];
const kids = (e: unknown): unknown[] =>
  ops(e).flatMap(([n, a]) =>
    n === "child" ? [a[0]] : n === "children" ? [...(a[0] as unknown[])] : [],
  );
const walk = (e: unknown, out: unknown[] = []): unknown[] => {
  if (!e || typeof e === "string" || out.includes(e)) return out;
  out.push(e);
  for (const c of kids(e)) walk(c, out);
  return out;
};
const idOf = (e: unknown) =>
  String(ops(e).find(([n]) => n === "id")?.[1][0] ?? "");
const words = (e: unknown) =>
  walk(e)
    .flatMap((x) => kids(x).filter((c) => typeof c === "string"))
    .join("\n");
const byId = (e: unknown, id: string) => walk(e).find((x) => idOf(x) === id);

const theme = new Proxy({} as Record<string, string>, { get: () => "#888" });
const spawned: Promise<unknown>[] = [];
const cx = {
  spawn: (fn: (c: unknown) => Promise<unknown>) => {
    spawned.push(fn(cx));
  },
  notify: () => {},
  stop_propagation: () => {},
  timer: { after: () => {} },
};
const settle = async () => {
  while (spawned.length) await spawned.shift();
};

const asked: string[][] = [];
beforeAll(() => {
  setRecordElements(true);
  setExecHandler(
    async (_c, args = []) => {
      const a = args.map(String);
      asked.push(a);
      const has = (w: string) => a.includes(w);
      if (has("plan") && has("ls"))
        return { code: 0, stdout: JSON.stringify(fixture.items), stderr: "" };
      if (has("plan") && has("export"))
        return { code: 0, stdout: JSON.stringify(fixture), stderr: "" };
      return { code: 0, stdout: "[]", stderr: "" };
    },
    { raw: true },
  );
});
afterAll(() => setRecordElements(false));

describe("the Plans page of a project the live store sent no tasks for (task P10.SS1.SH1.T230)", () => {
  // What the live values make of FleetCommand when its tasks did not arrive.
  const project = {
    name: "FleetCommand",
    slug: "local:FleetCommand",
    fleet: "local",
    path: "/work/FleetCommand",
    planItems: [] as unknown[],
  };
  const host = {};

  it("reads the plan from its copy and draws every level with the plan's counts", async () => {
    expect(words(plan.planTab(host, theme, project, cx))).toContain(
      "Reading the plan…",
    );
    await settle();
    expect(asked.some((a) => a.includes("plan") && a.includes("ls"))).toBe(
      true,
    );
    const page = plan.planTab(host, theme, project, cx);
    const text = words(page);
    expect(text).toContain(`${count("epic")} Planets`);
    expect(text).toContain(`${count("task")} Tasks`);
    expect(text).not.toContain("0 Planets · 0");
    // The tree opens on the epics; each is a row with its id and its state's progress.
    const epics = fixture.items.filter((x) => x.level === "epic");
    for (const e of epics) expect(byId(page, `mp-plan-${e.id}`)).toBeTruthy();
    expect(text).toMatch(/\d+\/\d+ done/);
  });

  it("drills down from an epic to its tasks and opens a task's detail on a click", async () => {
    const task = fixture.items.find(
      (x) => x.level === "task" && x.parent && x.id.split(".").length === 4,
    ) as { id: string; level: string; parent?: string };
    const epic = task.id.split(".")[0] as string;
    const click = (id: string) => {
      const row = byId(plan.planTab(host, theme, project, cx), id);
      const onClick = ops(row).find(([n]) => n === "on_click")?.[1][0] as (
        e: unknown,
        c: unknown,
      ) => void;
      expect(onClick).toBeTruthy();
      onClick({}, cx);
    };
    // Open each level on the way down (an epic row was opened by the first draw; a second click scopes the board).
    const chain: string[] = [];
    for (let id: string | undefined = task.parent; id; ) {
      chain.unshift(id);
      id = fixture.items.find((x) => x.id === id)?.parent;
    }
    expect(chain[0]).toBe(epic);
    for (const id of chain.slice(1)) click(`mp-plan-${id}`);
    expect(
      byId(plan.planTab(host, theme, project, cx), `mp-plan-${task.id}`),
    ).toBeTruthy();
    click(`mp-plan-${task.id}`);
    await settle();
    const panel = byId(plan.planTab(host, theme, project, cx), "mp-plan-panel");
    expect(panel).toBeTruthy();
    expect(words(panel)).toContain(task.id);
  });

  it("the board draws at most BOARD_CARDS cards a column and says how many more there are", async () => {
    const n = plan.BOARD_CARDS + 12;
    const big = {
      ...project,
      slug: "local:Big",
      planItems: [
        { id: "P1", level: "epic", title: "E", status: "doing" },
        ...Array.from({ length: n }, (_, i) => ({
          id: `P1.T${i + 1}`,
          level: "task",
          title: `Task ${i + 1}`,
          status: "todo",
          parent: "P1",
        })),
      ],
    };
    const h = {};
    plan.planTab(h, theme, big, cx);
    await settle();
    const page = plan.planTab(h, theme, big, cx);
    const cards = walk(byId(page, "mp-plan-col-todo")).filter((e) =>
      idOf(e).startsWith("mp-plan-card-"),
    );
    expect(cards).toHaveLength(plan.BOARD_CARDS);
    expect(words(byId(page, "mp-plan-col-todo-more"))).toContain("12 more.");
  });

  it("an empty snapshot later never replaces the plan it read", async () => {
    const again = { ...project, planItems: [] as unknown[] };
    const text = words(plan.planTab(host, theme, again, cx));
    expect(text).toContain(`${count("task")} Tasks`);
  });

  it("a read the window cut off is started again, and a timer draws the tab again to start it", async () => {
    const cut = {
      ...project,
      slug: "local:Cut",
      planItems: fixture.items.slice(0, 20),
    };
    const jobs: Array<(c: unknown) => Promise<unknown>> = [];
    const timers: number[] = [];
    const cx2 = {
      ...cx,
      spawn: (fn: (c: unknown) => Promise<unknown>) => {
        jobs.push(fn);
      },
      timer: { after: (ms: number) => timers.push(ms) },
    };
    const h = {};
    const t0 = Date.now();
    setSystemTime(new Date(t0));
    try {
      // The first read is dropped, as the window drops a job it cut off: it never ends.
      plan.planTab(h, theme, cut, cx2);
      expect(jobs).toHaveLength(1);
      expect(timers).toEqual([plan.READ_AGAIN_MEMORY_MS + 50]);
      // Drawn again before the limit: no second read.
      setSystemTime(new Date(t0 + plan.READ_AGAIN_MEMORY_MS - 100));
      plan.planTab(h, theme, cut, cx2);
      expect(jobs).toHaveLength(1);
      // After it: a second read, which draws the plan.
      setSystemTime(new Date(t0 + plan.READ_AGAIN_MEMORY_MS + 60));
      plan.planTab(h, theme, cut, cx2);
      expect(jobs).toHaveLength(2);
      await jobs[1]?.(cx2);
      expect(words(plan.planTab(h, theme, cut, cx2))).not.toContain(
        "Reading the plan…",
      );
      // The cut-off read, should it end after all, changes nothing.
      expect(plan.READ_AGAIN_MS).toBeGreaterThan(plan.READ_AGAIN_MEMORY_MS);
    } finally {
      setSystemTime();
    }
  });

  it("a read that throws ends as an error line with Try again, never a tab that loads for ever", async () => {
    setExecHandler(
      async () => {
        throw new Error("fleetctl went away");
      },
      { raw: true },
    );
    const other = { ...project, slug: "local:Other", path: "/work/Other" };
    plan.planTab({}, theme, other, cx);
    const h2 = {};
    plan.planTab(h2, theme, other, cx);
    await settle();
    const text = words(plan.planTab(h2, theme, other, cx));
    expect(text).not.toContain("Reading the plan…");
    expect(text).toContain("Try again");
  });
});

describe("Artifacts: a project's plan entry (task P10.SS1.SH1.T230, inbox 1)", () => {
  // The owner's PC: Artifacts > "FleetCommand plan" said "No items yet" while `fleetctl plan list` gave hundreds. The
  // home's copy, built from live values the store had not sent, had [] and the next copy was never looked at.
  const one = {
    sd: {
      name: "FleetCommand",
      slug: "local:FleetCommand",
      path: "/w/FC",
      fleet: "local",
    },
    machines: ["windows", "mac"],
    alt: [
      {
        sd: {
          name: "FleetCommand",
          slug: "mac:FleetCommand",
          path: "/m/FC",
          fleet: "mac",
        },
        machine: "mac",
      },
    ],
  };
  it("a copy with no items is passed over for the next copy that has the plan", async () => {
    const art: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "artifacts.js")).href
    );
    const plans: Record<string, unknown[]> = {
      "local:FleetCommand": [],
      "mac:FleetCommand": fixture.items,
    };
    const { used, plan: got } = await art.firstPlanOf(
      one,
      async (sd: { slug: string }) => plans[sd.slug],
    );
    expect(got).toHaveLength(fixture.items.length);
    expect(used.sd.slug).toBe("mac:FleetCommand");
    expect(used.machines[0]).toBe("mac");
    const entry = art.spacedockPlanEntry(used.sd, got, used);
    expect(entry.body.text).not.toContain("No items yet");
    expect(entry.body.text).toContain(`${count("epic")} Planets`);
    expect(entry.hasTree).toBe(true);
  });
  it("during the live store's first read an empty read is 'Loading plans…', never 'No plans yet' (P30 audit rows 18-21)", async () => {
    const art: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "artifacts.js")).href
    );
    const lib2: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "lib.js")).href
    );
    lib2.setLiveWho({ here: "mac", home: "mac" });
    // A window just started: values seeded from live/last.json are held, the store not live yet.
    (globalThis as { __fvLive?: { wasLive?: boolean } }).__fvLive!.wasLive =
      false;
    lib2.setLiveState({ phase: "loading", error: null });
    expect(lib2.liveWasLive()).toBe(false);
    try {
      expect(art.firstLiveRead()).toBe(true);
      await art.loadArtifacts(true);
      const page = art.artifactsView({}, theme, cx);
      expect(words(page)).toContain("Loading plans…");
      expect(words(page)).not.toContain("No plans yet");
      // Asked again only after 2 s.
      expect(art.artifactsWantRead(Date.now())).toBe(false);
      expect(art.artifactsWantRead(Date.now() + 2500)).toBe(true);
      // The store down (not a first read): an empty read is a read.
      lib2.setLiveState({ phase: "down", error: "x" });
      expect(art.firstLiveRead()).toBe(false);
    } finally {
      lib2.setLiveState({ phase: null, error: null });
      lib2.setLiveWho({ here: null, home: null });
    }
  });
  it("the home's copy is kept when it has the plan, and when no copy has one", async () => {
    const art: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "artifacts.js")).href
    );
    const home = await art.firstPlanOf(one, async (sd: { slug: string }) =>
      sd.slug === "local:FleetCommand" ? fixture.items : [{ id: "X" }],
    );
    expect(home.used).toBe(one);
    const none = await art.firstPlanOf(one, async () => null);
    expect(none.used).toBe(one);
    expect(none.plan).toEqual([]);
  });
});

describe("the window reads the tasks of the plan home and this machine only (task P10.SS1.SH1.T230)", () => {
  it("one subject per machine, named as the store's keys name them; none given: every machine", async () => {
    const live: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "livestore.js")).href
    );
    expect(
      live.tasksFilter(["prince-desktop", "macstudios-mac-studio"]),
    ).toEqual([
      "$KV.tasks.prince-desktop.>",
      "$KV.tasks.macstudios-mac-studio.>",
    ]);
    // The plan home is this machine: one subject.
    expect(live.tasksFilter(["mac", "mac"])).toEqual(["$KV.tasks.mac.>"]);
    expect(live.tasksFilter(["my.box", null])).toEqual(["$KV.tasks.my_box.>"]);
    expect(live.tasksFilter(null)).toBeNull();
    expect(live.tasksFilter([])).toBeNull();
  });

  it("a task's write-up is not kept in memory; every other field and bucket is", async () => {
    const live: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "livestore.js")).href
    );
    const task = {
      id: "P1.SS1.SH1.T1",
      title: "T",
      status: "doing",
      desc: "what it is",
      detail: { why: "because" },
      detail_sources: { why: "plan" },
    };
    expect(live.keepValue("tasks", task)).toEqual({
      id: "P1.SS1.SH1.T1",
      title: "T",
      status: "doing",
      desc: "what it is",
      detailLeft: true,
    });
    // The value as it came is not changed; one with no write-up is kept as it is.
    expect(task.detail).toEqual({ why: "because" });
    const plain = { id: "P1", title: "E" };
    expect(live.keepValue("tasks", plain)).toBe(plain);
    expect(live.keepValue("agents", task)).toBe(task);
    expect(live.keepValue("tasks", "text")).toBe("text");
  });
});

const lib: Mod = await import(
  pathToFileURL(joinPath(p, modDir, "lib.js")).href
);
describe("a picked task's write-up is read whole from the store (task P10.SS1.SH1.T230)", () => {
  afterAll(() => {
    lib.setLiveGet(null);
    lib.setLiveState({ phase: null, error: null });
    lib.setLiveWho({ here: null, home: null });
    lib.liveValues().set("fleet", "t230.probe", undefined, Date.now());
  });

  it("the detail panel asks for its key once and shows what it read", async () => {
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.liveValues().set("fleet", "t230.probe", { at: 1 }, Date.now());
    lib.setLiveState({ phase: "live", error: null });
    const got: string[] = [];
    lib.setLiveGet(async (bucket: string, key: string) => {
      got.push(`${bucket}:${key}`);
      return {
        id: "P1.SS1.SH1.T1",
        detail: { why: "the owner asked for it" },
        detail_sources: { why: "plan" },
      };
    });
    const items = [
      { id: "P1", level: "epic", title: "E", status: "doing" },
      {
        id: "P1.SS1",
        level: "feature",
        title: "F",
        status: "doing",
        parent: "P1",
      },
      {
        id: "P1.SS1.SH1",
        level: "sprint",
        title: "S",
        status: "doing",
        parent: "P1.SS1",
      },
      {
        id: "P1.SS1.SH1.T1",
        level: "task",
        title: "Fix the plan page",
        status: "doing",
        parent: "P1.SS1.SH1",
        desc: "It draws nothing.",
        detailLeft: true,
      },
    ];
    const proj = {
      name: "Live",
      slug: "local:Live",
      fleet: "local",
      path: "/work/Live",
      planItems: items,
      planLabels: {
        epic: "Planet",
        feature: "Space Station",
        sprint: "Ship",
        task: "Task",
        item: "Target",
      },
      liveWhere: { machine: "mac", spacedock: "Live" },
    };
    const host = {};
    plan.planTab(host, theme, proj, cx);
    await settle();
    plan.planPick("local:Live", "P1.SS1.SH1.T1");
    plan.planTab(host, theme, proj, cx);
    await settle();
    const panel = byId(plan.planTab(host, theme, proj, cx), "mp-plan-panel");
    expect(words(panel)).toContain("the owner asked for it");
    expect(got).toEqual(["tasks:mac.Live.P1.SS1.SH1.T1"]);
    // Drawn again: not asked again.
    plan.planTab(host, theme, proj, cx);
    await settle();
    expect(got).toHaveLength(1);
  });

  it("the spacedock on screen, before its own snapshot is in, draws the live values' plan and starts no fleetctl", async () => {
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live", error: null });
    const v = lib.liveValues();
    const now = Date.now();
    v.set("fleet", "mac._.machine", { version: "1" }, now);
    v.set("spacedocks", "mac.Onscreen.listing", { name: "Onscreen" }, now);
    v.set("tasks", "mac.Onscreen.plan", { labels: fixture.labels }, now);
    for (const x of fixture.items)
      v.set("tasks", `mac.Onscreen.${x.id}`, { ...x }, now);
    const live = lib
      .liveProjectsNow()
      .find((x: { name: string }) => x.name === "Onscreen");
    expect(live?.planItems?.length).toBe(fixture.items.length);
    // What the center view has while the on-screen spacedock's own snapshot (3.5 MB for FleetCommand) is still read.
    const onScreen = {
      name: "Onscreen",
      slug: live.slug,
      fleet: "local",
      path: "/work/Onscreen",
      planItems: [] as unknown[],
    };
    asked.length = 0;
    const h = {};
    plan.planTab(h, theme, onScreen, cx);
    await settle();
    const text = words(plan.planTab(h, theme, onScreen, cx));
    expect(text).toContain(`${count("epic")} Planets`);
    expect(text).toContain(`${count("task")} Tasks`);
    expect(
      asked.filter(
        (a) => a.includes("plan") && (a.includes("ls") || a.includes("export")),
      ),
    ).toEqual([]);
    for (const x of fixture.items)
      v.set("tasks", `mac.Onscreen.${x.id}`, undefined, now);
    v.set("tasks", "mac.Onscreen.plan", undefined, now);
    v.set("spacedocks", "mac.Onscreen.listing", undefined, now);
    v.set("fleet", "mac._.machine", undefined, now);
  });
});

describe("no pane stays on 'Updating…' or 'interrupted' for good (task P10.SS1.SH1.T230, inbox 5)", () => {
  it("an old build's view says Updating… only while its rebuild can still come, then draws its page", async () => {
    const g = globalThis as { __fvBuildNow?: unknown };
    const current = g.__fvBuildNow;
    lib.staleRenew(null, 1000); // the current build: no stale clock left from earlier tests
    g.__fvBuildNow = {}; // a newer build of lib.js loaded; the layout.switch did not rebuild this one's panes
    try {
      const t0 = 5_000_000;
      expect(lib.staleRenew(null, t0)).toBe(true);
      expect(lib.staleWaiting(t0 + 1000)).toBe(true);
      expect(lib.staleRenew(null, t0 + lib.STALE_WAIT_MS + 1)).toBe(true); // still asks
      expect(lib.staleWaiting(t0 + lib.STALE_WAIT_MS + 1)).toBe(false); // but draws its page
    } finally {
      g.__fvBuildNow = current;
      lib.staleRenew(null, 1000);
    }
    const src = await Bun.file(joinPath(p, modDir, "main.js")).text();
    expect(src).toContain("staleRenew(cx) && staleWaiting()");
  });

  it("a view whose draw the window cut off is asked to draw again until a draw finishes", async () => {
    const main: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "main.js")).href
    );
    main.cutsReset();
    const t0 = 9_000_000;
    // A draw began and never finished (the window cut it): the next look of the watch, REDRAW_CUT_MS on, sees it.
    const view: Record<string, unknown> = { drawing: true, drawAt: t0 };
    expect(main.cutTick(view, t0 + 1000)).toBe(false); // still within its time
    expect(main.cutTick(view, t0 + main.REDRAW_CUT_MS)).toBe(true); // cut: asked to draw again
    expect(main.cutTick(view, t0 + 2 * main.REDRAW_CUT_MS)).toBe(true); // that draw was cut too: asked again
    main.drawDone(view, t0 + 2 * main.REDRAW_CUT_MS + 10);
    expect(main.cutTick(view, t0 + 3 * main.REDRAW_CUT_MS)).toBe(false); // a draw finished: nothing more to ask
    // A draw that begins while the last one never finished: that one was cut.
    const other: Record<string, unknown> = { drawing: true, drawAt: t0 };
    main.cutSeen(other, t0 + 50);
    expect(main.cutTick(other, t0 + 100)).toBe(true);
    // A view that keeps being cut is asked REDRAW_TRIES times, then left alone.
    let asks = 1;
    while (main.cutTick(other, t0 + 200)) asks++;
    expect(asks).toBe(main.REDRAW_TRIES);
    // A finished draw is never taken for a cut.
    const fine: Record<string, unknown> = {};
    main.drawDone(fine, t0);
    expect(main.cutTick(fine, t0 + 60_000)).toBe(false);
    expect(main.cutsNow().drawn).toBe(1);
  });

  it("the sidebar reads Herdr's agent and terminal lists once, however many agents the live projects have", async () => {
    // The sidebar's draw was cut on every try once the live store's first read landed: herdrAgents looked up each
    // agent of each project with a new index, which reads agents() and terminals() again each time.
    const side: Mod = await import(
      pathToFileURL(joinPath(p, modDir, "sidebar.js")).href
    );
    const mock: Mod = await import("./herdr-mod-mock.ts");
    mock.setAgentsList([
      {
        address: "a1",
        space: "s1",
        space_name: "Herdr",
        tab_name: "shell",
        status: "working",
      },
    ]);
    mock.setTerminalsList([]);
    const projects = Array.from({ length: 40 }, (_, i) => ({
      slug: `p${i}`,
      name: `P${i}`,
      agents: Array.from({ length: 25 }, (_, j) => ({
        name: `agent-${j}`,
        address: `x${i}-${j}`,
      })),
    }));
    for (const k of Object.keys(mock.herdrReads)) mock.herdrReads[k] = 0;
    const extra = side.herdrAgents(projects);
    expect(extra.map((a: Mod) => a.address)).toEqual(["a1"]);
    expect(mock.herdrReads.agents).toBeLessThanOrEqual(2);
    expect(mock.herdrReads.terminals).toBeLessThanOrEqual(2);
  });
});
