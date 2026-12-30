// `fleetctl window check` (task P30.SS2.SH1.T1): the check's test of itself, in its small form. The review of the first
// version broke seven pages and six stayed green. Each of those breaks, and an overlap, is put into the record of one
// page of the real window (test/fixtures/window-check-record.json), one at a time: the check must turn red for each.
// The full run does the same on every page it visits.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Capture,
  Finding,
  Known,
  PageSpec,
  Truth,
} from "../src/window-check.ts";
import { BREAKS, selfTest } from "../src/window-check-breaks.ts";
import {
  putFault,
  sawFault,
  WINDOW_FAULTS,
  type WindowFault,
} from "../src/window-check-faults.ts";
import { pagesFor } from "../src/window-check-pages.ts";

const record = JSON.parse(
  readFileSync(
    join(import.meta.dir, "fixtures", "window-check-record.json"),
    "utf8",
  ),
) as { truth: Truth; known: Known; page: string; captures: Capture[] };
const spec = pagesFor({ shop: "sample-shop", here: "sample-mac" }).find(
  (p) => p.id === record.page,
) as PageSpec;

describe("window check: its test of itself", () => {
  test("the reviewer's seven breaks and an overlap are all there", () => {
    expect(BREAKS.map((b) => b.id)).toEqual([
      "wrong-page",
      "never-loads",
      "no-live-store",
      "raw-error",
      "wrong-count",
      "cut-off",
      "old-as-live",
      "wrong-header",
      "overlap",
    ]);
  });

  const results = selfTest(spec, record.captures, record.truth, record.known);
  for (const b of BREAKS)
    test(`the check turns red for: ${b.what}`, () => {
      const r = results.find((x) => x.id === b.id);
      expect(r?.said).not.toContain("could not be put");
      expect(r?.red).toBe(true);
      expect(r?.rule).toBe(b.rule);
    });

  test("a break that cannot be put into a record is said as not tested, never as seen", () => {
    const { head: _head, ...noHead } = spec;
    const r = selfTest(noHead, record.captures, record.truth, record.known);
    const header = r.find((x) => x.id === "wrong-header");
    expect(header?.red).toBe(false);
    expect(header?.said).toContain("could not be put");
  });

  test("a fault the page already has is not counted as the break being seen", () => {
    // The record with the raw error already in it: putting the same break in again says nothing new.
    const raw = BREAKS.find((b) => b.id === "raw-error");
    const broken = record.captures.map((c) => raw?.put(c, spec) ?? c);
    const r = selfTest(spec, broken, record.truth, record.known);
    expect(r.find((x) => x.id === "raw-error")?.red).toBe(false);
  });
});

describe("window check: its test of itself, in the window", () => {
  const mod = join(import.meta.dir, "..", "mods", "fleet-view");
  test("the eight faults of the second review are all there", () => {
    expect(WINDOW_FAULTS.map((f) => f.id)).toEqual([
      "prs-no-rows",
      "text-over-text",
      "cut-no-dots",
      "numbers-contradict",
      "wrong-page",
      "never-loads",
      "raw-error",
      "wrong-count",
      "prs-cut-title",
      "dead-button",
      "dashboard-text-over-text",
    ]);
    // the third review's dead button is put in and expected as not checked: nothing is pressed yet
    expect(WINDOW_FAULTS.filter((f) => f.notChecked).map((f) => f.id)).toEqual([
      "dead-button",
    ]);
  });
  test("each fault has its one place in the code of FleetView, and a row to visit", () => {
    const rows = pagesFor({ shop: "sample-shop", here: "sample-mac" }).map(
      (p) => p.id,
    );
    for (const f of WINDOW_FAULTS) {
      const was = readFileSync(join(mod, f.file), "utf8");
      const now = putFault(was, f);
      expect([f.id, typeof now]).toEqual([f.id, "string"]);
      expect(now).not.toBe(was);
      expect(now as string).toContain(f.put);
      expect(rows).toContain(f.page);
    }
  });
  test("a place that is gone, or there twice, is said and not passed over", () => {
    const f = WINDOW_FAULTS[0] as WindowFault;
    expect(putFault("nothing of it", f)).toEqual({
      no: expect.stringContaining("0 times, not once"),
    });
    expect(putFault(`${f.find} ${f.find}`, f)).toEqual({
      no: expect.stringContaining("2 times, not once"),
    });
  });
  test("a fault is seen only by a red finding of its kind that the page did not have before", () => {
    const f = WINDOW_FAULTS.find((x) => x.id === "raw-error") as WindowFault;
    const red: Finding = {
      rule: "raw error",
      second: 10,
      part: "view clipboard",
      text: "the page shows a raw error: TypeError: undefined is not an object",
    };
    expect(sawFault(f, [], [red])).toEqual(red);
    expect(sawFault(f, [red], [red])).toBeUndefined();
    expect(sawFault(f, [], [{ ...red, level: "unproven" }])).toBeUndefined();
    expect(sawFault(f, [], [{ ...red, rule: "count" }])).toBeUndefined();
  });
});
