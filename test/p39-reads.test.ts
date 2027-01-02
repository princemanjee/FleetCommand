// Task P39.SS2.SH1.T2, the owner's words of 1 Jan 2027: "First make each page ask only for what it shows". Every page and tab
// names its own reads, and the side panel of a ticket reads that ticket alone. The store is a made-up one that holds a plan as
// large as the owner's largest, and what it sends is counted in bytes.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { madeUpPlan } from "../dev/made-up-fleet.ts";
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
const panel: Any = await import(mod("taskpanel.js"));
const reads: Any = await import(mod("pagereads.js"));
const mapReads: Any = await import(mod("reads-map.js"));
const live: Any = await import(mod("livepages.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const W = { machine: "pc", spacedock: "Alpha" };
const SLUG = "local:Alpha";

/** The made-up plan, and what its watcher puts in the store for it. */
const plan = madeUpPlan("Alpha", 3600);
const item = (id: string) => plan.items.find((x) => x.id === id) as Any;
const tasks = plan.items.filter((x) => x.level === "task") as Any[];
/** An unfinished ticket that waits for another one, and one finished some weeks ago, of which the summary has no row. */
const OPEN = [...tasks]
  .reverse()
  .find((x) => x.after.length && x.status !== "done");
const OLD = tasks.find((x) => x.status === "done" && x.after.length);
const HISTORY = [
  { ts: "2026-12-30T10:00:00Z", by: "first-mate", text: "taken up" },
  { ts: "2026-12-31T10:00:00Z", by: "cmd", text: "sent back with a remark" },
];
OPEN.title = `The long one: ${"a title that goes on ".repeat(14)}to its end`;
OPEN.history = HISTORY;
for (const x of [OPEN, OLD])
  x.desc = `What ${x.id} asks for: ${"word after word ".repeat(40)}the last word of ${x.id}.`;

const changes = [
  ...planChanges(W, null, plan),
  ...recordChanges(
    W,
    {
      v: 1,
      id: "p1",
      ts: "2026-12-31T09:00:00Z",
      kind: "task.proof_run",
      data: { task: OPEN.id, passes: true, commands: 2 },
    } as Any,
    () => undefined,
  ),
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
  s.put("spacedocks", "pc.Beta.listing", { name: "Beta", path: "/x/Beta" });
  for (const c of [...changes, ...summaries.changes()])
    if (c.op === "put") s.put(c.bucket, c.key, c.value);
  for (let i = 0; i < 600; i++)
    s.log(`pc.Alpha.m${i}`, {
      id: `m${i}`,
      ts: new Date(Date.UTC(2026, 11, 30) + i * 60_000).toISOString(),
      kind: "ship.report",
      text: "a line of somebody's report. ".repeat(10),
    });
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
  mock.sharedStore.delete("mp.taskPanel");
  mock.sharedStore.delete("mp.center");
  restore();
  lib.liveValues().asOf = asOf;
});

/** The window as livestart.js puts it together, on the page `view` with the project Alpha picked. */
async function windowOn(view: Any = { kind: "dashboard" }) {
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
  mock.sharedStore.set("mp.view", view);
  const w = {
    s,
    values,
    pages,
    /** One poll, and what the store sent for it: { bytes, subjects }. */
    async poll(meanwhile: (() => void) | null = null) {
      s.bytes = 0;
      s.sent = [];
      const p = pages.plan();
      const r = client.pollOne(p.reads, p.urgent);
      meanwhile?.();
      expect((await r).ok).toBe(true);
      await p.done({ save: false });
      return { bytes: s.bytes, sent: [...s.sent], behind: p.behind() };
    },
    async go(to: Any) {
      mock.sharedStore.set("mp.view", to);
      await pages.open();
      return w.poll();
    },
    drawn: () => wordsOf(SLUG),
  };
  await pages.open();
  await w.poll();
  return w;
}

const words = (e: Any): string[] =>
  typeof e === "string"
    ? [e]
    : Array.isArray(e)
      ? e.flatMap(words)
      : (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) =>
          op === "child" || op === "children" ? words(v[0]) : [],
        );
