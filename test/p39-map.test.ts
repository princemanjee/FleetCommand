// Task P39.SS2.SH2.T8: the Map reads the ships it draws, past ships when asked. The store is a made-up one that holds a plan
// as large as the owner's largest, and what it sends is counted in bytes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { madeUpPlan } from "../dev/made-up-fleet.ts";
import { planChanges } from "../src/livestore-keys.ts";
import { Summaries } from "../src/livestore-summary.ts";
import { FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));
const start: Any = await import(mod("livestart.js"));
const map: Any = await import(mod("mapview.js"));
const mapReads: Any = await import(mod("reads-map.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const W = { machine: "pc", spacedock: "Alpha" };
const SLUG = "local:Alpha";

const plan = madeUpPlan("Alpha", 3600);
const tasks = plan.items.filter((x) => x.level === "task") as Any[];
const open = tasks.filter((x) => x.status !== "done");
const RUNNING = open.filter((x) => x.status === "doing").slice(0, 10);
const LONG = `${"a title that goes on ".repeat(14)}to its end`;
(RUNNING[0] as Any).title = LONG;
/** Agents whose Task finished weeks ago and whose terminal is gone: the past ships. */
const ENDED = tasks.filter((x) => x.status === "done").slice(0, 87);
/** One whose Task finished within the hour: its ship still stands on the map. */
const DOCKED = tasks.filter((x) => x.status === "done").at(-1) as Any;
DOCKED.completed = new Date(Date.now() - 600_000).toISOString();
/** One finished with no date on record: its ship stays docked too. */
const UNDATED = tasks.filter((x) => x.status === "done").at(-2) as Any;
delete UNDATED.completed;
const ON_MAP = [...RUNNING, DOCKED, UNDATED];

const agent = (x: Any, live: boolean) => ({
  task: x.id,
  name: `cmd-${x.id}`,
  rank: "build",
  class: "claude-code",
  at: live ? new Date().toISOString() : x.completed,
  ...(live
    ? { live: { status: "working", at: new Date().toISOString() } }
    : {}),
});
const changes = [
  ...planChanges(W, null, plan),
  ...[...ON_MAP, ...ENDED].map((x) => ({
    op: "put" as const,
    bucket: "agents" as const,
    key: `pc.Alpha.${x.id}`,
    value: agent(x, RUNNING.includes(x)),
  })),
];
const summaries = new Summaries();
for (const c of changes)
  if (c.op === "put") summaries.note(c.bucket, c.key, c.value);

class CountingStore extends FakeStore {
  bytes = 0;
  override connect() {
    const conn = super.connect();
    const read = conn.read;
    conn.read = async () => {
      const got = await read();
      this.bytes += got?.length ?? 0;
      return got;
    };
    return conn;
  }
}
function filled() {
  const s = new CountingStore();
  s.put("fleet", "pc._.machine", { version: "1" });
  s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha", path: "/x/Alpha" });
  for (const c of [...changes, ...summaries.changes()])
    if (c.op === "put") s.put(c.bucket, c.key, c.value);
  return s;
}

const M = () => (globalThis as Any).__fvMap;
let restore: () => void;
let client: Any = null;
let asOf: unknown;
beforeEach(() => {
  asOf = lib.liveValues().asOf;
  restore = mock.keepModState();
  mock.resetSharedStore();
});
afterEach(() => {
  client?.stop();
  lib.setLiveStepper(null);
  lib.setLivePoll(null);
  forgetLive(lib, mock.sharedStore);
  mapReads.wantKeys([], []); // the next file of the same run starts with no ships named
  Object.assign(M(), {
    projects: [],
    taskProjects: null,
    at: 0,
    sel: null,
    pastOpen: false,
    pastIn: undefined,
    pastAsked: false,
  });
  restore();
  lib.liveValues().asOf = asOf;
});

const words = (e: Any): string[] =>
  typeof e === "string"
    ? [e]
    : Array.isArray(e)
      ? e.flatMap(words)
      : (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) =>
          op === "child" || op === "children" ? words(v[0]) : [],
        );

/** The window as livestart.js puts it together, opened on the Dashboard with the project Alpha picked. */
async function window() {
  const s = filled();
  const values = lib.liveValues();
  const cursors = new Map();
  const pages = cache.createPages({
    values,
    cursors,
    sleep,
    view: start.pageShown,
    project: start.copyShown,
    chat: lib.projectCopy,
    panel: lib.panelProject,
    ticket: lib.panelTicket,
    meta: () => ({ here: "pc", home: "pc" }),
    readFile: async () => null,
    writeFile: async () => {},
    commit: async () => {},
  });
  lib.setLiveWho({ here: "pc", home: "pc" });
  lib.setLiveState({ phase: "live" });
  lib.setLivePages(pages);
  client = store.createLiveClient({
    join: { machine: "pc", host: "store", wsPort: 1 },
    connect: async () => s.connect(),
    password: async () => ({ ok: true, value: "x" }),
    values,
    cursors,
    follow: false,
    sleep,
    answerMs: 5000,
    pollLimitMs: 20000,
  });
  mock.sharedStore.set("mp.project", SLUG);
  mock.sharedStore.set("mp.center", "mp-view");
  mock.sharedStore.set("mp.view", { kind: "dashboard" });
  let jobs: Promise<unknown>[] = [];
  const cx: Any = {
    notify() {},
    timer: {
      after: (ms: number, f: Any) => {
        if (ms > 1) return; // the later ones are watchdogs
        jobs.push(Promise.resolve().then(() => f(cx)));
      },
      every: () => ({ cancel() {} }),
    },
    spawn: (f: Any) => {
      jobs.push(Promise.resolve(f({ ...cx, sleep })));
    },
  };
  const t = new Proxy({}, { get: () => "#123456" });
  const poll = async () => {
    const p = pages.plan();
    expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
    await p.done({ save: false });
  };
  /** One draw of the Map, its own read of the values ended and drawn again: everything it says. */
  const draw = async () => {
    mock.setRecordElements(true);
    try {
      M().at = 0;
      map.mapView({ contentW: () => 900 }, t, cx);
      await Promise.all(jobs);
      jobs = [];
      M().at = Date.now();
      return words(map.mapView({ contentW: () => 900 }, t, cx)).join("\n");
    } finally {
      mock.setRecordElements(false);
    }
  };
  await pages.open();
  await poll();
  s.bytes = 0;
  s.sent = [];
  return {
    s,
    pages,
    poll,
    draw,
    async openMap() {
      mock.sharedStore.set("mp.view", { kind: "map" });
      await pages.open();
      await poll();
      await draw(); // names what its ships need
      await poll();
      return draw();
    },
  };
}
const ships = () => map.mapShipFacts(M().projects);

describe("the Map", () => {
  test("opening it sends at most 0.1 MB, and draws the same ships and blocked tickets", async () => {
    const w = await window();
    const said = await w.openMap();
    expect(w.s.bytes).toBeLessThanOrEqual(0.1 * MB);
    // The running agents, each with its ticket: whole, where the summary's title is cut.
    const { all } = ships();
    expect(all.map((f: Any) => f.a.name).sort()).toEqual(
      ON_MAP.map((x) => `cmd-${x.id}`).sort(),
    );
    expect(all.find((f: Any) => f.a.task === RUNNING[0].id).cur.title).toBe(
      LONG,
    );
    const blocked = open.filter((x) => x.status === "blocked").length;
    expect(blocked).toBeGreaterThan(0);
    expect(said).toContain(`${blocked}\nTasks blocked`);
    // Past ships are not asked for, so no number is said of them.
    expect(said).toContain("Past ships");
    expect(said).not.toMatch(/Past ships \d/);
    // The made-up plan is as large as the real one, or the number above would prove nothing.
    expect(
      JSON.stringify(tasks).length + JSON.stringify(plan.items).length,
    ).toBeGreaterThan(5 * MB);
  }, 30000);

  test("left and opened again, it has the same ships and tickets", async () => {
    const w = await window();
    await w.openMap();
    mock.sharedStore.set("mp.view", { kind: "mailbox" });
    await w.pages.open();
    await w.poll();
    expect(await w.pages.letGo()).toBe(true); // the values were given back
    w.s.bytes = 0;
    await w.openMap();
    expect(w.s.bytes).toBeLessThanOrEqual(0.1 * MB);
    const { all } = ships();
    expect(all.map((f: Any) => f.a.name).sort()).toEqual(
      ON_MAP.map((x) => `cmd-${x.id}`).sort(),
    );
    expect(all.find((f: Any) => f.a.task === RUNNING[0].id).cur.title).toBe(
      LONG,
    );
  }, 30000);

  test("pressing Past ships reads the ended agents, and says Reading… meanwhile", async () => {
    const w = await window();
    await w.openMap();
    M().pastOpen = true;
    const before = await w.draw();
    expect(before).toContain("Reading…");
    expect(before).not.toContain("None yet.");
    await w.poll(); // the agents
    await w.draw(); // names their tickets
    await w.poll();
    const after = await w.draw();
    expect(after).not.toContain("Reading…");
    expect(after).toContain(`Past ships · ${ENDED.length}`);
    expect(after).toContain(`cmd-${ENDED[0].id}`);
    expect(ships().past.length).toBe(ENDED.length);
  }, 30000);
});
