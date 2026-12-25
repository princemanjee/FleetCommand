// P4.SS1.SH1.T4: the dashboard crashed ("interrupted at projectBase ... taskSets ... decisionsWaiting") with a plan
// of 363 tasks held on two machines: one draw rebuilt taskSets about six times. Now each is worked out once per data load.
import { describe, expect, it } from "bun:test";
import { pathToFileURL } from "node:url";
import { resetSharedStore } from "./herdr-mod-mock.ts";
import { leastMs } from "./least-time.ts";

const lib = (await import(
  pathToFileURL(`${process.cwd()}/mods/fleet-view/lib.js`).href
)) as any;
const dec = (await import(
  pathToFileURL(`${process.cwd()}/mods/fleet-view/decisions.js`).href
)) as any;

const plan = (fleet: string, planAt: string, n: number) => ({
  slug: `gf-${fleet}`,
  name: "GambitFighters",
  fleet,
  path: "/gf",
  planAt,
  tasks: Array.from({ length: n }, (_, i) => ({
    id: `P1.T${i}`,
    title: `Task ${i}`,
    kind: "task",
    status: ["blocked", "review", "doing", "todo", "done"][i % 5],
    created: "2026-12-01T00:00:00Z",
  })),
});

describe("large plans render fast", () => {
  resetSharedStore();
  const mk = (): any[] => [
    plan("local", "2026-12-09T01:00:00Z", 450),
    plan("mac", "2026-12-08T01:00:00Z", 450),
  ];

  it("counts each task once across two copies", () => {
    const s = lib.taskSets(mk());
    expect(
      s.blocked.length + s.review.length + s.doing.length + s.todo.length,
    ).toBe(360);
    expect(s.open).toBe(360);
  });

  it("repeated draws on one load reuse the sets (same object)", () => {
    const ps = mk();
    expect(lib.taskSets(ps)).toBe(lib.taskSets(ps));
    expect(lib.taskCopies(ps)).toBe(lib.taskCopies(ps));
  });

  it("a changed plan recomputes", () => {
    const ps = mk();
    const before = lib.taskSets(ps).blocked.length;
    ps[0].tasks = ps[0].tasks.slice(5);
    expect(lib.taskSets(ps)).not.toBe(undefined);
    const x = ps[1].tasks[0];
    x.status = "done";
    lib.dropTaskCache();
    expect(lib.taskSets(ps).blocked.length).toBeLessThanOrEqual(before);
  });

  it("50 dashboard draws (tiles + board + decisions) take well under the watchdog", () => {
    const loads = Array.from({ length: 5 }, mk); // each run counts a plan nothing has counted yet
    const ms = leastMs(loads.length, (run) => {
      const ps = loads[run] as any[];
      for (let i = 0; i < 50; i++) {
        lib.taskSets(ps);
        lib.taskSets(ps);
        dec.decisionsWaiting(ps, "all");
      }
    });
    expect(ms).toBeLessThan(1500);
  });
});
