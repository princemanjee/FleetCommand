// Task P10.SS1.SH1.T230 (the owner's 3 s): a Planet the owner opens has its tasks read next, even while the rest of the plan
// is being read. The poll asks `urgent()` before each read; the reads it returns run ahead of the rest.
import { describe, expect, test } from "bun:test";
import { clientOf, FakeStore } from "./fake-live-store.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const reads: any = await import("../mods/fleet-view/pagereads.js");

function seeded() {
  const s = new FakeStore();
  for (const p of ["P1", "P2", "P3"]) {
    s.put("tasks", `mac.Alpha.${p}`, { id: p, level: "epic", status: "doing" });
    for (let i = 1; i <= 4; i++)
      s.put("tasks", `mac.Alpha.${p}.${p}T${i}`, {
        id: `${p}T${i}`,
        level: "task",
        status: "done",
      });
  }
  return s;
}

describe("a Planet opened while the plan is read", () => {
  test("its tasks are read ahead of the other Planets", async () => {
    const s = seeded();
    const values = new store.LiveValues();
    const client = clientOf(s, values);
    const c = { project: "Alpha", machine: "mac" };
    // The poll asks for the P3 tasks once, after the first read: the owner opened P3 meanwhile.
    let asked = 0;
    const urgent = () => (++asked === 2 ? reads.planetReadsOf(c, "P3") : null);
    const plan = [...reads.planReadsOf(c, values)];
    const r = await client.pollOne(plan, urgent);
    expect(r.ok).toBe(true);
    // The store logs each filter with its bucket's prefix ("$KV.tasks.mac.Alpha.P3.>"): match the end of it.
    const order = s.asked.map((a) => a.filter);
    const at = (end: string) => order.findIndex((f) => f.endsWith(end));
    const first = at("mac.Alpha.P3.>");
    const p1 = at("mac.Alpha.P1.>");
    expect(first).toBeGreaterThan(-1);
    expect(p1 === -1 || first < p1).toBe(true);
    // The P3 tasks are in the window once the poll is done, whole.
    expect(
      values.keys("tasks").filter((k: string) => k.startsWith("mac.Alpha.P3."))
        .length,
    ).toBe(4);
  });

  test("a Planet opened when nothing is read asks for nothing extra", () => {
    const values = new store.LiveValues();
    const c = { project: "Alpha", machine: "mac" };
    expect(reads.planetReadsOf(c, "P2")).toEqual([
      {
        bucket: "tasks",
        filter: "mac.Alpha.P2.>",
        plan: "Alpha",
        machine: "mac",
      },
    ]);
    expect(reads.planetReadsOf({ project: "Alpha" }, "")).toEqual([]);
    expect(values.keys("tasks")).toEqual([]);
  });
});
