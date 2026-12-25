// Task P30.SS1.SH1.T13 (rebuild stage 2): every page reads only the window's local copy of the data model. The copy is
// saved on each machine and drawn at once on open; one small interface (the fill) puts values into it; a value not read
// yet is absent; the redraw and the fill cannot stall for good on a lost timer.
import { describe, expect, test } from "bun:test";

// @ts-expect-error plain JS module of the FleetView mod
const copy: any = await import("../mods/fleet-view/localcopy.js");
// @ts-expect-error plain JS module of the FleetView mod
const store: any = await import("../mods/fleet-view/livestore.js");

const AT = Date.parse("2026-12-23T04:00:00Z");

function saved(o: { complete?: boolean; meta?: object } = {}) {
  const v = new store.LiveValues();
  v.set(
    "decisions",
    "mac.FC.T1.D1",
    { kind: "hold", id: "T1.D1", state: "open" },
    AT,
  );
  v.set("fleet", "mac._.machine", { reachable: true }, AT);
  v.complete = o.complete ?? true;
  return copy.copyText(v, o.meta ?? { here: "pc", home: "mac" }, AT + 1000);
}

describe("the saved copy", () => {
  test("carries who this machine is and the plan home, so a page draws before any program answers", () => {
    const v = new store.LiveValues();
    const r = copy.loadCopy(v, saved());
    expect(r.ok).toBe(true);
    expect(r.meta).toEqual({ here: "pc", home: "mac" });
    expect(v.size()).toBe(2);
    expect(v.asOf).toBe(AT);
  });
  test("a copy saved part way is drawn too: what it holds shows, the rest stays absent", () => {
    const v = new store.LiveValues();
    const r = copy.loadCopy(v, saved({ complete: false }));
    expect(r.ok).toBe(true);
    expect(v.complete).toBe(false);
    expect(v.get("decisions", "mac.FC.T1.D1").state).toBe("open");
    expect(v.get("decisions", "mac.FC.T9.D9")).toBeUndefined();
  });
  test("an older last.json (no meta) still loads", () => {
    const v = new store.LiveValues();
    v.set("fleet", "mac._.machine", { reachable: true }, AT);
    v.complete = true;
    const t = new store.LiveValues();
    const r = copy.loadCopy(t, JSON.stringify(v.toJSON(AT)));
    expect(r.ok).toBe(true);
    expect(r.meta).toEqual({ here: null, home: null });
  });
  test("nothing, or a broken file, loads nothing and keeps what is held", () => {
    for (const text of [null, "", "x", "{}", JSON.stringify({ buckets: {} })]) {
      const v = new store.LiveValues();
      v.set("fleet", "pc._.machine", { reachable: true });
      expect(copy.loadCopy(v, text).ok).toBe(false);
      expect(v.size()).toBe(1);
    }
  });
  test("a window that already holds values is not overwritten by an older saved copy", () => {
    const v = new store.LiveValues();
    v.set("decisions", "mac.FC.T1.D1", {
      kind: "hold",
      id: "T1.D1",
      state: "answered",
    });
    expect(copy.loadCopy(v, saved()).ok).toBe(false);
    expect(v.get("decisions", "mac.FC.T1.D1").state).toBe("answered");
  });
});

