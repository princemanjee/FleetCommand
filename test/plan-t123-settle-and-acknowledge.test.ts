// Task P10.SS1.SH1.T123: an Epic's and Feature's status follows its Tasks, stored; the conflict records a fold or a
// merge lists can be acknowledged (kept, hidden, not counted) so they stop piling up, and no item is lost.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planItems, versionFromPlan } from "../scripts/version-from-plan.ts";
import { main } from "../src/cli.ts";
import { commission } from "../src/commission.ts";
import { foldPlan } from "../src/plan-fold.ts";
import { mergePlans, type PlanConflict } from "../src/plan-merge.ts";
import { acknowledgedConflicts } from "../src/plan-share.ts";
import {
  type Plan,
  type PlanItem,
  planPath,
  requirePlan,
  settleStatuses,
} from "../src/plan-store.ts";

setDefaultTimeout(60_000);
const base = realpathSync(mkdtempSync(join(tmpdir(), "fc-t123-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const it = (
  id: string,
  level: PlanItem["level"],
  parent: string | null,
  status: PlanItem["status"],
  title = id,
): PlanItem => ({
  id,
  level,
  parent,
  title,
  status,
  desc: "",
  ...(level === "task" ? { ref: ++refs, priority: "normal", after: [] } : {}),
});
let refs = 0;

/** P1 (stored backlog) and P2 (stored doing), every Task under them done; P3 has an open Task. */
const stale = (): Plan => ({
  title: "t",
  project: "t",
  labels: {
    task: "Task",
    sprint: "Sprint",
    epic: "Epic",
    feature: "Feature",
    item: "Item",
  },
  items: [
    it("P1", "epic", null, "backlog", "Phase A"),
    it("P1.SS1", "feature", "P1", "backlog"),
    it("P1.SS1.SH1", "sprint", "P1.SS1", "backlog"),
    it("P1.SS1.SH1.T1", "task", "P1.SS1.SH1", "done"),
    it("P2", "epic", null, "doing", "Phase B"),
    it("P2.SS1", "feature", "P2", "doing"),
    it("P2.SS1.SH1", "sprint", "P2.SS1", "doing"),
    it("P2.SS1.SH1.T1", "task", "P2.SS1.SH1", "done"),
    it("P3", "epic", null, "backlog", "Phase C"),
    it("P3.SS1", "feature", "P3", "backlog"),
    it("P3.SS1.SH1", "sprint", "P3.SS1", "backlog"),
    it("P3.SS1.SH1.T1", "task", "P3.SS1.SH1", "done"),
    it("P3.SS1.SH1.T2", "task", "P3.SS1.SH1", "todo"),
  ],
});

describe("an Epic's, Feature's and Sprint's status follows its Tasks", () => {
  test("settleStatuses stores what the Tasks give; Tasks stay as they are", () => {
    const r = settleStatuses(stale(), "2026-12-18T00:00:00Z");
    const s = (id: string) => r.plan.items.find((i) => i.id === id)?.status;
    for (const id of [
      "P1",
      "P1.SS1",
      "P1.SS1.SH1",
      "P2",
      "P2.SS1",
      "P2.SS1.SH1",
    ])
      expect(s(id)).toBe("done");
    expect(s("P3")).toBe("doing");
    expect(s("P3.SS1.SH1.T2")).toBe("todo");
    expect(r.changed).toContain("P2");
    expect(r.plan.items.find((i) => i.id === "P2")?.completed).toBe(
      "2026-12-18T00:00:00Z",
    );
    // Run again: nothing changes, the same object comes back.
    const again = settleStatuses(r.plan);
    expect(again.changed).toEqual([]);
    expect(again.plan).toBe(r.plan);
    expect(r.plan.items.length).toBe(stale().items.length);
  });

  test("the version count is the same on the stale plan and the settled one", () => {
    const a = versionFromPlan(planItems(stale())).version;
    const b = versionFromPlan(planItems(settleStatuses(stale()).plan)).version;
    expect(a).toBe("0.2.0");
    expect(b).toBe(a);
  });

  test("a write that changes a Task settles the Epic, Feature and Sprint above it, and no other", async () => {
    const dir = join(base, "write");
    mkdirSync(dir, { recursive: true });
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
    commission(dir, { fleetHome: join(base, "write-home") });
    writeFileSync(planPath(dir), `${JSON.stringify(stale(), null, 1)}\n`);
    const out: string[] = [];
    const code = await main(
      ["plan", "start", "P3.SS1.SH1.T2", "--root", dir],
      (l) => out.push(l),
      (l) => out.push(l),
    );
    expect(code).toBe(0);
    const p = requirePlan(dir);
    const s = (id: string) => p.items.find((i) => i.id === id)?.status;
    expect(s("P3")).toBe("doing");
    expect(s("P3.SS1.SH1")).toBe("doing");
    // P1 and P2 were not above the changed Task: left as stored.
    expect(s("P1")).toBe("backlog");
    expect(s("P2")).toBe("doing");
  });

  test("plan settle writes them; --dry-run writes nothing; a second run changes nothing", async () => {
    const dir = join(base, "settle");
    mkdirSync(dir, { recursive: true });
    spawnSync("git", ["init", "-q", "-b", "main", dir]);
    commission(dir, { fleetHome: join(base, "settle-home") });
    writeFileSync(planPath(dir), `${JSON.stringify(stale(), null, 1)}\n`);
    const run = async (...a: string[]) => {
      const out: string[] = [];
      const code = await main(
        a,
        (l) => out.push(l),
        (l) => out.push(l),
      );
      return { code, out: out.join("\n") };
    };
    const before = readFileSync(planPath(dir), "utf8");
    const dry = await run(
      "plan",
      "settle",
      "--dry-run",
      "--root",
      dir,
      "--json",
    );
    expect(JSON.parse(dry.out).changed).toContain("P1");
    expect(readFileSync(planPath(dir), "utf8")).toBe(before);
    const real = await run("plan", "settle", "--root", dir);
    expect(real.code).toBe(0);
    expect(requirePlan(dir).items.find((i) => i.id === "P1")?.status).toBe(
      "done",
    );
    const after = readFileSync(planPath(dir), "utf8");
    const again = await run("plan", "settle", "--root", dir);
    expect(again.out).toContain("set 0 ");
    expect(readFileSync(planPath(dir), "utf8")).toBe(after);
  });
});

describe("acknowledged conflict records", () => {
  const rec = (
    kind: PlanConflict["kind"],
    id: string,
    other: string,
  ): PlanConflict => ({
    at: "2026-12-16T00:00:00Z",
    on: "windows",
    kind,
    id,
    other,
    line: `${kind} ${id}`,
  });
  const list = [
    rec("renumbered", "P13", "P1"),
    rec("duplicate", "P12", "P3"),
    rec("field", "P9", "x"),
  ];

  test("joins acknowledges duplicates and renumbered only; numbers and all work; nothing is dropped", () => {
    const j = acknowledgedConflicts(list, "joins");
    expect(j.map((c) => c.acknowledged === true)).toEqual([true, true, false]);
    expect(j.length).toBe(3);
    expect(
      acknowledgedConflicts(list, [3]).map((c) => c.acknowledged === true),
    ).toEqual([false, false, true]);
    expect(
      acknowledgedConflicts(list, "all").every((c) => c.acknowledged === true),
    ).toBe(true);
  });

  test("a fold run again after the acknowledgement adds no record and no item", () => {
    const home = {
      ...stale(),
      conflicts: [] as PlanConflict[],
    };
    const mac: Plan = {
      ...stale(),
      items: [
        it("P1", "epic", null, "backlog", "Mac's own P1"),
        it("P4", "epic", null, "backlog", "Mac only"),
      ],
    };
    const first = foldPlan(home, mac, {
      from: "mac",
      machine: "windows",
      now: "t1",
    });
    expect(first.plan.items.some((i) => i.title === "Mac only")).toBe(true);
    expect(first.added.length).toBeGreaterThan(0);
    const acked = {
      ...first.plan,
      conflicts: acknowledgedConflicts(first.plan.conflicts ?? [], "joins"),
    };
    const second = foldPlan(acked, mac, {
      from: "mac",
      machine: "windows",
      now: "t2",
    });
    expect(second.added).toEqual([]);
    expect(second.plan.items.length).toBe(first.plan.items.length);
  });

  test("a merge keeps one record when one side acknowledged it, and the clear of the other side still wins", () => {
    const p = stale();
    const c = rec("duplicate", "P12", "P3");
    const ours = { ...p, conflicts: [{ ...c, acknowledged: true as const }] };
    const theirs = { ...p, conflicts: [c] };
    const m = mergePlans(undefined, ours, theirs, {
      now: "t",
      ours: "a",
      theirs: "b",
    } as never);
    expect(m.plan.conflicts?.length).toBe(1);
    expect(m.plan.conflicts?.[0]?.acknowledged).toBe(true);
    const m2 = mergePlans(undefined, theirs, ours, {
      now: "t",
      ours: "a",
      theirs: "b",
    } as never);
    expect(m2.plan.conflicts?.length).toBe(1);
    expect(m2.plan.conflicts?.[0]?.acknowledged).toBe(true);
  });
});
