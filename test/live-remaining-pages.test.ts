// Task P26.SS4.SH1.T3: Machines, Ship's Log, Topology and Bugs read the live values (mods/fleet-view/livepages.js): no program,
// no file, no other machine. The fan-out refresh starts only where no store is joined (lib.js).
import { describe, expect, test } from "bun:test";
import * as herdrMock from "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
const pages: any = await import("../mods/fleet-view/livepages.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const lib: any = await import("../mods/fleet-view/lib.js");
// @ts-expect-error plain JS module of the FleetView mod
const waste: any = await import("../mods/fleet-view/waste.js");

describe("the fan-out refresh (decisions D4, D7 step 5)", () => {
  test("with a store joined, the fleet-wide refresh starts no program and the Machines page reads memory", async () => {
    lib.liveValues().buckets.clear();
    lib
      .liveValues()
      .set(
        "fleet",
        "mac._.machine",
        { reachable: true, os: "darwin", planHome: { here: true } },
        1,
      );
    lib
      .liveValues()
      .set("fleet", "fc-a._.machine", { reachable: true, os: "linux" }, 1);
    lib.setLivePending(false);
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live", error: null });
    const before = lib.fleetctlStarts();
    const runs = lib.fanoutRuns();
    // An hour of pages asking: every ask is answered from memory.
    for (let i = 0; i < 120; i++) await lib.fleetData({ fresh: i % 10 === 0 });
    const machines = await lib.loadMachines();
    expect(lib.fleetctlStarts()).toBe(before);
    expect(lib.fanoutRuns().started).toBe(runs.started);
    expect(lib.fanoutRuns().spared).toBeGreaterThan(runs.spared);
    expect(machines.map((m: any) => [m.name, m.hostedBox])).toEqual([
      ["mac", false],
      ["fc-a", true],
    ]);
    expect(machines[0].here).toBe(true);
  });
  test("with a store joined, the Spend page's dollars, history, usage and failure log are values: no program on any machine", async () => {
    const v = lib.liveValues();
    v.set(
      "spend",
      "mac._.panel",
      { ok: true, json: { day: "2026-12-21", total: { cost_usd: 2 } } },
      1,
    );
    v.set("spend", "fc-a._.usage", { ok: false, err: "usage: boom" }, 1);
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "live", error: null });
    const before = lib.fleetctlStarts();
    const mine = lib.liveSpendRead("local", "panel");
    expect(mine).toEqual({
      ok: true,
      json: { day: "2026-12-21", total: { cost_usd: 2 } },
      err: "",
    });
    const bad = lib.liveSpendRead("fc-a", "usage");
    expect(bad).toMatchObject({ ok: false, err: "usage: boom" });
    const none = lib.liveSpendRead("pc", "panel");
    expect(none.ok).toBe(false);
    expect(lib.fleetctlStarts()).toBe(before);
  });
  test("with no store joined, the fleet-wide refresh runs as before", async () => {
    lib.setLiveWho({ here: null }); // no join.json: no machine name
    lib.setLiveState({ phase: "off", error: null });
    const runs = lib.fanoutRuns();
    await lib.fleetData({ fresh: true }).catch(() => null);
    expect(lib.fanoutRuns().started).toBeGreaterThan(runs.started);
    expect(lib.fanoutRuns().spared).toBe(runs.spared);
  });
});

function filled() {
  const v = new store.LiveValues();
  v.set(
    "fleet",
    "mac._.machine",
    { reachable: true, os: "darwin", version: "1.0" },
    1,
  );
  v.set("fleet", "pc._.machine", { reachable: false, os: "win32" }, 1);
  v.set("fleet", "fc-a._.machine", { reachable: true, os: "linux" }, 1);
  return v;
}

