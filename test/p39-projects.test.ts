// Task P39.SS2.SH2.T6: the Projects page draws the card of the project in view from its summary, as it draws every other
// card, so opening the page takes in no task and no agent. The store is a made-up one that holds a plan as large as the
// owner's largest, and what it sends is counted.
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
const view: Any = await import(mod("projectsview.js"));
const counts: Any = await import(mod("counts.js"));

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const W = { machine: "pc", spacedock: "Alpha" };
const SLUG = "local:Alpha";

function filled(plan: ReturnType<typeof madeUpPlan>) {
  const s = new FakeStore();
  s.put("fleet", "pc._.machine", { version: "1" });
  s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha", path: "/x/Alpha" });
  const changes = planChanges(W, null, plan);
  const summaries = new Summaries();
  for (let i = 0; i < 20; i++)
    changes.push({
      bucket: "agents",
      key: `pc.Alpha.a${i}`,
      op: "put",
      value: {
        task: `P1.SS1.SH1.T${i + 1}`,
        name: `cmd-${i}`,
        at: "2026-12-31",
      },
    });
  for (const c of changes)
    if (c.op === "put") summaries.note(c.bucket, c.key, c.value);
  for (const c of [...changes, ...summaries.changes()])
    if (c.op === "put") s.put(c.bucket, c.key, c.value);
  return s;
}

let restore: () => void;
let client: Any = null;
let asOf: unknown;
beforeEach(() => {
  asOf = lib.liveValues().asOf;
  restore = mock.keepModState();
});
afterEach(() => {
  client?.stop();
  lib.setLiveStepper(null);
  lib.setLivePoll(null);
  forgetLive(lib, mock.sharedStore);
  mock.sharedStore.delete("mp.center");
  restore();
  lib.liveValues().asOf = asOf;
});

/** The window as livestart.js puts it together, on the Dashboard with the project Alpha picked. */
async function windowOn(plan: ReturnType<typeof madeUpPlan>) {
  const s = filled(plan);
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
  const w = {
    s,
    async poll() {
      s.sent = [];
      const p = pages.plan();
      expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
      await p.done({ save: false });
      return [...s.sent] as string[];
    },
    async go(to: Any) {
      mock.sharedStore.set("mp.view", to);
      await pages.open();
      return w.poll();
    },
    /** The project's card as the Projects page works it out. */
    async card() {
      const P = view.projectsPage();
      P.rows = null;
      P.busy = 0;
      await view.loadProjectsPage(() => {});
      return view.cardsNow().rows.find((r: Any) => r.name === "Alpha");
    },
    /** Done and total as the project's Overview says them (workspace.js kpis). */
    async overview() {
      await w.go({ kind: "project", slug: SLUG, tab: "overview" });
      const p = lib.liveProjectsNow().find((x: Any) => x.slug === SLUG);
      const t = counts.taskTally(p.tasks);
      return {
        done: lib.planDone(p, t.done),
        total: lib.planDone(p, t.done) + lib.planNumber(p, t.open),
      };
    },
  };
  await pages.open();
  await w.poll();
  return w;
}

describe("the Projects page", () => {
  test("opening it takes in no task and no agent, and the project in view says what its Overview says", async () => {
    const w = await windowOn(madeUpPlan("Alpha", 3600));
    const sent = await w.go({ kind: "projects-page" });
    // Not one value of either bucket was sent, so not one byte of them.
    expect(sent.filter((x) => /^\$KV\.(tasks|agents)\./.test(x))).toEqual([]);
    const { progress } = await w.card();
    const said = await w.overview();
    expect(said.total).toBeGreaterThan(1000);
    expect({ done: progress.done, total: progress.total }).toEqual(said);
  }, 30000);

  test("a project whose Tasks were all finished long ago still counts them", async () => {
    const plan = madeUpPlan("Alpha", 40, Date.parse("2020-01-01T00:00:00Z"));
    for (const x of plan.items) {
      x.status = "done";
      x.completed ??= x.created;
      delete x.hold;
    }
    const w = await windowOn(plan);
    const sent = await w.go({ kind: "projects-page" });
    // Counted from the summary alone: no Task was read for it.
    expect(sent.filter((x) => /^\$KV\.(tasks|agents)\./.test(x))).toEqual([]);
    const card = await w.card();
    expect(card.noPlan).toBe(false);
    expect({ done: card.progress.done, total: card.progress.total }).toEqual({
      done: 40,
      total: 40,
    });
  }, 30000);
});

describe("the summary", () => {
  test("a Task whose decision was answered counts as a Task, not as a decision", () => {
    const summaries = new Summaries();
    summaries.note("tasks", "pc.Alpha.P1.SS1.SH1.T1", {
      id: "P1.SS1.SH1.T1",
      level: "task",
      status: "done",
      held: "answered",
    });
    const value = (summaries.changes()[0] as Any).value;
    expect(value.counts).toEqual({ "task:done": 1 });
  });
});
