// Task P30.SS1.SH1.T62: a window that starts in one layout and goes to another (LCARS, the owner's) drops its first views, and
// the programs they had started never answer. After such a restart the live copy never started, Plan stayed on "Reading this
// page…" and the chat said "Open a project to chat with its team" over an open project. These hold that both read again.
import { afterAll, beforeAll, beforeEach, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { liveSave } from "../src/screen-helpers.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const sleep = (ms: number) => new Promise<void>((go) => setTimeout(go, ms));
const G = globalThis as Any;
const COPY_HOME = "fv.copyHome";
const PARTS = ["lights", "sidebar", "header", "view", "tabs", "chat", "status"];

let lib: Any;
let starts: Any;
let cache: Any;
let store: Any;
let Chat: Any;
let home = "";
// What these change of the mod's own state, which every test file of the process shares: put back after them.
const SHARED = ["__fvLive", "__fvFill", "__fvJobs"];
const was = new Map<string, Any>();
let over = false; // the test ended: its loops stop
const cx: Any = {
  notify() {},
  spawn: (f: Any) => Promise.resolve().then(() => f(cx)),
  timer: {
    after: (ms: number, f: Any) =>
      void setTimeout(() => {
        if (!over) f(cx);
      }, ms),
    every: () => ({ cancel() {} }),
  },
};
const until = async (when: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; !when() && Date.now() < end; )
    await sleep(20);
  return when();
};

beforeAll(async () => {
  lib = await load("lib.js");
  starts = await load("livestart.js");
  cache = await load("pagecache.js");
  store = await load("livestore.js");
  Chat = (await load("chat.js")).Chat;
  for (const k of SHARED) was.set(k, { ...G[k] });
  starts.forgetHomeForTest();
  home = mkdtempSync(join(tmpdir(), "fc-t62-restart-")).replace(/\\/g, "/");
});
beforeEach(() => {
  resetSharedStore();
  G.__fvLive.values = new G.__fvLive.values.constructor();
  G.__fvLive.proj = null;
  lib.setLivePages(null);
  lib.setLivePending(false);
  lib.setLiveState({ phase: "off" });
});
afterAll(() => {
  over = true;
  lib.setLivePages(null);
  lib.setLiveStepper(null);
  resetReadTextFileHandler();
  resetSharedStore();
  starts.forgetHomeForTest();
  G.__fvPartsBegun.clear();
  for (const [k, v] of was) {
    for (const x of Object.keys(G[k])) if (!(x in v)) delete G[k][x];
    Object.assign(G[k], v);
  }
  rmSync(home, { recursive: true, force: true });
});

it("a question of the views a layout switch dropped is asked again by the new ones, not waited for", async () => {
  let asked = 0;
  setExecHandler(async (_c, args = []) => {
    if (args[0] === "fleet" && args[1] === "home" && ++asked === 1)
      return new Promise(() => {}); // its view is gone: never answered
    return { code: 0, stdout: JSON.stringify({ home: "C:/f" }), stderr: "" };
  });
  G.__fvPartsBegun.clear();
  const ask = () =>
    lib.fleetctlNow("local", ["fleet", "home"], { json: true }, 20000);
  for (const role of PARTS) lib.viewBegins(role);
  void ask();
  // Another part of the same views, a dialog or a notice: nothing is forgotten.
  for (const role of ["lcars-bottom", "toast", "form"]) lib.viewBegins(role);
  let first: Any = null;
  void ask().then((r: Any) => {
    first = r;
  });
  await sleep(30);
  expect([asked, first]).toEqual([1, null]);
  const alive = lib.fleetctlAlive().alive;
  lib.viewBegins("lcars-top"); // the LCARS layout's first part
  // The program may still run: it keeps its place among those at once (two at most).
  expect([alive, lib.fleetctlAlive().alive]).toEqual([1, 1]);
  const r = await Promise.race([ask(), sleep(1000)]);
  expect(asked).toBe(2);
  expect(r?.json?.home).toBe("C:/f");
});

it("an answer that never comes is asked for again; a slow one still counts", async () => {
  let forgot = 0;
  let n = 0;
  const ask = () => (++n < 3 ? new Promise(() => {}) : Promise.resolve("here"));
  const quick = () => Promise.resolve();
  const forget = () => {
    forgot++;
  };
  expect(await starts.askedAgain(ask, quick, forget)).toBe("here");
  expect([n, forgot]).toEqual([3, 2]);
  const late = () => sleep(40).then(() => "late");
  expect(await starts.askedAgain(late, () => sleep(15), forget)).toBe("late");
});

