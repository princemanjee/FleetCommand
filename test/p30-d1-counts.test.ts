// Task P30.SS2.SH3.T1 (ticket D1): one function for each fact, so no two pages say different numbers.
import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { changeMarks, readMarks } from "../src/mailbox-marks.ts";
import { joinPath, type Platform } from "../src/paths.ts";
import { tryLock } from "../src/publish-lock.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Mod = any;
const load = (f: string): Promise<Mod> =>
  import(
    pathToFileURL(joinPath(p, import.meta.dir, "..", "mods", "fleet-view", f))
      .href
  );
const counts = await load("counts.js");
const dash = await load("dashboard.js");
const spend = await load("spendview.js");
const bugs = await load("bugsview.js");
const mailbox = await load("mailbox.js");

describe("waiting on you", () => {
  it("leaves out the decisions' part while it is old or failed with none", () => {
    expect(counts.decisionsPart({ n: 3 })).toBe(3);
    expect(counts.decisionsPart({ n: 3, failed: true })).toBe(3);
    expect(counts.decisionsPart({ n: 0, failed: true })).toBeUndefined();
    expect(counts.decisionsPart({ n: 2, old: "as of 10:00" })).toBeUndefined();
    expect(counts.decisionsPart(undefined)).toBeUndefined();
    expect(counts.needsYouTotal(1, counts.decisionsPart({ n: 3 }))).toBe(4);
  });
});

describe("degraded", () => {
  it("is a machine with a reason, or one whose row says Degraded", () => {
    expect(counts.isDegraded("upgrade failed", "Online")).toBe(true);
    expect(counts.isDegraded(null, "Degraded")).toBe(true);
    expect(counts.isDegraded(null, "Online")).toBe(false);
    expect(counts.isDegraded("", "Not connected")).toBe(false);
  });
});

describe("a plan's Tasks", () => {
  const PLAN = [
    { id: "P1.SS1.SH1.T1", level: "task", status: "done" },
    // A Task that once waited on an answer is still a Task.
    {
      id: "P1.SS1.SH1.T2",
      level: "task",
      status: "done",
      hold: { state: "answered" },
    },
    // A decision kept in the plan is none, open or answered.
    {
      id: "P1.SS1.SH1.T2.D1",
      level: "task",
      status: "done",
      hold: { state: "answered" },
    },
    {
      id: "P1.SS1.SH1.T1.D1",
      level: "task",
      status: "blocked",
      hold: { state: "open" },
    },
  ];
  it("counts an answered Task and no decision", () => {
    expect(counts.tasksOnly(PLAN).map((x: Mod) => x.id)).toEqual([
      "P1.SS1.SH1.T1",
      "P1.SS1.SH1.T2",
    ]);
  });
  it("puts no decision on the board", () => {
    const { cols } = counts.boardColumnsOf(PLAN, counts.TASK_COLS);
    expect(cols.blocked).toEqual([]);
    expect(cols.done).toHaveLength(2);
    expect(counts.boardFacts(PLAN).quick.blocked).toBe(0);
  });
});

describe("30 days of activity", () => {
  it("counts 88,000 events in short steps, and reads none of them again", async () => {
    let read = 0;
    const stamp = new Date().toISOString();
    const events = Array.from({ length: 88_000 }, () => ({
      get ts() {
        read++;
        return stamp;
      },
    }));
    const steps: number[] = [];
    let last = 0;
    await dash.countEvents([events], async () => {
      steps.push(read - last);
      last = read;
    });
    expect(Math.max(...steps, read - last)).toBeLessThanOrEqual(1000);
    expect(read).toBe(88_000);
    const [series] = dash.activityByProject(
      [{ name: "a", slug: "a", events }],
      30,
      () => -1,
      dash.daysOfEvents,
    );
    expect(series.v[29]).toBe(88_000);
    expect(read).toBe(88_000);
  });
});

describe("bugs header", () => {
  it("does not count a bug being fixed as open", () => {
    expect(
      counts.bugsSummary([
        { state: "open" },
        { state: "fixing" },
        { state: "closed" },
      ]),
    ).toBe("1 open, 1 being fixed · 3 reported");
    expect(counts.bugsSummary([{ state: "open" }])).toBe("1 open · 1 reported");
    expect(typeof bugs.bugsHeader().sub).toBe("string");
  });
});

describe("spend", () => {
  const panel = {
    day: "2026-12-29",
    total: { cost_usd: 2, requests: 4 },
    by: {},
    ships: [],
  };
  it("says spend cannot be read only when no spend is shown", () => {
    expect(spend.spendKicker({ panel: null, err: "x", logs: null })).toBe(
      "Spend cannot be read",
    );
    expect(spend.spendKicker({ panel, err: "mac: x", logs: null })).toBe(
      "Some spend is not read",
    );
    expect(
      spend.spendKicker({
        panel: null,
        err: "x",
        logs: { tokens: 10, costUsd: 1, unpriced: [] },
      }),
    ).toBe("Some spend is not read");
  });
  it("calls only the whole figure today's spend", () => {
    expect(spend.totalHead(panel, { panel })[0]).toBe("Spend today");
    const outside = { costUsd: 3, tokens: 10, unpriced: [] };
    expect(spend.totalHead(panel, { panel, outside })[0]).toBe(
      "Through StarFleet Command today",
    );
  });
  it("says a first figure is not yet the whole while the session logs are read", () => {
    const st = { panel, outsidePending: true };
    expect(spend.spendTile(st).sub).toContain("session logs still being read");
  });
});

describe("mailbox marks", () => {
  const home = () => mkdtempSync(joinPath(p, tmpdir(), "d1-marks-"));
  it("does not write over another writer's marks: it waits its turn", () => {
    const dir = home();
    try {
      const o = { fleetHome: dir };
      changeMarks(["a"], { kind: "done" }, o);
      const release = tryLock(joinPath(p, dir, "mailbox.lock"));
      expect(() =>
        changeMarks(["b"], { kind: "done" }, { ...o, lockMs: 50 }),
      ).toThrow(/busy/);
      release?.();
      changeMarks(["b"], { kind: "done" }, o);
      expect(readMarks(o).done).toEqual(["a", "b"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("keeps a mark the plan home never got on top of the home's marks", () => {
    const got = mailbox.withUnsent(
      { done: ["h", "u"], snooze: { s: "2030-01-01T00:00:00.000Z" } },
      {
        a: { flag: "--done" },
        u: { flag: "--open" },
        s: { flag: "--unsnooze" },
      },
    );
    expect(got.done).toEqual(["h", "a"]);
    expect(got.snooze).toEqual({});
  });
});
