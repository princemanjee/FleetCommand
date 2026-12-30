// Task P30.SS2.SH2.T8, supervisor's message 18: a second look at P30.SS2.SH1.T11's commits after d6e34bc2, tests only, to break
// them; message 27: the cure of lib.js brought over by hand. The find in the Dashboard's wait rule (95b93344: after the store was
// away five minutes, one lost step left the charts on Reading) needs T11's dashboard.js, which this branch does not take; that
// test is out of this file and stays on T11's branch (a02f16f5 mends it there).
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { logLine } from "../src/livestore-keys.ts";
import { eventsForScreen } from "../src/screen-helpers.ts";
import { forgetLive } from "./fake-live-store.ts";
import {
  keepModState,
  resetReadTextFileHandler,
  resetSharedStore,
  setExecHandler,
  setReadTextFileHandler,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(new URL(`../mods/fleet-view/${f}`, import.meta.url).href);
const lib = await load("lib.js");
const dash = await load("dashboard.js");
const pace = await load("drawpace.js");

const START = Date.parse("2026-12-29T12:00:00Z");

let restore = () => {};
function fresh() {
  setSystemTime(new Date(START));
  resetSharedStore();
  forgetLive(lib, sharedStore);
  lib.resetReads();
  dash.forgetDash();
  sharedStore.set("mp.view", { kind: "dashboard" });
  lib.setLiveWho({ here: "mac", home: "mac" });
  lib.setLiveState({ phase: "live", error: null });
  const v = lib.liveValues();
  v.set("spacedocks", "mac.Orchard.listing", {
    name: "Orchard",
    path: "/work/orchard",
  });
  for (const [id, status] of [
    ["T1", "doing"],
    ["T2", "todo"],
  ])
    v.set("tasks", `mac.Orchard.${id}`, {
      id,
      level: "task",
      title: `Job ${id}`,
      status,
    });
}
beforeEach(() => {
  restore = keepModState();
  setRecordElements(true);
  setExecHandler(async () => ({ code: 1, stdout: "", stderr: "no" }));
});
afterEach(() => {
  dash.forgetDash();
  pace.flushNotes();
  setRecordElements(false);
  lib.setLivePending(false);
  forgetLive(lib, sharedStore);
  lib.resetReads();
  resetSharedStore();
  setSystemTime();
  restore();
});

// lib.js wholeRead joins the last whole read of a local ledger (LEDGER_BASE) and the live copy's part (its newest CHAT_LINES
// lines) where the part's lines are newer than the read's last. While the project is in view its ledger is not read whole
// again, so once more than CHAT_LINES lines came meanwhile, those between the read's end and the part's first are in neither:
// eventsRead (the Map's agents that ended) gets a list with a hole in it and says it is whole.
test("a project in view while 500 lines come: what eventsRead gives has no hole in it", async () => {
  fresh();
  const slug = "local:Harbour";
  const T0 = START - 3_600_000;
  const ledger: Record<string, unknown>[] = [];
  const add = (i: number) => {
    const r = {
      v: 1,
      id: `r${i}`,
      ts: new Date(T0 + i * 1000).toISOString(),
      kind: "message.say",
      actor: "first-mate",
      data: { from: "first-mate", to: "admiral", text: `line ${i}` },
    };
    ledger.push(r);
    return r;
  };
  for (let i = 0; i < 10; i++) add(i);
  setReadTextFileHandler(async (path) => {
    if (/events\.jsonl$/.test(path)) throw new Error("larger than 1 MiB");
    return null;
  });
  setExecHandler(async (_c, args = []) => {
    const a = args.map(String);
    const i = a.indexOf("events");
    if (i < 0) return { code: 1, stdout: "", stderr: "no" };
    const limit = Number(a[a.indexOf("--limit") + 1]);
    const older = a.includes("--older-days")
      ? Number(a[a.indexOf("--older-days") + 1])
      : 0;
    return {
      code: 0,
      stdout: JSON.stringify(eventsForScreen(ledger as never, limit, older)),
      stderr: "",
    };
  });
  try {
    lib.cacheSpacedocks([
      { slug, name: "Harbour", fleet: "local", path: "/work/harbour" },
    ]);
    lib.setLiveWho({ here: "mac", home: "mac" });
    lib.setLivePages({
      ready: () => true,
      baseReady: () => true,
      opening: () => false,
      chatReady: () => true,
      chatRead: () => true,
    });
    // Not in view: its ledger is read whole.
    sharedStore.set("mp.project", "local:Other");
    expect((await lib.loadEvents(slug)).length).toBe(10);
    // In view; 500 lines come, and the live copy keeps its newest 400.
    sharedStore.set("mp.project", slug);
    const v = lib.liveValues();
    for (let i = 10; i < 510; i++) {
      const r = add(i);
      if (i >= 110) v.set("log", `mac.Harbour.${r.id}`, logLine(r as never));
    }
    await lib.loadEvents(slug);
    const got = lib.eventsRead(slug);
    if (got !== null) {
      // Whatever it holds, no line is missing between its first and its last.
      const n = got.map((e: Any) => Number(String(e.id).slice(1)));
      const holes = n.filter(
        (x: number, k: number) => k > 0 && x !== n[k - 1] + 1,
      );
      expect(holes).toEqual([]);
    }
  } finally {
    for (let i = 110; i < 510; i++)
      lib.liveValues().set("log", `mac.Harbour.r${i}`, undefined);
    lib.setLivePages(null);
    lib.clearSpacedockCache();
    resetReadTextFileHandler();
  }
});
