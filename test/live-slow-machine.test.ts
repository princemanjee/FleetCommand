// Task P10.SS1.SH1.T227: on a slow PC the window must not call the store "not answering" because one wait ran late, or
// one poll failed. Silence is counted in several missed waits, bytes arriving count as life, and only several failed
// polls in a row put the window "down". The values it holds stay all the while.
import { describe, expect, test } from "bun:test";
import { FakeStore } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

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
