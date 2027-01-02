// Task P39.SS2.SH2.T2: the Board draws what `fleetctl board` prints, so opening it asks the store for no task, agent or
// decision of the project. The store is a made-up one that holds a plan as large as the owner's largest, and what it sends is
// counted in bytes. A demo project's Board is drawn from its own tasks.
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
const board: Any = await import(mod("boardview.js"));
const demo: Any = await import(mod("demo.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const SLUG = "local:Alpha";
const words = (n: number) => "word after word ".repeat(n);

const plan = madeUpPlan("Alpha", 3600);
const changes = planChanges({ machine: "pc", spacedock: "Alpha" }, null, plan);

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

/** The plan and, as on the owner's largest project, 658 agents and 1,281 decisions, one of them still open. */
function filled() {
  const s = new CountingStore();
  const summaries = new Summaries();
  const put = (bucket: string, key: string, value: unknown) => {
    s.put(bucket, key, value);
    summaries.note(bucket, key, value as Any);
  };
  s.put("fleet", "pc._.machine", { version: "1" });
  s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha", path: "/x/Alpha" });
  for (const c of changes) if (c.op === "put") put(c.bucket, c.key, c.value);
  for (let i = 0; i < 658; i++)
    put("agents", `pc.Alpha.T${i}`, {
      name: `cmd-T${i}`,
      task: `T${i}`,
      class: "claude-code",
      state: "done",
      line: words(55),
    });
  for (let i = 0; i < 1281; i++)
    put("decisions", `pc.Alpha.Q${i}`, {
      id: `Q${i}`,
      prompt: words(80),
      ...(i ? { state: "answered", answer: "yes" } : { state: "open" }),
    });
  for (const c of summaries.changes())
    if (c.op === "put") s.put(c.bucket, c.key, c.value);
  return s;
}

/** The bytes of everything the store holds of the project's tasks, agents and decisions. */
const held = (s: FakeStore) =>
  ["KV_tasks", "KV_agents", "KV_decisions"]
    .flatMap((name) => s.streams.get(name)?.msgs ?? [])
    .reduce((n, m) => n + m.data.length, 0);

let restore: () => void;
let client: Any = null;
let asOf: unknown;
beforeEach(() => {
  asOf = lib.liveValues().asOf;
  restore = mock.keepModState();
});
afterEach(() => {
  client?.stop();
  client = null;
  forgetLive(lib, mock.sharedStore);
  mock.sharedStore.delete("mp.center");
  mock.sharedStore.delete("mp.demo");
  restore();
  lib.liveValues().asOf = asOf;
});

/** The window as livestart.js puts it together, first on the Dashboard with the project Alpha picked. */
async function windowOn() {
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
  const poll = async () => {
    s.bytes = 0;
    s.sent = [];
    const p = pages.plan();
    expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
    await p.done({ save: false });
    return { bytes: s.bytes, sent: [...s.sent] };
  };
  await pages.open();
  await poll();
  return {
    s,
    pages,
    async go(view: Any) {
      mock.sharedStore.set("mp.view", view);
      await pages.open();
      return poll();
    },
  };
}

const ofProject = (subjects: string[]) =>
  subjects.filter((x) => /^\$KV\.(tasks|agents|decisions)\./.test(x));

describe("the Board", () => {
  test("opening it sends nothing of the project's tasks, agents or decisions", async () => {
    const w = await windowOn();
    // The made-up project is as large as the owner's, or the nought below would prove nothing.
    expect(held(w.s)).toBeGreaterThan(6 * MB);
    const got = await w.go({ kind: "project", slug: SLUG, tab: "board" });
    // The plan's own name is kept beside the tasks and is no task: the page's header says it.
    expect(
      ofProject(got.sent).filter((x) => x !== "$KV.tasks.pc.Alpha.plan"),
    ).toEqual([]);
    expect(got.bytes).toBeLessThan(0.002 * MB);
    expect(w.pages.ready()).toBe(true); // it does not go on saying that it reads
    expect(lib.liveProjectsNow().find((p: Any) => p.slug === SLUG).desc).toBe(
      plan.title,
    );
    // And a demo project's Board, which reads no store, is still drawn from its own tasks.
    mock.sharedStore.set("mp.demo", true);
    const s = board.boardState(demo.DEMO_PROJECT, null);
    expect(s.err).toBe("");
    expect(s.board.counts.targets).toBe(
      demo.DEMO_PROJECT.tasks.filter((x: Any) => x.kind !== "epic").length,
    );
  }, 30000);
});
