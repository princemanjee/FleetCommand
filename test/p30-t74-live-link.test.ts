// Task P30.SS1.SH1.T74: the open window shows a change within seconds. Between two polls the window keeps one link open, asks
// for one notice on each stream its page reads, and reads what came after its place when the notice comes.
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

/** A window's client, its waits shortened, stopped when the test ends. */
function windowOf(s: FakeStore, more: Record<string, unknown> = {}) {
  const values = new store.LiveValues();
  const states: { phase: string; quiet: boolean; error: string | null }[] = [];
  const seen = { batches: 0 };
  const c = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => s.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    sleep,
    answerMs: 1000,
    pollLimitMs: 5000,
    downMs: 60,
    noticeWaitMs: 5,
    gapMs: 40,
    keepMs: 100,
    onState: (x: (typeof states)[number]) => states.push(x),
    onBatch: () => seen.batches++,
    ...more,
  });
  open.push(c);
  return { c, values, states, seen };
}

function filled() {
  const s = new FakeStore();
  for (let i = 0; i < 8; i++) {
    s.put("tasks", `mac.Alpha.T${i}`, { id: `T${i}`, status: "todo" });
    s.put("tasks", `mac.Beta.T${i}`, { id: `T${i}`, status: "todo" });
  }
  s.put("spacedocks", "mac.Alpha.summary", { n: 8 });
  s.put("spacedocks", "mac.Alpha.listing", { name: "Alpha" });
  s.log("mac.Alpha.e0", { n: 0 });
  return s;
}
const ALPHA = [
  { bucket: "tasks", filter: "mac.Alpha.>" },
  { bucket: "spacedocks", filter: "*.*.listing" },
  { bucket: "spacedocks", filter: "*.*.summary" },
];
const T = (v: any, k: string) => v.get("tasks", `mac.Alpha.${k}`)?.status;
/** The first good poll, and the link asking for its notices. */
async function linked(
  w: ReturnType<typeof windowOf>,
  s: FakeStore,
  reads: unknown[] = ALPHA,
) {
  expect((await w.c.pollOne(reads)).ok).toBe(true);
  const streams = new Set((reads as { bucket: string }[]).map((r) => r.bucket));
  expect(await until(() => s.waitingDoors().length >= streams.size)).toBe(true);
}

describe("a change reaches the open window by itself", () => {
  test("a changed task is there without a poll or a click, and only it is read", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s);
    s.sent = [];
    const polls = w.c.state().polls;
    s.put("tasks", "mac.Alpha.T3", { id: "T3", status: "done" });
    expect(await until(() => T(w.values, "T3") === "done")).toBe(true);
    expect(s.sent).toEqual(["$KV.tasks.mac.Alpha.T3"]);
    expect(w.c.state().polls).toBe(polls);
    expect(w.seen.batches).toBeGreaterThan(0);
    // The next change too: a notice is asked for again after each read.
    s.put("tasks", "mac.Alpha.T4", { id: "T4", status: "doing" });
    expect(await until(() => T(w.values, "T4") === "doing")).toBe(true);
  });
  test("a deleted key goes", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s);
    s.del("tasks", "mac.Alpha.T1");
    expect(await until(() => !w.values.has("tasks", "mac.Alpha.T1"))).toBe(
      true,
    );
  });
  test("another project's change is not read, and wakes nothing", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s);
    const rounds = w.c.link().rounds;
    s.sent = [];
    s.put("tasks", "mac.Beta.T3", { id: "T3", status: "done" });
    await sleep(150);
    expect(s.sent).toEqual([]);
    expect(s.notices).toEqual([]);
    expect(w.c.link().rounds).toBe(rounds);
  });
  test("a change written between the poll and the link is not missed", async () => {
    const s = filled();
    const w = windowOf(s, { noticeWaitMs: 60 });
    await w.c.pollOne(ALPHA);
    s.put("tasks", "mac.Alpha.T5", { id: "T5", status: "done" });
    expect(await until(() => T(w.values, "T5") === "done")).toBe(true);
  });
  test("a decision the summary names from now on is read by its key", async () => {
    const s = filled();
    const w = windowOf(s);
    const reads = [
      ...ALPHA,
      () => [
        {
          bucket: "decisions",
          name: "open",
          keys: w.values.get("spacedocks", "mac.Alpha.summary")?.open ?? [],
        },
      ],
    ];
    s.put("decisions", "mac.Alpha.D0", { id: "D0", state: "open" });
    expect((await w.c.pollOne(reads)).ok).toBe(true);
    await until(() => s.waitingDoors().length === 2);
    s.put("decisions", "mac.Alpha.D1", { id: "D1", state: "open" });
    s.put("spacedocks", "mac.Alpha.summary", { n: 8, open: ["mac.Alpha.D1"] });
    expect(await until(() => w.values.has("decisions", "mac.Alpha.D1"))).toBe(
      true,
    );
    // And its answer: the key itself is waited for now.
    await until(() => s.waitingDoors().length === 3);
    s.put("decisions", "mac.Alpha.D1", { id: "D1", state: "answered" });
    expect(
      await until(
        () => w.values.get("decisions", "mac.Alpha.D1")?.state === "answered",
      ),
    ).toBe(true);
  });
  test("a page opened since: its reads are the ones waited for", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s);
    expect(
      (await w.c.pollOne([{ bucket: "tasks", filter: "mac.Beta.>" }])).ok,
    ).toBe(true);
    expect(
      await until(
        () =>
          JSON.stringify(s.waitingDoors().map((d) => d.filters)) ===
          '[["$KV.tasks.mac.Beta.>"]]',
      ),
    ).toBe(true);
    s.put("tasks", "mac.Beta.T2", { id: "T2", status: "done" });
    expect(
      await until(
        () => w.values.get("tasks", "mac.Beta.T2")?.status === "done",
      ),
    ).toBe(true);
    expect(s.open.size).toBe(1);
  });
});

