// Task P30.SS1.SH1.T33: a window where nothing changes draws nothing. On 24 Dec 2026 each Linux container's window used
// 1 to 2 cores with nobody looking: the page that waits for the live store asked for a draw 100 ms after every draw, for
// ever while the store was down, and every other draw started one more such chain. An endless pulse costs the same there.
import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  resetWindowState,
  setReadTextFileHandler,
  setWindowState,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const modDir = join(import.meta.dir, "..", "mods", "fleet-view");
const load = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
let lib: Any;
let ws: Any;
beforeAll(async () => {
  lib = await load("lib.js");
  ws = await load("workspace.js");
});

/** A window's clock and draws: a timer runs when `pass` reaches it, a notify draws the view again. */
function windowOf(view: Any) {
  let now = 0;
  let queue: Array<{ at: number; fn: (c: Any) => void }> = [];
  const w = { draws: 0, most: 0, draw, pass };
  const cx: Any = {
    notify: () => draw(),
    spawn: () => {},
    timer: {
      after: (ms: number, fn: (c: Any) => void) =>
        void queue.push({ at: now + ms, fn }),
    },
  };
  function draw() {
    w.draws++;
    view.render(cx);
  }
  function pass(ms: number) {
    for (const end = now + ms; now < end; ) {
      now += 10;
      const due = queue.filter((t) => t.at <= now);
      queue = queue.filter((t) => t.at > now);
      for (const t of due) t.fn(cx);
      w.most = Math.max(w.most, queue.length);
    }
  }
  return w;
}

describe("the page that waits for the live store", () => {
  const pages = { ready: false, base: false, opening: false };
  const waiting = (phase: string) => {
    lib.setLiveWho({ here: "fc-debian" });
    lib.setLivePages({
      ready: () => pages.ready,
      baseReady: () => pages.base,
      opening: () => pages.opening,
    });
    lib.setLiveState({ phase, error: "no answer" });
    sharedStore.set("mp.view", { kind: "limits" });
    const view = Object.create(ws.Workspace.prototype);
    Object.assign(view, { width: 1000, projects: [], usage: {}, events: [] });
    view.reload = () => {};
    return windowOf(view);
  };
  afterEach(() => {
    Object.assign(pages, { ready: false, base: false, opening: false });
    lib.setLivePages(null);
    lib.setLiveWho({ here: null });
    lib.setLiveState({ phase: "off" });
    resetSharedStore();
  });

  for (const phase of ["down", "connecting"])
    test(`draws nothing more while nothing changes (${phase})`, () => {
      const w = waiting(phase);
      w.draw();
      for (let i = 0; i < 5; i++) {
        w.pass(30);
        w.draw(); // draws from elsewhere (a poll's new state) start no chain of their own
      }
      const before = w.draws;
      w.pass(60_000);
      expect(w.draws - before).toBe(0);
      expect(w.most).toBeLessThanOrEqual(1);
    });

  test("draws within a second once its values are in, and stops looking", () => {
    const w = waiting("down");
    w.draw();
    w.pass(5000);
    expect(w.draws).toBe(1);
    pages.base = pages.ready = true;
    w.pass(1000);
    const drawn = w.draws;
    expect(drawn).toBeGreaterThan(1);
    w.pass(10_000);
    expect(w.draws).toBe(drawn);
  });

  test("draws when what it waits for changes from reading to down", () => {
    const w = waiting("connecting");
    w.draw();
    w.pass(500);
    lib.setLiveState({ phase: "down", error: "no answer" });
    w.pass(1000);
    expect(w.draws).toBe(2);
  });
});

describe("pulses in a window drawn in software", () => {
  afterEach(async () => {
    resetReadTextFileHandler();
    setWindowState({ buttons: false, active: true, platform: "macos" });
    await lib.findStill();
    resetWindowState();
  });
  const on = async (platform: string, keeper: string | null) => {
    setWindowState({ buttons: false, active: true, platform });
    setReadTextFileHandler(async (p) =>
      p === "/usr/local/bin/fleet-install" ? keeper : null,
    );
    await lib.findStill();
    return lib.moving();
  };

  test("hold still in a FleetCommand Linux container only", async () => {
    expect(await on("linux", "#!/bin/sh")).toBe(false);
    expect(await on("linux", null)).toBe(true);
    expect(await on("macos", "#!/bin/sh")).toBe(true);
    expect(await on("windows", null)).toBe(true);
  });

  test("every endless pulse of a page asks moving() first", () => {
    // The splash and the tour are short, and opened by the owner.
    const bare = readdirSync(modDir)
      .filter((f) => f.endsWith(".js") && f !== "splash.js" && f !== "tour.js")
      .flatMap((f) =>
        readFileSync(join(modDir, f), "utf8")
          .split("\n")
          .flatMap((l, i) =>
            l
              .replace(/\.when\(moving\(\), \(e\) => e\.loop\(/g, "")
              .match(/\.(loop|spin|frames)\(/)
              ? [`${f}:${i + 1}`]
              : [],
          ),
      );
    expect(bare).toEqual([]);
  });
});
