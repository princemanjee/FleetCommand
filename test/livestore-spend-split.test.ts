// Task P10.SS1.SH1.T224: the PC's failure-log report (`<m>._.waste`) grew to 1.24 MB and the store refused the whole
// put every minute. A spend read over VALUE_LIMIT is now put as a small head and parts, each far under the store's limit;
// the window joins them back (mods/fleet-view/livepages.js spendReadOf).
import { describe, expect, test } from "bun:test";
import {
  type KeyChange,
  SPEND_PART_CHARS,
  spendReadChanges,
  VALUE_LIMIT,
  valueBytes,
} from "../src/livestore-keys.ts";

// @ts-expect-error plain JS module of the FleetView mod
const pages: any = await import("../mods/fleet-view/livepages.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

/** A failure-log report like the PC's: 450 entries of about 2.8 KB, with quotes and non-ASCII in the text. */
function bigWaste(n = 450): { ok: true; json: Record<string, unknown> } {
  const entries = Array.from({ length: n }, (_, i) => ({
    id: `F${i}`,
    date: "2026-12-21",
    project: "FleetCommand",
    title: `Failure ${i} — "quoted" and ünïcode`,
    what_happened: `${"the agent said done before it ran the test. ".repeat(60)}${i}`,
    cause: "no proof",
    cost: "$1.00",
    amount: 1,
    part: "Part 1",
    line: i,
  }));
  return {
    ok: true,
    json: {
      total: n,
      count: n,
      costed: n,
      newest: entries[0],
      entries,
      file: "W:\\x\\FAILURE-LOG.md",
    },
  };
}

type Put = Extract<KeyChange, { op: "put" }>;
const puts = (cs: KeyChange[]) => cs.filter((c): c is Put => c.op === "put");

/** What the store holds after the changes are applied on top of `held`. */
function apply(held: Map<string, unknown>, cs: KeyChange[]): void {
  for (const c of cs)
    if (c.op === "put") held.set(c.key, c.value);
    else if (c.op === "delete") held.delete(c.key);
}

function windowValues(held: Map<string, unknown>) {
  const v = new store.LiveValues();
  for (const [k, x] of held) v.set("spend", k, x, 1);
  return v;
}

describe("a spend read too big for one value", () => {
  test("the PC's 1.24 MB report is split: every value is under VALUE_LIMIT and the head comes last", () => {
    const read = bigWaste();
    expect(valueBytes(read)).toBeGreaterThan(1024 * 1024);
    const cs = spendReadChanges("pc", "waste", read, () => undefined);
    const ps = puts(cs);
    expect(ps.length).toBeGreaterThan(2);
    for (const p of ps) {
      expect(p.bucket).toBe("spend");
      expect(valueBytes(p.value)).toBeLessThan(VALUE_LIMIT);
    }
    // parts first, so a window never sees a head whose parts are not there yet
    expect(ps.at(-1)?.key).toBe("pc._.waste");
    expect(
      ps.slice(0, -1).every((p) => p.key.startsWith("pc._.waste.part.")),
    ).toBe(true);
  });

  test("the window joins the parts back into the report as fleetctl printed it", () => {
    const read = bigWaste();
    const held = new Map<string, unknown>();
    apply(
      held,
      spendReadChanges("pc", "waste", read, () => undefined),
    );
    expect(pages.spendReadOf(windowValues(held), "pc", "waste")).toEqual(read);
  });

  test("a small read stays one value, read as before", () => {
    const read = { ok: true, json: { count: 1, entries: [{ id: "F1" }] } };
    const held = new Map<string, unknown>();
    const cs = spendReadChanges("pc", "waste", read, () => undefined);
    expect(cs).toEqual([
      { bucket: "spend", key: "pc._.waste", op: "put", value: read },
    ]);
    apply(held, cs);
    expect(pages.spendReadOf(windowValues(held), "pc", "waste")).toEqual(read);
  });

  test("the same report again puts nothing", () => {
    const read = bigWaste();
    const held = new Map<string, unknown>();
    apply(
      held,
      spendReadChanges("pc", "waste", read, () => undefined),
    );
    expect(
      spendReadChanges("pc", "waste", bigWaste(), (_b, k) => held.get(k)),
    ).toEqual([]);
  });

  test("a report that shrinks deletes the parts it no longer needs", () => {
    const held = new Map<string, unknown>();
    apply(
      held,
      spendReadChanges("pc", "waste", bigWaste(450), () => undefined),
    );
    const before = [...held.keys()].length;
    apply(
      held,
      spendReadChanges("pc", "waste", bigWaste(120), (_b, k) => held.get(k)),
    );
    expect([...held.keys()].length).toBeLessThan(before);
    expect(pages.spendReadOf(windowValues(held), "pc", "waste")).toEqual(
      bigWaste(120),
    );
    const small = { ok: true, json: { count: 0, entries: [] } };
    apply(
      held,
      spendReadChanges("pc", "waste", small, (_b, k) => held.get(k)),
    );
    expect([...held.keys()]).toEqual(["pc._.waste"]);
    expect(pages.spendReadOf(windowValues(held), "pc", "waste")).toEqual(small);
  });

  test("a head whose parts are missing or from another report reads as not there yet, never as a wrong report", () => {
    const held = new Map<string, unknown>();
    apply(
      held,
      spendReadChanges("pc", "waste", bigWaste(450), () => undefined),
    );
    const missing = new Map(held);
    missing.delete("pc._.waste.part.1");
    expect(pages.spendReadOf(windowValues(missing), "pc", "waste")).toBeNull();
    // new parts arrived, the old head is still there
    const mixed = new Map(held);
    const next = spendReadChanges(
      "pc",
      "waste",
      bigWaste(451),
      () => undefined,
    );
    for (const c of puts(next))
      if (c.key !== "pc._.waste") mixed.set(c.key, c.value);
    expect(pages.spendReadOf(windowValues(mixed), "pc", "waste")).toBeNull();
  });

  test("a part's text is never longer than SPEND_PART_CHARS", () => {
    const cs = puts(
      spendReadChanges("pc", "waste", bigWaste(), () => undefined),
    );
    for (const p of cs.slice(0, -1))
      expect((p.value as { text: string }).text.length).toBeLessThanOrEqual(
        SPEND_PART_CHARS,
      );
  });
});