// Task P30.SS1.SH1.T13: the seven containers showed "Checking" and the Dashboard "2/9 online" with every watcher passing:
// online came from this window's own probes, which a proof window or a stopped store never answers.
describe("liveMachineRows online", () => {
  test("a machine is online when reachable and its watcher passed within 10 minutes of the copy's time", () => {
    const v = new store.LiveValues();
    const asOf = Date.parse("2026-12-23T12:00:00Z");
    const pass = (m: string, at: string, reachable = true) =>
      v.set(
        "fleet",
        `${m}._.machine`,
        { reachable, os: "linux", watcher: { lastPassAt: at } },
        1,
      );
    pass("mac", "2026-12-23T11:58:00Z");
    pass("fc-a", "2026-12-23T11:55:00Z");
    pass("fc-old", "2026-12-21T03:28:00Z");
    pass("fc-cut", "2026-12-23T11:59:00Z", false);
    v.set("fleet", "fc-none._.machine", { reachable: true, os: "linux" }, 1);
    v.asOf = asOf;
    const rows = pages.liveMachineRows(v, { here: "mac" });
    const on = Object.fromEntries(rows.map((r: any) => [r.name, r.online]));
    // Supervisor's review (message 8): a machine whose core is connected is never Offline; with no recent watcher pass it
    // is reachable with no stats.
    expect(on).toEqual({
      mac: true,
      "fc-a": true,
      "fc-old": true,
      "fc-cut": false,
      "fc-none": true,
    });
    const stale = Object.fromEntries(
      rows.map((r: any) => [r.name, r.stale === true]),
    );
    expect(stale).toEqual({
      mac: false,
      "fc-a": false,
      "fc-old": true,
      "fc-cut": false,
      "fc-none": true,
    });
  });

  test("a stale pass's stats are not shown, and the row reads Reachable, never Offline beside core: connected", () => {
    const v = new store.LiveValues();
    v.set(
      "fleet",
      "fc-old._.machine",
      {
        reachable: true,
        os: "linux",
        watcher: { lastPassAt: "2026-12-23T05:00:00Z" },
        stats: { cpu: 3, memory: 40, disk: 20 },
      },
      1,
    );
    v.asOf = Date.parse("2026-12-23T12:00:00Z");
    const [row] = pages.liveMachineRows(v, { here: "mac" });
    expect(row.state).toBe("connected");
    expect(row.stats).toBeUndefined();
    expect(lib.machineOnline(row, {})).toBe(true);
    expect(lib.vmHealth(null, row)[0]).toBe("Reachable");
  });

  // The PC's proof window (run 10): its own probe of the containers failed, so every row said Offline beside "core:
  // connected" while the count said 9 online. The copy's word wins over this window's probe.
  test("a failed probe of this window does not make a connected machine Offline", () => {
    const m = { name: "fc-a", online: true, stale: true, state: "connected" };
    expect(lib.vmHealth({ ok: false }, m)[0]).toBe("Reachable");
    expect(lib.vmHealth({ ok: false }, { ...m, stale: false })[0]).toBe(
      "Online",
    );
    expect(lib.vmHealth({ ok: false }, { ...m, online: false })[0]).toBe(
      "Not connected",
    );
    expect(lib.vmHealth({ ok: true, cpu: 95, ram: 10, disk: 10 }, m)[0]).toBe(
      "Degraded",
    );
  });

  test("the Machines page and the online count read it", () => {
    expect(lib.machineOnline({ name: "fc-a", online: true }, {})).toBe(true);
    expect(lib.machineOnline({ name: "fc-a", online: false }, {})).toBe(false);
    expect(lib.vmHealth(null, { name: "fc-a", online: true })[0]).toBe(
      "Online",
    );
    expect(lib.vmHealth(null, { name: "fc-a", online: false })[0]).toBe(
      "Not connected",
    );
  });
});

