// Task P30.SS2.SH1.T11: what was last known of a machine while the live store is away: its agents and its spend, with their
// time (lib.lastKnown). Spend left the machine out of its totals and Projects said "no Commander is on it" (P30.SS2.SH3.T5).
import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { forgetLive } from "./fake-live-store.ts";
import {
  keepModState,
  resetSharedStore,
  sharedStore,
} from "./herdr-mod-mock.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const lib: Any = await import(
  new URL("../mods/fleet-view/lib.js", import.meta.url).href
);
const heard = () => (globalThis as Any).__fvCrewHeard;

const START = Date.parse("2026-12-29T12:00:00Z");
let now = START;
const pass = (ms: number) => {
  now += ms;
  setSystemTime(new Date(now));
};
const panel = { day: "2026-12-29", total: { cost_usd: 3.5 } };

/** The ROG and this Mac, each heard from now; on the ROG one agent works, one waits, one sleeps. */
function fill() {
  const v = lib.liveValues();
  const at = new Date(now).toISOString();
  for (const m of ["mac", "rog"]) {
    v.set("fleet", `${m}._.machine`, {
      os: "linux",
      reachable: true,
      watcher: { lastPassAt: at },
    });
    v.set("spacedocks", `${m}.Orchard.listing`, {
      name: "Orchard",
      path: "/work/orchard",
    });
  }
  const put = (m: string, id: string, more: Any) => {
    v.set("tasks", `${m}.Orchard.${id}`, {
      id,
      level: "task",
      title: `Job ${id}`,
      status: "doing",
    });
    v.set("agents", `${m}.Orchard.${id}`, {
      task: id,
      name: `cmd-${id}`,
      kind: "commander",
      state: "working",
      at,
      ...more,
    });
  };
  put("mac", "M1", { live: { status: "working", at } });
  put("rog", "W1", { live: { status: "working", at } });
  put("rog", "I1", { live: { status: "idle", at } });
  put("rog", "S1", { asleep: true, sleptAt: at });
  v.set("spend", "rog._.panel", { ok: true, json: panel });
  v.set("spend", "rog._.usage", { ok: false, err: "no logs" });
}
/** The window's own look at the crew, once a second. */
const turn = () => new Promise((r) => setImmediate(r)); // one crew is worked out in each turn
const look = async () => {
  await turn();
  lib.liveProjectsNow();
  lib.crewBrief();
};
const away = async (ms: number) => {
  lib.setLiveState({ phase: "down", error: "no answer", liveAt: now });
  pass(ms);
  await turn();
};

let restore = () => {};
beforeEach(() => {
  restore = keepModState();
  now = START;
  setSystemTime(new Date(now));
  resetSharedStore();
  forgetLive(lib, sharedStore);
  lib.resetReads();
  Object.assign(heard(), { at: 0, by: new Map(), crew: null });
  lib.setLiveWho({ here: "mac", home: "mac" });
  lib.setLiveState({ phase: "live", error: null });
  fill();
});
afterEach(() => {
  Object.assign(heard(), { at: 0, by: new Map(), crew: null });
  forgetLive(lib, sharedStore);
  lib.resetReads();
  resetSharedStore();
  setSystemTime();
  restore();
});

test("nothing while the store answers, also of a machine that is really off", async () => {
  await look();
  expect(lib.lastKnown("rog")).toBeNull();
  // The ROG goes silent, the store and this machine do not.
  pass(20 * 60_000);
  lib.liveValues().set("fleet", "mac._.machine", {
    os: "darwin",
    reachable: true,
    watcher: { lastPassAt: new Date(now).toISOString() },
  });
  await look();
  expect(lib.silentSince("rog")).not.toBeUndefined();
  expect(lib.lastKnown("rog")).toBeNull();
});

test("the store away: the machine's agents as they were last, with their time", async () => {
  await look();
  await away(40_000);
  const k = lib.lastKnown("rog");
  expect(k.agentsAt).toBe(START);
  expect(
    k.agents.map((a: Any) => [a.project, a.task, a.name, a.word]).sort(),
  ).toEqual([
    ["Orchard", "I1", "cmd-I1", "waiting"],
    ["Orchard", "S1", "cmd-S1", "asleep"],
    ["Orchard", "W1", "cmd-W1", "working"],
  ]);
  expect(k.agents[0].slug).toBe("rog:Orchard");
});

test("the store away: the machine's spend as it was last, with the time the store was heard; a read that failed is none", async () => {
  await look();
  await away(40_000);
  const k = lib.lastKnown("rog");
  expect(k.spend.panel).toEqual(panel);
  expect(k.spend.usage).toBeNull();
  expect(k.spend.history).toBeNull();
  expect(k.spendAt).toBe(lib.storeHeardAt());
  expect(k.spendAt).toBeGreaterThanOrEqual(START);
  expect(k.spendAt).toBeLessThan(now);
});

test("a window opened while the store is away has seen no agent: not known, which is not none", async () => {
  await away(40_000);
  const k = lib.lastKnown("rog");
  expect(k.agents).toBeNull();
  expect(k.agentsAt).toBeNull();
  expect(k.spend.panel).toEqual(panel);
});

test("a machine that had no agent has an empty list, not an unknown one", async () => {
  const v = lib.liveValues();
  for (const id of ["W1", "I1", "S1"])
    v.set("agents", `rog.Orchard.${id}`, null);
  await look();
  await away(40_000);
  expect(lib.lastKnown("rog").agents).toEqual([]);
});

test("this machine: its agents only the store tells of, and no old spend", async () => {
  await look();
  await away(90_000);
  const k = lib.lastKnown("local");
  expect(k.agents.map((a: Any) => a.name)).toEqual(["cmd-M1"]);
  expect(k.spend).toBeNull();
});

test("the store is back and the machine has spoken: nothing old is given any more", async () => {
  await look();
  await away(40_000);
  lib.setLiveState({ phase: "live", error: null });
  fill();
  await look();
  expect(lib.lastKnown("rog")).toBeNull();
});
