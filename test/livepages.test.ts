// Task P26.SS4.SH1.T1: the live values as the shapes the Decisions page and the Dashboard draw from
// (mods/fleet-view/livepages.js): no program, no file, every machine's copy listed, an answer on another machine gone.
import { describe, expect, test } from "bun:test";

// @ts-expect-error plain JS module of the FleetView mod
const pages: any = await import("../mods/fleet-view/livepages.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

const NOW = Date.parse("2026-12-21T10:00:00Z");

function filled() {
  const v = new store.LiveValues();
  v.set("fleet", "mac._.machine", { reachable: true }, 1);
  v.set("fleet", "pc._.machine", { reachable: true }, 1);
  for (const m of ["mac", "pc"]) {
    v.set(
      "spacedocks",
      `${m}.FleetCommand.listing`,
      { name: "FleetCommand", path: `/${m}/fc`, remote: "github.com/x/fc" },
      1,
    );
    v.set("tasks", `${m}.FleetCommand.plan`, { title: "FC" }, 1);
  }
  v.set(
    "decisions",
    "mac.FleetCommand.T1.D1",
    {
      kind: "hold",
      id: "T1.D1",
      prompt: "Ship it?",
      options: [{ text: "Yes" }, { text: "No" }],
      state: "open",
    },
    1,
  );
  v.set(
    "decisions",
    "pc.FleetCommand.T1.D1",
    { kind: "hold", id: "T1.D1", prompt: "Ship it?", state: "open" },
    1,
  );
  return v;
}

describe("liveBearings", () => {
  test("lists every machine's copy, each with its open holds", () => {
    const r = pages.liveBearings(filled(), { here: "mac", now: NOW });
    expect(r.map((b: any) => b.fleet).sort()).toEqual(["local", "pc"]);
    for (const b of r) expect(b.json.decisions[0].holds.length).toBe(1);
    const local = r.find((b: any) => b.fleet === "local");
    expect(local.json.decisions[0].holds[0].options).toEqual(["Yes", "No"]);
  });

  test("an answer pushed from another machine takes the hold off the open list", () => {
    const v = filled();
    v.set(
      "decisions",
      "mac.FleetCommand.T1.D1",
      {
        kind: "hold",
        id: "T1.D1",
        prompt: "Ship it?",
        state: "answered",
        answer: { option: "Yes", at: "2026-12-21T09:59:00Z" },
      },
      2,
    );
    const r = pages.liveBearings(v, { here: "mac", now: NOW });
    const local = r.find((b: any) => b.fleet === "local");
    expect(local.json.decisions).toEqual([]);
    expect(local.json.answered[0].holds[0].option).toBe("Yes");
  });

  test("a deferred hold waits until its day", () => {
    const v = filled();
    v.set(
      "decisions",
      "mac.FleetCommand.T1.D1",
      { kind: "hold", id: "T1.D1", state: "deferred", until: "2026-12-30" },
      2,
    );
    const r = pages.liveBearings(v, { here: "mac", now: NOW });
    const h = r.find((b: any) => b.fleet === "local").json.decisions[0]
      .holds[0];
    expect(h.state).toBe("deferred");
  });
});

describe("liveProjects", () => {
  const build = (planItems: any[]) => ({
    tasks: planItems,
    ships: [],
    spaceStations: [],
  });
  const opts = (v: any, extra = {}) => ({
    here: "mac",
    build,
    slug: (f: string, n: string) => `${f}/${n}`,
    normalizeAgent: (a: any) => a,
    ...extra,
  });

  // Task P30.SS1.SH1.T62: the store gives items in the order they last changed; siblings must not jump about for that.
  test("a plan's items stand in the order of their ids, whatever order the store has them in", () => {
    const v = filled();
    for (const id of ["P10", "P2", "P2.SS1.SH1.T12", "P2.SS1.SH1.T9"])
      v.set(
        "tasks",
        `mac.FleetCommand.${id}`,
        { id, title: id, level: "task", parent: null, status: "todo" },
        1,
      );
    const [p] = pages.liveProjects(v, opts(v));
    const ids = p.planItems.map((x: any) => x.id);
    expect(ids.filter((x: string) => x.startsWith("P"))).toEqual([
      "P2",
      "P2.SS1.SH1.T9",
      "P2.SS1.SH1.T12",
      "P10",
    ]);
  });

  // Task P30.SS1.SH1.T13: every machine of the fleet put its own value for the Mac's agent (terminal "mac/t2p0"), and the
  // Tasks page listed that one agent once per machine (79 agents where fleetctl agent ls has a handful).
  test("an agent another machine echoes (its terminal names the owner) counts once, on the owner", () => {
    const v = filled();
    v.set(
      "agents",
      "mac.FleetCommand.T221",
      {
        task: "T221",
        name: "cmd-t221",
        terminal: "t2p0",
        live: { status: "working" },
      },
      1,
    );
    v.set(
      "agents",
      "pc.FleetCommand.T221",
      { task: "T221", terminal: "mac/t2p0", live: { status: "idle" } },
      1,
    );
    v.set(
      "agents",
      "pc.FleetCommand.T5",
      {
        task: "T5",
        name: "cmd-t5",
        terminal: "t1",
        live: { status: "working" },
      },
      1,
    );
    const r = pages.liveProjects(v, opts(v));
    const names = (slug: string) =>
      r.find((p: any) => p.slug === slug).agents.map((a: any) => a.task);
    expect(names("local/FleetCommand")).toEqual(["T221"]);
    expect(names("pc/FleetCommand")).toEqual(["T5"]);
    const st = pages.liveStatuses(v, { here: "mac" });
    const ids = (f: string) =>
      st
        .find((s: any) => s.fleet === f)
        .list.flatMap((l: any) => l.inFlight.map((x: any) => x.id));
    expect(ids("pc")).toEqual(["T5"]);
    const pc = pages
      .liveTopology(v, { here: "mac" })
      .find((f: any) => f.name === "pc");
    expect(JSON.stringify(pc)).not.toContain("mac/t2p0");
  });

  test("an echo whose owner put no value of its own still counts, once", () => {
    const v = filled();
    v.set(
      "agents",
      "pc.FleetCommand.T9",
      { task: "T9", terminal: "mac/t3", live: { status: "idle" } },
      1,
    );
    const r = pages.liveProjects(v, opts(v));
    expect(
      r
        .find((p: any) => p.slug === "pc/FleetCommand")
        .agents.map((a: any) => a.task),
    ).toEqual(["T9"]);
  });

  test("an echo put by several machines whose owner put nothing counts once, not once per machine", () => {
    const v = filled();
    for (const m of ["pc", "mac"]) {
      v.set(
        "agents",
        `${m}.FleetCommand.first-mate`,
        {
          task: "first-mate",
          terminal: "rog/t33",
          live: { status: "working" },
        },
        1,
      );
    }
    const r = pages.liveProjects(v, opts(v));
    expect(r.flatMap((p: any) => p.agents.map((a: any) => a.task))).toEqual([
      "first-mate",
    ]);
  });

  // The Agents list read "AGENTS 60": a Task's quota record (task, time, quota and nothing else) on each machine was
  // listed as an agent on each machine (review 1, 23 Dec).
  test("a value that is only a Task's quota record is not an agent", () => {
    const v = filled();
    v.set(
      "agents",
      "pc.FleetCommand.T135",
      { task: "T135", at: "2026-12-18T20:55:44Z", quota: { held: false } },
      1,
    );
    v.set(
      "agents",
      "pc.FleetCommand.T5",
      { task: "T5", name: "cmd-t5", class: "claude-code", rank: "build" },
      1,
    );
    const r = pages.liveProjects(v, opts(v));
    expect(
      r
        .find((p: any) => p.slug === "pc/FleetCommand")
        .agents.map((a: any) => a.task),
    ).toEqual(["T5"]);
  });

  test("one project per machine copy, with the remote and folder the listing carries", () => {
    const r = pages.liveProjects(filled(), opts(filled()));
    expect(r.map((p: any) => p.slug).sort()).toEqual([
      "local/FleetCommand",
      "pc/FleetCommand",
    ]);
    expect(r[0].remote).toBe("github.com/x/fc");
  });

  test("a changed spacedock is built again, an unchanged one is not", () => {
    const v = filled();
    const cache = new Map();
    const first = pages.liveProjects(v, opts(v, { cache, dirty: null }));
    const same = pages.liveProjects(v, opts(v, { cache, dirty: new Set() }));
    expect(same[0]).toBe(first[0]);
    const again = pages.liveProjects(
      v,
      opts(v, { cache, dirty: new Set(["FleetCommand"]) }),
    );
    expect(again[0]).not.toBe(first[0]);
  });
});

describe("liveAgentRow", () => {
  test("a report says nothing about a terminal: only the watcher's live status counts", () => {
    const reported = pages.liveAgentRow(
      { name: "a", state: "working", reportAt: "2026-12-21T09:50:00Z" },
      "local",
    );
    expect(reported.liveStatus).toBeNull();
    const live = pages.liveAgentRow(
      { name: "a", state: "idle", live: { status: "working", at: "x" } },
      "local",
    );
    expect(live.liveStatus).toBe("working");
  });
});

describe("LiveValues.revOf", () => {
  test("moves only when a named bucket changes", () => {
    const v = new store.LiveValues();
    const before = v.revOf("decisions");
    v.set("tasks", "mac.X.T1", { id: "T1" }, 1);
    expect(v.revOf("decisions")).toBe(before);
    v.set("decisions", "mac.X.T1.D1", { kind: "hold" }, 1);
    expect(v.revOf("decisions")).not.toBe(before);
  });
});