describe("the copy is written and read a slice at a time", () => {
  test("one value per line after the header, so no slice parses the whole copy", () => {
    const lines = saved().split("\n");
    expect(lines[0]).toBe(copy.COPY_MAGIC);
    expect(JSON.parse(lines[1]).meta).toEqual({ here: "pc", home: "mac" });
    expect(lines.length).toBe(4);
    expect(JSON.parse(lines[2])[0]).toBe("decisions");
  });
  test("the sliced load and save give back the same values, pausing when a slice ran its time", async () => {
    let t = 0;
    let pauses = 0;
    const clock = () => {
      t += 30;
      return t;
    };
    const sleep = async () => {
      pauses++;
    };
    const v = new store.LiveValues();
    for (let i = 0; i < 20; i++)
      v.set("tasks", `pc.FC.T${i}`, { id: `T${i}`, status: "todo" }, AT);
    v.complete = true;
    const text = await copy.copyTextSliced(v, { here: "pc", home: null }, AT, {
      now: clock,
      sleep,
      budgetMs: 50,
    });
    expect(pauses).toBeGreaterThan(0);
    expect(text).toBe(copy.copyText(v, { here: "pc", home: null }, AT));
    pauses = 0;
    const back = new store.LiveValues();
    const r = await copy.loadCopySliced(back, text, {
      now: clock,
      sleep,
      budgetMs: 50,
    });
    expect(r.ok).toBe(true);
    expect(pauses).toBeGreaterThan(0);
    expect(back.size()).toBe(20);
    expect(back.get("tasks", "pc.FC.T7")).toEqual({ id: "T7", status: "todo" });
    expect(back.complete).toBe(true);
  });
  // Supervisor's message 15: the window's memory peaked at ~515 MB while the store filled and Herdr restarted its script
  // runtime. A save built every line, joined them into one 16 MB text, then cut that into parts: three copies at once.
  // Now each part is written as soon as it is full, and no whole text is ever made.
  test("the copy is written part by part: the parts join to the same text, each within the file call's limit", async () => {
    const v = new store.LiveValues();
    for (let i = 0; i < 40; i++)
      v.set(
        "tasks",
        `pc.FC.T${i}`,
        { id: `T${i}`, title: "é€😀".repeat(30) },
        AT,
      );
    v.set("spend", "pc._.big", { v: "x".repeat(2500) }, AT);
    v.complete = true;
    const written: { name: string; text: string }[] = [];
    const r = await copy.copyPartsSliced(
      v,
      { here: "pc", home: null },
      AT,
      "live-last.abc-def.tmp",
      {
        write: async (name: string, text: string) => {
          written.push({ name, text });
        },
        sleep: async () => {},
        partChars: 1000,
      },
    );
    const whole = copy.copyText(v, { here: "pc", home: null }, AT);
    const parts = written.slice(0, -1);
    expect(parts.map((p) => p.text).join("")).toBe(whole);
    for (const p of parts) expect(p.text.length).toBeLessThanOrEqual(1000);
    expect(parts.map((p) => p.name)).toEqual(
      parts.map((_, n) => `live-last.abc-def.${n}.tmp`),
    );
    expect(written.at(-1)).toEqual({
      name: "live-last.abc-def.tmp",
      text: JSON.stringify({ liveParts: parts.length, id: "abc-def" }),
    });
    expect(r).toEqual({ index: "live-last.abc-def.tmp", chars: whole.length });
  });
  // The owner's window still runs main's build, which saves live/last.json in the older shape (one JSON document); both
  // windows share that file. Its load put every value in one go and the runtime's limit cut it off in the PC's window:
  // the window then never started its store reads. It pauses like the newer shape, and before its first slice too.
  test("a copy in the older shape loads a slice at a time, pausing before the first slice", async () => {
    let t = 0;
    const clock = () => {
      t += 30;
      return t;
    };
    const order: string[] = [];
    const v = new store.LiveValues();
    for (let i = 0; i < 20; i++)
      v.set("tasks", `pc.FC.T${i}`, { id: `T${i}`, status: "todo" }, AT);
    v.complete = true;
    const back = new store.LiveValues();
    const r = await copy.loadCopySliced(back, JSON.stringify(v.toJSON(AT)), {
      now: clock,
      sleep: async () => {
        order.push(`pause@${back.size()}`);
      },
      budgetMs: 50,
    });
    expect(r.ok).toBe(true);
    expect(back.size()).toBe(20);
    expect(order[0]).toBe("pause@0");
    expect(order.filter((o) => o !== "pause@0").length).toBeGreaterThan(0);
  });
  test("a broken line is skipped, the rest loads", () => {
    const text = `${copy.COPY_MAGIC}\n{"asOf":null}\n["fleet","a._.machine",{"x":1}]\nnot json\n["fleet","b._.machine",{"x":2}]`;
    const v = new store.LiveValues();
    expect(copy.loadCopy(v, text).ok).toBe(true);
    expect(v.size()).toBe(2);
  });
});

describe("where the copy is found at open", () => {
  test("the fleet home remembered from the last run, with no program call", () => {
    expect(copy.copyDir("W:\\Code\\home")).toBe("W:/Code/home/live");
    expect(copy.copyDir("/Users/x/Library/FleetCommand/")).toBe(
      "/Users/x/Library/FleetCommand/live",
    );
    expect(copy.copyDir(null)).toBeNull();
    expect(copy.copyDir("")).toBeNull();
  });
});

describe("the redraw (a lost timer cannot freeze it)", () => {
  test("draws at once, then at most once per period", () => {
    let t = 0;
    const timers: Array<{ at: number; f: () => void }> = [];
    let drawn = 0;
    const r = copy.createRedraw({
      now: () => t,
      after: (ms: number, f: () => void) => timers.push({ at: t + ms, f }),
      every: 250,
      go: () => drawn++,
    });
    r.request();
    expect(drawn).toBe(1);
    t = 10;
    r.request();
    r.request();
    expect(drawn).toBe(1);
    expect(timers.length).toBe(1);
    t = 260;
    timers.shift()!.f();
    expect(drawn).toBe(2);
  });
  test("a timer that never fires is given up after a while: the next change draws", () => {
    let t = 0;
    let drawn = 0;
    const r = copy.createRedraw({
      now: () => t,
      after: () => {},
      every: 250,
      go: () => drawn++,
    });
    r.request();
    t = 10;
    r.request(); // its timer is lost
    expect(drawn).toBe(1);
    t = 5000;
    r.request();
    expect(drawn).toBe(2);
  });
});

