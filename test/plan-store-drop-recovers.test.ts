// Task P10.SS1.SH1.T230: the store drops while the Plan page reads, and comes back. While it is away the window reads this
// machine's own records, which replace the values the store gave; when the store is back its reads must start over, or
// the values the records replaced are never read again and the page stays on "No project".
import { describe, expect, test } from "bun:test";
import { FakeStore, clientOf } from "./fake-live-store.ts";

// @ts-expect-error plain JS module of the FleetView mod
const own: any = await import("../mods/fleet-view/ownread.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

const TASKS = 30;
const reads = [{ bucket: "tasks", filter: "mac.Alpha.>" }];

function seeded() {
  const s = new FakeStore();
  for (let i = 0; i < TASKS; i++)
    s.put("tasks", `mac.Alpha.T${i}`, { id: `T${i}`, status: "done" });
  return s;
}

describe("the store drops while the plan reads and comes back", () => {
  test("the whole plan is back once the store is, after 10 s away", async () => {
    const s = seeded();
    const values = new store.LiveValues();
    const cursors = new Map();
    const client = clientOf(s, values, cursors);
    // The store gives the plan, then it drops in the middle of the next read.
    expect((await client.pollOne(reads)).ok).toBe(true);
    expect(values.keys("tasks").length).toBe(TASKS);

    // Away for 10 s: the window reads its own records, which hold only one of the tasks, and drops the rest.
    let clock = 0;
    const answer = (lines: unknown[][]) =>
      `${own.OWN_MAGIC}\n${JSON.stringify({ full: true, more: false, machine: "mac", view: "Alpha", rev: "1" })}\n${lines
        .map((l) => JSON.stringify(l))
        .join("\n")}\n`;
    let resyncs = 0;
    const r = own.createOwnRead({
      values,
      view: () => "Alpha",
      now: () => clock,
      sleep: async () => {},
      id: "w1",
      run: async () => ({
        ok: true,
        out: answer([["tasks", "mac.Alpha.T0", { id: "T0", status: "done" }]]),
      }),
      resync: () => {
        resyncs++;
        cursors.clear(); // the reads start over, so every task is asked for again
      },
    });
    await r.read();
    clock += 10_000;
    expect(values.keys("tasks").length).toBe(1);

    // The store is back after 10 s: the window hands back, and the next poll gets the whole plan.
    r.turn(false);
    expect(resyncs).toBe(1);
    const asked = s.asked.length;
    expect((await client.pollOne(reads)).ok).toBe(true);
    expect(values.keys("tasks").length).toBe(TASKS);
    // The read starts again from the first task, not from where the store last left off.
    expect(s.asked.slice(asked)[0]).toMatchObject({
      stream: "KV_tasks",
      from: 1,
    });
  });
});
