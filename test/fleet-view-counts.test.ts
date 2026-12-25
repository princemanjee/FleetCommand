// Plan task 140: one way of counting, dotted task ids and no HyperView leftovers in the fleet-view mod.
// The same on macOS and Windows: bun test test/fleet-view-counts.test.ts
import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
const screens = () => readdirSync(modDir).filter((f) => f.endsWith(".js"));

const counts: any = await import(
  pathToFileURL(joinPath(p, modDir, "counts.js")).href
);

const task = (id: string, status: string, extra: object = {}) => ({
  id,
  ref: Number(/(\d+)$/.exec(id)?.[1]),
  status,
  kind: "task",
  ...extra,
});
const planet = (id: string, status = "todo") =>
  task(id, status, { kind: "epic", level: "epic" });

describe("V21 counts", () => {
  const tasks = [
    ...Array.from({ length: 9 }, (_, i) =>
      task(`P1.SS1.SH1.T${i + 1}`, i === 0 ? "done" : "todo"),
    ),
    planet("P1"),
    planet("P2"),
  ];
  it("open tasks leave Planets out, in every screen", () => {
    expect(counts.openTaskCount(tasks)).toBe(8);
    expect(counts.openPlanetCount(tasks)).toBe(2);
    // The Overview draws what taskCounts() says (its numbers: test/t64-slow-store.test.ts).
    expect(src("workspace.js")).toContain("taskCounts(p.tasks)");
    expect(src("workspace.js")).toContain("openTaskCount(list)");
    expect(src("sidebar.js")).toContain("openTaskCount(full.tasks)");
    expect(src("workspace.js")).not.toContain(
      'p.tasks.filter((x) => x.status !== "done").length',
    );
  });
  it("needs-you and blocked/review ignore snoozed, done and answered items", () => {
    const items = [
      { id: "a", kind: "ask" },
      { id: "b", kind: "ask" },
      { id: "c", kind: "msg", auto: true },
      { id: "t1", kind: "task", status: "blocked" },
      { id: "t2", kind: "task", status: "review" },
      { id: "t3", kind: "task", status: "blocked" },
    ];
    const inactive = new Set(["b", "t3"]);
    // Task P30.SS1.SH1.T27: only what somebody asked waits on the owner; a Task blocked or in review is counted apart.
    expect(counts.needsYouCount(items, inactive)).toBe(1);
    expect(counts.blockedReviewCounts(items, inactive)).toEqual({
      blocked: 1,
      review: 1,
    });
    const dash = src("dashboard.js");
    expect(dash).toContain("blockedReviewCounts(mb.items, mb.done)");
    expect(dash).not.toContain('X.tasks.filter((x) => x.status === "blocked")');
  });
  it("counts each fleet-wide agent once, not once per spacedock", () => {
    const a = [{ name: "x" }, { name: "y" }];
    const projects = [{ agents: a }, { agents: a }, { agents: a }];
    expect(counts.agentCount(projects)).toBe(2);
    expect(src("dashboard.js")).not.toContain("n + p.agents.length");
  });
});

describe("V22 dotted task ids", () => {
  it("orders by ref, then by the id as a string with numeric parts", () => {
    const list = [
      task("P1.SS1.SH1.T10", "todo"),
      task("P1.SS1.SH1.T2", "todo"),
      { id: "P1.SS1.SH1.T3", status: "todo" },
      { id: "P1.SS1.SH1.T1", status: "todo" },
    ];
    expect([...list].sort(counts.compareTasks).map((x) => x.id)).toEqual([
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T2",
      "P1.SS1.SH1.T3",
      "P1.SS1.SH1.T10",
    ]);
    expect(counts.compareIds("P1.SS1.SH1.T2", "P1.SS1.SH1.T10")).toBeLessThan(
      0,
    );
    expect(
      Number.isNaN(counts.compareTasks({ id: "A.T1" }, { id: "A.T1" })),
    ).toBe(false);
  });
  it("the search finds a task by dotted id, #id or short ref", () => {
    const x = task("P1.SS1.SH1.T1", "todo");
    for (const q of ["p1.ss1.sh1.t1", "#p1.ss1.sh1.t1", "1", "#1"]) {
      const id = counts.idQuery(q);
      expect(id).not.toBeNull();
      expect(counts.matchesId(x, id)).toBe(true);
    }
    expect(counts.idQuery("fix the login")).toBeNull();
  });
  it("no screen compares ids as numbers", () => {
    for (const f of screens()) {
      const text = src(f);
      expect(text).not.toContain("Number(a.id) - Number(b.id)");
      expect(text).not.toContain("(a.id ?? 0) - (b.id ?? 0)");
    }
    expect(src("workspace.js")).not.toContain("/^#?\\d+$/.test(q)");
  });
});

describe("V23 HyperView leftovers", () => {
  it("the engine script is gone and nothing in the tree reads it", () => {
    expect(existsSync(joinPath(p, modDir, "hp.ps1"))).toBe(false);
    for (const f of screens()) {
      const text = src(f);
      expect(text).not.toContain("hp.ps1");
      expect(text).not.toContain("~/.herdr/trash");
      expect(text).not.toContain("ensureInstalled");
      expect(text).not.toContain('hp(["install"])');
    }
  });
});
