// Task P31.SS1.SH1.T40: the window kept about 3.6 MiB more after each round of opening and leaving a large plan on the
// project's Plan page.
import { describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
await import("./herdr-mod-mock.ts");
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const kit: Any = await import("gpui-kit" as string);
const pace: Any = await import(mod("drawpace.js"));
const edit: Any = await import(mod("planeditview.js"));
const planview: Any = await import(mod("planview.js"));

describe("a plan opened and left again and again", () => {
  const BLOCKS = ["rows0", "rows10", "cards todo 0"];
  /** A window that keeps every view it ever made, as the app does; what is asked for is drawn by `settle`. */
  function open() {
    const views: Any[] = [];
    let timers: ((cx: Any) => void)[] = [];
    const asked = new Set<Any>();
    const cx: Any = {
      notify: (e: Any) => e && asked.add(e),
      timer: { after: (_ms: number, f: (cx: Any) => void) => timers.push(f) },
      new(View: Any, props: Any) {
        const v = new View();
        v.init(props);
        views.push(v);
        const e = { view: v };
        asked.add(e);
        return e;
      },
    };
    const host: Any = { navShow() {}, planStates: {} };
    // planview.js knows the pages that hold plans by this list.
    const all: Any[] = (globalThis as Any).__fvPlanHosts;
    all.splice(0, all.length, host);
    return {
      host,
      views,
      settle() {
        for (let i = 0; i < 20; i++) {
          const draw = [...asked];
          asked.clear();
          for (const e of draw) e.view.render(cx);
          for (const f of timers.splice(0)) f(cx);
        }
      },
      /** The page's draw of a plan: what its blocks say. Gives their places. */
      show(slug: string, sign = slug): Any[] {
        const blocks = edit.rowBlocks(host, `plan ${slug}`, cx);
        for (const name of BLOCKS)
          pace.partIs(blocks, name, sign, () => kit.div().id(slug));
        return [...blocks.places.values()];
      },
    };
  }
  const drawn = (places: Any[]) => places.map((p) => p.front >= 0);
  const copies = (w: { views: Any[] }) => w.views.filter((v) => v.c);

  test("makes no more views after the first visit, for this plan or for another", () => {
    const w = open();
    w.show("local:Alpha");
    w.settle();
    const made = w.views.length;
    expect(made).toBe(2 * BLOCKS.length); // a place and a copy each
    for (let i = 0; i < 10; i++) {
      planview.letPlansGo();
      const places = w.show(i % 2 ? "local:Alpha" : "local:Beta");
      w.settle();
      expect(drawn(places)).toEqual([true, true, true]);
    }
    expect(w.views.length).toBe(made);
  });

  test("keeps nothing of the plan that was left in its blocks, and draws the next one from nothing", () => {
    const w = open();
    w.show("local:Alpha");
    w.settle();
    expect(copies(w).map((v) => v.c.sig)).toEqual(
      BLOCKS.map(() => "local:Alpha"),
    );
    const before = w.host.treeParts;
    const places = [...before.places.values()] as Any[];
    planview.letPlansGo();
    expect(drawn(places)).toEqual([false, false, false]);
    expect(places.map((p) => [p.want.sig, p.blank])).toEqual(
      BLOCKS.map(() => [null, null]),
    );
    expect(before.pageCx).toBeNull();
    expect(copies(w).map((v) => v.c.sig)).toEqual(BLOCKS.map(() => null));
    // The same words as before: what the block showed last is not taken for them.
    const next = w.show("local:Beta", "local:Alpha");
    expect(drawn(next)).toEqual([false, false, false]);
    w.settle();
    expect(drawn(next)).toEqual([true, true, true]);
  });

  test("another plan opened straight from one takes its blocks over without its picture", () => {
    const w = open();
    w.show("local:Alpha");
    w.settle();
    const made = w.views.length;
    const next = w.show("local:Beta");
    expect(drawn(next)).toEqual([false, false, false]);
    w.settle();
    expect(drawn(next)).toEqual([true, true, true]);
    expect(w.views.length).toBe(made);
  });

  test("leaves the blocks alone of a plan on screen, or one kept for two minutes", () => {
    const w = open();
    const places = w.show("local:Alpha");
    w.settle();
    planview.letPlansGo("local:Alpha");
    planview.letPlansGo(null, undefined, "local:Alpha");
    expect(drawn(places)).toEqual([true, true, true]);
  });
});

describe("the measuring script", () => {
  const run = (afters: (number | null)[]) =>
    [
      "window 1; trials of 60 s, 10 rounds: plan:10, idle:20",
      "idle               least 31.9 MiB, most 65.4 MiB, at the end 58.0 MiB",
      "(the first trial above is the opening)",
      ...afters.flatMap((n, i) => [
        `round ${i + 1}`,
        "   the plan came in 900 ms",
        "plan               least 58.0 MiB, most 120.0 MiB, at the end 99.0 MiB",
        n === null
          ? "idle               least unknown, most unknown, at the end unknown (no reader)"
          : `idle               least ${n.toFixed(1)} MiB, most ${(n + 30).toFixed(1)} MiB, at the end ${(n + 9).toFixed(1)} MiB`,
      ]),
    ].join("\n");

  test("reads what the window held after each round, and holds round ten against round two", async () => {
    const m = await import("../dev/p31-t40-plan-rounds.ts");
    const climbing = m.roundsIn(run([70, 74, 78, 81, 85, 88, 92, 96, 99, 103]));
    expect(climbing.map((r) => r.held)).toEqual([
      70, 74, 78, 81, 85, 88, 92, 96, 99, 103,
    ]);
    expect(climbing[0]).toEqual({ round: 1, peak: 120, held: 70, end: 79 });
    const j = m.judged(climbing);
    expect(j.over).toBeCloseTo(29);
    expect(j.perRound).toBeCloseTo(29 / 8);
    expect(j).toMatchObject({ known: true, ok: false });
    // What the first visit leaves is not the climb: round two is where the count begins.
    const flat = m.roundsIn(run([60, 74, 75, 73, 76, 75, 77, 74, 78, 78.5]));
    expect(m.judged(flat)).toMatchObject({ known: true, ok: true });
  });

  test("a run with a round missing or not read proves nothing", async () => {
    const m = await import("../dev/p31-t40-plan-rounds.ts");
    for (const text of [
      run([70, 71, 71, 71, 71, 71, 71, 71, 71]),
      run([70, 71, 71, 71, 71, 71, 71, 71, 71, null]),
      "",
    ])
      expect(m.judged(m.roundsIn(text))).toMatchObject({
        known: false,
        ok: false,
      });
  });
});

describe("the Dashboard's own copies of the projects", () => {
  // Each panel holds what it last drew, and with it the copy of that load; one whose words stand still is not drawn again.
  const copy = (slug: string, build: number): Any => ({
    slug,
    events: [build],
    planItems: [{ id: "P1", build }],
    tasks: [{ id: "P1.T1", build }],
    sprints: [],
    spaceStations: [],
    ships: [{ id: "P1.SH1", build }],
  });

  test("of every earlier load hold the newest plan and the newest lists", async () => {
    const dash: Any = await import(mod("dashboard.js"));
    const loads: Any[][] = [];
    for (let build = 1; build <= 4; build++) {
      loads.push([copy("local:Alpha", build), copy("local:Beta", build)]);
      dash.renewCopies(loads.at(-1));
      const [alpha, beta] = loads.at(-1) as Any[];
      for (const [a, b] of loads) {
        expect(a.planItems).toBe(alpha.planItems);
        expect(a.tasks).toBe(alpha.tasks);
        expect(a.ships).toBe(alpha.ships);
        expect(b.planItems).toBe(beta.planItems);
      }
      expect(alpha.planItems[0].build).toBe(build); // the newest is as it was read
    }
    // Its events too (task P32.SS1.SH2.T33): a list of every earlier load stayed as long as a panel held the copy.
    const newest = (loads.at(-1) as Any[])[0];
    for (const [a] of loads) expect(a.events).toBe(newest.events);
  });

  test("of a project that is not listed now stay as they are", async () => {
    const dash: Any = await import(mod("dashboard.js"));
    const gone = copy("local:Gone", 1);
    dash.renewCopies([gone]);
    dash.renewCopies([copy("local:Alpha", 2)]);
    expect(gone.planItems[0].build).toBe(1);
  });
});
