// Bug B33: FleetView's Artifacts page showed finished plans as In progress or Not started. A parent the plan
// marks done now stays done (only an open Task added or started after it was completed reopens it), in
// `fleetctl plan list` (rolledStatus, listItems) and in FleetView (rollUpStatuses, the Artifacts tree and map)
// alike. The fixtures are shapes taken from the real plans on the Mac and the PC on 3 Dec 2026.
import { describe, expect, test } from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import {
  listItems,
  type Plan,
  type PlanItem,
  rolledStatus,
} from "../src/plan-store.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is untyped JavaScript
const load = (f: string): Promise<any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);

const it = (
  id: string,
  level: PlanItem["level"],
  parent: string | null,
  status: PlanItem["status"],
  more: Partial<PlanItem> = {},
): PlanItem => ({ id, level, parent, title: id, status, desc: "", ...more });

const T0 = "2026-11-29T02:32:13.504Z";
const DONE_AT = "2026-11-30T09:29:46.418Z";
const LATER = "2026-12-03T13:14:32.666Z";

const items: PlanItem[] = [
  // PC FleetCommand P8: two features finished (one rolled from its Tasks while its own status is still
  // doing, one marked done with Targets under its Tasks) and Linux (P8.SS3), open with no Task at all.
  it("P8", "epic", null, "doing"),
  it("P8.SS1", "feature", "P8", "doing"),
  it("P8.SS1.SH1", "sprint", "P8.SS1", "doing"),
  it("P8.SS1.SH1.T1", "task", "P8.SS1.SH1", "done"),
  it("P8.SS2", "feature", "P8", "done"),
  it("P8.SS2.SH1", "sprint", "P8.SS2", "done"),
  it("P8.SS2.SH1.T2", "task", "P8.SS2.SH1", "done"),
  it("P8.SS2.SH1.T2.TG1", "item", "P8.SS2.SH1.T2", "backlog"),
  it("P8.SS3", "feature", "P8", "doing"),
  // Mac FleetCommand P1 and the PC's "Default epic" P11: parents never moved from backlog, every Task done,
  // decision Tasks (T1.D1) beside the Task they decided.
  it("P11", "epic", null, "backlog", { created: T0 }),
  it("P11.SS1", "feature", "P11", "backlog", { created: T0 }),
  it("P11.SS1.SH1", "sprint", "P11.SS1", "backlog", { created: T0 }),
  it("P11.SS1.SH1.T1", "task", "P11.SS1.SH1", "done", { created: T0 }),
  it("P11.SS1.SH1.T1.D1", "task", "P11.SS1.SH1", "done"),
  // History added as done: an epic imported finished, with no dates, whose placeholder feature and Ship
  // were never touched and whose one leftover Task stayed backlog.
  it("H1", "epic", null, "done"),
  it("H1.SS1", "feature", "H1", "backlog"),
  it("H1.SS2", "feature", "H1", "done"),
  it("H1.SS2.SH1", "sprint", "H1.SS2", "done"),
  it("H1.SS2.SH1.T1", "task", "H1.SS2.SH1", "backlog"),
  // A Ship closed as done while two of its Tasks were left behind as stale (todo and backlog).
  it("S1", "epic", null, "backlog"),
  it("S1.SS1", "feature", "S1", "backlog"),
  it("S1.SS1.SH1", "sprint", "S1.SS1", "done", { completed: DONE_AT }),
  it("S1.SS1.SH1.T1", "task", "S1.SS1.SH1", "done", { created: T0 }),
  it("S1.SS1.SH1.T2", "task", "S1.SS1.SH1", "todo", { created: T0 }),
  it("S1.SS1.SH1.T3", "task", "S1.SS1.SH1", "backlog", { created: T0 }),
  // A Ship closed as done that took a new Task afterwards: that Task reopens it.
  it("R1", "epic", null, "done", { completed: DONE_AT }),
  it("R1.SS1", "feature", "R1", "done", { completed: DONE_AT }),
  it("R1.SS1.SH1", "sprint", "R1.SS1", "done", { completed: DONE_AT }),
  it("R1.SS1.SH1.T1", "task", "R1.SS1.SH1", "done", { created: T0 }),
  it("R1.SS1.SH1.T2", "task", "R1.SS1.SH1", "doing", {
    created: T0,
    started: LATER,
  }),
  it("R2", "epic", null, "done", { completed: DONE_AT }),
  it("R2.SS1", "feature", "R2", "done", { completed: DONE_AT }),
  it("R2.SS1.SH1", "sprint", "R2.SS1", "done", { completed: DONE_AT }),
  it("R2.SS1.SH1.T1", "task", "R2.SS1.SH1", "backlog", { created: LATER }),
  // Mac FleetCommand P2: the Mac's mirror Tasks wait in review, so the plan still says in progress.
  it("P2", "epic", null, "backlog"),
  it("P2.SS1", "feature", "P2", "backlog"),
  it("P2.SS1.SH1", "sprint", "P2.SS1", "backlog"),
  it("P2.SS1.SH1.T1", "task", "P2.SS1.SH1", "done"),
  it("P2.SS1.SH1.T43", "task", "P2.SS1.SH1", "review"),
];
const plan = { items } as unknown as Plan;

