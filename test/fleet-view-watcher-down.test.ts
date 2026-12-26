// Task P30.SS1.SH1.T38: every page says when this machine's watcher is not running, was stopped by hand, or was down
// until just now (mods/fleet-view/watcherdown.js). Pure: no window, no watcher.
import { describe, expect, test } from "bun:test";
import "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
const w: any = await import("../mods/fleet-view/watcherdown.js");

const NOW = Date.parse("2026-12-24T19:31:38");
const MIN = 60_000;

// Task P30.SS1.SH1.T66: alerts for the First Mate that wait too long, on the status bar.
describe("late alerts on the bar", () => {
  const w10 = (late: number) => ({
    waiting: 3,
    late,
    oldest: new Date(NOW - 25 * MIN).toISOString(),
    away: false,
    why: "the First Mate is working",
  });
  test("none late, or no file: nothing", () => {
    expect(w.wakesNote(null, NOW)).toBeNull();
    expect(w.wakesNote(w10(0), NOW)).toBeNull();
  });
  test("how many wait, since when and why", () => {
    const n = w.wakesNote(w10(1), NOW);
    expect(n.text).toBe("3 alerts waiting for 25 min");
    expect(n.tip).toContain("Why: the First Mate is working.");
  });
  test("the status bar draws it, and only then", async () => {
    // @ts-expect-error plain JS module of the FleetView mod
    const { Status } = (await import("../mods/fleet-view/status.js")) as any;
    const herdr = (await import("herdr" as string)) as any;
    const cells = () =>
      Status.prototype.items
        .call(
          { local: { cpu: [], ram: [], disk: [] } },
          { dim: "", accent: "" },
        )
        .map((x: { id: string; text: string }) => `${x.id}: ${x.text}`);
    herdr.setShared("mp.wakes", null);
    expect(cells().join()).not.toContain("wakes:");
    herdr.setShared("mp.wakes", w.wakesNote(w10(1), NOW));
    expect(cells()).toContain("wakes: 3 alerts waiting for 25 min");
    herdr.setShared("mp.wakes", null);
  });
});

describe("watcherNote", () => {
  test("a running watcher, and a machine where none ever ran: nothing", () => {
    expect(w.watcherNote({ beat: NOW - 2000 }, NOW)).toBeNull();
    expect(w.watcherNote({}, NOW)).toBeNull();
  });
  test("a restart of a few seconds says nothing", () => {
    expect(w.watcherNote({ ended: NOW - 20_000 }, NOW)).toBeNull();
  });
  test("down: since when and for how long", () => {
    const n = w.watcherNote({ beat: NOW - 165 * MIN }, NOW);
    expect(n.kind).toBe("down");
    expect(n.text).toContain("since 16:46 (2 h 45 min)");
    expect(w.watcherNote({ ended: NOW - 165 * MIN }, NOW).kind).toBe("down");
  });
  test("stopped by hand is said as that, at once", () => {
    const n = w.watcherNote({ stopped: NOW - 1000, ended: NOW - 1000 }, NOW);
    expect(n.kind).toBe("stopped");
    expect(n.text).toContain("fleetctl watch --terminal");
  });
  test("back: how long it was down, for a quarter of an hour", () => {
    const outage = {
      from: new Date(NOW - 165 * MIN).toISOString(),
      to: new Date(NOW).toISOString(),
      ms: 165 * MIN,
    };
    const at = (ms: number, o = outage) =>
      w.watcherNote({ beat: NOW + ms, outage: o }, NOW + ms);
    expect(at(MIN).kind).toBe("back");
    expect(at(MIN).text).toContain("2 h 45 min (16:46 to 19:31)");
    expect(at(16 * MIN)).toBeNull();
    expect(at(MIN, { ...outage, ms: 40_000 })).toBeNull();
  });
});

// Task P30.SS1.SH1.T95: the First Mate's program was lost, and what became of it.
describe("firstMateNote", () => {
  const rec = (state: string, more = {}) => ({
    state,
    lost: new Date(NOW - 2 * MIN).toISOString(),
    ...more,
  });
  test("nothing was lost, or it was seen running since: nothing", () => {
    expect(w.firstMateNote(null, NOW)).toBeNull();
    expect(w.firstMateNote(rec("running"), NOW)).toBeNull();
  });
  test("back: when it stopped, when it was back and in which conversation, for a quarter of an hour", () => {
    const back = new Date(NOW - MIN).toISOString();
    const n = w.firstMateNote(rec("back", { back, how: "resume" }), NOW);
    expect(n.kind).toBe("back");
    expect(n.text).toContain("seen at 19:29");
    expect(n.text).toContain(
      "started again at 19:30, in the same conversation",
    );
    const fresh = w.firstMateNote(rec("back", { back, how: "fresh" }), NOW);
    expect(fresh.text).toContain("in a new conversation");
    expect(
      w.firstMateNote(rec("back", { back, how: "resume" }), NOW + 15 * MIN),
    ).toBeNull();
  });
  test("being started, and not started: why, and what to run", () => {
    expect(w.firstMateNote(rec("starting"), NOW).kind).toBe("starting");
    const n = w.firstMateNote(
      rec("failed", { why: "claude was not found" }),
      NOW,
    );
    expect(n.kind).toBe("failed");
    expect(n.text).toContain("claude was not found");
    expect(n.text).toContain("fleetctl hq");
  });
  test("a program in its shell is told only when it stays", () => {
    const held = rec("held", { why: "another program runs in the shell" });
    expect(w.firstMateNote(held, NOW - 90_000)).toBeNull();
    const { text } = w.firstMateNote(held, NOW);
    expect(text).toContain("another program runs");
    // `fleetctl hq` does not close it either.
    expect(text).toContain("End that program");
    expect(text).not.toContain("fleetctl hq");
  });
});
