// Task P30.SS1.SH1.T13, the supervisor's message 28: in the PC's window the Projects page's refresh was cut off 23 times by the
// runtime. Every answer that came in worked every card out again, all of them in one step, and one card looked through
// every Task once per Ship.
import { describe, expect, test } from "bun:test";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
await import("./herdr-mod-mock.ts");
const refresh: Any = await import(mod("pagerefresh.js"));
const model: Any = await import(mod("projectsmodel.js"));

const settle = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};

describe("one pass for a burst of reads", () => {
  test("many asks while one runs make one more pass, and all of them wait for it", async () => {
    let n = 0;
    const ends: (() => void)[] = [];
    const ask = refresh.onePass(() => {
      n++;
      return new Promise<void>((r) => ends.push(r));
    });
    const over: number[] = [];
    void ask().then(() => over.push(0));
    await settle();
    for (let i = 1; i < 35; i++) void ask().then(() => over.push(i));
    await settle();
    expect(n).toBe(1);
    ends.shift()?.();
    await settle();
    expect(n).toBe(2);
    expect(over).toEqual([]);
    ends.shift()?.();
    await settle();
    expect(n).toBe(2);
    expect(over).toHaveLength(35);
  });

  test("a pass that fails does not stop the next one", async () => {
    let n = 0;
    const ask = refresh.onePass(() =>
      ++n === 1 ? Promise.reject(new Error("interrupted")) : undefined,
    );
    await ask();
    await ask();
    expect(n).toBe(2);
  });

  test("a pass that went silent is given up, and its late end does not end the new one", async () => {
    let at = 0;
    const ends: (() => void)[] = [];
    const ask = refresh.onePass(() => new Promise<void>((r) => ends.push(r)), {
      silentMs: 100,
      now: () => at,
    });
    void ask();
    await settle();
    at = 200;
    let over = false;
    void ask().then(() => {
      over = true;
    });
    await settle();
    expect(ends).toHaveLength(2);
    ends[0]?.();
    await settle();
    expect(over).toBe(false);
    ends[1]?.();
    await settle();
    expect(over).toBe(true);
  });
});

test("a slicer pauses only once its time is used", async () => {
  let at = 0;
  let pauses = 0;
  const rest = refresh.slicer(
    async () => {
      pauses++;
    },
    15,
    () => at,
  );
  await rest();
  at = 14;
  await rest();
  expect(pauses).toBe(0);
  at = 15;
  await rest();
  await rest();
  expect(pauses).toBe(1);
});

test("a card's time grows with its Tasks, not with its Tasks times its Ships", () => {
  let reads = 0;
  const ships = 150;
  const plan: Any[] = [];
  for (let s = 1; s <= ships; s++) {
    plan.push({ id: `P1.SS1.SH${s}`, level: "sprint", title: `Ship ${s}` });
    for (let i = 1; i <= 10; i++) {
      const x: Any = {
        id: `P1.SS1.SH${s}.T${i}`,
        level: "task",
        title: "t",
        // Only the last Ship has a Task left, one nothing else on the card points at.
        status: "done",
      };
      if (s === ships && i === 10) x.status = "cancelled";
      Object.defineProperty(x, "parent", {
        get: () => {
          reads++;
          return `P1.SS1.SH${s}`;
        },
      });
      plan.push(x);
    }
  }
  const row = model.projectSummary({ name: "A", plan });
  expect(row.ship.title).toBe(`Ship ${ships}`);
  expect(reads).toBeLessThan(plan.length * 4);
});