describe("a store that stays down (task P30.SS1.SH1.T33)", () => {
  test("a retry that fails the same way draws nothing; any other news draws", () => {
    let drawn = 0;
    const news = copy.newsOnly(() => drawn++);
    const told = (phase: string, error: string | null, polling = false) => {
      const before = drawn;
      news({ phase, error, polling });
      return drawn > before;
    };
    expect(told("connecting", null)).toBe(true);
    expect(told("down", "no answer")).toBe(true);
    expect(told("down", "no answer", true)).toBe(false); // it tries again
    expect(told("down", "no answer")).toBe(false);
    expect(told("down", "wrong password")).toBe(true);
    expect(told("live", null)).toBe(true);
    expect(told("live", null, true)).toBe(true);
    expect(told("down", "wrong password")).toBe(true); // down again after live is news
  });
});

describe("the fill (the one interface stage 3 replaces)", () => {
  function clock() {
    let t = 0;
    const waits: Array<{ at: number; res: () => void }> = [];
    return {
      now: () => t,
      sleep: (ms: number) =>
        new Promise<void>((res) => waits.push({ at: t + ms, res })),
      async advance(ms: number) {
        const end = t + ms;
        for (;;) {
          await new Promise((r) => setTimeout(r, 0));
          waits.sort((a, b) => a.at - b.at);
          const w = waits[0];
          if (!w || w.at > end) break;
          waits.shift();
          t = w.at;
          w.res();
        }
        t = end;
        await new Promise((r) => setTimeout(r, 0));
      },
    };
  }
  test("runs each source at its pace; a failing source keeps every value and tries again sooner", async () => {
    const c = clock();
    const values = new store.LiveValues();
    let reads = 0;
    let fail = false;
    const changes: string[] = [];
    const fill = copy.createFill({
      values,
      now: c.now,
      sleep: c.sleep,
      onChange: (name: string) => changes.push(name),
      sources: [
        {
          name: "store",
          everyMs: 1000,
          downMs: 100,
          limitMs: 500,
          read: async () => {
            reads++;
            if (fail) throw new Error("no answer");
            values.set("fleet", "mac._.machine", { n: reads });
            return true;
          },
        },
      ],
    });
    fill.start();
    await c.advance(0);
    expect(reads).toBe(1);
    expect(fill.state().store.phase).toBe("ok");
    expect(changes).toEqual(["store"]);
    fail = true;
    await c.advance(1000);
    expect(reads).toBe(2);
    expect(fill.state().store.phase).toBe("down");
    expect(fill.state().store.error).toContain("no answer");
    expect(values.get("fleet", "mac._.machine")).toEqual({ n: 1 });
    await c.advance(100);
    expect(reads).toBe(3);
    fill.stop();
  });
  test("a read that never answers ends at its time limit", async () => {
    const c = clock();
    const fill = copy.createFill({
      values: new store.LiveValues(),
      now: c.now,
      sleep: c.sleep,
      sources: [
        {
          name: "slow",
          everyMs: 1000,
          downMs: 100,
          limitMs: 500,
          read: () => new Promise(() => {}),
        },
      ],
    });
    fill.start();
    await c.advance(550);
    expect(fill.state().slow.phase).toBe("down");
    expect(fill.state().slow.error).toContain("500");
    fill.stop();
  });
  test("pollNow reads every source at once", async () => {
    const c = clock();
    let reads = 0;
    const fill = copy.createFill({
      values: new store.LiveValues(),
      now: c.now,
      sleep: c.sleep,
      sources: [
        {
          name: "s",
          everyMs: 60000,
          downMs: 100,
          limitMs: 500,
          read: async () => {
            reads++;
            return false;
          },
        },
      ],
    });
    fill.start();
    await c.advance(0);
    expect(reads).toBe(1);
    fill.pollNow();
    await c.advance(0);
    expect(reads).toBe(2);
    fill.stop();
  });
  test("stuck: a source that has not moved for far longer than it should", () => {
    const st = {
      s: {
        phase: "reading",
        startedAt: 0,
        endedAt: null,
        everyMs: 1000,
        limitMs: 500,
      },
    };
    expect(copy.fillStuck(st, 1000)).toBe(false);
    expect(copy.fillStuck(st, 60000)).toBe(true);
    const ok = {
      s: {
        phase: "ok",
        startedAt: 0,
        endedAt: 10,
        everyMs: 1000,
        limitMs: 500,
      },
    };
    expect(copy.fillStuck(ok, 2000)).toBe(false);
    expect(copy.fillStuck(ok, 120000)).toBe(true);
  });
});

// The status bar showed "0 agents · 0 working" 1 s after the open while the copy was still loading (Mac proof, 23 Dec).
describe("countKnown", () => {
  test("a count shows only once it was read, and read from the copy once the copy is usable", () => {
    const base = {
      read: true,
      fromCopy: true,
      usable: true,
      ready: true,
      waiting: false,
    };
    expect(copy.countKnown(base)).toBe(true);
    expect(copy.countKnown({ ...base, read: false })).toBe(false);
    expect(copy.countKnown({ ...base, waiting: true })).toBe(false);
    expect(copy.countKnown({ ...base, ready: false })).toBe(false);
    expect(copy.countKnown({ ...base, fromCopy: false })).toBe(false);
    expect(copy.countKnown({ ...base, usable: false, fromCopy: false })).toBe(
      true,
    );
  });
});