const want: Record<string, string> = {
  P8: "doing", // Linux is still open
  "P8.SS1": "done",
  "P8.SS2": "done",
  "P8.SS3": "doing",
  P11: "done",
  "P11.SS1": "done",
  "P11.SS1.SH1": "done",
  H1: "done",
  "H1.SS1": "backlog",
  "H1.SS2": "done",
  "H1.SS2.SH1": "done",
  S1: "done",
  "S1.SS1": "done",
  "S1.SS1.SH1": "done",
  "S1.SS1.SH1.T2": "todo", // a Task keeps its own status
  R1: "doing",
  "R1.SS1": "doing",
  "R1.SS1.SH1": "doing",
  R2: "backlog",
  "R2.SS1.SH1": "backlog",
  P2: "doing",
  "P2.SS1.SH1": "doing",
};

describe("bug B33: a parent the plan marks done shows Done", () => {
  test("fleetctl plan list: rolledStatus and listItems", () => {
    const rows = listItems(plan);
    for (const [id, s] of Object.entries(want)) {
      const item = items.find((i) => i.id === id) as PlanItem;
      expect([id, rolledStatus(plan, item)]).toEqual([id, s]);
      expect([id, rows.find((i) => i.id === id)?.status]).toEqual([id, s]);
    }
  });

  test("FleetView's roll-up agrees with plan list for every item", async () => {
    const m = await load("planmodel.js");
    const rolled: PlanItem[] = m.rollUpStatuses(items);
    const listed = listItems(plan);
    expect(rolled.map((i) => [i.id, i.status])).toEqual(
      listed.map((i) => [i.id, i.status]),
    );
    // Rolling a rolled plan (what plan list --json gives the page) changes nothing.
    expect(m.rollUpStatuses(listed)).toEqual(listed);
  });

  test("the Artifacts tree says Done and the map says Secured", async () => {
    const a = await load("artifacts.js");
    const entry = a.spacedockPlanEntry(
      { name: "FleetCommand", slug: "fc", path: "/x", fleet: "local" },
      items,
    );
    const tree: PlanItem[] = entry.body.tree;
    const byId = new Map(tree.map((x) => [x.id, x]));
    const word = (id: string) => a.rowStatus(byId.get(id))[0];
    for (const id of ["P11", "H1", "S1", "S1.SS1.SH1", "P8.SS1", "P8.SS2"])
      expect([id, word(id)]).toEqual([id, "Done"]);
    for (const id of ["P8", "R1", "P2"])
      expect([id, word(id)]).toEqual([id, "In Progress"]);
    // The Plan tab's words (task P30.SS2.SH4.T5, message 7): this page said "Not started" for its "Backlog".
    expect(word("R2")).toBe("Backlog");
    const tasksUnder = (id: string): PlanItem[] =>
      tree
        .filter((x) => x.parent === id)
        .flatMap((x) => (x.level === "task" ? [x] : tasksUnder(x.id)));
    const state = (id: string) => a.mapSum(byId.get(id), tasksUnder(id)).state;
    // A done epic is secured whatever was left open under it; an open one never is.
    expect(state("H1")).toBe("done");
    expect(state("S1")).toBe("done");
    expect(state("P11")).toBe("done");
    expect(state("P8")).toBe("part"); // every Task done, Linux still open
    expect(state("R1")).toBe("attack");
    expect(state("R2")).toBe("idle");
  });
});
