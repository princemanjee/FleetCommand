// Task P32.SS1.SH2.T17: every machine's watcher puts its state each 5 s, changed or not. With ten machines the open window
// drew all of itself about three times a second while nothing changed. A value that differs only in its time and figures
// is now held back, and those held are put in together, BEAT_HOLD_MS apart or with the next real change.
import { afterEach, describe, expect, test } from "bun:test";
import { FakeStore } from "./fake-live-store.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5))
    if (f()) return true;
  return f();
};

const open: { stop(): void }[] = [];
afterEach(() => {
  for (const c of open.splice(0)) c.stop();
});

const key = (m: string) => `${m}._.machine`;
const machine = (at: number, more: Record<string, unknown> = {}) => ({
  reachable: true,
  watcher: { pid: 1, lastPassAt: new Date(at).toISOString() },
  stats: { cpu: at % 100 },
  feed: { lagMs: at % 7 },
  ...more,
});
const READS = [{ bucket: "fleet", filter: "*._.machine" }];

/** A window that follows a store with two machines; `clock.at` is the window's time. */
async function watching(firstBeat = (now: number) => now) {
  const s = new FakeStore();
  const clock = { at: Date.now() };
  for (const m of ["mac", "rog"])
    s.put("fleet", key(m), machine(firstBeat(clock.at)));
  const values = new store.LiveValues();
  const seen = { batches: 0 };
  const c = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => s.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    sleep,
    now: () => clock.at,
    answerMs: 60_000,
    pollLimitMs: 60_000,
    noticeWaitMs: 5,
    gapMs: 5,
    keepMs: 100_000,
    onBatch: () => seen.batches++,
  });
  open.push(c);
  expect((await c.pollOne(READS)).ok).toBe(true);
  expect(await until(() => s.waitingDoors().length >= 1)).toBe(true);
  const pass = (m: string) => values.get("fleet", key(m)).watcher.lastPassAt;
  /** Put it and wait until the window has asked for it and for the next notice. */
  const put = async (m: string, v: unknown) => {
    const sent = s.sent.length;
    s.put("fleet", key(m), v);
    expect(await until(() => s.sent.length > sent)).toBe(true);
    expect(await until(() => s.waitingDoors().length >= 1)).toBe(true);
    await sleep(20);
  };
  return { s, clock, values, seen, put, pass };
}

describe("a machine's heartbeat with nothing new", () => {
  test("changes nothing at first, and several arrive in one redraw later", async () => {
    const w = await watching();
    // The first one after the window opened goes in at once: it starts the wait.
    w.clock.at += 1000;
    await w.put("mac", machine(w.clock.at));
    const batches = w.seen.batches;
    const rev = w.values.rev;
    const shown = w.pass("mac");
    for (let i = 0; i < 2; i++) {
      w.clock.at += 5000;
      await w.put("mac", machine(w.clock.at));
      await w.put("rog", machine(w.clock.at));
    }
    expect(w.seen.batches).toBe(batches);
    expect(w.values.rev).toBe(rev);
    expect(w.pass("mac")).toBe(shown);

    w.clock.at += store.BEAT_HOLD_MS;
    await w.put("mac", machine(w.clock.at));
    expect(w.seen.batches).toBe(batches + 1);
    expect(w.pass("mac")).toBe(new Date(w.clock.at).toISOString());
    // The other one's last is in with it.
    expect(w.pass("rog")).toBe(
      new Date(w.clock.at - store.BEAT_HOLD_MS).toISOString(),
    );
  });

  test("goes in with a real change, which is there at once", async () => {
    const w = await watching();
    w.clock.at += 1000;
    await w.put("mac", machine(w.clock.at));
    w.clock.at += 1000;
    await w.put("mac", machine(w.clock.at));
    const held = w.clock.at;
    const batches = w.seen.batches;
    await w.put("rog", machine(w.clock.at, { reachable: false }));
    expect(w.values.get("fleet", key("rog")).reachable).toBe(false);
    expect(w.pass("mac")).toBe(new Date(held).toISOString());
    expect(w.seen.batches).toBe(batches + 1);
  });

  test("is there at once from a machine that was shown as long quiet", async () => {
    const w = await watching((now) => now - 10 * 60_000);
    await w.put("mac", machine(w.clock.at));
    await w.put("rog", machine(w.clock.at));
    expect(w.pass("rog")).toBe(new Date(w.clock.at).toISOString());
  });
});