describe("liveBugs", () => {
  test("a bug's state comes from its Task, as `bug list` gives it", () => {
    const v = filled();
    v.set(
      "bugs",
      "mac.FleetCommand.B1",
      {
        id: "B1",
        project: "FleetCommand",
        title: "x",
        task: "P1.T1",
        created: "2026-12-01",
      },
      1,
    );
    v.set(
      "bugs",
      "mac.FleetCommand.B2",
      {
        id: "B2",
        project: "FleetCommand",
        title: "y",
        task: "P1.T2",
        created: "2026-12-02",
      },
      1,
    );
    v.set(
      "bugs",
      "mac.FleetCommand.B3",
      {
        id: "B3",
        project: "FleetCommand",
        title: "z",
        task: "P1.T9",
        created: "2026-12-03",
      },
      1,
    );
    v.set(
      "tasks",
      "mac.FleetCommand.P1.T1",
      { id: "P1.T1", title: "Fix B1", status: "done", completed: "2026-12-05" },
      1,
    );
    v.set(
      "tasks",
      "mac.FleetCommand.P1.T2",
      { id: "P1.T2", title: "Fix B2", status: "doing" },
      1,
    );
    const out = pages.liveBugs(v, { here: "mac" });
    const mac = out.find((x: any) => x.fleet === "local");
    const by = Object.fromEntries(mac.json.bugs.map((b: any) => [b.id, b]));
    expect(by.B1).toMatchObject({
      state: "closed",
      closed: "2026-12-05",
      task_status: "done",
      task_title: "Fix B1",
    });
    expect(by.B2).toMatchObject({ state: "fixing", closed: null });
    expect(by.B3).toMatchObject({
      state: "open",
      task_status: "missing",
      task_title: null,
    });
  });
  test("every known machine answers; an unreachable one says so", () => {
    const out = pages.liveBugs(filled(), { here: "mac" });
    expect(out.map((x: any) => x.fleet).sort()).toEqual([
      "fc-a",
      "local",
      "pc",
    ]);
    const pc = out.find((x: any) => x.fleet === "pc");
    expect(pc.ok).toBe(false);
    expect(out.find((x: any) => x.fleet === "local").ok).toBe(true);
  });
});

describe("liveShipsLog", () => {
  test("lines of one spacedock become entries and a rank tree", () => {
    const v = filled();
    v.set(
      "log",
      "mac.FleetCommand.r1",
      {
        id: "r1",
        ts: "2026-12-01T10:00:00Z",
        kind: "message.say",
        from: "ty",
        to: "P1.SS1.SH1.T1",
        text: "go",
      },
      1,
    );
    v.set(
      "log",
      "mac.FleetCommand.r2",
      {
        id: "r2",
        ts: "2026-12-01T10:05:00Z",
        kind: "ship.report",
        from: "cmd-P1.SS1.SH1.T1",
        state: "working",
        text: "on it",
      },
      1,
    );
    v.set(
      "log",
      "mac.FleetCommand.r3",
      {
        id: "r3",
        ts: "2026-12-01T10:06:00Z",
        kind: "supervisor.nudge",
        task: "P1.SS1.SH1.T1",
        text: "quiet 10 min",
      },
      1,
    );
    v.set(
      "log",
      "mac.Other.r4",
      {
        id: "r4",
        ts: "2026-12-01T10:07:00Z",
        kind: "message.say",
        from: "a",
        to: "b",
        text: "hi",
      },
      1,
    );
    const logs = pages.liveShipsLog(v, { here: "mac" });
    const fc = logs.find(
      (l: any) => l.fleet === "local" && l.spacedock === "FleetCommand",
    );
    expect(
      fc.log.entries.map((e: any) => [e.id, e.kind, e.from, e.to]),
    ).toEqual([
      ["r1", "say", "admiral", "P1.SS1.SH1.T1"],
      ["r2", "report", "P1.SS1.SH1.T1", "first-mate"],
      ["r3", "supervisor", "first-mate", "P1.SS1.SH1.T1"],
    ]);
    expect(fc.log.entries[2]).toMatchObject({
      action: "nudge",
      task: "P1.SS1.SH1.T1",
    });
    const ids = fc.log.nodes.map((n: any) => n.id);
    expect(ids).toContain("admiral");
    expect(ids).toContain("first-mate");
    expect(
      fc.log.nodes.find((n: any) => n.id === "P1.SS1.SH1.T1"),
    ).toMatchObject({ rank: "commander", parent: "first-mate", count: 3 });
    expect(logs.find((l: any) => l.spacedock === "Other")).toBeTruthy();
  });

  // Task P33.SS1.SH2.T5: a moved ticket keeps its id, so the id does not say whose Captain its agent answers to.
  test("the Commander of a moved ticket reports to the Captain of the Ship it is in now", () => {
    const v = filled();
    const put = (bucket: string, id: string, value: object) =>
      v.set(bucket, `mac.FleetCommand.${id}`, value, 1);
    const say = (id: string, from: string) =>
      put("log", id, {
        id,
        ts: "2026-12-31T10:00:00Z",
        kind: "ship.report",
        from,
        text: "on it",
      });
    put("tasks", "P1.SS1.SH1.T8", {
      id: "P1.SS1.SH1.T8",
      level: "task",
      parent: "P2.SS1.SH1",
    });
    for (const [i, from] of [
      "captain-P1.SS1.SH1",
      "captain-P2.SS1.SH1",
      "cmd-P1.SS1.SH1.T8",
      "cmd-P1.SS1.SH1.T9", // no value of it here: its id says it
    ].entries())
      say(`m${i}`, from);
    const fc = pages
      .liveShipsLog(v, { here: "mac" })
      .find((l: any) => l.spacedock === "FleetCommand");
    const parent = (id: string) =>
      fc.log.nodes.find((x: any) => x.id === id).parent;
    expect(parent("P1.SS1.SH1.T8")).toBe("captain-P2.SS1.SH1");
    expect(parent("P1.SS1.SH1.T9")).toBe("captain-P1.SS1.SH1");
    expect(fc.log.entries.find((e: any) => e.id === "m2").to).toBe(
      "captain-P2.SS1.SH1",
    );
  });
});

