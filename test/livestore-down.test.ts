// Task P26.SS5.SH1.T1 (ticket 12, decisions D4, D8, D10): while the live store is down every page keeps its last values,
// marked "as of <time>"; no cross-machine program starts; a restart draws live/last.json; the note goes when it is back.
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { forgetLive } from "./fake-live-store.ts";
import { sharedStore } from "./herdr-mod-mock.ts";

// @ts-expect-error plain JS module of the FleetView mod
const read: any = await import("../mods/fleet-view/livestore-read.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
// @ts-expect-error plain JS module of the FleetView mod
const lib: any = await import("../mods/fleet-view/lib.js");
// @ts-expect-error plain JS module of the FleetView mod
const chatsaved: any = await import("../mods/fleet-view/chatsaved.js");

// The next test file starts from a window that knows of no store.
afterAll(() => forgetLive(lib, sharedStore));

const AT = Date.parse("2026-12-21T09:15:00");

function lastJson(): string {
  const v = new store.LiveValues();
  v.set(
    "decisions",
    "mac.FC.T1.D1",
    { kind: "hold", id: "T1.D1", state: "open" },
    AT,
  );
  v.set("fleet", "mac._.machine", { reachable: true }, AT);
  v.complete = true;
  return JSON.stringify(v.toJSON(AT + 4000));
}

describe("seedValues (D10)", () => {
  test("puts last.json into the values with its own last-change time", () => {
    const v = new store.LiveValues();
    expect(read.seedValues(v, lastJson())).toBe(true);
    expect(v.size()).toBe(2);
    expect(v.get("decisions", "mac.FC.T1.D1").state).toBe("open");
    expect(v.asOf).toBe(AT);
  });
  test("a missing, empty or unreadable file seeds nothing", () => {
    for (const t of [
      null,
      "",
      "not json",
      "{}",
      JSON.stringify({ buckets: {} }),
      // Task P10.SS1.SH1.T231: a copy saved part way through a load (no `complete`) is not drawn.
      JSON.stringify({ asOf: null, buckets: { fleet: { "m._.machine": {} } } }),
    ]) {
      const v = new store.LiveValues();
      expect(read.seedValues(v, t)).toBe(false);
      expect(v.size()).toBe(0);
    }
  });
});

describe("downNote (D4)", () => {
  const word = (at: number) => chatsaved.asOfText(at, new Date(AT));
  test("no note while live, off or not joined", () => {
    expect(
      read.downNote(
        { joined: true, phase: "live", held: true, asOf: AT },
        word,
      ),
    ).toBeNull();
    expect(
      read.downNote(
        { joined: true, phase: "off", held: false, asOf: null },
        word,
      ),
    ).toBeNull();
    expect(
      read.downNote(
        { joined: false, phase: "down", held: true, asOf: AT },
        word,
      ),
    ).toBeNull();
  });
  test("down with values: 'as of <time>' (the last change)", () => {
    const n = read.downNote(
      { joined: true, phase: "down", held: true, asOf: AT },
      word,
    );
    expect(n.kind).toBe("last");
    expect(n.text).toContain("as of 09:15");
  });
  test("while the first poll runs the held values say how old they are (task P30.SS1.SH1.T64)", () => {
    for (const phase of ["connecting", "loading"])
      expect(
        read.downNote({ joined: true, phase, held: true, asOf: AT }, word),
      ).toMatchObject({
        kind: "reading",
        text: expect.stringContaining("as of 09:15"),
      });
  });
  test("down with no values and no file: says the store cannot be reached", () => {
    const n = read.downNote(
      { joined: true, phase: "down", held: false, asOf: null },
      word,
    );
    expect(n.kind).toBe("unreachable");
    expect(n.text).toContain("cannot be reached");
  });
});

describe("the window while the store is down", () => {
  beforeEach(() => {
    lib.liveValues().buckets.clear();
    lib.liveValues().asOf = null;
    (globalThis as any).__fvLive.held = false;
    (globalThis as any).__fvLiveBlocked = { n: 0 };
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLiveState({ phase: "connecting", error: null });
  });

  test("a restart with the store down draws live/last.json: usable and marked", () => {
    expect(lib.seedLiveValues(lastJson())).toBe(true);
    for (const phase of ["connecting", "down", "loading"]) {
      lib.setLiveState({ phase, error: null });
      expect(lib.liveUsable()).toBe(true);
      expect(lib.liveStale()).toBe(true);
      expect(lib.liveDownNote(new Date(AT))?.text).toContain("as of 09:15");
    }
  });

  test("no last.json and the store down: not usable, the page says it cannot be reached", () => {
    lib.setLiveState({ phase: "down", error: "x" });
    expect(lib.liveUsable()).toBe(false);
    expect(lib.liveDownNote()?.kind).toBe("unreachable");
  });

  test("a break after being live keeps the values; going live again takes the note off", () => {
    lib.setLiveState({ phase: "live" });
    lib.liveValues().set("decisions", "mac.FC.T1.D1", { state: "open" }, AT);
    expect(lib.liveStale()).toBe(false);
    expect(lib.liveDownNote()).toBeNull();
    lib.setLiveState({ phase: "down", error: "closed" });
    expect(lib.liveUsable()).toBe(true);
    expect(lib.liveDownNote(new Date(AT))?.text).toContain("as of 09:15");
    lib.setLiveState({ phase: "connecting" });
    expect(lib.liveUsable()).toBe(true);
    lib.setLiveState({ phase: "live" });
    expect(lib.liveStale()).toBe(false);
    expect(lib.liveDownNote()).toBeNull();
  });

  test("first connect, nothing held yet: a half-read store is not drawn", () => {
    lib.liveValues().set("decisions", "mac.FC.T1.D1", { state: "open" }, AT);
    lib.setLiveState({ phase: "loading" });
    expect(lib.liveUsable()).toBe(false);
  });

  test("no cross-machine read starts while down; local reads and writes still do (counted)", async () => {
    lib.seedLiveValues(lastJson());
    lib.setLiveState({ phase: "down", error: "closed" });
    const before = lib.fleetctlStarts();
    const asked = [
      await lib.fleetctlNow(
        "local",
        ["screen", "fleet"],
        { json: true, snapshots: true },
        1000,
      ),
      await lib.fleetctlNow("local", ["fleet", "ls"], { json: true }, 1000),
      await lib.fleetctlNow("pc", ["bearings"], { json: true }, 1000),
      await lib.fleetctlFor(
        "rog",
        ["screen", "snapshot"],
        { json: true },
        1000,
      ),
    ];
    for (const r of asked) {
      expect(r.ok).toBe(false);
      expect(r.error.kind).toBe("live_store_down");
      expect(r.err).toContain("live store");
    }
    expect(lib.liveBlockedReads()).toBe(4);
    expect(lib.fleetctlStarts()).toBe(before); // not one program started
    expect(lib.isCrossMachineRead(["bearings"])).toBe(false);
    expect(lib.isCrossMachineRead(["--fleet", "local", "bearings"])).toBe(
      false,
    );
    expect(lib.isCrossMachineRead(["--fleet", "pc", "answer", "D1"])).toBe(
      false,
    ); // a write is the window's own change (D8)
  });

  test("with the store live, nothing is refused", async () => {
    lib.setLiveState({ phase: "live" });
    lib.liveValues().set("fleet", "mac._.machine", {}, AT);
    expect(lib.liveDown()).toBe(false);
  });
});
