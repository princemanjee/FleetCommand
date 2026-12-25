// Task P10.SS1.SH1.T230: the values the window dropped while the store was away (its own records replaced them) are read
// again when the store's values come back. The reads after a store drop are incremental; a value dropped locally is
// never re-read unless the reads start over, so the hand-back must ask for the whole store again.
import { describe, expect, test } from "bun:test";

// @ts-expect-error plain JS module of the FleetView mod
const own: any = await import("../mods/fleet-view/ownread.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

const answer = (head: object, lines: unknown[][]) =>
  `${own.OWN_MAGIC}\n${JSON.stringify(head)}\n${lines.map((l) => JSON.stringify(l)).join("\n")}\n`;

describe("own records hand back to the store", () => {
  test("handing back asks the store for everything again", async () => {
    const values = new store.LiveValues();
    // The store held two of this machine's tasks; its records on disk say only the first.
    values.set("tasks", "m.P.t1", { a: 1 });
    values.set("tasks", "m.P.t2", { a: 2 });
    const out = answer(
      { full: true, more: false, machine: "m", view: "P", rev: "1" },
      [["tasks", "m.P.t1", { a: 1 }]],
    );
    let resynced = 0;
    const r = own.createOwnRead({
      values,
      view: () => "P",
      sleep: async () => {},
      id: "w1",
      run: async () => ({ ok: true, out }),
      resync: () => {
        resynced++;
      },
    });
    await r.read();
    // The record that is not on disk is dropped from the window while the store is away.
    expect(values.get("tasks", "m.P.t2")).toBeUndefined();
    expect(resynced).toBe(0);
    // The store is back: its next reads must bring the dropped values back, so the reads start over once.
    r.turn(false);
    expect(resynced).toBe(1);
    // Asking again while it is already back does not start over again.
    r.turn(false);
    expect(resynced).toBe(1);
  });
});
