// Task P39.SS2.SH2.T3: Overview and Activity ask for counts and the tickets they name, never the whole plan. The store is a
// made-up one with a plan as large as the owner's largest, and what it sends of the tasks is counted in bytes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { madeUpPlan, madeUpRecords } from "../dev/made-up-fleet.ts";
import { planChanges, recordChanges } from "../src/livestore-keys.ts";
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
const page: Any = await import(mod("projectactivity.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const SLUG = "local:Alpha";

const plan = madeUpPlan("Alpha", 3600);
const items = plan.items as Any[];
const changes = planChanges({ machine: "pc", spacedock: "Alpha" }, null, plan);
const summaries = new Summaries();
for (const c of changes)
  if (c.op === "put") summaries.note(c.bucket, c.key, c.value);
// The chat's lines as the watcher puts them for that plan's work.
const lines = madeUpRecords(plan).flatMap((r) =>
  recordChanges(
    { machine: "pc", spacedock: "Alpha" },
    r as Any,
    () => undefined,
  ),
) as Any[];

class CountingStore extends FakeStore {
  taskBytes = 0;
  override connect() {
    const conn = super.connect();
    const read = conn.read;
    conn.read = async () => {
      const got = await read();
      const head = got && new TextDecoder().decode(got.subarray(0, 300));
      if (got && head?.includes("Nats-Subject: $KV.tasks."))
        this.taskBytes += got.length;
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
  for (const c of lines)
    if (c.op === "append") s.log(`pc.Alpha.${c.value.id}`, c.value);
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

/** The window as livestart.js puts it together, on the project Alpha's tab `tab`. */
async function windowOn(tab: string) {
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
  mock.sharedStore.set("mp.view", { kind: "project", slug: SLUG, tab });
  const poll = async () => {
    const p = pages.plan();
    expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
    await p.done({ save: false });
  };
  await pages.open();
  await poll();
  const project = () => lib.liveProjectsNow().find((p: Any) => p.slug === SLUG);
  project(); // builds the projects, which loadEvents looks its spacedock up in
  const ws: Any = {
    events: await lib.loadEvents(SLUG),
    eventsOf: "Alpha",
    navPush() {},
  };
  return { s, poll, project, ws };
}

const words = (e: Any): string[] =>
  typeof e === "string"
    ? [e]
    : Array.isArray(e)
      ? e.flatMap(words)
      : (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) =>
          op === "child" || op === "children" ? words(v[0]) : [],
        );
const theme = new Proxy({}, { get: () => "#123456" });
function draw(f: () => unknown): string {
  mock.setRecordElements(true);
  try {
    return words(f()).join("\n");
  } finally {
    mock.setRecordElements(false);
  }
}
const titleOf = (id: string) => items.find((x) => x.id === id).title as string;
/** The tickets the first `n` runs name. */
const named = (w: Any, n: number): string[] =>
  page
    .projectRuns(w.ws, w.project(), null)
    .slice(0, n)
    .map((r: Any) => String(r.task ?? ""))
    .filter(Boolean);

describe("Activity", () => {
  test("at most 0.1 MB of tasks: the tickets of the runs on screen, then the next 40", async () => {
    // The made-up plan is as large as the real one, or the numbers below would prove nothing.
    const planBytes = changes.reduce(
      (n, c) => n + (c.op === "put" ? JSON.stringify(c.value).length : 0),
      0,
    );
    expect(planBytes).toBeGreaterThan(5 * MB);
    const w = await windowOn("activity");
    const view = () => draw(() => page.activityView(w.ws, theme, w.project()));
    view();
    await w.poll();
    expect(w.s.taskBytes).toBeGreaterThan(0);
    expect(w.s.taskBytes).toBeLessThanOrEqual(0.1 * MB);
    const first = named(w, 40);
    expect(first.length).toBeGreaterThan(20);
    const shown = view();
    for (const id of first) expect(shown).toContain(`#${id} ${titleOf(id)}`);

    w.s.taskBytes = 0;
    w.ws.paRunsN = 80;
    view();
    const next = named(w, 80).slice(first.length);
    await w.poll();
    expect(w.s.taskBytes).toBeGreaterThan(0);
    expect(w.s.taskBytes).toBeLessThanOrEqual(0.1 * MB);
    const more = view();
    for (const id of next) expect(more).toContain(`#${id} ${titleOf(id)}`);
  }, 30000);
});

describe("Overview", () => {
  test("reads no whole project: only the tickets its Activity card names", async () => {
    const w = await windowOn("overview");
    // Nothing of the plan but its own name, which the header says.
    expect(w.s.taskBytes).toBeLessThan(1000);
    expect(w.project().desc).toBe(plan.title);
    w.s.taskBytes = 0;
    const card = () =>
      draw(() => page.activitySection(w.ws, theme, w.project()));
    // Its id at once; the title when it is in.
    const before = card();
    for (const id of named(w, 5)) expect(before).toContain(`#${id}`);
    await w.poll();
    expect(w.s.taskBytes).toBeGreaterThan(0);
    expect(w.s.taskBytes).toBeLessThanOrEqual(0.02 * MB);
    const shown = card();
    for (const id of named(w, 5))
      expect(shown).toContain(`#${id} ${titleOf(id)}`);
    // The numbers are the whole plan's, from the summary. A ticket whose decision was answered counts as a Task again
    // (task P39.SS2.SH2.T6), so a hold no longer leaves a finished one out unless it is still open.
    const p = w.project();
    const done = items.filter(
      (x) =>
        x.level === "task" && x.status === "done" && x.hold?.state !== "open",
    ).length;
    expect(lib.planDone(p, 0)).toBe(done);
    expect(lib.planNumber(p, 7)).toBe(7);
  }, 30000);
});