describe("small pieces", () => {
  test("a burst of 2,000 changes is a few notices, and pages the window asks for", async () => {
    const s = filled();
    const w = windowOf(s, { pageBatch: 100 });
    await linked(w, s);
    s.notices = [];
    s.asked = [];
    const rounds = w.c.link().rounds;
    for (let i = 0; i < 2000; i++)
      s.put("tasks", `mac.Alpha.N${i}`, { id: `N${i}`, status: "todo" });
    expect(await until(() => T(w.values, "N1999") === "todo")).toBe(true);
    await sleep(150);
    expect(s.notices.length).toBeLessThanOrEqual(2);
    expect(w.c.link().rounds - rounds).toBeLessThanOrEqual(2);
    expect(s.asked.length).toBeLessThanOrEqual(22);
    expect(s.sent.filter((x) => x.endsWith(".N7")).length).toBe(1); // none read twice
  });
  test("the reads for notices are paced, however fast the store changes", async () => {
    const s = filled();
    const w = windowOf(s, { gapMs: 100 });
    await linked(w, s);
    const rounds = w.c.link().rounds;
    for (let i = 0; i < 50; i++) {
      s.put("tasks", "mac.Alpha.T0", { id: "T0", status: `s${i}` });
      await sleep(10);
    }
    expect(await until(() => T(w.values, "T0") === "s49")).toBe(true);
    expect(w.c.link().rounds - rounds).toBeLessThanOrEqual(9);
  });
  test("a quiet link asks nothing of any stream, and redraws nothing", async () => {
    const s = filled();
    const w = windowOf(s, { keepMs: 20 });
    await linked(w, s);
    await sleep(50);
    s.infos = [];
    s.asked = [];
    const { batches } = w.seen;
    const told = w.states.length;
    const asOf = w.values.asOf;
    await sleep(200);
    expect(s.infos).toEqual([]);
    expect(s.asked).toEqual([]);
    expect(w.seen.batches).toBe(batches);
    expect(w.states.length).toBe(told);
    expect(w.values.asOf).toBeGreaterThan(asOf); // it was heard from: the values are current
    expect(s.connects).toBe(2); // the poll's connection and the link
  });
  test("patterns that share keys are one notice: the store refuses two that do", () => {
    expect(store.noticeFilters(["a.b.*", "a.b.>", "a.b.c.>"])).toEqual([
      "a.b.>",
    ]);
    expect(store.noticeFilters(["*.*.listing", "*.*.summary"])).toEqual([
      "*.*.listing",
      "*.*.summary",
    ]);
    expect(store.noticeFilters(["*.Alpha.>", "mac.*.x"])).toEqual([">"]);
    expect(
      store.noticeFilters(["mac.Alpha.D1", "mac.Alpha.D1", "pc.>"]),
    ).toEqual(["mac.Alpha.D1", "pc.>"]);
    expect(
      store.noticeFilters(Array.from({ length: 60 }, (_, i) => `a.b.D${i}`)),
    ).toEqual([">"]);
  });
});

