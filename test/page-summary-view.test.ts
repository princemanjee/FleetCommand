// Task P30.SS1.SH1.T13: a project that is not in view is drawn from its summary (src/livestore-summary.ts), the project in
// view from its own values; the shared cache holds the open decisions the sidebar's badge counts.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  resetReadTextFileHandler,
  setExecHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";
import { WHOLE_PAGE } from "./whole-page.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

let lib: Mod;
let pages: Mod;
let store: Mod;
let model: Mod;
let read: Mod;

afterAll(() => {
  forgetLive(lib, sharedStore);
  resetReadTextFileHandler();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});

beforeAll(async () => {
  setReadTextFileHandler(async () => null);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  lib = await load("lib.js");
  pages = await load("livepages.js");
  store = await load("livestore.js");
  model = await load("projectsmodel.js");
  read = await load("livestore-read.js");
});

const LIVE = { status: "working", at: "x" };
function fill(v: Mod) {
  v.set("fleet", "mac._.machine", { reachable: true });
  for (const sd of ["Alpha", "Beta"]) {
    v.set("spacedocks", `mac.${sd}.listing`, { name: sd, path: `/${sd}` });
    v.set("spacedocks", `mac.${sd}.summary`, {
      counts: { "task:done": 90, "task:doing": 1, "sprint:doing": 1 },
      tasks: [
        {
          id: "S1",
          level: "sprint",
          status: "doing",
          title: "Ship",
          progress: { done: 9, total: 10 },
        },
        { id: "T1", parent: "S1", status: "doing", title: `${sd} one` },
      ],
      agents: { T1: { task: "T1", name: "cmd-T1", rank: "build", live: LIVE } },
      open: ["T1.D1"],
      recent: [],
    });
    v.set("decisions", `mac.${sd}.T1.D1`, {
      kind: "hold",
      id: "T1.D1",
      origin: "T1",
      prompt: "Ship it?",
      state: "open",
    });
  }
}

describe("the values of a project that is not in view", () => {
  it("are its summary's rows, agents and the open decision's own task", () => {
    const v = new store.LiveValues();
    fill(v);
    const o = pages.pageValues(v, "mac.Alpha");
    expect(o.keys("tasks").sort()).toEqual(["mac.Beta.S1", "mac.Beta.T1"]);
    expect(o.get("agents", "mac.Beta.T1").live.status).toBe("working");
    const b = pages.liveBearings(pages.pageValues(v, null), { here: "mac" });
    expect(
      b[0].json.decisions.map((g: Mod) => g.holds[0].gates.title).sort(),
    ).toEqual(["Alpha one", "Beta one"]);
  });

  it("win over what was loaded earlier: a task moved, an agent ended", () => {
    const v = new store.LiveValues();
    fill(v);
    v.set("tasks", "mac.Beta.T1", { id: "T1", status: "todo", detail: "kept" });
    v.set("agents", "mac.Beta.T7", { task: "T7", name: "old", live: LIVE });
    const o = pages.pageValues(v, "mac.Alpha");
    expect(o.get("tasks", "mac.Beta.T1")).toMatchObject({
      status: "doing",
      detail: "kept",
    });
    expect(o.get("agents", "mac.Beta.T7").live).toBeUndefined();
    // In view, its own values count.
    expect(
      pages.pageValues(v, "mac.Beta").get("tasks", "mac.Beta.T1").status,
    ).toBe("todo");
  });

  it("another machine's copy of an agent (<task>@<machine>) is not a second agent", () => {
    const v = new store.LiveValues();
    fill(v);
    const agents = { T1: { task: "T1", terminal: "t1", live: LIVE } };
    const echo = {
      T1_mac: { task: "T1@mac", terminal: "mac/t1", live: LIVE },
      T5_rog: { task: "T5@rog", terminal: "rog/t5", live: LIVE },
    };
    v.set("spacedocks", "mac.Alpha.summary", { agents, open: [], recent: [] });
    v.set("spacedocks", "pc.Alpha.summary", {
      agents: echo,
      open: [],
      recent: [],
    });
    const o = pages.pageValues(v, null);
    const at = (k: string) =>
      pages.agentEcho(o, read.splitKey(k), o.get("agents", k));
    expect(at("pc.Alpha.T1_mac")).toBe(true);
    expect(at("mac.Alpha.T1")).toBe(false);
    expect(at("pc.Alpha.T5_rog")).toBe(false); // its own machine put nothing: it still counts
  });

  it("a machine that puts no summary keeps its own values", () => {
    const v = new store.LiveValues();
    fill(v);
    v.set("agents", "old.Gamma.T1", { task: "T1", name: "g", live: LIVE });
    expect(
      pages.pageValues(v, null).get("agents", "old.Gamma.T1").live,
    ).toEqual(LIVE);
  });
});

