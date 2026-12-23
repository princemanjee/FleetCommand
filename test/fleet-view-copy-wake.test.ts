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
});
