// Task P30.SS1.SH1.T13, the supervisor's message 24: in three of five proof runs the Dashboard's refresh was cut off by the
// runtime ("error in gpui.spawn: interrupted"). It started inside the draw, whose time was partly spent, and gave a whole
// project's agents one slice. A cut-off step runs no catch and no finally, so the page's `loading` stayed set and nothing
// read again: for a minute on some pages, for good on the Mailbox and the Ship's Log.
import { describe, expect, test } from "bun:test";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";
import { newQuickJSWASMModuleFromVariant } from "quickjs-emscripten-core";
import * as herdrMock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const refresh: Any = await import(mod("pagerefresh.js"));
const lib: Any = await import(mod("lib.js"));

/** A window's cx: its timers run when `tick` is called, its sleeps end at once. */
function fakeCx() {
  const timers: { at: number; f: (cx: Any) => void }[] = [];
  const o = { now: 1000, notified: 0, drawing: false };
  const cx: Any = {
    sleep: () => Promise.resolve(),
    spawn: (f: Any) => {
      void f(cx);
    },
    notify: () => {
      o.notified++;
    },
    timer: {
      after: (ms: number, f: (cx: Any) => void) =>
        timers.push({ at: o.now + ms, f }),
    },
  };
  const tick = (ms: number) => {
    const to = o.now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > to) break;
      timers.shift();
      o.now = t.at;
      t.f(cx);
    }
    o.now = to;
  };
  return { cx, o, tick, now: () => o.now };
}
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("a page's refresh", () => {
  test("starts after the draw that asked for it, and is over when its work is", async () => {
    const w = fakeCx();
    const S: Any = {};
    const seen: boolean[] = [];
    w.o.drawing = true;
    refresh.runRefresh(
      S,
      w.cx,
      async () => {
        seen.push(w.o.drawing);
      },
      { now: w.now },
    );
    expect(refresh.busy(S, w.now())).toBe(true);
    w.o.drawing = false;
    await settle();
    expect(seen).toEqual([false]);
    expect(S.loading).toBe(0);
    expect(refresh.busy(S, w.now())).toBe(false);
  });

  test("one that fails leaves loading clear, and the page is drawn again a second later", async () => {
    const w = fakeCx();
    const S: Any = {};
    refresh.runRefresh(S, w.cx, () => Promise.reject(new Error("x")), {
      now: w.now,
    });
    await settle();
    expect(S.loading).toBe(0);
    expect(refresh.busy(S, w.now())).toBe(true); // not again on the very next draw
    w.tick(refresh.RETRY_MS);
    expect(w.o.notified).toBe(1);
    expect(refresh.busy(S, w.now())).toBe(false);
  });

  test("one that never answers is dropped when it has been silent too long; one that still beats is not", async () => {
    const w = fakeCx();
    const S: Any = {};
    let beat = () => {};
    refresh.runRefresh(
      S,
      w.cx,
      (_cx: Any, b: () => void) => {
        beat = b;
        return new Promise(() => {});
      },
      { now: w.now, silentMs: 5000 },
    );
    await settle();
    w.tick(4000);
    beat();
    w.tick(4000);
    expect(refresh.busy(S, w.now())).toBe(true);
    w.tick(2000);
    expect(S.loading).toBe(0);
    expect(w.o.notified).toBe(1);
  });

  test("a silent one is not busy even where the view's timers are gone", () => {
    const S = { loading: 1000, beat: 1000, silentMs: 5000 };
    expect(refresh.busy(S, 5000)).toBe(true);
    expect(refresh.busy(S, 7000)).toBe(false);
  });

  test("an old refresh that ends late does not clear the one that replaced it", async () => {
    const w = fakeCx();
    const S: Any = {};
    let endOld = () => {};
    refresh.runRefresh(
      S,
      w.cx,
      () =>
        new Promise<void>((r) => {
          endOld = r;
        }),
      { now: w.now, silentMs: 1000 },
    );
    await settle();
    w.tick(3000);
    refresh.runRefresh(S, w.cx, () => new Promise(() => {}), { now: w.now });
    await settle();
    endOld();
    await settle();
    expect(refresh.busy(S, w.now())).toBe(true);
  });

  // The engine Herdr runs the mod in, with its real interrupt: no stand-in for what a cut-off step does.
  test("cut off by QuickJS's own interrupt, in its first step or a later one, it leaves loading clear", async () => {
    const src = (await Bun.file(new URL(mod("pagerefresh.js"))).text())
      .replace(/^import .*$/gm, "")
      .replace(/^registerMod\(.*$/gm, "")
      .replace(/^export /gm, "");
    const engine = await newQuickJSWASMModuleFromVariant(variant);
    for (const first of ["", "await null;"]) {
      const rt = engine.newRuntime();
      const vm = rt.newContext();
      let until = Number.POSITIVE_INFINITY;
      rt.setInterruptHandler(() => Date.now() > until);
      const slice = (f: () => { error?: Any; dispose?: () => void }) => {
        until = Date.now() + 40;
        f().dispose?.();
        until = Number.POSITIVE_INFINITY;
      };
      slice(() =>
        vm.evalCode(`${src}
          globalThis.S = {}; globalThis.ran = [];
          const cx = { sleep: () => Promise.resolve(), spawn: (f) => { f(cx); }, notify: () => {}, timer: { after: () => {} } };
          runRefresh(S, cx, async () => {
            ${first}
            try { for (;;) {} } catch { ran.push("catch"); } finally { ran.push("finally"); S.loading = 0; }
          });
          globalThis.during = S.loading > 0;`),
      );
      for (let i = 0; i < 5; i++) slice(() => rt.executePendingJobs() as Any);
      const got = vm.unwrapResult(
        vm.evalCode("JSON.stringify({ during, ran, loading: S.loading })"),
      );
      expect(JSON.parse(vm.dump(got))).toEqual({
        during: true,
        ran: [],
        loading: 0,
      });
      got.dispose();
      vm.dispose();
      rt.dispose();
    }
  });

  test("every page that reads by itself goes through it", async () => {
    for (const f of [
      "dashboard.js",
      "mapview.js",
      "mailbox.js",
      "shipslog.js",
      "vmview.js",
      "tasksview.js",
      "topologyview.js",
      "spendview.js",
    ]) {
      const text = await Bun.file(new URL(mod(f))).text();
      expect(text, f).toContain("runRefresh(");
      expect(text, f).not.toMatch(/!M?S\.loading\b/);
    }
  });
});

describe("the past-ship pass in slices", () => {
  const herdr: Any = herdrMock;
  test("stops inside a project, never only between two, and reads the window's lists once", async () => {
    herdr.setAgentsList([]);
    herdr.setTerminalsList([]);
    herdr.setSpacesList([]);
    let clock = 0;
    let slice = 0;
    let longest = 0;
    let pauses = 0;
    // One project of 80 agents, each 2 ms or more of work: 160 ms, three times what a step may take.
    const agent = (i: number) => ({
      name: `cmd-t${i}`,
      get task() {
        clock++;
        return null;
      },
    });
    const p = {
      slug: "fc",
      name: "FleetCommand",
      tasks: [
        { id: "T1", status: "done", agent: "cmd-t1", completed: "2026-01-01" },
      ],
      agents: Array.from({ length: 80 }, (_, i) => agent(i)),
    };
    const before = { ...herdr.herdrReads };
    const out = await lib.stripPastProjects([p], {
      now: () => clock,
      budget: 15,
      pause: async () => {
        longest = Math.max(longest, clock - slice);
        slice = clock;
        pauses++;
      },
    });
    longest = Math.max(longest, clock - slice);
    expect(pauses).toBeGreaterThanOrEqual(5);
    expect(longest).toBeLessThan(30);
    expect(herdr.herdrReads.agents - before.agents).toBeLessThanOrEqual(1);
    expect(out[0].pastAgents).toHaveLength(1);
    expect(out[0].agents).toHaveLength(79);
    expect(out[0]).toEqual(lib.stripPast(p));
  });
});