/** The side panel as the chat column draws it. */
function wordsOf(slug: string): string {
  const project = lib.liveProjectsNow().find((p: Any) => p.slug === slug);
  const t = new Proxy({}, { get: () => "#123456" });
  mock.setRecordElements(true);
  try {
    return words(
      panel.taskPanel(
        { tpProject: project, tpEvents: [], reload() {} },
        t,
        mock.sharedStore.get("mp.taskPanel"),
      ),
    ).join("\n");
  } finally {
    mock.setRecordElements(false);
  }
}

describe("one ticket opened from the Dashboard", () => {
  test("its panel sends at most 0.05 MB, and has all its texts", async () => {
    const w = await windowOn();
    panel.openTaskPanel(SLUG, OPEN.id);
    // Its title at once, from the summary; of the rest it says that it is being read, never "none".
    const before = w.drawn();
    expect(before).toContain("The long one: a title that goes on");
    expect(before).toContain("Reading…");
    expect(before).not.toContain("No description.");
    const got = await w.poll();
    expect(got.bytes).toBeLessThanOrEqual(0.05 * MB);
    const after = w.drawn();
    expect(after).not.toContain("Reading…");
    expect(after).toContain(OPEN.desc);
    expect(after).toContain(OPEN.title); // the summary's is cut
    expect(after).toContain("Proof");
    expect(after).toContain(item(OPEN.after[0]).title);
    // None of another ticket's but what this one names: what stands above it and what it waits for.
    expect(got.sent.filter((x) => x.startsWith("$KV.tasks.")).sort()).toEqual(
      [
        OPEN.id,
        ...OPEN.after,
        ...[1, 2, 3].map((n) => OPEN.id.split(".").slice(0, n).join(".")),
      ]
        .map((id) => `$KV.tasks.pc.Alpha.${id}`)
        .sort(),
    );
    const x = lib
      .liveProjectsNow()
      .find((p: Any) => p.slug === SLUG)
      .tasks.find((y: Any) => y.id === OPEN.id);
    expect(x.history).toEqual(HISTORY);
  }, 30000);

  test("one the summary has no row of is read too, not called gone; one that is not there is", async () => {
    const w = await windowOn();
    panel.openTaskPanel(SLUG, OLD.id);
    expect(w.drawn()).toContain("Reading…");
    expect(w.drawn()).not.toContain("no longer exists");
    expect(w.drawn()).not.toContain("Normal"); // its priority is not known yet
    expect((await w.poll()).bytes).toBeLessThanOrEqual(0.05 * MB);
    expect(w.drawn()).toContain(OLD.desc);
    expect(w.drawn()).toContain(item(OLD.after[0]).title);
    panel.openTaskPanel(SLUG, "P1.SS1.SH1.T999");
    expect(w.drawn()).toContain("Reading…");
    await w.poll();
    expect(w.drawn()).toContain("This task no longer exists.");
  }, 30000);

  test("a store that stopped answering first is said, and no empty description can be saved over the real one", async () => {
    const w = await windowOn();
    panel.openTaskPanel(SLUG, OPEN.id);
    expect(w.drawn()).not.toMatch(/^(Add|Edit)$/m);
    lib.setLiveState({ phase: "down", error: "no answer" });
    expect(w.drawn()).toContain(panel.WAIT_WORDS.down);
    lib.setLiveState({ phase: "live", error: null });
    await w.poll();
    expect(w.drawn()).toMatch(/^Edit$/m);
  }, 30000);

  test("a change of it comes with the next read; another ticket opened after a read is asked for, and the first is let go", async () => {
    const w = await windowOn();
    panel.openTaskPanel(SLUG, OPEN.id);
    await w.poll();
    w.s.put("tasks", `pc.Alpha.${OPEN.id}`, { ...OPEN, desc: "said anew" });
    await w.poll();
    expect(w.drawn()).toContain("said anew");
    const p = w.pages.plan();
    await client.pollOne(p.reads, p.urgent);
    expect(p.behind()).toBe(false);
    panel.openTaskPanel(SLUG, OLD.id);
    expect(p.behind()).toBe(true);
    await p.done({ save: false });
    expect((await w.poll()).behind).toBe(false);
    await w.pages.letGo();
    const held = w.values.keys("tasks") as string[];
    expect(held).toContain(`pc.Alpha.${OLD.id}`);
    expect(held).not.toContain(`pc.Alpha.${OPEN.id}`);
    panel.closeTaskPanel();
    await w.pages.letGo();
    expect(w.values.keys("tasks")).toEqual([]);
  }, 30000);

  test("it does not wait for a plan that is being read", async () => {
    const w = await windowOn();
    mock.sharedStore.set("mp.view", {
      kind: "project",
      slug: SLUG,
      tab: "tasks",
    });
    await w.pages.open();
    const got = await w.poll(() => panel.openTaskPanel(SLUG, OPEN.id));
    // The made-up plan is as large as the real one, or the numbers above would prove nothing.
    expect(got.bytes).toBeGreaterThan(5 * MB);
    const at = got.sent.indexOf(`$KV.tasks.pc.Alpha.${OPEN.id}`);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(20);
  }, 30000);
});

