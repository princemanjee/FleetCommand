// Task P30.SS1.SH1.T32, message 0001: the live store was back at 16:17 on 24 Dec. Tasks still listed an agent of this machine that had
// ended 13 hours before, from another machine's old word, and a notice said "63 new items need you" with nothing open.
import { describe, expect, test } from "bun:test";
import "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const pages: any = await import("../mods/fleet-view/livepages.js");
// @ts-expect-error plain JS module of the FleetView mod
const tasks: any = await import("../mods/fleet-view/tasksmodel.js");
// @ts-expect-error plain JS module of the FleetView mod
const notifier: any = await import("../mods/fleet-view/notifier.js");

const NOW = Date.parse("2026-12-24T22:21:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();
const HOUR = 3600_000;

describe("an ended agent leaves the list", () => {
  const working = { status: "working", at: iso(NOW - 13 * HOUR) };
  const echo = (task: string, owner: string) => ({
    task: `${task}@${owner}`,
    terminal: `${owner}/t1`,
    live: working,
  });
  /** This machine (pc), the Mac and a container on it, each with project FC; `pc` runs P1.T1 only. */
  const fleet = () => {
    const v = new store.LiveValues();
    for (const m of ["pc", "mac", "fc-debian"]) {
      v.set("fleet", `${m}._.machine`, { reachable: true });
      v.set("spacedocks", `${m}.FC.listing`, { name: "FC", path: `/${m}/FC` });
      v.set("spacedocks", `${m}.FC.summary`, { tasks: [], agents: {} });
    }
    v.set("spacedocks", "pc.FC.summary", {
      tasks: [],
      agents: { "P1.T1": { task: "P1.T1", terminal: "t2", live: working } },
    });
    return v;
  };
  const listed = (v: any, o: object = {}, inView: string | null = null) => {
    const list = pages.liveProjects(pages.pageValues(v, inView, o), {
      here: "pc",
      slug: (f: string, n: string) => `${f}:${n}`,
      normalizeAgent: (a: any) => a,
      build: (planItems: any) => ({ planItems }),
    });
    return tasks
      .livePage(list, { inView: "FC" })
      .agents.map((a: any) => a.task)
      .sort();
  };

  test("another machine's old word does not bring it back, whether its project is loaded or not", () => {
    const v = fleet();
    v.set("spacedocks", "fc-debian.FC.summary", {
      tasks: [],
      agents: {
        "P1.T27_pc": echo("P1.T27", "pc"),
        "P1.T1_pc": echo("P1.T1", "pc"),
      },
    });
    expect(listed(v)).toEqual(["P1.T1"]);
    v.set("agents", "pc.FC.P1.T27", {
      task: "P1.T27",
      name: "x",
      gone: { at: iso(NOW - 13 * HOUR) },
    });
    v.set("agents", "pc.FC.P1.T1", {
      task: "P1.T1",
      terminal: "t2",
      live: working,
    });
    expect(listed(v, {}, "pc.FC")).toEqual(["P1.T1"]);
  });

  test("an agent on a machine that puts nothing itself still counts, once", () => {
    const v = fleet();
    for (const m of ["mac", "fc-debian"])
      v.set("spacedocks", `${m}.FC.summary`, {
        tasks: [],
        agents: { "P1.T5_rog": echo("P1.T5", "rog") },
      });
    expect(listed(v)).toEqual(["P1.T1", "P1.T5@rog"]);
  });

  test("with the store away only what this machine's core lists now counts, also on another machine", () => {
    const v = fleet();
    v.set("spacedocks", "mac.FC.summary", {
      tasks: [],
      agents: {
        "P1.T7": { task: "P1.T7", terminal: "t7", live: working }, // runs still
        "P1.T8": { task: "P1.T8", terminal: "t8", live: working }, // ended since
      },
    });
    v.set("spacedocks", "pc.FC.summary", {
      tasks: [],
      agents: {
        "P1.T1": { task: "P1.T1", terminal: "t2", live: working },
        "P1.T7_mac": echo("P1.T7", "mac"),
        "P1.T9_mac": echo("P1.T9", "mac"), // started since
      },
    });
    expect(listed(v)).toEqual(["P1.T1", "P1.T7", "P1.T8"]);
    expect(listed(v, { away: "pc" })).toEqual(["P1.T1", "P1.T7", "P1.T9@mac"]);
  });
});

describe("the notice", () => {
  const ask = (id: string, ts: number, o: object = {}) => ({
    id,
    kind: "ask",
    from: "cmd-P1.T1",
    text: "which?",
    ts: iso(ts),
    ...o,
  });
  const none = { done: new Set<string>(), snooze: {} };

  test("a store that is back with old items raises none; one asked after the last look does", () => {
    const n = notifier.createNews();
    expect(n.look({ items: [], ...none }, NOW - 7 * HOUR)).toEqual([]);
    const old = Array.from({ length: 63 }, (_, i) =>
      ask(`old${i}`, NOW - 8 * HOUR - i * 60_000),
    );
    const fresh = ask("fresh", NOW - 5_000);
    expect(n.look({ items: old, ...none }, NOW - 10_000)).toEqual([]);
    expect(n.look({ items: [...old, fresh], ...none }, NOW)).toEqual([fresh]);
    expect(n.look({ items: [...old, fresh], ...none }, NOW + 10_000)).toEqual(
      [],
    );
  });

  test("one asked while the store was away is told once it is back", () => {
    const n = notifier.createNews();
    n.look({ items: [], ...none }, NOW - 7 * HOUR);
    // The window looked all along, but the store had not answered since: it could not see it.
    n.look({ items: [], ...none }, NOW - 60_000, NOW - 7 * HOUR);
    const asked = ask("asked", NOW - 3 * HOUR);
    expect(n.look({ items: [asked], ...none }, NOW)).toEqual([asked]);
  });

  test("a snoozed one that comes back is told, however old", () => {
    const n = notifier.createNews();
    const it = ask("s", NOW - 50 * HOUR);
    n.look({ items: [it], done: new Set(["s"]), snooze: { s: 1 } }, NOW - 9000);
    expect(n.look({ items: [it], ...none }, NOW)).toEqual([it]);
  });

  test("plain messages are not said to need you", () => {
    const msg = (id: string) => ({
      id,
      kind: "msg",
      from: "a",
      text: "done",
      ts: iso(NOW),
    });
    expect(notifier.newsTitle([msg("1"), msg("2")])).toBe("2 new messages");
    expect(notifier.newsTitle([ask("1", NOW), ask("2", NOW)])).toBe(
      "2 new items need you",
    );
    expect(notifier.newsTitle([ask("1", NOW), msg("2"), msg("3")])).toBe(
      "1 new item needs you · 2 new messages",
    );
  });
});
