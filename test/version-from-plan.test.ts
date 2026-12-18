import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import {
  describe,
  PLAN_LIST_SPAWN,
  planItems,
  releaseChangelog,
  setPackageVersion,
  versionFromPlan,
} from "../scripts/version-from-plan.ts";

const fixture = JSON.parse(
  readFileSync(
    new URL("./fixtures/version-plan.json", import.meta.url),
    "utf8",
  ),
);

test("MINOR counts finished phase epics, PATCH finished features in the open ones", () => {
  const v = versionFromPlan(planItems(fixture));
  // P1 is done; P2 is open on paper but its only feature has every Task done, so it is finished.
  expect(v.finishedEpics.map((e) => e.id)).toEqual(["P1", "P2"]);
  expect(v.openEpics.map((e) => e.id)).toEqual(["P3"]);
  // P3.SS1 has an open Task; P3.SS3 has no Tasks and is not done.
  expect(v.finishedFeatures.map((f) => f.id)).toEqual(["P3.SS2"]);
  expect(v.version).toBe("0.2.1");
});

test("the standing epics never count, even when done", () => {
  const v = versionFromPlan(planItems(fixture));
  expect(v.standingEpics.map((e) => e.id)).toEqual(["P4", "P5", "P6"]);
  expect(v.finishedEpics.map((e) => e.id)).not.toContain("P5");
});

test("plan list --json (an array) reads the same as an export", () => {
  expect(versionFromPlan(planItems(fixture.items)).version).toBe("0.2.1");
  expect(() => planItems({ nope: 1 })).toThrow("not a plan");
});

test("the printout names the version and what it counted", () => {
  const lines = describe(versionFromPlan(planItems(fixture)));
  expect(lines[0]).toBe("0.2.1");
  expect(lines).toContain("  P3.SS2  On the Mac");
  expect(lines.at(-1)).toBe(
    "not counted: standing epics P4, P5, P6; duplicate epics none",
  );
});

test("--write sets package.json and turns Unreleased into the version and date", () => {
  expect(
    setPackageVersion('{\n  "name": "x",\n  "version": "0.1.0"\n}\n', "0.7.3"),
  ).toBe('{\n  "name": "x",\n  "version": "0.7.3"\n}\n');
  const log = "# Changelog\n\n## Unreleased\n\n- new\n\n## 0.1.0\n\n- old\n";
  expect(releaseChangelog(log, "0.7.3", "2026-12-03")).toBe(
    "# Changelog\n\n## 0.7.3 - 2026-12-03\n\n- new\n\n## 0.1.0\n\n- old\n",
  );
});

test("a changelog already at the version is left alone; one with neither is refused", () => {
  const done = "# Changelog\n\n## 0.7.3 - 2026-12-03\n\n- new\n";
  expect(releaseChangelog(done, "0.7.3", "2026-12-04")).toBe(done);
  expect(() =>
    releaseChangelog("# Changelog\n\n## 0.1.0\n", "0.7.3", "2026-12-03"),
  ).toThrow('no "## Unreleased" heading');
});

test("the plan is read whole even when it prints more than spawnSync's 1 MB default", () => {
  const r = spawnSync(
    process.execPath,
    ["-e", "process.stdout.write('x'.repeat(3 * 1024 * 1024))"],
    PLAN_LIST_SPAWN,
  );
  expect(r.status).toBe(0);
  expect(r.stdout.length).toBe(3 * 1024 * 1024);
});

test("a duplicate epic folded in from another machine's plan is not counted", () => {
  const items = planItems([
    { id: "P1", level: "epic", parent: null, title: "A", status: "done" },
    {
      id: "P2",
      level: "epic",
      parent: null,
      title: "FleetCommand",
      status: "done",
      desc: "Duplicate of the Mac's own plan epic P1, renumbered",
    },
  ]);
  const v = versionFromPlan(items);
  expect(v.version).toBe("0.1.0");
  expect(v.duplicateEpics.map((e) => e.id)).toEqual(["P2"]);
  expect(describe(v).at(-1)).toBe(
    "not counted: standing epics none; duplicate epics P2",
  );
});