describe("the window's projects and counts", () => {
  it("every project's agents and tasks are there with nothing of it opened, and follow the project in view", async () => {
    const v = lib.liveValues();
    fill(v);
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages({ ready: () => true });
    try {
      sharedStore.set("mp.view", { kind: "dashboard" });
      sharedStore.delete("mp.project");
      const list = lib.liveProjectsNow();
      expect(list.map((x: Mod) => x.name)).toEqual(["Alpha", "Beta"]);
      expect(list.map((x: Mod) => x.agents.length)).toEqual([1, 1]);
      expect(list[1].planItems.length).toBe(2);
      // Its undated finished tasks are a number, less the ones listed since the project was opened, and two machines'
      // copies are one plan: none counts twice.
      const dashboard = await load("dashboard.js");
      const undated = () => {
        const own = lib.liveProjectsNow();
        const other = {
          ...own.find((x: Mod) => x.name === "Alpha"),
          fleet: "pc",
          slug: "pc:Alpha",
          tasks: [],
        };
        return dashboard.undatedDone([...own, other]);
      };
      v.set("spacedocks", "mac.Alpha.summary", {
        ...v.get("spacedocks", "mac.Alpha.summary"),
        undated: 3,
      });
      expect(undated()).toBe(3);
      v.set("tasks", "mac.Alpha.T8", { id: "T8", title: "o", status: "done" });
      expect(undated()).toBe(3);
      v.set("tasks", "mac.Alpha.T8", undefined);
      const card = model.projectSummary({
        name: "Beta",
        plan: list[1].planItems,
        counts: list[1].counts,
      });
      expect(card.progress).toEqual({ done: 90, total: 91, pct: 99 });
      expect(card.ship).toMatchObject({ id: "S1", done: 9, total: 10 });
      // Beta opened: its own (here: fresher) values are read, and Alpha stays its summary.
      v.set("tasks", "mac.Beta.T1", {
        id: "T1",
        title: "full",
        status: "review",
      });
      sharedStore.set("mp.project", "local:Beta");
      // The Dashboard reads no project's tasks or agents, whatever project is in view: Beta stays its summary there.
      const dash = lib.liveProjectsNow();
      expect(dash[1].planItems).toHaveLength(2);
      expect(dash[1].agents).toHaveLength(1);
      sharedStore.set("mp.view", { ...WHOLE_PAGE });
      const after = lib.liveProjectsNow();
      expect(after[1].planItems).toHaveLength(1);
      expect(after[1].planItems[0].status).toBe("review");
      expect(after[0].planItems).toHaveLength(2);
    } finally {
      lib.setLivePages(null);
    }
  });
});

