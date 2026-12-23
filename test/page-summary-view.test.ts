// Task P30.SS1.SH1.T13: a project that is not in view is drawn from its summary (src/livestore-summary.ts), the project in
// view from its own values; the shared cache holds the open decisions the sidebar's badge counts.
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  setExecHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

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

afterAll(() => forgetLive(lib, sharedStore));

beforeAll(async () => {
  setReadTextFileHandler(async () => null);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  lib = await load("lib.js");
  pages = await load("livepages.js");
  store = await load("livestore.js");
  model = await load("projectsmodel.js");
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
  it("every project's agents and tasks are there with nothing of it opened, and follow the project in view", () => {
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
      const after = lib.liveProjectsNow();
      expect(after[1].planItems).toHaveLength(1);
      expect(after[1].planItems[0].status).toBe("review");
      expect(after[0].planItems).toHaveLength(2);
    } finally {
      lib.setLivePages(null);
    }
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
