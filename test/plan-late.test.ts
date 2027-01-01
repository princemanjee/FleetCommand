// Task P33.SS1.SH2.T10: after Start work NOW the Plan tab said "First in line" 13 to 18 s late, and after the start it went on
// saying so, also after Refresh. Measured in the window: the command was back in 0.7 s and every read took under 0.5 s.
//   1. The work a press on a row starts belongs to the row's block (a view of its own), so its redraws drew that block as it was.
//   2. Refresh built the page's own old copy of the plan once more and read no plan.
//   3. `screen sleep`, which only waits, held one of the two places of the programs the pages read with.
//   4. The plan that was read stood back until the workflow runs and the terminals were read too.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import {
  keepModState,
  resetSharedStore,
  setExecHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const putBack = keepModState();
const mod = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lib = await mod("lib.js");
const edit = await mod("planeditview.js");
const planview = await mod("planview.js");

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
const words = (args: unknown[] | undefined) => (args ?? []).map(String);
const OK = { code: 0, stdout: "[]", stderr: "" };

afterAll(() => putBack());
beforeEach(() => {
  resetSharedStore();
  lib.resetReads();
});

describe("a press on a row that stands in a block", () => {
  /**
   * Herdr's rule for tasks: one belongs to the view that runs as it is begun, whoever's `cx` begins it, and its notify() draws that
   * view; naming another view as its owner throws.
   */
  function window() {
    const drawn: string[] = [];
    const timers: (() => void)[] = [];
    let running = "page";
    const cxOf = (owner: string): Any => ({
      notify: () => drawn.push(owner),
      spawn(body: Any, opts?: Any) {
        if (opts?.owner) throw new Error("opts.owner must be the view");
        return body(cxOf(running));
      },
      timer: {
        after(_ms: number, f: Any, opts?: Any) {
          if (opts?.owner) throw new Error("opts.owner must be the view");
          const mine = running;
          timers.push(() => f(cxOf(mine)));
        },
      },
      theme: () => `theme of ${owner}`,
    });
    return {
      drawn,
      cxOf,
      runTimers: () => {
        for (const f of timers.splice(0)) f();
      },
      /** What `press` does while the block runs, as a click in it. */
      inBlock(press: () => void) {
        running = "block";
        press();
        running = "page";
      },
    };
  }

  test("what the press starts draws the page each time, after a wait too", async () => {
    const w = window();
    const cx = edit.pageCx({ blocks: { pageCx: w.cxOf("page") } }, null);
    w.inBlock(() => {
      cx.spawn(async (cx: Any) => {
        cx.notify();
        await tick();
        cx.notify(); // the command has answered
        cx.spawn((cx: Any) => cx.notify()); // the page's reload, begun with the same cx
      });
    });
    await tick(50);
    expect(w.drawn).toEqual(["page", "page", "page"]);
  });

  test("so does a timer it sets, and the rest of the cx is the page's", () => {
    const w = window();
    const cx = edit.pageCx({ blocks: { pageCx: w.cxOf("page") } }, null);
    w.inBlock(() => cx.timer.after(5, (cx: Any) => cx.notify()));
    w.runTimers();
    expect(w.drawn).toEqual(["page"]);
    expect(cx.theme()).toBe("theme of page");
  });

  test("where rows stand in the page itself the press keeps its own cx", () => {
    const own = {};
    expect(edit.pageCx({ blocks: null }, own)).toBe(own);
    expect(edit.pageCx({ blocks: { pageCx: null } }, own)).toBe(own);
  });
});