it("Plan is drawn from the local copy when a layout switch starts the copy a second time, with the store away", async () => {
  const at = (page: string, name: string) =>
    join(home, "live", "pages", page, name);
  const view = { kind: "project", slug: "local:Harbour", tab: "plan" };
  // The copy the window before this one saved.
  const was = new store.LiveValues();
  const pages = cache.createPages({
    values: was,
    cursors: new Map(),
    view: () => view,
    project: () => ({ name: "Harbour", machine: "pc" }),
    meta: () => ({ here: "pc", home: "pc" }),
    readFile: async (page: string, name: string) =>
      existsSync(at(page, name)) ? readFileSync(at(page, name), "utf8") : null,
    writeFile: async (name: string, text: string) =>
      writeFileSync(join(home, name), text),
    commit: async (name: string, page: string) =>
      liveSave(join(home, name), home, Date.now(), page),
    sleep,
  });
  await pages.open(); // nothing kept yet: what follows is a change to save
  was.set("spacedocks", "pc.Harbour.listing", { name: "Harbour" });
  was.set("spacedocks", "pc.Harbour.summary", { open: [], recent: [] });
  was.set("tasks", "pc.Harbour.P1", { id: "P1", level: "epic", title: "One" });
  await pages.plan().done();
  mkdirSync(join(home, "live-store"), { recursive: true });
  writeFileSync(
    join(home, "live-store", "join.json"),
    JSON.stringify({ machine: "pc", host: "127.0.0.1", wsPort: 1 }),
  );

  let asked = 0;
  setExecHandler(async (_c, args = []) => {
    if (args[0] === "fleet" && args[1] === "home" && ++asked === 1)
      return new Promise(() => {});
    return { code: 1, stdout: "", stderr: "away" };
  });
  setReadTextFileHandler(async (p) =>
    existsSync(p) ? readFileSync(p, "utf8") : null,
  );
  sharedStore.set(COPY_HOME, home);
  sharedStore.set("mp.view", view);
  sharedStore.set("mp.project", view.slug);
  lib.setLiveState({ phase: "connecting" });
  G.__fvPartsBegun.clear();
  for (const role of PARTS) lib.viewBegins(role);
  starts.startLiveStore(cx);
  expect(await until(() => asked === 1)).toBe(true);
  // The values are in; the LCARS views begin and start the copy again.
  lib.viewBegins("lcars-top");
  for (const role of PARTS) lib.viewBegins(role);
  starts.startLiveStore(cx);
  expect(await until(() => lib.livePageWait() === null)).toBe(true);
  expect(lib.liveProjectsNow().map((p: Any) => p.name)).toEqual(["Harbour"]);
  const said = () => (sharedStore.get("mp.copyTrace") as string[]).join("\n");
  expect(await until(() => / fleet home /.test(said()))).toBe(true);
});

it("the chat takes the open project as soon as the local copy has it, with the store away", async () => {
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "away" }));
  lib.setLiveStepper({ sleep });
  lib.setLiveWho({ here: "pc", home: "pc" });
  G.__fvLive.held = { ok: true }; // a page of the local copy is in
  lib.setLiveState({ phase: "down", error: "no answer" });
  const values = lib.liveValues();
  values.set("spacedocks", "pc.Other.listing", { name: "Other" });
  const build = async () => {
    lib.liveProjectsNow();
    await lib.runProjectsBuild(sleep);
  };
  await build();
  const slug = lib.liveProjectsNow()[0].slug.replace("Other", "Harbour");
  sharedStore.set("mp.project", slug);
  const chat: Any = Object.create(Chat.prototype);
  Object.assign(chat, {
    project: null,
    events: [],
    sent: [],
    tab: "chat",
    filter: null,
    pair: null,
    fmTo: null,
    draft: "",
    scroll: { scroll_to_item: () => {} },
    input: { set_value() {}, value: () => "" },
  });
  await chat.reload(cx);
  expect(chat.project).toBeNull();

  values.set("spacedocks", "pc.Harbour.listing", { name: "Harbour" });
  await build();
  const from = Date.now();
  expect(await until(() => chat.project !== null, 1500)).toBe(true);
  expect(chat.project.name).toBe("Harbour");
  expect(Date.now() - from).toBeLessThan(1500);
});
