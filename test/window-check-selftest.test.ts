// `fleetctl window check` (task P30.SS2.SH1.T1): the check's test of itself, in its small form. The review of the first
// version broke seven pages and six stayed green. Each of those breaks, and an overlap, is put into the record of one
// page of the real window (test/fixtures/window-check-record.json), one at a time: the check must turn red for each.
// The full run does the same on every page it visits.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Capture, Known, PageSpec, Truth } from "../src/window-check.ts";
import { BREAKS, selfTest } from "../src/window-check-breaks.ts";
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