describe("the shared call", () => {
  test("reads the named items, or a branch, and nothing else; they stay while the page is open", async () => {
    const w = await windowOn();
    let asked = 0;
    lib.setLivePoll(() => asked++);
    const branch = OLD.parent as string;
    const below = plan.items.filter((x) =>
      String(x.id).startsWith(`${branch}.`),
    );
    expect(lib.liveReadIn(SLUG, { branch })).toBe(false);
    lib.liveReadNow(SLUG, { branch });
    lib.liveReadNow(SLUG, { branch });
    lib.liveReadNow(SLUG, { ids: [OPEN.id] });
    expect(asked).toBe(2); // the same again is no news
    const got = await w.poll();
    expect(lib.liveReadIn(SLUG, { branch })).toBe(true);
    expect(lib.liveReadIn(SLUG, { ids: [OPEN.id] })).toBe(true);
    expect(new Set(got.sent.filter((x) => x.startsWith("$KV.tasks.")))).toEqual(
      new Set(
        [...below, OPEN].map((x) => `$KV.tasks.pc.Alpha.${(x as Any).id}`),
      ),
    );
    expect(w.pages.planRead()).toBe(false); // some rows are no plan
    await w.pages.letGo();
    expect(w.values.keys("tasks")).toHaveLength(below.length + 1);
    await w.go({ kind: "mailbox" });
    await w.pages.letGo();
    expect(w.values.keys("tasks")).toEqual([]);
  }, 30000);
});