describe("liveTopology", () => {
  test("each machine is a fleet with its spacedocks, ships and agents by rank", () => {
    const v = filled();
    v.set(
      "spacedocks",
      "mac.FleetCommand.listing",
      {
        name: "FleetCommand",
        path: "/x/fc",
        ships: [
          {
            id: "P1.SS1.SH1",
            status: "doing",
            branch: "b",
            commanding_officer: { rank: "commander", task: "P1.SS1.SH1.T1" },
          },
        ],
      },
      1,
    );
    v.set(
      "agents",
      "mac.FleetCommand.first-mate",
      {
        task: "first-mate",
        name: "first-mate",
        rank: "first-mate",
        terminal: "t1",
        live: { status: "working" },
      },
      1,
    );
    v.set(
      "agents",
      "mac.FleetCommand.P1.SS1.SH1.T1",
      {
        task: "P1.SS1.SH1.T1",
        name: "P1.SS1.SH1.T1",
        rank: "commander",
        ship: "P1.SS1.SH1",
        terminal: "t2",
        live: { status: "idle" },
      },
      1,
    );
    v.set(
      "agents",
      "mac.FleetCommand.P1.SS1.SH1.T1.TG1",
      {
        task: "P1.SS1.SH1.T1.TG1",
        rank: "fighter",
        ship: "P1.SS1.SH1",
        terminal: "t3",
        live: { status: "working" },
      },
      1,
    );
    v.set(
      "agents",
      "mac.FleetCommand.P1.SS1.SH1.T2",
      {
        task: "P1.SS1.SH1.T2",
        rank: "commander",
        ship: "P1.SS1.SH1",
        gone: { at: "x" },
      },
      1,
    );
    const fleets = pages.liveTopology(v, { here: "mac" });
    const local = fleets.find((f: any) => f.name === "local");
    expect(local).toMatchObject({ local: true, reachable: true });
    expect(local.first_mate).toMatchObject({ address: "t1", state: "working" });
    const sd = local.spacedocks[0];
    expect(sd.name).toBe("FleetCommand");
    expect(sd.ships[0].commanders.map((a: any) => a.address)).toEqual(["t2"]);
    expect(sd.ships[0].fighters.map((a: any) => a.address)).toEqual(["t3"]);
    expect(local.counts).toEqual({
      spacedocks: 1,
      ships: 1,
      captains: 0,
      commanders: 1,
      fighters: 1,
    });
    expect(fleets.find((f: any) => f.name === "pc")).toMatchObject({
      reachable: false,
    });
  });

  test("the agents of a moved ticket are under the Ship it is in now", () => {
    const v = filled();
    const put = (bucket: string, id: string, value: object) =>
      v.set(bucket, `mac.FleetCommand.${id}`, value, 1);
    const ship = (id: string) => ({ id, status: "doing", branch: "b" });
    put("spacedocks", "listing", {
      name: "FleetCommand",
      path: "/x/fc",
      ships: [ship("P1.SS1.SH1"), ship("P2.SS1.SH1")],
    });
    const task = "P1.SS1.SH1.T8";
    put("tasks", task, { id: task, level: "task", parent: "P2.SS1.SH1" });
    put("tasks", `${task}.TG1`, {
      id: `${task}.TG1`,
      level: "item",
      parent: task,
    });
    for (const [id, rank, terminal] of [
      [task, "commander", "t8"],
      [`${task}.TG1`, "fighter", "t9"],
    ] as const)
      put("agents", id, {
        task: id,
        rank,
        ship: "P1.SS1.SH1",
        terminal,
        live: { status: "working" },
      });
    const local = pages
      .liveTopology(v, { here: "mac" })
      .find((f: any) => f.name === "local");
    expect(
      local.spacedocks[0].ships.map((s: any) => [
        s.id,
        [...s.commanders, ...s.fighters].map((a: any) => a.address),
      ]),
    ).toEqual([
      ["P1.SS1.SH1", []],
      ["P2.SS1.SH1", ["t8", "t9"]],
    ]);
  });
});

