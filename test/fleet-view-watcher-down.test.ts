// Task P30.SS1.SH1.T38: every page says when this machine's watcher is not running, was stopped by hand, or was down
// until just now (mods/fleet-view/watcherdown.js). Pure: no window, no watcher.
import { describe, expect, test } from "bun:test";
import "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
const w: any = await import("../mods/fleet-view/watcherdown.js");

const NOW = Date.parse("2026-12-24T19:31:38");
const MIN = 60_000;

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
