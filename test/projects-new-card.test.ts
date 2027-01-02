// P36.SS12.SH1.T2 (message 0001): a newly registered project's card comes onto the open Projects page by itself. With
// the live copy the page read again only when a live value changed, and this machine's registry is a file, not a live
// value: nothing moved, so the page never looked. The registry here is the real one `fleetctl commission` writes.
import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/cli.ts";
import { FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const store: Any = await import(mod("livestore.js"));
const view: Any = await import(mod("projectsview.js"));
const cache: Any = await import(mod("pagecache.js"));
const start: Any = await import(mod("livestart.js"));

const restore = mock.keepModState();
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-new-card-")));
const homeBefore = process.env.FLEET_HOME;
process.env.FLEET_HOME = join(base, "home");
let client: Any = null;

afterAll(() => {
  client?.stop();
  lib.setLiveStepper(null);
  lib.setLivePoll(null);
  forgetLive(lib, mock.sharedStore);
  restore();
  if (homeBefore === undefined) delete process.env.FLEET_HOME;
  else process.env.FLEET_HOME = homeBefore;
  rmSync(base, { recursive: true, force: true });
});

const register = async (name: string) => {
  const dir = join(base, name);
  mkdirSync(dir);
  spawnSync("git", ["init", "-q", dir]);
  const err: string[] = [];
  const code = await main(
    ["commission", dir],
    () => {},
    (l) => err.push(l),
  );
  expect(err.join("\n")).toBe("");
  expect(code).toBe(0);
};

describe("the open Projects page, with the live copy", () => {
  test("shows a project registered since its last read, with no live value changed", async () => {
    mock.setExecHandler(async (_c: string, args: string[] = []) => {
      const out: string[] = [];
      const code = await main(
        args,
        (l) => out.push(l),
        () => {},
      );
      return { code, stdout: out.join("\n"), stderr: "" };
    });
    lib.resetStore();
    await lib.primeFleetHome();

    const s = new FakeStore();
    s.put("fleet", "pc._.machine", { version: "1" });
    const values = lib.liveValues();
    const cursors = new Map();
    const pages = cache.createPages({
      values,
      cursors,
      sleep: (ms: number) => Bun.sleep(ms),
      view: start.pageShown,
      project: start.copyShown,
      chat: lib.projectCopy,
      panel: lib.panelProject,
      ticket: lib.panelTicket,
      meta: () => ({ here: "pc", home: "pc" }),
      readFile: async () => null,
      writeFile: async () => {},
      commit: async () => {},
    });
    lib.setLiveWho({ here: "pc", home: "pc" });
    lib.setLiveState({ phase: "live" });
    lib.setLivePages(pages);
    mock.sharedStore.set("mp.center", "mp-view");
    mock.sharedStore.set("mp.view", { kind: "projects-page" });
    client = store.createLiveClient({
      join: { machine: "pc", host: "store", wsPort: 1 },
      connect: async () => s.connect(),
      password: async () => ({ ok: true, value: "x" }),
      values,
      cursors,
      follow: false,
      sleep: (ms: number) => Bun.sleep(ms),
      answerMs: 5000,
      pollLimitMs: 20000,
    });
    const p = pages.plan();
    expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
    await p.done({ save: false });
    expect(lib.liveUsable()).toBe(true);

    let spawned: Promise<unknown>[] = [];
    let timers: (() => void)[] = [];
    const cx: Any = {
      spawn: (f: (cx: Any) => Promise<unknown>) => spawned.push(f(cx)),
      notify: () => {},
      stop_propagation: () => {},
      timer: {
        after: (_ms: number, f: (cx: Any) => void) => timers.push(() => f(cx)),
      },
    };
    const theme = new Proxy({}, { get: () => "#000000" });
    const settle = async () => {
      while (spawned.length) {
        const now = spawned;
        spawned = [];
        await Promise.all(now);
      }
    };
    /** One draw of the page, as the window makes it, and the reads it starts. */
    const draw = async () => {
      view.projectsView({}, theme, cx);
      await settle();
    };
    const names = () =>
      (view.projectsPage().rows ?? []).map((r: Any) => r.name);

    await register("first");
    await draw();
    expect(names()).toEqual(["first"]);

    await register("second");
    // The page is left open: what it set a timer for comes due, and it is drawn when it says so.
    for (let i = 0; i < 3; i++) {
      const due = timers;
      timers = [];
      for (const f of due) f();
      await settle();
      await draw();
    }
    expect(names().sort()).toEqual(["first", "second"]);
  });
});