// Task P30.SS1.SH1.T13 (review 1): the Mac's Dashboard read "Dollars wasted — no failure log on this machine" while the
// copy held the PC's report (the log is on the PC): its one read came before the PC's 80-part report was in, and it read
// again only hours later. The tile works it out from the copy each time the spend values change.
// The PC's proof window (run 10): the Dashboard's first load was ended by the runtime's limit in liveEvents (a new object
// and a new date text for each of 39,000 records) and in the past-ship pass over every project at once.
describe("the Dashboard's live load stays short", () => {
  test("liveEvents makes one record per day, shared by that day's count", () => {
    const v = new store.LiveValues();
    v.set(
      "spacedocks",
      "mac.FleetCommand.activity",
      {
        days: {
          "2026-12-22": { task: 3000, chat: 2000 },
          "2026-12-23": { task: 1 },
        },
      },
      1,
    );
    const now = Date.parse("2026-12-30T00:00:00Z");
    const ev = pages.liveEvents(
      v,
      { here: "mac", now },
      { name: "FleetCommand" },
    );
    expect(ev).toHaveLength(5001);
    expect(ev[0]).toBe(ev[4999]);
    expect(ev[0].ts).toBe("2026-12-22T12:00:00.000Z");
    expect(ev[5000].ts).toBe("2026-12-23T12:00:00.000Z");
  });
  test("records of a UTC day whose noon is still to come are of now, not of tomorrow", () => {
    const v = new store.LiveValues();
    v.set(
      "spacedocks",
      "mac.FleetCommand.activity",
      { days: { "2026-12-29": { task: 2 } } },
      1,
    );
    // 21:00 of 28 December in Chicago.
    const now = Date.parse("2026-12-29T03:00:00Z");
    const ev = pages.liveEvents(
      v,
      { here: "mac", now },
      { name: "FleetCommand" },
    );
    expect(ev.map((e: { ts: string }) => e.ts)).toEqual([
      "2026-12-29T03:00:00.000Z",
      "2026-12-29T03:00:00.000Z",
    ]);
  });
  // The PC's windows froze at 15:40 (main's too: "could not be re-rendered; interrupted"): stripPast looked up each
  // agent with a fresh index, so every agent read the window's agent, terminal and space lists again.
  test("leaving out past ships reads the window's lists once per pass, not once per agent", () => {
    const mock: any = herdrMock;
    mock.setAgentsList([]);
    mock.setTerminalsList([]);
    mock.setSpacesList([]);
    const p = {
      slug: "fc",
      name: "FleetCommand",
      agents: Array.from({ length: 20 }, (_, i) => ({ name: `cmd-t${i}` })),
      tasks: [],
    };
    const before = { ...mock.herdrReads };
    lib.stripPast(p);
    expect(mock.herdrReads.agents - before.agents).toBeLessThanOrEqual(1);
    expect(mock.herdrReads.spaces - before.spaces).toBeLessThanOrEqual(1);
    expect(mock.herdrReads.terminals - before.terminals).toBeLessThanOrEqual(1);
  });
  // The PC's window (15:50): each store batch ran liveSync, which made a key for every answered decision (2,280) to
  // clear answers held up here, and was cut off; the window then said the store stopped answering. Only answers made
  // here (few, usually none) need that check.
  test("a store batch checks only the answers made here, not every answered decision", async () => {
    const src = await Bun.file(
      new URL("../mods/fleet-view/decisions.js", import.meta.url),
    ).text();
    const body = src.slice(
      src.indexOf("export function liveSync"),
      src.indexOf("export async function loadDecisions"),
    );
    expect(body).toContain("if (G.done.size)");
    expect(body).not.toMatch(
      /for \(const r of G\.raw\) for \(const x of r\.items \?\? \[\]\) if \(x\.answer\) G\.done\.delete/,
    );
  });
  test("the projects with past ships left out come in slices, the same as in one step", async () => {
    let pauses = 0;
    const sliced = await lib.listAllProjectsLiveSliced(async () => {
      pauses++;
    }, 0);
    expect(sliced).toEqual(lib.listAllProjectsLive());
    expect(pauses).toBeGreaterThanOrEqual(0);
  });
});