describe("the poll stays the safety net", () => {
  test("a store that gives no notices is polled as before, and nothing is said", async () => {
    const s = filled();
    s.noNotices = true;
    const w = windowOf(s);
    expect((await w.c.pollOne(ALPHA)).ok).toBe(true);
    expect(await until(() => !w.c.link().on)).toBe(true);
    expect(w.c.state()).toMatchObject({
      phase: "live",
      quiet: false,
      error: null,
    });
    expect(s.open.size).toBe(0);
    s.put("tasks", "mac.Alpha.T3", { id: "T3", status: "done" });
    expect((await w.c.pollOne(ALPHA)).changed).toBe(true);
    expect(T(w.values, "T3")).toBe("done");
  });
  test("a poll beside the link reads the same places in turn: no older value over a newer one", async () => {
    const s = filled();
    const w = windowOf(s, { gapMs: 5 });
    await linked(w, s);
    for (let i = 0; i < 60; i++) {
      s.put("tasks", "mac.Alpha.T0", { id: "T0", status: `s${i}` });
      if (i % 5 === 0) expect((await w.c.pollOne(ALPHA)).ok).toBe(true);
      else await sleep(3);
    }
    expect(await until(() => T(w.values, "T0") === "s59")).toBe(true);
    expect(w.values.keys("tasks").length).toBe(8);
    expect(w.c.link().lost).toBe(0);
  });
  test("a start that a newer one took over from opens no link after that", async () => {
    const s = filled();
    let alive = true;
    // livestart.js's sleep: one asked for by a start that was taken over from never ends.
    const w = windowOf(s, {
      noticeWaitMs: 40,
      sleep: (ms: number) =>
        alive ? sleep(ms) : new Promise<void>(() => undefined),
    });
    expect((await w.c.pollOne(ALPHA)).ok).toBe(true);
    await sleep(10);
    alive = false; // while the link waits for its turn
    await sleep(120);
    expect(s.connects).toBe(1);
  });
  test("a stopped client leaves no connection", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s);
    w.c.stop();
    expect(await until(() => s.open.size === 0)).toBe(true);
    await sleep(150);
    expect(s.open.size).toBe(0);
  });
});

describe("a lost link", () => {
  test("a cut link comes back by itself and brings what changed meanwhile; nothing is said", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s);
    w.states.length = 0;
    for (const c of [...s.open]) c.close();
    s.put("tasks", "mac.Alpha.T2", { id: "T2", status: "done" });
    expect(await until(() => T(w.values, "T2") === "done")).toBe(true);
    expect(w.states.some((x) => x.quiet || x.phase !== "live")).toBe(false);
  });
  test("a store away: every value stays, the age is told, and all three changes are there once it is back", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s);
    s.stop();
    expect(await until(() => w.c.state().quiet)).toBe(true);
    const asOf = w.values.asOf;
    s.put("tasks", "mac.Alpha.T1", { id: "T1", status: "a" });
    s.put("tasks", "mac.Alpha.T2", { id: "T2", status: "b" });
    s.del("tasks", "mac.Alpha.T3");
    await sleep(200);
    expect(w.values.keys("tasks").length).toBe(8);
    expect(w.values.asOf).toBe(asOf); // the time of the last word, not of the last try
    expect(w.c.state().phase).toBe("live");
    s.down = false;
    expect(await until(() => T(w.values, "T2") === "b")).toBe(true);
    expect(T(w.values, "T1")).toBe("a");
    expect(w.values.has("tasks", "mac.Alpha.T3")).toBe(false);
    expect(
      await until(() => !w.c.state().quiet && w.c.state().error === null),
    ).toBe(true);
    expect(w.values.asOf).toBeGreaterThan(asOf);
  });
});

describe("a window open for days", () => {
  test("a chat keeps its newest lines and the main ones, not every line since it was opened", async () => {
    const s = filled();
    const w = windowOf(s, { logKeep: 60, logSlack: 20 });
    const reads = [
      { bucket: "log", filter: "*.Alpha.>", last: 40 },
      { bucket: "log", filter: "mac.Alpha.>", last: 40, main: true },
    ];
    await linked(w, s, reads);
    s.log("mac.Alpha.owner", { kind: "message.say", from: "ty", n: -1 });
    for (let i = 1; i <= 400; i++) {
      s.log(`mac.Alpha.e${i}`, { n: i });
      if (i % 10 === 0) await sleep(5);
    }
    expect(await until(() => w.values.has("log", "mac.Alpha.e400"))).toBe(true);
    expect(w.values.keys("log").length).toBeLessThanOrEqual(110);
    for (let i = 361; i <= 400; i++)
      expect(w.values.has("log", `mac.Alpha.e${i}`)).toBe(true);
    expect(w.values.has("log", "mac.Alpha.owner")).toBe(true);
    expect(w.values.has("log", "mac.Alpha.e0")).toBe(false);
  });
  test("the Ship's Log reads only its new lines on the link", async () => {
    const s = filled();
    const w = windowOf(s);
    await linked(w, s, [{ bucket: "log", tail: true }]);
    s.sent = [];
    s.log("pc.Beta.x1", { n: 1 });
    expect(await until(() => w.values.has("log", "pc.Beta.x1"))).toBe(true);
    expect(s.sent).toEqual(["log.pc.Beta.x1"]);
  });
});
