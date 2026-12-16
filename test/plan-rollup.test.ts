// Bug B4: a parent's status follows its Tasks. All done is done, none started is not started
// (backlog), some started is in progress (doing). Both the store (`fleetctl plan list`) and
// FleetView's plan model (Breakdown, Map, Plan, Epics) use the same rule.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  listItems,
  type Plan,
  type PlanItem,
  rolledStatus,
} from "../src/plan-store.ts";

const p = { platform: process.platform as Platform };
const modelFile = joinPath(
  p,
  import.meta.dir,
  "..",
  "mods",
  "fleet-view",
  "planmodel.js",
);

const it = (
  id: string,
  level: PlanItem["level"],
  parent: string | null,
  status: PlanItem["status"],
): PlanItem => ({ id, level, parent, title: id, status, desc: "" });

// The Mac's FleetCommand plan as the bug saw it: every Task done, every parent backlog.
const items: PlanItem[] = [
  it("P1", "epic", null, "backlog"),
  it("P1.SS1", "feature", "P1", "backlog"),
  it("P1.SS1.SH1", "sprint", "P1.SS1", "backlog"),
  it("P1.SS1.SH1.T1", "task", "P1.SS1.SH1", "done"),
  it("P1.SS1.SH1.T2", "task", "P1.SS1.SH1", "done"),
  it("P1.SS1.SH1.T2.TG1", "item", "P1.SS1.SH1.T2", "backlog"),
  it("P2", "epic", null, "backlog"),
  it("P2.SS1", "feature", "P2", "backlog"),
  it("P2.SS1.SH1", "sprint", "P2.SS1", "done"),
  it("P2.SS1.SH1.T1", "task", "P2.SS1.SH1", "done"),
  it("P2.SS1.SH1.T2", "task", "P2.SS1.SH1", "todo"),
  it("P3", "epic", null, "doing"),
  it("P3.SS1", "feature", "P3", "doing"),
  it("P3.SS1.SH1", "sprint", "P3.SS1", "done"),
  it("P3.SS1.SH1.T1", "task", "P3.SS1.SH1", "backlog"),
  it("P3.SS1.SH1.T2", "task", "P3.SS1.SH1", "todo"),
  it("P4", "epic", null, "blocked"), // no tasks: keeps its own status
];
const plan = { items } as unknown as Plan;
const want: Record<string, string> = {
  P1: "done",
  "P1.SS1": "done",
  "P1.SS1.SH1": "done",
  // Bug B33: a Ship the plan marks done stays done though a Task under it was left todo or backlog
  // (no completion time here, so nothing added later can reopen it); its parents roll up done from it.
  P2: "done",
  "P2.SS1": "done",
  "P2.SS1.SH1": "done",
  P3: "done",
  "P3.SS1": "done",
  "P3.SS1.SH1": "done",
  P4: "blocked",
  // Task P10.SS1.SH1.T84: a work item under a done Task reads done.
  "P1.SS1.SH1.T2.TG1": "done",
  "P2.SS1.SH1.T2": "todo",
};

describe("bug B4: parent status rolls up from its tasks", () => {
  test("plan store: rolledStatus and listItems", () => {
    for (const [id, s] of Object.entries(want)) {
      const item = items.find((i) => i.id === id) as PlanItem;
      expect([id, rolledStatus(plan, item)]).toEqual([id, s]);
    }
    const rows = listItems(plan);
    for (const [id, s] of Object.entries(want))
      expect([id, rows.find((i) => i.id === id)?.status]).toEqual([id, s]);
    // --status filters on the status shown.
    expect(
      listItems(plan, { level: "epic", status: "done" }).map((i) => i.id),
    ).toEqual(["P1", "P2", "P3"]);
    // The stored plan is not changed.
    expect(items[0]?.status).toBe("backlog");
  });

  test("FleetView plan model: rollUpStatuses and buildPlanModel", async () => {
    const m = (await import(pathToFileURL(modelFile).href)) as {
      rollUpStatuses: (x: unknown) => PlanItem[];
      buildPlanModel: (
        x: unknown,
        l: unknown,
      ) => { byId: Map<string, PlanItem> };
    };
    const rolled = m.rollUpStatuses(items);
    for (const [id, s] of Object.entries(want))
      expect([id, rolled.find((i) => i.id === id)?.status]).toEqual([id, s]);
    const model = m.buildPlanModel(items, null);
    expect(model.byId.get("P1")?.status).toBe("done");
    expect(model.byId.get("P2.SS1")?.status).toBe("done");
  });
});

// Bug B30: a parent is done only when every child is done, whether or not the child has Tasks. The
// fixture is the one seen on 3 Dec 2026: epic P8 with a done feature (its Tasks all done) and an open
// feature (doing) that has no Tasks at all.
describe("bug B30: a parent is done only when every child is done", () => {
  const b30: PlanItem[] = [
    it("P8", "epic", null, "backlog"),
    it("P8.SS1", "feature", "P8", "done"),
    it("P8.SS1.SH1", "sprint", "P8.SS1", "done"),
    it("P8.SS1.SH1.T1", "task", "P8.SS1.SH1", "done"),
    it("P8.SS3", "feature", "P8", "doing"), // Linux: no Tasks yet
    it("P9", "epic", null, "backlog"),
    it("P9.SS1", "feature", "P9", "done"), // every child done, no Tasks anywhere
    it("P9.SS2", "feature", "P9", "done"),
    it("P10", "epic", null, "backlog"),
    it("P10.SS1", "feature", "P10", "backlog"), // no Tasks, not started
    it("P10.SS2", "feature", "P10", "todo"),
  ];
  const plan = { items: b30 } as unknown as Plan;
  const b30Want: Record<string, string> = {
    P8: "doing",
    "P8.SS1": "done",
    "P8.SS3": "doing",
    P9: "done",
    P10: "backlog", // backlog and todo children: not started
  };

  test("plan store: rolledStatus, listItems and --status done", () => {
    for (const [id, s] of Object.entries(b30Want)) {
      const item = b30.find((i) => i.id === id) as PlanItem;
      expect([id, rolledStatus(plan, item)]).toEqual([id, s]);
    }
    const rows = listItems(plan);
    for (const [id, s] of Object.entries(b30Want))
      expect([id, rows.find((i) => i.id === id)?.status]).toEqual([id, s]);
    expect(
      listItems(plan, { level: "epic", status: "done" }).map((i) => i.id),
    ).toEqual(["P9"]);
  });

  test("FleetView plan model: rollUpStatuses and buildPlanModel", async () => {
    const m = (await import(pathToFileURL(modelFile).href)) as {
      rollUpStatuses: (x: unknown) => PlanItem[];
      buildPlanModel: (
        x: unknown,
        l: unknown,
      ) => { byId: Map<string, PlanItem> };
    };
    const rolled = m.rollUpStatuses(b30);
    for (const [id, s] of Object.entries(b30Want))
      expect([id, rolled.find((i) => i.id === id)?.status]).toEqual([id, s]);
    const model = m.buildPlanModel(b30, null);
    expect(model.byId.get("P8")?.status).toBe("doing");
    expect(model.byId.get("P8.SS3")?.status).toBe("doing");
  });
});
