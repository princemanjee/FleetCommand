// Task P10.SS1.SH1.T230: a reply the store never sends (a cut connection, a lost frame) fails that poll; the next poll goes
// on from the page that was lost, with the keys it has seen, and the values come out whole. Before the fix the next poll
// asked again from the first page, and a plan of thousands of items was never finished.
import { describe, expect, test } from "bun:test";
import { FakeStore } from "./fake-live-store.ts";

// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

const ITEMS = 10;

/** A store whose connections drop the `at`-th tasks request's reply, once: the request is sent, its answer never comes. */
function losing(s: FakeStore, at: number) {
  let n = 0;
  let lost = false;
  return async () => {
    const inner = s.connect();
    return {
      read: inner.read,
      close: inner.close,
      write: async (text: string) => {
        if (!lost && /DIRECT\.GET\.KV_tasks/.test(text) && ++n === at) {
          lost = true;
          return;
        }
        return inner.write(text);
      },
    };
  };
}

function seeded() {
  const s = new FakeStore();
  for (let i = 0; i < ITEMS; i++)
    s.put("tasks", `mac.Alpha.T${i}`, { id: `T${i}`, status: "done" });
  return s;
}

describe("a write the socket never completes", () => {
  test("fails the poll after answerMs, so the next poll can go on", async () => {
    const s = seeded();
    const values = new store.LiveValues();
    let stuck = true;
    const client = store.createLiveClient({
      join: { machine: "pc", host: "store", wsPort: 1 },
      connect: async () => {
        const inner = s.connect();
        return {
          read: inner.read,
          close: inner.close,
          write: (text: string) => {
            if (stuck && text.startsWith("CONNECT"))
              return new Promise(() => {});
            return inner.write(text);
          },
        };
      },
      password: async () => ({ ok: true, value: "x" }),
      values,
      cursors: new Map(),
      pageBatch: 3,
      sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
      answerMs: 300,
      // Longer than this test may run: a poll that ends at all was ended by answerMs, on however slow a machine.
      pollLimitMs: 600_000,
    });
    const reads = [{ bucket: "tasks", filter: "mac.Alpha.>" }];
    const first = await client.pollOne(reads);
    expect(first.ok).toBe(false);
    expect(String(first.error)).toContain("no answer to CONNECT");
    stuck = false;
    expect((await client.pollOne(reads)).ok).toBe(true);
    expect(values.keys("tasks").length).toBe(ITEMS);
  });
});

describe("a reply the store never sends", () => {
  test("fails that poll, and the next one finishes the read from the lost page", async () => {
    const s = seeded();
    const values = new store.LiveValues();
    const client = store.createLiveClient({
      join: { machine: "pc", host: "store", wsPort: 1 },
      connect: losing(s, 2), // the second page of the tasks read is lost
      password: async () => ({ ok: true, value: "x" }),
      values,
      cursors: new Map(),
      pageBatch: 3, // four pages of three
      sleep: (ms: number) => new Promise((r) => setTimeout(r, ms)),
      answerMs: 300,
      pollLimitMs: 5000,
    });
    const reads = [{ bucket: "tasks", filter: "mac.Alpha.>" }];

    const first = await client.pollOne(reads);
    expect(first.ok).toBe(false); // the lost reply is a failed poll, not a silent partial one

    const asked = s.asked.length;
    const second = await client.pollOne(reads);
    expect(second.ok).toBe(true);
    // It goes on from the lost page (the second page starts at seq 4), not from the first page again.
    expect(s.asked.slice(asked)[0]).toMatchObject({
      stream: "KV_tasks",
      from: 4,
    });
    // And every item is in the window, once.
    expect(values.keys("tasks").length).toBe(ITEMS);
  });
});