describe("a project's own page", () => {
  it("is its values in the local copy: opening it starts no program, here or on another machine", async () => {
    fill(lib.liveValues());
    lib.setLiveWho({ here: "pc", home: "pc" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages({ ready: () => true });
    const ran: string[] = [];
    setExecHandler(async (...a: unknown[]) => {
      ran.push(JSON.stringify(a));
      return { code: 1, stdout: "", stderr: "" };
    });
    try {
      const slug = lib
        .liveProjectsNow()
        .find((x: Mod) => x.name === "Beta").slug;
      sharedStore.set("mp.view", { kind: "project", slug, tab: "overview" });
      expect(lib.slugOnScreen()).toBe(slug);
      lib.liveValues().set("agents", "mac.Beta.T1", {
        task: "T1",
        name: "cmd-T1",
        rank: "build",
        class: "claude-code",
        at: "2026-12-23T10:00:00Z",
      });
      const p = await lib.loadProject(slug);
      expect(p.agents.map((a: Mod) => a.name)).toEqual(["cmd-T1"]);
      expect((await lib.spacedockData(p)).plan).toEqual(p.planItems);
      expect(ran).toEqual([]);
    } finally {
      lib.setLivePages(null);
      setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
    }
  });
});

describe("the Mailbox, its badge and the Dashboard", () => {
  it("read one list, the local copy's, and the Dashboard asks for what waits to land", async () => {
    const reads = await load("pagereads.js");
    expect(
      reads.readsOf({ kind: "dashboard" }).map((r: Mod) => r.filter),
    ).toContain("*.*.dock");
    const mailbox = await load("mailbox.js");
    fill(lib.liveValues());
    lib.liveValues().set("decisions", "mac.Beta.asks-first-mate", {
      kind: "asks",
      from: "first-mate",
      open: [{ id: "q1", ts: "2026-12-23T10:00:00Z", to: "ty", text: "Go?" }],
    });
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages({ ready: () => true });
    const ran: string[] = [];
    setExecHandler(async (...a: unknown[]) => {
      ran.push(JSON.stringify(a));
      return { code: 1, stdout: "", stderr: "" };
    });
    try {
      const r = await mailbox.loadMailbox();
      expect(r.items.filter((x: Mod) => x.from === "first-mate")).toHaveLength(
        1,
      );
      expect(r.open).toBe((await mailbox.loadMailbox({ live: true })).open);
      expect(ran.filter((x) => /snapshot|"events"/.test(x))).toEqual([]);
      // Before the copy is read there is no list: never an empty one (the notifier would then announce every item).
      lib.setLivePages({ ready: () => false, baseReady: () => false });
      await expect(mailbox.loadMailbox({ wait: 50 })).rejects.toThrow(
        "not read yet",
      );
    } finally {
      lib.setLivePages(null);
      lib.liveValues().set("decisions", "mac.Beta.asks-first-mate", undefined);
      setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
    }
  });
});

describe("the Decisions page's draw", () => {
  it("keeps its rows while newer values are read in a task of its own, then draws them", async () => {
    const dec = await load("decisions.js");
    const v = lib.liveValues();
    fill(v);
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages({ ready: () => true });
    sharedStore.set("mp.view", { kind: "decisions" });
    const tasks: Promise<unknown>[] = [];
    let drawn = 0;
    const later: ((cx: Mod) => void)[] = [];
    const cx = {
      spawn: (f: (cx: Mod) => Promise<unknown>) => tasks.push(f(cx)),
      notify: () => drawn++,
      timer: { after: (_ms: number, f: (cx: Mod) => void) => later.push(f) },
    };
    const waiting = () => sharedStore.get("mp.decisions") as { n: number };
    dec.liveSync(true);
    expect(waiting().n).toBe(2);
    v.set("decisions", "mac.Alpha.T1.D2", {
      kind: "hold",
      id: "T1.D2",
      origin: "T1",
      prompt: "And this?",
      state: "open",
    });
    dec.syncForDraw(cx);
    dec.syncForDraw(cx); // a second draw meanwhile starts no second read
    // A spawned body begins inside the draw that asks for it: nothing is spawned until the draw is over.
    expect(tasks).toHaveLength(0);
    for (const f of later.splice(0)) f(cx);
    expect(tasks).toHaveLength(1);
    expect(waiting().n).toBe(2);
    await Promise.all(tasks);
    expect(waiting().n).toBe(3);
    expect(drawn).toBe(1);
  });
});

describe("the Dashboard's tiles", () => {
  it("work nothing out inside the draw: the last report and the published count are shown until the new ones are ready", async () => {
    const waste = await load("waste.js");
    const dec = await load("decisions.js");
    const v = lib.liveValues();
    fill(v);
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages({ ready: () => true });
    const later: ((cx: Mod) => void)[] = [];
    const tasks: Promise<unknown>[] = [];
    let drawn = 0;
    const cx = {
      spawn: (f: (cx: Mod) => Promise<unknown>) => tasks.push(f(cx)),
      notify: () => drawn++,
      timer: { after: (_ms: number, f: (cx: Mod) => void) => later.push(f) },
    };
    const afterDraw = async () => {
      for (const f of later.splice(0)) f(cx);
      await Promise.all(tasks.splice(0));
    };
    const report = (logTotal: number) =>
      v.set("spend", "mac._.waste", {
        ok: true,
        json: { file: "log.md", count: 2, logTotal, newest: null },
      });
    const tile = () => waste.wasteTile(undefined, cx).value;
    report(10);
    expect(tile()).toBe("…");
    await afterDraw();
    expect(tile()).toBe("$10.00");
    report(12);
    expect(tile()).toBe("$10.00");
    expect(tile()).toBe("$10.00");
    expect(later).toHaveLength(1);
    await afterDraw();
    expect(tile()).toBe("$12.00");
    expect(later).toHaveLength(0);
    expect(drawn).toBe(2);

    dec.liveSync(true);
    const published = (sharedStore.get("mp.decisions") as { n: number }).n;
    expect(dec.waitingCount()).toBe(published);
    sharedStore.set("mp.decisions", { n: 41 });
    expect(dec.waitingCount()).toBe(41);
    v.set("spend", "mac._.waste", undefined);
  });
});

describe("a page whose data is not here yet", () => {
  it("waits for its own data, or for what every page shares; it never shows zeros, and says when the store is down", () => {
    const at = { own: false, base: false };
    lib.liveValues().set("fleet", "mac._.machine", { reachable: true });
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "starting" });
    lib.setLivePages({ ready: () => at.own, baseReady: () => at.base });
    const wait = (kind: string) => {
      sharedStore.set("mp.view", { kind });
      return lib.livePageWait();
    };
    expect(["dashboard", "machines", "tasks-page"].map(wait)).toEqual([
      "reading",
      "reading",
      "reading",
    ]);
    expect(wait("settings")).toBeNull();
    at.base = true; // the summaries are here: a project page draws them while its plan is read
    expect(["dashboard", "spend", "tasks-page", "decisions"].map(wait)).toEqual(
      ["reading", "reading", null, null],
    );
    lib.setLiveState({ phase: "down", error: "no answer" });
    expect(wait("dashboard")).toBe("down");
    at.own = true;
    expect(wait("dashboard")).toBeNull();
  });
});

describe("the waste report", () => {
  it("shows its totals from the head while its list is not loaded", () => {
    const v = new store.LiveValues();
    const head = { ok: true, parts: 3, rev: "r", chars: 9 };
    v.set("spend", "pc._.waste", head);
    expect(pages.liveWaste(v, "mac")).toBeNull();
    v.set("spend", "pc._.waste", {
      ...head,
      brief: { count: 712, logTotal: 18628.22, file: "log.md" },
    });
    expect(pages.liveWaste(v, "mac")).toMatchObject({
      logTotal: 18628.22,
      partial: true,
      fleet: "pc",
    });
  });
});
