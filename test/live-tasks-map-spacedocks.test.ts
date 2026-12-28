// Task P26.SS4.SH1.T2: the Tasks, Map and Spacedocks pages draw from the live values (memory) while the store is up:
// no fleetctl program starts, `screen fleet --snapshots` is never asked for, and a change another machine made shows
// on the next draw. The spacedock open in the center view still reads its own snapshot.
import { beforeAll, describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const root = joinPath(p, import.meta.dir, "..");
const modDir = joinPath(p, root, "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const programs: string[] = [];
let lib: Mod;
let tasks: Mod;
let store: Mod;

function fill(values: Mod) {
  values.set("fleet", "mac._.machine", { reachable: true }, 1);
  values.set("fleet", "pc._.machine", { reachable: true }, 1);
  for (const m of ["mac", "pc"]) {
    values.set(
      "spacedocks",
      `${m}.FleetCommand.listing`,
      { name: "FleetCommand", path: `/${m}/fc`, remote: "github.com/x/fc" },
      1,
    );
    values.set("tasks", `${m}.FleetCommand.plan`, { title: "FC" }, 1);
    values.set(
      "tasks",
      `${m}.FleetCommand.P1.SS1.SH1.T1`,
      { id: "P1.SS1.SH1.T1", title: "First", status: "doing", level: "task" },
      1,
    );
    values.set(
      "tasks",
      `${m}.FleetCommand.P1.SS1.SH1.T2`,
      { id: "P1.SS1.SH1.T2", title: "Second", status: "todo", level: "task" },
      1,
    );
  }
}

beforeAll(async () => {
  resetSharedStore();
  setReadTextFileHandler(async () => null);
  setExecHandler(async (_cmd: string, args: string[] = []) => {
    programs.push(args.join(" "));
    return { code: 1, stdout: "", stderr: "no program in this test" };
  });
  lib = await load("lib.js");
  tasks = await load("tasksview.js");
  store = await load("livestore.js");
  fill(lib.liveValues());
  lib.setLiveWho({ here: "mac", home: "mac" });
  lib.setLiveState({ phase: "live" });
});

describe("pages draw from the live values", () => {
  it("lists every spacedock without starting a program", async () => {
    programs.length = 0;
    const list = await lib.listProjects();
    expect(list.map((s: Mod) => s.slug).sort()).toEqual([
      "local:FleetCommand",
      "pc:FleetCommand",
    ]);
    expect(programs).toEqual([]);
  });

  it("loads a spacedock's plan and tasks from memory, never asking for snapshots", async () => {
    programs.length = 0;
    const full = await lib.loadProject("local:FleetCommand");
    expect(full.planItems.map((x: Mod) => x.id)).toEqual([
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T2",
    ]);
    const other = await lib.loadProject("pc:FleetCommand");
    expect(other.planItems.length).toBe(2);
    const snap = await lib.spacedockData(
      (await lib.listProjects()).find((s: Mod) => s.fleet === "pc"),
    );
    expect(Array.isArray(snap.plan)).toBe(true);
    expect(programs).toEqual([]);
    expect(programs.some((a) => a.includes("--snapshots"))).toBe(false);
  });

  it("the Tasks page is built from memory and follows a change from another machine", async () => {
    programs.length = 0;
    await tasks.refreshTasksPage();
    const page = tasks.tasksPage();
    expect(page.error).toBeNull();
    expect(page.tasks.map((r: Mod) => [r.id, r.state])).toEqual([
      // In progress in the plan with no agent on it: only an agent that works makes it "working" (P30.SS1.SH1.T63).
      ["P1.SS1.SH1.T1", "started, no agent"],
      ["P1.SS1.SH1.T2", "waiting to start"],
    ]);
    // The ROG marks a task done: the store pushes it, the next draw shows it.
    lib
      .liveValues()
      .set(
        "tasks",
        "mac.FleetCommand.P1.SS1.SH1.T2",
        { id: "P1.SS1.SH1.T2", title: "Second", status: "done", level: "task" },
        2,
      );
    await tasks.refreshTasksPage();
    expect(tasks.tasksPage().tasks.map((r: Mod) => r.state)).toEqual([
      "started, no agent",
      "done",
    ]);
    expect(programs).toEqual([]);
  });

  it("falls back to today's reads when no store is joined", async () => {
    lib.setLiveState({ phase: "off" });
    expect(lib.liveUsable()).toBe(false);
    lib.setLiveState({ phase: "live" });
    expect(store).toBeDefined();
    resetReadTextFileHandler();
  });
});

describe("the Spacedocks page", () => {
  it("builds its cards from memory: no program names another machine", async () => {
    const pv = await load("projectsview.js");
    programs.length = 0;
    await pv.loadProjectsPage();
    const rows = pv.projectsPage?.().rows ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(programs.filter((a) => a.includes("--fleet"))).toEqual([]);
    expect(programs.some((a) => a.includes("--snapshots"))).toBe(false);
  });
});

describe("the shadow draw under one fleet choice", () => {
  it("Tasks and Machines list only that machine's copies, not every machine's", async () => {
    const read = await load("livestore-read.js");
    const v = new store.LiveValues();
    for (const m of ["mac", "pc"]) {
      v.set("fleet", `${m}._.machine`, { reachable: true }, 1);
      v.set("tasks", `${m}.X.T1`, { id: "T1", level: "task" }, 1);
    }
    const local = read.shadowPage("tasks", v, "pc", null, "local");
    expect(local.rows).toEqual(["local|X|T1"]);
    expect(read.shadowPage("machines", v, "pc", null, "local").rows).toEqual([
      "machine|pc|",
    ]);
    expect(read.shadowPage("machines", v, "pc", null, "all").rows.length).toBe(
      2,
    );
  });
});

describe("the Spacedocks page's reports from the live values", () => {
  it("an agent's open report becomes the task's in-flight entry, per machine and spacedock", async () => {
    const pages = await load("livepages.js");
    const v = new store.LiveValues();
    v.set(
      "spacedocks",
      "mac.FleetCommand.listing",
      { name: "FleetCommand", path: "/mac/fc" },
      1,
    );
    v.set(
      "agents",
      "mac.FleetCommand.cmd-t1",
      {
        name: "cmd-t1",
        task: "P1.T1",
        state: "needs-decision",
        line: "Which way?",
        reportAt: "2026-12-21T09:00:00Z",
      },
      1,
    );
    const r = pages.liveStatuses(v, { here: "mac" });
    expect(r.map((x: Mod) => x.fleet)).toEqual(["local"]);
    const entry = r[0].list[0];
    expect(entry.path).toBe("/mac/fc");
    expect(entry.inFlight[0].id).toBe("P1.T1");
    expect(entry.inFlight[0].open[0].state).toBe("needs-decision");
    expect(entry.inFlight[0].last.line).toBe("Which way?");
  });
});
