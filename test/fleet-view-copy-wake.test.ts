// Task P30.SS1.SH1.T13: a change to the local copy wakes each page's watchData loop. The wake ran the page's reload at
// once, with the page's cx, inside the fill's job (the copy's onChange): a view's cx used outside the view's own task.
// In the real window Herdr then reloaded the whole mod (every module again at ?v=2) about 7 s after the first store read,
// and the views of the first copy said "Updating…" for good. Turning the wake off stopped the reload (bisect, run
// "nocopychanged"). The wake now only wakes the page's own loop; the reload runs in that loop's task.
import { describe, expect, test } from "bun:test";
import "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
const lib: any = await import("../mods/fleet-view/lib.js");

// The trigger itself (bisect run "noimport"): the sidebar's reload imported decisions.js dynamically each time. In the
// real window that import loaded decisions.js, lib.js and every module again (?v=2) about 7 s after the first store read.
// decisions.js is in the static graph already (workspace, toolbar, livestart), so the sidebar imports it statically.
describe("the sidebar's reload loads no module again", () => {
  test("loadDecisions is a static import, never import() at run time", async () => {
    const src = await Bun.file(
      new URL("../mods/fleet-view/sidebar.js", import.meta.url),
    ).text();
    expect(src).not.toMatch(/import\(\s*["']\.\/decisions\.js["']\s*\)/);
    expect(src).toMatch(
      /^import \{[^}]*\bloadDecisions\b[^}]*\} from "\.\/decisions\.js";$/m,
    );
  });
});

// Bisect run "dyn2": the import right after the first store read was the sidebar's fill watchdog, import("./livestart.js"),
// every 15 s; it loaded the whole mod again half a second before lib.js?v=2. Something in Herdr moves its module version on
// without reloading the views, so any run-time import of a loaded module can do it (a decision's save, a click). Every
// module registers itself (modreg.js) and a run-time import gets that copy.
describe("a run-time import gets the copy already loaded", () => {
  test("modOf hands the registered copy and asks for none; an unloaded module is imported", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const reg: any = await import("../mods/fleet-view/modreg.js");
    const copy = { id: "first" };
    reg.registerMod("t13-reg-test", copy);
    let asked = 0;
    const got = await reg.modOf("t13-reg-test", async () => {
      asked++;
      return { id: "second" };
    });
    expect(got).toBe(copy);
    expect(asked).toBe(0);
    const fresh = await reg.modOf("t13-reg-none", async () => {
      asked++;
      return { id: "loaded" };
    });
    expect(fresh).toEqual({ id: "loaded" });
    expect(asked).toBe(1);
  });
  test("every module registers itself and no run-time import skips the registry", async () => {
    const { readdirSync, readFileSync } = await import("node:fs");
    const dir = new URL("../mods/fleet-view/", import.meta.url);
    const bad: string[] = [];
    for (const f of readdirSync(dir)) {
      // The entry Herdr loads and the build id it reads: they load again by design (viewsOf below).
      if (["modreg.js", "main.js", "buildid.js"].includes(f)) continue;
      if (!f.endsWith(".js")) continue;
      const src = readFileSync(new URL(f, dir), "utf8");
      const name = f.slice(0, -3);
      if (!src.includes(`registerMod("${name}", SELF_MOD);`))
        bad.push(`${f}: not registered`);
      const bare = src.replace(
        /modOf\("[a-z0-9-]+", \(\) => import\("\.\/[a-z0-9-]+\.js"\)\)/g,
        "",
      );
      if (/import\("\.\//.test(bare)) bad.push(`${f}: import() outside modOf`);
    }
    expect(bad).toEqual([]);
  });
  test("main.js loaded again for a notification hands back the same build's views; another build loads its own", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const reg: any = await import("../mods/fleet-view/modreg.js");
    const g = globalThis as { __fvViews?: unknown };
    const before = g.__fvViews;
    g.__fvViews = undefined;
    let loads = 0;
    const load = async () => ({ default: ++loads });
    try {
      const [a, b] = await Promise.all([
        reg.viewsOf("one", load),
        reg.viewsOf("one", load),
      ]);
      expect([a.default, b.default]).toEqual([1, 1]);
      expect((await reg.viewsOf("two", load)).default).toBe(2);
      // A load that failed is not kept, and a source checkout always loads.
      const bad = () => Promise.reject(new Error("half written"));
      expect(reg.viewsOf("three", bad)).rejects.toThrow("half written");
      await Bun.sleep(1);
      expect((await reg.viewsOf("three", load)).default).toBe(3);
      await reg.viewsOf("dev", load);
      expect((await reg.viewsOf("dev", load)).default).toBe(5);
    } finally {
      g.__fvViews = before;
    }
  });
  test("main.js imports nothing of the mod but its build id and the registry", async () => {
    const src = await Bun.file(
      new URL("../mods/fleet-view/main.js", import.meta.url),
    ).text();
    const names = [...src.matchAll(/^import .* from "(.*)";$/gm)].map(
      (m) => m[1],
    );
    expect(names).toEqual(["./buildid.js", "./modreg.js"]);
  });
  test("the registry loads at once in the test runner: lib.js is registered", async () => {
    await import("../mods/fleet-view/lib.js" as string);
    const ns = (globalThis as { __fvModNs?: Record<string, unknown> })
      .__fvModNs;
    expect(ns?.lib).toBeDefined();
  });
});

describe("a copy change wakes a page's own loop", () => {
  test("the reload runs in the page's spawned task, never inside copyChanged", async () => {
    const order: string[] = [];
    let inTask = false;
    const cx = {
      spawn: (f: (cx: unknown) => Promise<unknown>) => {
        // The page's own task: everything it runs is marked as run there.
        const run = async () => {
          await null;
          inTask = true;
          try {
            await f(cx);
          } finally {
            inTask = false;
          }
        };
        void run();
        return { is_done: () => false };
      },
      sleep: (ms: number) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
      notify: () => {},
      timer: {
        every: () => ({ cancel() {} }),
        after: () => ({ cancel() {} }),
      },
    };
    let reloads = 0;
    lib.watchData(
      cx,
      () => {
        reloads++;
        order.push(inTask ? "reload in task" : "reload outside");
        return { is_done: () => true };
      },
      4000,
      "copy-wake",
    );
    const first = reloads;
    lib.copyChanged();
    expect(reloads).toBe(first); // nothing ran inside copyChanged
    await new Promise((r) => setTimeout(r, 2500));
    expect(reloads).toBeGreaterThan(first);
    expect(order.slice(first)).not.toContain("reload outside");
  });

  test("is kept while a reload is still running, and read when that one is done", async () => {
    let busy = true;
    let reloads = 0;
    const cx = {
      spawn: (f: (cx: unknown) => Promise<unknown>) => {
        void f(cx);
        return { is_done: () => false };
      },
      sleep: (ms: number) => new Promise((r) => setTimeout(r, Math.min(ms, 5))),
      notify: () => {},
      timer: {
        every: () => ({ cancel() {} }),
        after: () => ({ cancel() {} }),
      },
    };
    lib.watchData(
      cx,
      () => {
        reloads++;
        return { is_done: () => !busy };
      },
      4000,
      "copy-wake-busy",
    );
    expect(reloads).toBe(1);
    lib.copyChanged();
    await new Promise((r) => setTimeout(r, 100));
    expect(reloads).toBe(1);
    busy = false;
    await new Promise((r) => setTimeout(r, 200));
    expect(reloads).toBe(2);
  });
});