describe("each page and tab names its own reads", () => {
  const c = { project: "Alpha", machine: "pc", recent: ["pc.Alpha.Q1"] };
  const text = (view: Any) =>
    reads
      .readsOf(view, c)
      .map(
        (r: Any) =>
          `${r.bucket} ${r.keys ? r.keys.join() : (r.filter ?? "tail")}`,
      );
  const of = (...b: string[]) => b.map((x) => `${x} pc.Alpha.>`);

  test("they are the ones of before", () => {
    mapReads.wantKeys([], []); // a file run before this one may have left the Map's ships named
    const whole = of("tasks", "agents", "decisions", "bugs");
    const rows = "spacedocks *.*.rows";
    // The Plan and Epics tabs read the Planets and Space Stations alone (task P39.SS2.SH2.T1); the Plan's board asks
    // for the rows when it comes on screen.
    for (const tab of ["plan", "epics"]) {
      const view = { kind: "project", slug: SLUG, tab };
      expect(text(view)).toEqual(["tasks pc.Alpha.*", "tasks pc.Alpha.*.*"]);
      expect(reads.cacheName(view, c)).toBe(`project-${tab}--Alpha--pc`);
      expect(reads.readsProject(view, c)).toBe(false);
    }
    // Overview and Activity take no task, decision or bug of the project whole (task P39.SS2.SH2.T3). The Overview draws
    // other projects' Tasks, so it reads their rows too (task P39.SS2.SH1.T3).
    for (const tab of [undefined, "overview", "activity"]) {
      const view = { kind: "project", slug: SLUG, tab };
      expect(text(view)).toEqual([
        ...of("agents"),
        "tasks pc.Alpha.plan",
        ...(tab === "activity" ? [] : [rows]),
      ]);
      expect(reads.readsProject(view, c)).toBe(false);
    }
    for (const tab of [
      "tasks",
      "agents",
      "agent",
      "prs",
      "machines",
      "settings",
    ]) {
      const view = { kind: "project", slug: SLUG, tab };
      // The tabs that draw other projects' Tasks read their rows too (task P39.SS2.SH1.T3).
      const drawsRows = ["agents", "agent"].includes(String(tab));
      expect(text(view)).toEqual(drawsRows ? [...whole, rows] : whole);
      expect(reads.cacheName(view, c)).toBe("project--Alpha--pc");
      expect(reads.readsProject(view, c)).toBe(true);
    }
    // The Board draws what `fleetctl board` prints; only the plan's name is read (task P39.SS2.SH2.T2).
    expect(text({ kind: "project", slug: SLUG, tab: "board" })).toEqual([
      "tasks pc.Alpha.plan",
    ]);
    const dock = "spacedocks *.*.dock";
    const pages: Record<string, string[]> = {
      dashboard: ["spacedocks *.*.activity", dock, rows],
      "tasks-page": [rows], // drawn from the summary (P39.SS2.SH2.T7)
      decisions: ["decisions pc.Alpha.Q1", dock, "assimilations >", rows],
      // What its ships need by key is named once they are drawn (p39-map.test.ts).
      map: ["assimilations >", rows],
      "projects-page": [dock, rows],
      shipslog: ["log tail"],
      bugs: ["bugs >"],
      assimilations: ["assimilations >"],
      mailbox: [rows],
      topology: [],
      machines: [],
      vm: [],
      spend: [],
      settings: [],
    };
    for (const [kind, want] of Object.entries(pages))
      expect([kind, text({ kind })]).toEqual([kind, want]);
  });

  test("a read of some rows is no whole plan", () => {
    const whole = (r: Any) => reads.readsPlan([r]);
    expect(whole({ bucket: "tasks", filter: "pc.Alpha.>" })).toBe(true);
    expect(whole({ bucket: "tasks", filter: "*.Alpha.>" })).toBe(true);
    expect(whole({ bucket: "tasks", filter: "pc.Alpha.*" })).toBe(false);
    expect(whole({ bucket: "tasks", filter: "pc.Alpha.P1.>" })).toBe(false);
    expect(whole({ bucket: "tasks", name: "x", keys: ["pc.Alpha.P1"] })).toBe(
      false,
    );
  });
});

describe("a project drawn from its summary and the rows that are here", () => {
  test("a row has its own texts, and the summary's word where that is another one", () => {
    const v = new store.LiveValues();
    const title = "t".repeat(300);
    const row = { id: "T1", title: title.slice(0, 200), status: "review" };
    v.set("spacedocks", "pc.Alpha.summary", {
      tasks: [
        { ...row, history: [{ ts: "2" }] },
        { id: "T2", title: "two" },
      ],
    });
    v.set("tasks", "pc.Alpha.T1", {
      id: "T1",
      title,
      status: "doing",
      desc: "long",
      history: [
        { ts: "1", text: "a" },
        { ts: "2", text: "b" },
      ],
    });
    const seen = live.pageValues(v, null);
    expect(seen.get("tasks", "pc.Alpha.T1")).toEqual({
      id: "T1",
      title,
      status: "review",
      desc: "long",
      history: [
        { ts: "1", text: "a" },
        { ts: "2", text: "b" },
      ],
    });
    expect(seen.get("tasks", "pc.Alpha.T2")).toEqual({
      id: "T2",
      title: "two",
    });
  });
});