describe("Refresh", () => {
  const SLUG = "local:Harbour";
  const PATH = "C:/late/Harbour";
  const item = (status: string) => ({
    id: "P1",
    level: "epic",
    title: "Pier",
    status,
  });

  test("reads the plan again when the page holds a copy of it, though its next turn is not due", async () => {
    let status = "backlog";
    let snapshots = 0;
    setExecHandler(
      async (_c, args) => {
        if (!words(args).join(" ").includes("screen snapshot")) return OK;
        snapshots++;
        return { ...OK, stdout: JSON.stringify({ plan: [item(status)] }) };
      },
      { raw: true },
    );
    const sd = { slug: SLUG, name: "Harbour", fleet: "local", path: PATH };
    sharedStore.set("mp.center", "mp-view");
    sharedStore.set("mp.view", { kind: "project", slug: SLUG, tab: "plan" });
    const held = await lib.spacedockData(sd);
    expect(held.plan[0].status).toBe("backlog");
    status = "doing";
    // The page's own turn has not come: the kept answer.
    expect((await lib.spacedockData(sd)).plan[0].status).toBe("backlog");
    expect(snapshots).toBe(1);

    let read: Any = null;
    const host = {
      reload: () => {
        read = lib.spacedockData(sd);
      },
    };
    const cx: Any = { notify() {}, spawn: (f: Any) => f(cx) };
    planview.refreshPlan(host, { ...sd, planItems: held.plan }, cx);
    expect((await read).plan[0].status).toBe("doing");
    expect(snapshots).toBe(2);
  });
});

describe("the two places of the programs", () => {
  test("a wait holds neither: a read starts at once beside two of them", async () => {
    const started: string[] = [];
    const ends: (() => void)[] = [];
    setExecHandler(
      async (_c, args) => {
        const a = words(args);
        started.push(a.join(" "));
        if (a.includes("sleep"))
          await new Promise<void>((r) => {
            ends.push(r);
          });
        return OK;
      },
      { raw: true },
    );
    const waits = [lib.sleepMs(60200), lib.sleepMs(8200)];
    await tick();
    expect(lib.fleetctlAlive()).toMatchObject({ alive: 0, waiting: 0 });
    await lib.execFleetctl(["plan", "ls", "--json"]);
    expect(started.some((x) => x.includes("plan ls"))).toBe(true);
    for (const end of ends) end();
    await Promise.all(waits);
  });

  test("a wait starts while two reads hold both", async () => {
    const ends: (() => void)[] = [];
    setExecHandler(
      async (_c, args) => {
        if (!words(args).includes("sleep"))
          await new Promise<void>((r) => {
            ends.push(r);
          });
        return OK;
      },
      { raw: true },
    );
    const reads = ["a", "b"].map((x) =>
      lib.execFleetctl(["plan", "ls", "--root", x]),
    );
    await tick();
    expect(lib.fleetctlAlive().alive).toBe(2);
    expect((await lib.sleepMs(5)).code).toBe(0);
    for (const end of ends) end();
    await Promise.all(reads);
  });
});

test("the plan that was read is drawn before the workflow runs and the terminals are in", async () => {
  const ends: (() => void)[] = [];
  setExecHandler(
    async (_c, args) => {
      const a = words(args).join(" ");
      if (a.includes("plan ls"))
        return {
          ...OK,
          stdout: JSON.stringify([
            { id: "P1", level: "epic", title: "Pier", status: "doing" },
          ]),
        };
      if (a.includes("workflow view"))
        await new Promise<void>((r) => {
          ends.push(r);
        });
      return OK;
    },
    { raw: true },
  );
  const host: Any = {};
  const p = { slug: "local:Quay", name: "Quay", path: "C:/late/Quay" };
  let drawn = 0;
  const cx: Any = { notify: () => drawn++, spawn: (f: Any) => f(cx) };
  planview.reloadPlan(host, p, cx);
  for (let i = 0; i < 100 && !ends.length; i++) await tick();
  const s = host.planStates[p.slug];
  expect(s.model.byId.get("P1").status).toBe("doing");
  expect([drawn, s.loading]).toEqual([1, false]);
  for (const end of ends) end();
  for (let i = 0; i < 100 && drawn < 2; i++) await tick();
  expect(drawn).toBe(2);
});
