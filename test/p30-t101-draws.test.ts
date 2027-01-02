// Task P30.SS1.SH1.T101: with three windows open the status bar's draw was cut off, and the Plan, Epics and Tasks pages and the
// LCARS side panel came close to the 50 ms a draw has: each worked its plan out inside the draw. These hold that the work is done
// once, ahead of the draws, and that the answers are the plain ones. They count work, not time, so a busy machine cannot fail them.
import { afterAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as herdrMock from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
type Any = any;
const load = (file: string): Promise<Any> =>
  import(
    pathToFileURL(join(import.meta.dir, "..", "mods", "fleet-view", file)).href
  );
const lib = await load("lib.js");
const crew = await load("crew.js");
const counts = await load("counts.js");
const model = await load("planmodel.js");
const edit = await load("planedit.js");
const reads = await load("pagereads.js");
const drafts = await load("drafts.js");
// After the last load: kept before it, the end took away what the modules hold, and every later file of the run failed.
const undo = herdrMock.keepModState();
afterAll(() => {
  edit.resetEditsForTest();
  undo();
});

const STATUSES = ["todo", "doing", "review", "blocked", "done"];
/** A made-up plan: a Planet with Ships, their Tasks, and epics that hold some of them. */
function plan(n: number): Any[] {
  const out: Any[] = [
    { id: "P1", level: "epic", title: "Harbour", status: "todo" },
    { id: "E1", kind: "epic", title: "Pier", status: "todo" },
    { id: "E2", kind: "epic", title: "Quay", status: "todo" },
  ];
  for (let i = 0; i < n; i++) {
    const ship = `P1.SH${Math.floor(i / 10) + 1}`;
    if (i % 10 === 0)
      out.push({
        id: ship,
        level: "feature",
        parent: "P1",
        title: `Ship ${ship}`,
        status: "todo",
      });
    const status = STATUSES[i % 5];
    out.push({
      id: `T${i + 1}`,
      level: "task",
      parent: ship,
      title: `Work ${i + 1}`,
      status,
      priority: ["low", "normal", "high", "urgent"][i % 4],
      agent: i % 3 ? `cmd-t${i % 7}` : null,
      after: i > 4 && i % 6 === 0 ? [`T${i - 3}`] : [],
      epic: i % 5 === 4 ? "E1" : i % 7 === 0 ? "E2" : null,
      completed: status === "done" ? `2026-12-${10 + (i % 15)}` : null,
    });
  }
  return out;
}

describe("the plans' Tasks by id", () => {
  it("are gathered ahead of the draws, once for each plan", async () => {
    const list = [1, 2, 3].map((n) => ({
      name: `Dock ${n}`,
      slug: `local:Dock ${n}`,
      fleet: "local",
      agents: [],
      tasks: plan(50),
    }));
    const at = crew.planIndexWork();
    await lib.readyForDraws(list, async () => {});
    expect(crew.planIndexWork() - at).toBe(3);
    for (const p of list)
      expect(crew.readyPlan(p.tasks).get("t7")).toBe(
        p.tasks.find((x) => x.id === "T7"),
      );
    expect(crew.planIndexWork() - at).toBe(3);
  });
});

describe("the tree of a plan", () => {
  it("is laid out once, stands when the minute changes, and is laid out again for another sort", () => {
    edit.resetEditsForTest();
    const items = plan(60);
    const at = model.treeWork();
    const first = model.treeOf("k", items, "mine");
    expect(model.treeOf("k", items, "mine")).toBe(first);
    expect(model.treeWork() - at).toBe(1);
    expect(edit.editSign("mine", 0)).toBe(edit.editSign("mine", 3_600_000));
    expect(model.treeOf("k", items, "priority")).not.toBe(first);
    expect(model.treeWork() - at).toBe(2);
  });

  it("stands after the plan's file is read, and follows a move and its end", async () => {
    edit.resetEditsForTest();
    const items = plan(60).filter((x) => x.level);
    const first = model.treeOf("k", items, "mine");
    await edit.readFull("k", async () => ({ items: plan(5) }), { force: true });
    expect(model.treeOf("k", items, "mine")).toBe(first);
    const ids = (v: Any) => v.kids.get("P1.SH1").map((x: Any) => x.id);
    const was = ids(first);
    const top = edit.stepMove(was, "T3", "top");
    let end = (_: Any) => {};
    const answer = new Promise<Any>((go) => {
      end = go;
    });
    const move = edit.saveOrder(
      { key: "k", root: "/w", fleet: "local" },
      { id: "T3", parent: "P1.SH1" },
      top,
      was,
      () => answer,
    );
    expect(ids(model.treeOf("k", items, "mine"))).toEqual(top.ids);
    end({ ok: false, err: "refused" });
    await move;
    expect(ids(model.treeOf("k", items, "mine"))).toEqual(was);
  });

  it("counts the Tasks under each item as they stand in the plan", () => {
    const items = plan(60).filter((x) => x.level);
    const { roll, totals } = model.tallied(model.treeOf("k", items, "mine"));
    const done = items.filter((x) => x.level === "task" && x.status === "done");
    expect(roll.get("P1")).toEqual({ n: 60, d: done.length });
    expect(roll.get("P1.SH1")).toEqual({ n: 10, d: 2 });
    expect(totals.task).toBe(60);
    expect(totals.feature).toBe(6);
  });
});

describe("the Tasks tab", () => {
  const tasks = plan(100);
  const own = tasks.filter((x) => x.kind !== "epic");

  it("sorts its columns once for a list and a filter, every Task in its own", () => {
    const at = counts.boardWork();
    const { cols } = counts.boardColumnsOf(tasks, STATUSES);
    expect(counts.boardColumnsOf(tasks, STATUSES).cols).toBe(cols);
    expect(counts.boardWork() - at).toBe(1);
    for (const s of STATUSES)
      expect(cols[s]).toEqual(
        own
          .filter((x) => x.status === s)
          .sort(s === "done" ? counts.byCompleted : counts.byPick),
      );
    const high = (x: Any) => x.priority === "high";
    expect(counts.boardColumnsOf(tasks, STATUSES, "high", high).list).toEqual(
      own.filter(high),
    );
  });

  it("counts what a plain look at the plan counts", () => {
    const f = counts.boardFacts(tasks);
    const waits = (x: Any) =>
      x.status !== "done" &&
      x.after?.some(
        (d: string) => tasks.find((y) => y.id === d)?.status !== "done",
      );
    expect(f.quick.blocked).toBe(
      own.filter((x) => x.status === "blocked").length,
    );
    expect(f.quick.waiting).toBe(own.filter(waits).length);
    expect(f.quick.waiting).toBeGreaterThan(0);
    expect(f.openOf.get("cmd-t1")).toBe(
      own.filter((x) => x.agent === "cmd-t1" && x.status !== "done").length,
    );
    expect(f.epicsOpen).toBe(1); // every Task of E1 is done
  });

  it("counts again after a Task changed in place", () => {
    const mine = plan(20);
    const was = counts.boardFacts(mine).quick.blocked;
    (mine.find((x) => x.status === "blocked") as Any).status = "done";
    lib.dropTaskCache();
    expect(counts.boardFacts(mine).quick.blocked).toBe(was - 1);
  });
});

describe("the Overview's Today card", () => {
  it("has the Tasks blocked, begun and done, the latest first, worked out once until a Task changes", () => {
    const at = (h: number) => new Date(Date.UTC(2026, 11, 28, h)).toISOString();
    const mine: Any[] = [
      { id: "E1", kind: "epic", title: "Pier", status: "blocked" },
      { id: "1", title: "a", status: "doing", started: at(1) },
      { id: "2", title: "b", status: "review", started: at(3) },
      { id: "3", title: "c", status: "done", completed: at(2) },
      { id: "4", title: "d", status: "done", completed: at(4) },
      { id: "5", title: "e", status: "done" },
      { id: "6", title: "f", status: "blocked" },
      // A Planet and the plan's decisions are no Tasks: the tiles above the card do not count them.
      { id: "P1", level: "epic", title: "Harbour", status: "blocked" },
      { id: "6.D1", title: "g", status: "blocked", hold: { state: "open" } },
      { id: "3.D1", title: "h", status: "done", held: true, completed: at(5) },
    ];
    const plain = counts.tasksOnly(mine);
    const ids = (l: Any[]) => l.map((r) => r.x.id);
    const day = counts.dayTasks(mine);
    expect(counts.dayTasks(mine)).toBe(day);
    expect(day.blocked.map((x: Any) => x.id)).toEqual(["6"]);
    expect(day.blocked.length).toBe(
      plain.filter((x: Any) => x.status === "blocked").length,
    );
    expect(ids(day.begun)).toEqual(["2", "1"]);
    expect(ids(day.done)).toEqual(["4", "3", "5"]);
    expect(day.done[0].at).toBe(Date.parse(at(4)));
    expect(day.done[2].at > 0).toBe(false); // no time: never of today
    mine[6].status = "done";
    lib.dropTaskCache();
    expect(counts.dayTasks(mine).blocked).toEqual([]);
  });
});

describe("the part of a page on screen", () => {
  it("is where the scroll stands, whatever the zoom, and unknown before the page is laid out", async () => {
    const { Workspace } = await load("workspace.js");
    const at = (y: number, height: number, window?: number) =>
      Workspace.prototype.pageBand.call({
        height: window,
        pageScroll: {
          offset: () => ({ x: 0, y }),
          viewport_size: () => ({ width: 1547, height }),
        },
      });
    expect(at(8864, 1019)).toEqual({ top: 8864, bottom: 9883 });
    expect(at(0, 0, 1300)).toEqual({ top: 0, bottom: 1300 });
    expect(at(0, 0)).toBe(null);
    expect(Workspace.prototype.pageBand.call({})).toBe(null);
  });
});

describe("the chat's questions", () => {
  it("are looked for in the newest messages, however many other lines stand between them", async () => {
    const lines = Array.from({ length: 60 }, (_, i) => ({
      type: i % 3 ? "task" : "message",
      text: `line ${i}`,
    }));
    const asked: string[] = [];
    await counts.readyAsks(
      lines,
      async () => {},
      15,
      (e: Any) => asked.push(e.text),
    );
    expect(asked).toEqual(
      lines
        .filter((e) => e.type === "message")
        .slice(-15)
        .map((e) => e.text),
    );
  });
});

describe("the words not saved yet", () => {
  it("are known to be there by how their key begins, and gone once cleared", () => {
    const s = drafts.makeDrafts({
      file: "x",
      read: async () => "{}",
      write: async () => {},
      after: () => true,
    });
    expect(s.any("plan-edit|a|")).toBe(false);
    s.set("plan-edit|a|P1", "new title");
    expect(s.any("plan-edit|a|")).toBe(true);
    expect(s.any("plan-edit|b|")).toBe(false);
    s.clear("plan-edit|a|P1");
    expect(s.any("plan-edit|a|")).toBe(false);
  });
});

describe("whether a page reads the project in view", () => {
  it("is what its list of reads says, for every page", () => {
    for (const kind of reads.PAGES)
      for (const project of ["My App", null]) {
        const c = { project, machine: "pc" };
        const plain = ["tasks", "agents"].every((b) =>
          // the whole of it: a page that takes some items by key does not read the project (pagereads.js isWhole)
          reads
            .readsOf({ kind }, c)
            .some((r: Any) => r.bucket === b && reads.isWhole(r)),
        );
        expect(reads.readsProject({ kind }, c)).toBe(plain);
      }
  });
});
