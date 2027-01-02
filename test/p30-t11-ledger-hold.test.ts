// Task P30.SS2.SH1.T11: is a chat line lost, doubled, out of order or late, with the held ledger reads of P30.SS2.SH2.T8? Two were:
// a project that had been in view lost its older lines for good, and a second quick line came up to 20 s late.
// The ledger is an array here; fleetctl's `screen events` answers with the real eventsForScreen over it.
import {
  afterAll,
  beforeEach,
  describe,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { eventsForScreen } from "../src/screen-helpers.ts";
import {
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const lib: Any = await import(
  new URL("../mods/fleet-view/lib.js", import.meta.url).href
);
const live = (globalThis as Any).__fvLive;
const hold = { ...lib.LEDGER_HOLD };
const T0 = Date.now() - 3600_000;
let ledger: Any[] = [];
let n = 0;
let gate: Promise<void> | null = null;
let broken = false;
let asked: string[][] = [];
const rec = (kind = "message.say", more: Any = {}) => {
  n++;
  return {
    id: `id${n}`,
    ts: new Date(T0 + n * 1000).toISOString(),
    kind,
    actor: "ty",
    data: { from: "ty", to: "first-mate", text: `line ${n}`, ...more },
  };
};
const write = (kind?: string, published = true) => {
  const r = rec(kind);
  ledger.push(r);
  if (published) publish(r);
  return r;
};
const publish = (r: Any) =>
  lib.liveValues().set("log", `pc64.Shop.${r.id}`, {
    id: r.id,
    ts: r.ts,
    kind: r.kind,
    from: "ty",
    to: "first-mate",
    text: r.data.text,
  });
const slug = "local:Shop";
const said = (l: Any[]) =>
  l.filter((e) => e.type === "message").map((e) => e.text);
const inLedger = () =>
  ledger.filter((r) => r.kind === "message.say").map((r) => r.data.text);

beforeEach(() => {
  setSystemTime();
  resetSharedStore();
  lib.clearSpacedockCache();
  lib.resetReads();
  (globalThis as Any).__fvLastEvents.clear();
  (globalThis as Any).__fvLedgerBase?.clear();
  (globalThis as Any).__fvLastChat?.clear();
  Object.assign(lib.LEDGER_HOLD, { gapMs: hold.gapMs, againMs: hold.againMs });
  live.pages = undefined;
  live.values.buckets?.clear?.();
  lib.setLiveState({ phase: "live", error: null });
  lib.setLiveWho({ here: "pc64" });
  lib.cacheSpacedocks([
    { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
  ]);
  ledger = [];
  asked = [];
  gate = null;
  broken = false;
  setReadTextFileHandler(async (p) => {
    if (p.endsWith("events.jsonl")) throw new Error("exceeds 1 MiB");
    return null;
  });
  setExecHandler(async (_c, args = []) => {
    const a = args as string[];
    if (!a.includes("events")) return { code: 0, stdout: "[]", stderr: "" };
    if (broken) return { code: 1, stdout: "", stderr: "it failed" };
    asked.push(a);
    const num = (f: string) => Number(a[a.indexOf(f) + 1]);
    const out = JSON.stringify(
      eventsForScreen(
        [...ledger],
        num("--limit"),
        a.includes("--older-days") ? num("--older-days") : 0,
      ),
    );
    if (gate) await gate;
    return { code: 0, stdout: out, stderr: "" };
  });
});
afterAll(() => {
  setSystemTime();
  resetSharedStore();
  lib.clearSpacedockCache();
  lib.resetReads();
  (globalThis as Any).__fvLastEvents.clear();
  (globalThis as Any).__fvLedgerBase?.clear();
  setExecHandler(async () => ({ code: 0, stdout: "[]", stderr: "" }));
  resetReadTextFileHandler();
  lib.setLiveWho({ here: null });
  live.pages = undefined;
  lib.setLiveState({ phase: null, error: null });
  Object.assign(lib.LEDGER_HOLD, { gapMs: hold.gapMs, againMs: hold.againMs });
});

describe("late", () => {
  test("a chat line in the live values is on the next load, fleetctl's kept answers left alone", async () => {
    write();
    await lib.loadEvents(slug);
    write();
    expect(said(await lib.loadEvents(slug))).toEqual(inLedger());
    write();
    await lib.loadEvents(slug); // fleetctl's answer of a moment ago may stand here, for READ_TTL (4 s)
    setSystemTime(new Date(Date.now() + lib.READ_TTL + 100));
    expect(said(await lib.loadEvents(slug))).toEqual(inLedger());
  });
  test("two quick lines, the second while the read of the first runs", async () => {
    write();
    await lib.loadEvents(slug);
    let open = () => {};
    gate = new Promise((r) => {
      open = r as () => void;
    });
    write();
    const a = lib.loadEvents(slug);
    await Bun.sleep(5);
    write();
    const b = lib.loadEvents(slug);
    const c = lib.loadEvents(slug);
    open();
    gate = null;
    await a;
    await b;
    await c;
    setSystemTime(new Date(Date.now() + lib.READ_TTL + 100));
    expect(said(await lib.loadEvents(slug))).toEqual(inLedger());
  });
  test("the clock set back an hour does not hold a line for an hour", async () => {
    let reads = 0;
    const read = async () => ({ all: [++reads] });
    const now = Date.now();
    await lib.heldLedgerRead("clock", "Shop", false, read, now);
    await lib.heldLedgerRead(
      "clock",
      "Shop",
      true,
      read,
      now - 3600_000 + 60_000,
    );
    expect(reads).toBe(2);
  });
  test("the list of projects read anew while a read runs: the older answer does not stand over the newer", async () => {
    write();
    await lib.loadEvents(slug);
    let open = () => {};
    gate = new Promise((r) => {
      open = r as () => void;
    });
    write();
    const slow = lib.loadEvents(slug);
    await Bun.sleep(5);
    lib.clearSpacedockCache();
    lib.cacheSpacedocks([
      { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
    ]);
    lib.resetReads();
    write();
    const next = lib.loadEvents(slug);
    await Bun.sleep(5);
    open();
    gate = null;
    await slow;
    await next;
    setSystemTime(new Date(Date.now() + lib.READ_TTL + 100));
    expect(said(await lib.loadEvents(slug))).toEqual(inLedger());
  });
});

describe("lost", () => {
  /** The project is in view: its chat comes from the live copy, which holds only the newest chat lines. */
  const inView = async () => {
    sharedStore.set("mp.taskPanel", { slug, id: "x" });
    live.pages = {
      chatReady: () => true,
      ready: () => true,
      opening: () => false,
    };
    const got = await lib.loadEvents(slug);
    sharedStore.delete("mp.taskPanel");
    return got;
  };
  for (const len of [900, 901, 902])
    test(`a change of project (${len} records): what the live copy did not hold is still there`, async () => {
      for (let i = 0; i < len; i++)
        write(i % 3 ? "usage.tokens" : "message.say", i >= 600);
      await lib.loadEvents(slug);
      expect(said(await lib.loadEvents(slug))).toEqual(inLedger());
      const seen = await inView();
      expect(seen.length).toBeLessThan(ledger.length); // the copy's part only, as designed
      for (let i = 0; i < 4; i++) {
        lib.resetReads();
        lib.cacheSpacedocks([
          { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
        ]);
        write();
        const got = said(await lib.loadEvents(slug));
        expect(got.length).toBe(inLedger().length);
      }
    });
  test("the project left again with no new line: its whole chat stands", async () => {
    for (let i = 0; i < 901; i++)
      write(i % 3 ? "usage.tokens" : "message.say", i >= 600);
    await lib.loadEvents(slug);
    await inView();
    lib.cacheSpacedocks([
      { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
    ]);
    expect(said(await lib.loadEvents(slug)).length).toBe(inLedger().length);
  });
  test("how long the loss lasts", async () => {
    for (let i = 0; i < 901; i++)
      write(i % 3 ? "usage.tokens" : "message.say", i >= 600);
    await inView();
    const short: number[] = [];
    for (let i = 0; i < 300; i++) {
      lib.resetReads();
      lib.cacheSpacedocks([
        { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
      ]);
      write();
      short.push(inLedger().length - said(await lib.loadEvents(slug)).length);
    }
    expect(short.filter(Boolean)).toEqual([]);
  });
  // The Map counts who ended from eventsRead, and says "at least" only where it gives null.
  test("what the window has read is the last whole read and the newer live lines, not the live part", async () => {
    for (let i = 0; i < 901; i++)
      write(i % 3 ? "usage.tokens" : "message.say", i >= 600);
    await lib.loadEvents(slug);
    write();
    write();
    await inView();
    expect(said(lib.eventsRead(slug))).toEqual(inLedger());
    expect(lib.eventsRead(slug)).toBe(lib.eventsRead(slug)); // the same list, so what is made of it is kept
  });
  test("a live part that is cut at its limit, with no whole read before it, is not read; a short one is", async () => {
    for (let i = 0; i < 30; i++) write();
    await inView();
    expect(said(lib.eventsRead(slug))).toEqual(inLedger());
    for (let i = 0; i < 400; i++) write();
    await inView();
    expect(lib.eventsRead(slug)).toBeNull();
  });
  test("another machine's lines from the live copy are a part too: cut at its limit they are not taken for the whole", async () => {
    const far = "rog:Shop";
    const list = () =>
      lib.cacheSpacedocks([
        { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
        { slug: far, name: "Shop", path: "/r/Shop", fleet: "rog" },
      ]);
    list();
    const put = () => {
      const r = rec();
      lib.liveValues().set("log", `rog.Shop.${r.id}`, {
        id: r.id,
        ts: r.ts,
        kind: r.kind,
        from: "ty",
        to: "first-mate",
        text: r.data.text,
      });
      return r.data.text;
    };
    live.pages = {
      ready: () => true,
      baseReady: () => true,
      opening: () => false,
      chatReady: () => true,
      chatRead: () => true,
    };
    sharedStore.set("mp.project", "local:Other"); // not in view
    const all = Array.from({ length: 30 }, put);
    await lib.loadEvents(far);
    expect(said(lib.eventsRead(far))).toEqual(all);
    for (let i = 0; i < 370; i++) put(); // the copy keeps 400: older ones may be gone
    list();
    const shown = await lib.loadEvents(far);
    expect(said(shown).length).toBe(400); // the chat still has what is here
    expect(lib.eventsRead(far)).toBeNull();
  });
  test("a copy of another machine is whole though the lines of all machines are over one read's limit", async () => {
    const far = "rog:Shop";
    lib.cacheSpacedocks([
      { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
      { slug: far, name: "Shop", path: "/r/Shop", fleet: "rog" },
    ]);
    live.pages = {
      ready: () => true,
      baseReady: () => true,
      opening: () => false,
      chatReady: () => true,
      chatRead: () => true,
    };
    sharedStore.set("mp.project", "local:Other"); // not in view
    const put = (machine: string) => {
      const r = rec();
      lib.liveValues().set("log", `${machine}.Shop.${r.id}`, {
        id: r.id,
        ts: r.ts,
        kind: r.kind,
        from: "ty",
        to: "first-mate",
        text: r.data.text,
      });
      return r.data.text;
    };
    // 90 is below CHAT_LINES, the most lines of one machine a read has.
    const theirs = Array.from({ length: 90 }, () => put("rog"));
    for (let i = 0; i < 390; i++) put("mac");
    await lib.loadEvents(far);
    expect(said(lib.eventsRead(far) ?? [])).toEqual(theirs);
  });
  test("a read that fails after the project was in view shows the whole chat, and says so", async () => {
    for (let i = 0; i < 901; i++)
      write(i % 3 ? "usage.tokens" : "message.say", i >= 600);
    await lib.loadEvents(slug);
    write();
    await inView();
    write();
    broken = true;
    lib.resetReads();
    lib.cacheSpacedocks([
      { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
    ]);
    const got = said(await lib.loadEvents(slug));
    expect(got).toEqual(inLedger().slice(0, -1)); // all but the line the failed read would have brought
    expect(lib.chatUnread(slug)).toContain("could not be read");
    broken = false;
    lib.resetReads();
    lib.cacheSpacedocks([
      { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
    ]);
    expect(said(await lib.loadEvents(slug))).toEqual(inLedger());
    expect(lib.chatUnread(slug)).toBeNull();
  });
  test("the store goes away after the project was in view: the whole chat comes back", async () => {
    for (let i = 0; i < 900; i++)
      write(i % 3 ? "usage.tokens" : "message.say", i >= 600);
    await inView();
    lib.setLiveWho({ here: null });
    for (let i = 0; i < 4; i++) {
      lib.resetReads();
      lib.cacheSpacedocks([
        { slug, name: "Shop", path: "/w/Shop", fleet: "local" },
      ]);
      write(undefined, false);
      const got = said(await lib.loadEvents(slug));
      expect(got.length).toBe(inLedger().length);
    }
  });
});

describe("cut, rotated, doubled, out of order", () => {
  const load = async () => {
    lib.resetReads();
    publish(rec());
    return lib.loadEvents(slug);
  };
  test("a ledger written anew, short or long, and one cut at its end", async () => {
    for (let i = 0; i < 500; i++) write();
    await load();
    ledger = ledger.slice(0, 450); // its end was lost
    expect(said(await load())).toEqual(inLedger());
    ledger = [rec(), rec()];
    expect(said(await load())).toEqual(inLedger());
    ledger = Array.from({ length: 700 }, () => rec());
    expect(said(await load())).toEqual(inLedger());
  });
  test("a record that stands twice in the last 200 is not multiplied", async () => {
    for (let i = 0; i < 400; i++) write();
    // The first of the last 200, once more near the end: written twice, as by a sync that ran again.
    ledger.push(ledger[202] as Any);
    ledger.push(rec());
    expect(ledger.at(-200)).toBe(ledger[202]);
    await load();
    for (let i = 0; i < 3; i++)
      expect(said(await load())).toHaveLength(ledger.length);
  });
  test("a thousand random steps give what a whole read gives", () => {
    let seed = 7;
    const rnd = (k: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % k;
    };
    const kinds = [
      "message.say",
      "approval.ask",
      "ship.report",
      "usage.tokens",
    ];
    const KEEP = 60;
    const LIMIT = 20;
    const whole = (l: Any[]) =>
      lib.mapLedgerEvents(eventsForScreen(l, KEEP, 31));
    const shape = (l: Any[]) =>
      l.map((e) => `${e.ts}|${e.kind}|${e.text}|${Boolean(e.brief)}`);
    const l: Any[] = Array.from({ length: 100 }, () => rec(kinds[rnd(4)]));
    let had = whole(l);
    for (let s = 0; s < 1000; s++) {
      for (let k = rnd(30); k > 0; k--) l.push(rec(kinds[rnd(4)]));
      const tail = lib.mapLedgerEvents(l.slice(-LIMIT));
      had =
        lib.ledgerTail(had, tail, LIMIT, Math.min(LIMIT, l.length), KEEP) ??
        whole(l);
      expect(shape(had)).toEqual(shape(whole(l)));
    }
  });
});
