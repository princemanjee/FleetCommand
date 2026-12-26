// Task P10.SS1.SH1.T227: on a slow PC the window must not call the store "not answering" because one wait ran late, or
// one poll failed. Silence is counted in several missed waits, bytes arriving count as life, and only several failed
// polls in a row put the window "down". The values it holds stay all the while.
import { describe, expect, test } from "bun:test";
import { FakeStore } from "./fake-live-store.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");
await import("./herdr-mod-mock.ts");
// @ts-expect-error plain JS module of the FleetView mod
const status: any = await import("../mods/fleet-view/status.js");

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const reads = [{ bucket: "tasks", filter: "mac.Alpha.>" }];

function seeded() {
  const s = new FakeStore();
  for (let i = 0; i < 6; i++)
    s.put("tasks", `mac.Alpha.T${i}`, { id: `T${i}`, status: "done" });
  return s;
}

function clientWith(connect: () => Promise<unknown>) {
  const values = new store.LiveValues();
  const client = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect,
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors: new Map(),
    pageBatch: 3,
    sleep,
    answerMs: 100,
    pollLimitMs: 5000,
  });
  return { client, values };
}

// The two "15 s late" tests are P30.SS1.SH1.T64's, handed over with livestore.js.
/** A client on a clock 200 times as fast, whose store answers each request `late()` ms (of that clock) after it. */
function lateClient(late: () => number) {
  const s = new FakeStore();
  for (let i = 0; i < 30; i++) s.put("tasks", `mac.Alpha.T${i}`, { id: i });
  const from = Date.now();
  const now = () => (Date.now() - from) * 200;
  const fast = (ms: number) => sleep(ms / 200);
  const values = new store.LiveValues();
  const c = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => {
      const inner = s.connect();
      return {
        read: inner.read,
        close: inner.close,
        write: async (text: string) => {
          if (!/^(PING|PUB)/.test(text)) return inner.write(text);
          const ms = late();
          if (Number.isFinite(ms)) void fast(ms).then(() => inner.write(text));
        },
      };
    },
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors: new Map(),
    pageBatch: 3,
    sleep: fast,
    now,
  });
  return { c, values, now };
}

describe("answers that come 15 s late", () => {
  test("a poll of a dozen of them ends well, though it takes three minutes", async () => {
    const { c, values, now } = lateClient(() => 15_000);
    const from = now();
    const r = await c.pollOne(reads);
    expect(r.error).toBeUndefined();
    expect(now() - from).toBeGreaterThan(store.POLL_LIMIT_MS);
    expect(values.keys("tasks").length).toBe(30);
    expect(c.heardAt()).toBeGreaterThan(from + store.POLL_LIMIT_MS);
  });

  test("a store that stops answering part way fails the poll within about a minute", async () => {
    let n = 0;
    const { c, now } = lateClient(() =>
      ++n > 3 ? Number.POSITIVE_INFINITY : 0,
    );
    const from = now();
    expect((await c.pollOne(reads)).ok).toBe(false);
    expect(now() - from).toBeLessThan(75_000);
  });
});

describe("a slow machine", () => {
  test("a reply that comes after more than one answer wait is still taken", async () => {
    const s = seeded();
    const { client, values } = clientWith(async () => {
      const inner = s.connect();
      return {
        read: inner.read,
        close: inner.close,
        write: async (text: string) => {
          if (/DIRECT\.GET/.test(text)) await sleep(180);
          return inner.write(text);
        },
      };
    });
    expect((await client.pollOne(reads)).ok).toBe(true);
    expect(values.keys("tasks").length).toBe(6);
  });

  test("down only at the third failed poll in a row; the values stay; a good poll starts the count again", async () => {
    const s = seeded();
    let away = false;
    const { client, values } = clientWith(async () => {
      if (away) throw new Error("connect ECONNREFUSED");
      return s.connect();
    });
    expect((await client.pollOne(reads)).ok).toBe(true);
    const fail = async () => {
      expect((await client.pollOne(reads)).ok).toBe(false);
      return client.state().phase;
    };
    away = true;
    expect(await fail()).toBe("live");
    expect(await fail()).toBe("live");
    expect(await fail()).toBe("down");
    expect(client.state().error).toContain("cannot be reached");
    expect(values.keys("tasks").length).toBe(6);
    away = false;
    expect((await client.pollOne(reads)).ok).toBe(true);
    expect(client.state().phase).toBe("live");
    away = true;
    expect(await fail()).toBe("live");
  });

  test("the first failed poll is said at once: link and values kept, the status bar says not answering", async () => {
    const s = seeded();
    let away = false;
    const { client, values } = clientWith(async () => {
      if (away) throw new Error("connect ECONNREFUSED");
      return s.connect();
    });
    await client.pollOne(reads);
    const at = () => "09:15";
    const entry = () =>
      status.liveEntry({ ...client.state(), keys: 6, asOf: values.asOf }, at);
    expect(entry().text).toBe("Live · 6 values · as of 09:15");
    away = true;
    await client.pollOne(reads);
    expect(client.state().phase).toBe("live");
    expect(client.state().error).toContain("cannot be reached");
    expect(entry().text).toBe(
      "Live store not answering, last values as of 09:15",
    );
    expect(entry().level).toBe("warn");
    away = false;
    await client.pollOne(reads);
    expect(client.state().error).toBeNull();
    expect(entry().level).toBe("ok");
  });

  test("a missing password is said at once", async () => {
    const client = store.createLiveClient({
      join: { machine: "pc", host: "store", wsPort: 1 },
      connect: async () => seeded().connect(),
      password: async () => ({ ok: false, err: "none" }),
      values: new store.LiveValues(),
      sleep,
    });
    expect((await client.pollOne(reads)).ok).toBe(false);
    expect(client.state().phase).toBe("down");
  });
});