describe("liveWaste", () => {
  const rep = (file: string | null, total = 0) => ({
    ok: true,
    json: {
      total,
      count: total ? 3 : 0,
      entries: [],
      file,
      note: file ? undefined : "no failure log on this machine",
    },
  });
  test("this machine's report when it holds the log, else the first other machine's that does, saying whose", () => {
    const v = new store.LiveValues();
    v.set("spend", "mac._.waste", rep(null), 1);
    v.set("spend", "fc-a._.waste", rep(null), 1);
    v.set("spend", "pc._.waste", rep("W:/log.md", 12.5), 1);
    expect(pages.liveWaste(v, "mac")).toMatchObject({
      total: 12.5,
      fleet: "pc",
    });
    expect(pages.liveWaste(v, "pc")).toMatchObject({ total: 12.5 });
    expect(pages.liveWaste(v, "pc").fleet).toBeUndefined();
  });
  // Supervisor's review (message 8): the tile showed $223,911.23 (the sum of entries) beside the log's $18,628.22.
  test("the tile shows the log's own running total, never the sum of its entries", async () => {
    const report = (extra: object) => ({
      rep: {
        total: 223911.23,
        count: 706,
        newest: null,
        entries: [],
        file: "W:/log.md",
        ...extra,
      },
    });
    expect(waste.wasteTile(report({ logTotal: 18631.22 })).value).toBe(
      "$18,631.22",
    );
    // A report from an older fleetctl carries no running total: none is shown rather than the sum.
    const old = waste.wasteTile(report({}));
    expect(old.value).toBe("—");
    expect(old.sub).toContain("running total");
    const none = waste.wasteTile(report({ logTotal: null }));
    expect(none.value).toBe("—");
    expect(none.sub).toContain("no running total");
  });
  test("no machine holds a log: this machine's own report says so; no report read yet: null", () => {
    const v = new store.LiveValues();
    expect(pages.liveWaste(v, "mac")).toBeNull();
    v.set("spend", "mac._.waste", rep(null), 1);
    expect(pages.liveWaste(v, "mac")).toMatchObject({ file: null });
  });
});
