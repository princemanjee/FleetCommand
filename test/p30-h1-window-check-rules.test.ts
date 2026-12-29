// The window check had no rule for two things a machine's page shows: its Network rates, which are live readings, and
// the live store's fixed words on its Services tab. Both stayed "not proven", which fails a whole run.
import { describe, expect, test } from "bun:test";
import { pagesFor, planFacts } from "../src/window-check-pages.ts";

const spec = (id: string) =>
  pagesFor({ project: "shop", agent: "cmd", machine: "box" } as never).find(
    (p) => p.id === id,
  );
const excused = (id: string, word: string) =>
  (spec(id)?.fixed ?? []).some((f) => f.test(word));

describe("what the Tasks board counts", () => {
  const task = (id: string, status: string, priority: string, hold?: object) =>
    ({ id, level: "task", status, priority, hold }) as never;
  const facts = planFacts([
    task("P1.SS1.SH1.T1", "done", "high"),
    task("P1.SS1.SH1.T2", "doing", "high"),
    task("P1.SS1.SH1.T3", "blocked", "normal"),
    task("P1.SS1.SH1.T2.D1", "blocked", "normal", {}),
  ]);

  test("High+ counts the open ones, and a decision is not on the board", () => {
    expect(facts["priority:high+"]).toBe(1);
    expect(facts["status:blocked"]).toBe(1);
  });
});

describe("what a machine's pages show that has no true value", () => {
  test("a Network rate is a live reading", () => {
    expect(excused("machine", "219 KB/s")).toBe(true);
    expect(excused("machine", "1.5 MB/s")).toBe(true);
    expect(excused("machine", "↓ 62 KB/s  ·  ↑ 157 KB/s")).toBe(true);
    expect(excused("machine", "219")).toBe(false);
    expect(excused("machine", "40 GB / 100 GB")).toBe(false);
  });

  test("the live store's own words are the product's", () => {
    expect(
      excused("machine-services", "the live store FleetView reads (epic P26)"),
    ).toBe(true);
    expect(
      excused(
        "machine-services",
        "the live store runs on the Mac in Docker (ADR 0012, D6); it can have a backup",
      ),
    ).toBe(true);
  });
});
