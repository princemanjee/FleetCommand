// Task P26.SS3.SH1.T2: the store layer of FleetView's live values (mods/fleet-view/livestore-read.js): where the
// values come from (live, last.json, neither), the pages drawn from them, and the list of differences.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFleetSettings } from "../src/fleet-home.ts";
import { parseCheckArgs } from "../src/screen-check.ts";

// @ts-expect-error plain JS module of the FleetView mod
const read: any = await import("../mods/fleet-view/livestore-read.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

function filled() {
  const v = new store.LiveValues();
  v.set(
    "decisions",
    "macos.FleetCommand.T1.D1",
    { kind: "hold", id: "T1.D1", state: "open" },
    1000,
  );
  v.set(
    "decisions",
    "macos.FleetCommand.T1.D2",
    { kind: "hold", id: "T1.D2", answer: "yes" },
    1000,
  );
  v.set(
    "decisions",
    "pc.My_App.T9.D1",
    { kind: "hold", id: "T9.D1", state: "deferred" },
    1000,
  );
  v.set("tasks", "macos.FleetCommand.plan", { title: "FC" }, 1000);
  v.set("tasks", "macos.FleetCommand.T1", { id: "T1", level: "task" }, 1000);
  v.set(
    "tasks",
    "macos.FleetCommand.SS1",
    { id: "SS1", level: "subsprint" },
    1000,
  );
  v.set("tasks", "pc.My_App.T9", { id: "T9" }, 2000);
  v.set("fleet", "macos._.machine", { reachable: true }, 1000);
  v.set("fleet", "pc._.machine", { reachable: true }, 1000);
  return v;
}

describe("where the values come from", () => {
  test("live values win while the connection holds any", () => {
    const live = filled();
    const r = read.readStore({
      live,
      connected: true,
      last: JSON.stringify(new store.LiveValues().toJSON(5)),
    });
    expect(r.source).toBe("live");
    expect(r.stale).toBe(false);
    expect(r.values).toBe(live);
  });

  test("live values after the connection broke are still live, marked stale", () => {
    const r = read.readStore({ live: filled(), connected: false, last: null });
    expect(r.source).toBe("live");
    expect(r.stale).toBe(true);
    expect(r.asOf).toBe(1000);
  });

  test("last.json values when the connection holds nothing", () => {
    const last = JSON.stringify(filled().toJSON(3000));
    const r = read.readStore({
      live: new store.LiveValues(),
      connected: false,
      last,
    });
    expect(r.source).toBe("last");
    expect(r.stale).toBe(true);
    expect(r.asOf).toBe(1000);
    expect(r.values.get("tasks", "pc.My_App.T9")).toEqual({ id: "T9" });
  });

  test("neither: no live values, no file, or a file that is not a last.json", () => {
    for (const last of [
      null,
      "",
      "not json",
      "{}",
      JSON.stringify({ buckets: {} }),
    ]) {
      const r = read.readStore({
        live: new store.LiveValues(),
        connected: false,
        last,
      });
      expect(r.source).toBe("none");
      expect(r.values.size()).toBe(0);
      expect(r.asOf).toBeNull();
    }
    expect(read.readStore().source).toBe("none");
  });

  test("a last.json with a byte order mark reads", () => {
    const r = read.readStore({
      last: `\uFEFF${JSON.stringify(filled().toJSON(1))}`,
    });
    expect(r.source).toBe("last");
  });
});

describe("a page drawn from the values", () => {
  test("decisions: open holds only, this machine as local", () => {
    const p = read.shadowPage("decisions", filled(), "macos");
    expect(p.rows).toEqual(["local|FleetCommand|T1.D1"]);
    expect(p.counts).toEqual({ waiting: 1 });
  });
  test("tasks: task-level items only, the plan's own key left out", () => {
    const p = read.shadowPage("tasks", filled(), "macos");
    expect(p.rows).toEqual(["local|FleetCommand|T1", "pc|My_App|T9"]);
    expect(p.counts).toEqual({ tasks: 2 });
  });
  test("machines: one row per machine", () => {
    const p = read.shadowPage("machines", filled(), "macos");
    expect(p.rows).toEqual(["machine|macos|", "machine|pc|"]);
    expect(p.counts).toEqual({ machines: 2 });
  });
  test("a page not drawn from live values yet is null", () => {
    expect(read.shadowPage("dashboard", filled(), "macos")).toBeNull();
  });
  test("with neither, a page draws nothing", () => {
    const none = read.readStore().values;
    expect(read.shadowPage("tasks", none, "macos")).toEqual({
      counts: { tasks: 0 },
      rows: [],
    });
  });
});

describe("one copy of each project (the plan home's, else this machine's)", () => {
  test("a spacedock both machines hold is shown from the plan home, named by its fleet name", () => {
    const v = new store.LiveValues();
    v.set("tasks", "mac.FC.T1", { id: "T1" }, 1);
    v.set("tasks", "pc.FC.T1", { id: "T1" }, 1);
    v.set("tasks", "mac.Mine.T1", { id: "T1" }, 1);
    v.set("tasks", "pc.Other.T1", { id: "T1" }, 1);
    const p = read.shadowPage("tasks", v, "mac", "pc");
    expect(p.rows).toEqual(["local|Mine|T1", "pc|FC|T1", "pc|Other|T1"]);
    expect(read.shadowPage("tasks", v, "mac", null).rows).toEqual([
      "local|FC|T1",
      "local|Mine|T1",
      "pc|Other|T1",
    ]);
  });
});

describe("the list of differences", () => {
  const live = { counts: { tasks: 1 }, rows: ["local|My_App|T1"] };
  test("the same page has none (a spacedock's name is read as its key token)", () => {
    expect(
      read.diffPage(
        "tasks",
        "all",
        { counts: { tasks: 1 }, rows: ["local|My App|T1"] },
        live,
      ),
    ).toEqual([]);
  });
  test("a count and a row on each side are listed", () => {
    const d = read.diffPage(
      "tasks",
      "all",
      { counts: { tasks: 2 }, rows: ["local|My_App|T1", "local|My_App|T2"] },
      live,
    );
    expect(d).toEqual([
      { page: "tasks", choice: "all", what: "count tasks", today: 2, live: 1 },
      {
        page: "tasks",
        choice: "all",
        what: "row only in today's read",
        row: "local|My_App|T2",
      },
    ]);
    const e = read.diffPage(
      "tasks",
      "all",
      { counts: { tasks: 1 }, rows: [] },
      live,
    );
    expect(e.map((x: { what: string }) => x.what)).toContain(
      "row only in the live values",
    );
  });
});

describe("suspended machines in the fleet settings", () => {
  test("suspended_machines is read, and a bad value is dropped", () => {
    const home = mkdtempSync(join(tmpdir(), "suspended-"));
    try {
      const write = (extra: object) =>
        writeFileSync(
          join(home, "settings.json"),
          JSON.stringify({ schema_version: 1, fleet_name: "x", ...extra }),
        );
      write({ suspended_machines: ["rog"] });
      expect(readFleetSettings(home)?.suspended_machines).toEqual(["rog"]);
      write({ suspended_machines: ["bad name!"] });
      expect(readFleetSettings(home)?.suspended_machines).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("screen check --compare-live --skip", () => {
  test("names the machines left out", () => {
    expect(
      parseCheckArgs(["--here", "--compare-live", "--skip", "rog,x"]),
    ).toMatchObject({ skip: ["rog", "x"] });
  });
});

describe("screen check --compare-live", () => {
  test("goes with --here and not with --via", () => {
    expect(
      parseCheckArgs(["--here", "--compare-live", "--json"]),
    ).toMatchObject({ compareLive: true, here: true });
    expect(parseCheckArgs(["--compare-live"])).toEqual({
      error: "--compare-live goes with --here",
    });
    expect(
      parseCheckArgs(["--here", "--via", "pc", "--compare-live"]),
    ).toHaveProperty("error");
  });
});
