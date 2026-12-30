// Task P30.SS1.SH1.T13 (the owner's order of 23 Dec 12:16): the Tasks page loads and lists the tasks of the project in view
// only. Every other project is one line that opens it, and a page whose data is not here says it is reading.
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

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

let lib: Mod;
let tasks: Mod;
let model: Mod;
let ready = true;

const project = (name: string, items: unknown[]) => ({
  name,
  slug: `local:${name}`,
  path: `/x/${name}`,
  fleet: "local",
  planItems: items,
  agents: [],
});
const T1 = { id: "P1.T1", title: "First", status: "todo", level: "task" };

afterAll(() => {
  forgetLive(lib, sharedStore);
  resetReadTextFileHandler();
  setExecHandler(async () => ({ code: 0, stdout: "", stderr: "" }));
});

beforeAll(async () => {
  setReadTextFileHandler(async () => null);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  lib = await load("lib.js");
  tasks = await load("tasksview.js");
  model = await load("tasksmodel.js");
});

describe("the Tasks page's projects", () => {
  it("the project in view has its tasks; another one is only a line, not 'No plan yet'", () => {
    const page = model.livePage([project("Alpha", [T1]), project("Beta", [])], {
      inView: "Alpha",
    });
    const [a, b] = page.repos;
    expect(a.away).toBeUndefined();
    expect(a.tasks.length).toBe(1);
    expect(b).toMatchObject({ away: true, slug: "local:Beta", tasks: [] });
    expect(b.noPlan).toBeUndefined();
  });

  it("with no project in view every project is a line to open", () => {
    const page = model.livePage([project("Alpha", [T1])], { inView: null });
    expect(page.repos[0].away).toBe(true);
  });

  it("the mark survives joining the machines' copies", () => {
    const one = model.oneRepoPerProject(
      model.livePage([project("Alpha", [T1]), project("Beta", [])], {
        inView: "Alpha",
      }),
    );
    expect(one.repos.map((r: Mod) => [r.name, Boolean(r.away)])).toEqual([
      ["Alpha", false],
      ["Beta", true],
    ]);
  });
});

describe("the page follows the project in view", () => {
  it("lists the opened project's tasks, and the other project's when that is opened", async () => {
    const v = lib.liveValues();
    v.set("fleet", "mac._.machine", { reachable: true }, 1);
    for (const sd of ["Alpha", "Beta"]) {
      v.set("spacedocks", `mac.${sd}.listing`, { name: sd, path: `/${sd}` }, 1);
      v.set("tasks", `mac.${sd}.P1.T1`, { ...T1, title: `${sd} task` }, 1);
    }
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages({ ready: () => ready });
    try {
      sharedStore.set("mp.view", { kind: "tasks-page" });
      sharedStore.set("mp.project", "local:Alpha");
      expect(lib.projectInView()).toBe("Alpha");
      await tasks.refreshTasksPage();
      const titles = () => tasks.tasksPage().tasks.map((x: Mod) => x.title);
      expect(titles()).toEqual(["Alpha task"]);
      sharedStore.set("mp.project", "local:Beta");
      await tasks.refreshTasksPage();
      expect(titles()).toEqual(["Beta task"]);
      ready = false;
      expect(lib.livePageReady()).toBe(false);
    } finally {
      lib.setLivePages(null);
    }
  });
});
