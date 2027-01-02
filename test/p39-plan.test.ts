// Task P39.SS2.SH2.T1, the owner's order of 30 Dec 2026: "only load what it needs at the moment ... the details only display
// when i click the indifidual item". The project's Plan and Epics pages read the Planets and Space Stations, an opened row's
// children and a clicked item's texts. The store is a made-up one that holds a plan as large as the owner's, and what it
// sends is counted in bytes.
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
const view: Any = await import(mod("planview.js"));
const art: Any = await import(mod("artifacts.js"));
const model: Any = await import(mod("planmodel.js"));
const edit: Any = await import(mod("planedit.js"));
const pagereads: Any = await import(mod("pagereads.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const SLUG = "local:Alpha";
const plan = madeUpPlan("Alpha", 3600);
const items = plan.items as Any[];
const childrenOf = (id: string) => items.filter((x) => x.parent === id);
/** A finished Station (its Ships have no row in the summary) under the first Planet, and one of its Ships. */
const STATION = items.find((x) => x.level === "feature" && x.status === "done");
const SHIP = childrenOf(STATION.id)[0];
// Each unfinished ticket says its own texts, so one read can be told from another.
for (const x of items)
  if (x.level === "task" && x.status !== "done") {
    x.desc = `What ${x.id} asks for, to its last word.`;
    x.after = [];
  }

/** What the page showed of the plan while it read all of it. */
const whole = model.buildPlanModel(
  items.map((x) => ({ ...x })),
  null,
);
const done = (id: string) => {
  const c = whole.counts.get(id);
  return `${c.done}/${c.total} done`;
};

const changes = planChanges(
  { machine: "pc", spacedock: "Alpha" },
  null,
  plan as Any,
) as Any[];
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
/** `change`: items that stand otherwise than the made-up plan has them, in their own values and in the summary. */
function filled(change: Any[] = []) {
  const s = new CountingStore();
  s.put("fleet", "pc._.machine", { version: "1" });
  s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha", path: "/x/Alpha" });
  const now = changes.map((c) => {
    const x = change.find((y) => c.key === `pc.Alpha.${y.id}`);
    return x ? { ...c, value: x } : c;
  });
  let sums = summaries;
  if (change.length) {
    sums = new Summaries();
    for (const c of now)
      if (c.op === "put") sums.note(c.bucket, c.key, c.value);
  }
  for (const c of [...now, ...sums.changes()] as Any[])
    if (c.op === "put") s.put(c.bucket, c.key, c.value);
  return s;
}

let restore: () => void;
let client: Any = null;
let asOf: unknown;
beforeEach(() => {
  asOf = lib.liveValues().asOf;
  restore = mock.keepModState();
  mock.setExecHandler(async () => new Promise(() => {}));
});
afterEach(() => {
  client?.stop();
  lib.setLiveStepper(null);
  lib.setLivePoll(null);
  forgetLive(lib, mock.sharedStore);
  mock.sharedStore.delete("mp.planLast");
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
/** The drawn element of that id. */
function find(e: Any, id: string): Any {
  if (Array.isArray(e)) {
    for (const x of e) {
      const got = find(x, id);
      if (got) return got;
    }
    return null;
  }
  const ops: [string, Any[]][] = e?.__ops ?? [];
  if (ops.some(([op, v]) => op === "id" && v[0] === id)) return e;
  for (const [op, v] of ops)
    if (op === "child" || op === "children") {
      const got = find(v[0], id);
      if (got) return got;
    }
  return null;
}

/** The tickets of the board's cards, as drawn. */
function cards(e: Any): string[] {
  if (Array.isArray(e)) return e.flatMap(cards);
  return (e?.__ops ?? []).flatMap(([op, v]: [string, Any[]]) => {
    if (op === "child" || op === "children") return cards(v[0]);
    const id = op === "id" && /^mp-plan-card-(.+)$/.exec(String(v[0]))?.[1];
    return id ? [id] : [];
  });
}

/** The window as livestart.js puts it together, on the Dashboard with the project Alpha picked. */
async function windowOn(change: Any[] = []) {
  const s = filled(change);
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
  const host: Any = { reload() {} };
  const cx: Any = {
    notify() {},
    stop_propagation() {},
    timer: { after() {} },
    spawn: (f: Any) => f(cx),
    sleep,
  };
  const t = new Proxy({}, { get: () => "#123456" });
  const w = {
    cursors,
    pages,
    values,
    /** One poll: the bytes the store sent for it, and the ids of the plan's items among them. */
    async poll() {
      s.bytes = 0;
      s.sent = [];
      const p = pages.plan();
      expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
      await p.done({ save: false });
      return {
        bytes: s.bytes,
        ids: s.sent
          .filter((x) => x.startsWith("$KV.tasks."))
          .map((x) => x.slice("$KV.tasks.pc.Alpha.".length))
          .filter((x) => x !== "plan"),
      };
    },
    async go(tab: string) {
      mock.sharedStore.set("mp.view", { kind: "project", slug: SLUG, tab });
      await pages.open();
      return w.poll();
    },
    /** The tab as it is drawn once the model of what is here is built. */
    async draw(
      make = (p: Any) => view.planTab(host, t, p, cx),
    ): Promise<{ el: Any; text: string }> {
      let el: Any;
      for (let i = 0; i < 4; i++) {
        mock.setRecordElements(true);
        try {
          el = make(lib.liveProjectsNow().find((x: Any) => x.slug === SLUG));
        } finally {
          mock.setRecordElements(false);
        }
        await sleep(80);
      }
      return { el, text: words(el).join("\n") };
    },
    press(el: Any, id: string) {
      const click = find(el, id)?.__ops.find(
        ([op]: [string]) => op === "on_click",
      );
      expect([id, Boolean(click)]).toEqual([id, true]);
      click[1][0]({}, cx);
    },
    host,
    cx,
    t,
  };
  await pages.open();
  await w.poll();
  return w;
}

describe("the Plan tab", () => {
  test("opening it sends at most 0.15 MB, the Planets and Stations alone, with the summary's counts", async () => {
    const w = await windowOn();
    const got = await w.go("plan");
    expect(got.bytes).toBeLessThanOrEqual(0.15 * MB);
    expect(got.ids.filter((id) => id.split(".").length > 2)).toEqual([]);
    const { text } = await w.draw();
    expect(text).toContain(model.summaryLine(whole));
    expect(text).toContain(items[0].title);
    expect(text).toContain(done("P1")); // of a Planet none of whose tickets is here
  }, 30000);

  test("the board's rows are read when it comes on screen, and given back when the page is left", async () => {
    const w = await windowOn();
    // A window of 900 pixels: the top list of 263 rows stands over the board.
    let top = 0;
    w.host.bandFollowed = true;
    w.host.pageBand = () => ({ top, bottom: top + 900 });
    let sent = (await w.go("plan")).bytes;
    let page = await w.draw();
    sent += (await w.poll()).bytes;
    page = await w.draw();
    expect(sent).toBeLessThanOrEqual(0.15 * MB);
    expect(page.text).toContain("Reading the board…");
    expect(cards(page.el)).toEqual([]);
    // Scrolled down to it.
    // 140 rows of the tree stand over it, about 5,600 pixels.
    top = 5500;
    await w.draw();
    await w.poll();
    page = await w.draw();
    expect(page.text).not.toContain("Reading");
    expect(page.text).toContain("Board: every task");
    // A card of the Done column: one of the newest finished, which no row names.
    const finished = new Set(
      items.filter((x) => x.status === "done").map((x) => x.id),
    );
    expect(cards(page.el).some((id) => finished.has(id))).toBe(true);
    const rows = () =>
      (w.values.keys("spacedocks") as string[]).filter((k) =>
        k.endsWith(".rows"),
      );
    expect(rows()).toEqual(["pc.Alpha.rows"]);
    mock.sharedStore.set("mp.view", { kind: "settings" });
    await w.pages.open();
    await w.poll();
    await w.pages.letGo();
    expect(rows()).toEqual([]);
  }, 30000);

  test("an opened row sends its children only, and says it reads until they are here", async () => {
    const w = await windowOn();
    await w.go("plan");
    await w.draw();
    await w.poll(); // the board is on screen here: its reads
    let page = await w.draw();
    w.press(page.el, `mp-plan-tw-${STATION.id}`);
    page = await w.draw();
    expect(page.text).toContain("Reading…");
    let got = await w.poll();
    expect(got.ids.sort()).toEqual(
      childrenOf(STATION.id)
        .map((x) => x.id)
        .sort(),
    );
    page = await w.draw();
    expect(page.text).not.toContain("Reading…");
    expect(page.text).toContain(SHIP.title);
    // A finished Ship's own count, which only the summary can say before its tickets are read.
    expect(page.text).toContain(done(SHIP.id));
    w.press(page.el, `mp-plan-tw-${SHIP.id}`);
    await w.draw();
    got = await w.poll();
    // Its tickets, and their Targets: a ticket's row has its arrow only where it has some.
    expect(got.ids.sort()).toEqual(
      childrenOf(SHIP.id)
        .flatMap((x) => [x, ...childrenOf(x.id)])
        .map((x) => x.id)
        .sort(),
    );
    page = await w.draw();
    expect(page.text).toContain(childrenOf(SHIP.id)[0].title);
  }, 30000);

  test("a clicked ticket's texts are read then, and let go when another is clicked", async () => {
    const w = await windowOn();
    await w.go("plan");
    await w.draw();
    await w.poll(); // the board is on screen here: its rows
    let page = await w.draw();
    // The first two cards the board draws.
    const [OPEN, OTHER] = cards(page.el).map((id) => ({
      id,
      desc: `What ${id} asks for, to its last word.`,
    })) as [Any, Any];
    w.press(page.el, `mp-plan-card-${OPEN.id}`);
    page = await w.draw();
    expect(page.text).toContain("Reading the details…");
    expect((await w.poll()).ids).toEqual([OPEN.id]);
    page = await w.draw();
    expect(page.text).toContain(OPEN.desc);
    w.press(page.el, `mp-plan-card-${OTHER.id}`);
    await w.draw();
    expect((await w.poll()).ids).toEqual([OTHER.id]);
    await w.pages.letGo();
    const held = w.values.keys("tasks") as string[];
    expect(held).toContain(`pc.Alpha.${OTHER.id}`);
    expect(held).not.toContain(`pc.Alpha.${OPEN.id}`);
  }, 30000);
});

test("a small plan is one of the page's own reads, whole, and a large one is not", () => {
  const whole = (small: boolean) =>
    pagereads.readsPlan(
      pagereads.readsOf(
        { kind: "project", tab: "plan" },
        { project: "Alpha", machine: "pc", small },
      ),
    );
  expect([whole(true), whole(false)]).toEqual([true, false]);
});

describe("a title that is not here", () => {
  test("a Task that waits for a row without a title names it by its id", () => {
    const after = { id: "P1.T1", level: "task", status: "todo" };
    const x = {
      id: "P1.T2",
      level: "task",
      status: "todo",
      after: [after.id],
      authorized: { at: "2027-01-01T00:00:00Z" },
    };
    const got = edit.authOf(
      {
        items: [after, x],
        byId: new Map<string, Any>([
          [after.id, after],
          [x.id, x],
        ]),
      },
      x,
    );
    expect(got.words).toBe("Waits for P1.T1");
  });

  test("the panel of a Planet reads what its authorized Tasks wait for by its key", async () => {
    const todo = items.filter(
      (x) => x.level === "task" && ["backlog", "todo"].includes(x.status),
    );
    const [task] = todo;
    const planet = task.id.split(".")[0];
    const far = todo.find((x) => !x.id.startsWith(`${planet}.`));
    const w = await windowOn([
      {
        ...task,
        after: [far.id],
        authorized: { at: "2027-01-01T00:00:00Z" },
      },
      { ...far, title: undefined },
    ]);
    await w.go("plan");
    let page = await w.draw();
    await w.poll(); // the board is on screen here: its rows
    page = await w.draw();
    w.press(page.el, `mp-plan-${planet}`);
    page = await w.draw();
    expect(page.text).toContain(`Waits for ${far.id}`);
    expect(page.text).not.toContain("undefined");
    expect((await w.poll()).ids).toContain(far.id);
  }, 30000);
});

describe("the Epics tab", () => {
  test("opens with the Planets and Stations, and Expand all reads the whole plan and says how far it is", async () => {
    const w = await windowOn();
    const got = await w.go("epics");
    expect(got.bytes).toBeLessThanOrEqual(0.15 * MB);
    const epics = (p: Any) => {
      const s = view.planHeld(w.host, p, w.cx);
      if (!s.model) return "";
      const parts = view.partsOfPlan(p, s, w.cx);
      return art.planTree(w.t, s.model.items, `p:${SLUG}`, s.labels, {
        host: w.host,
        cx: w.cx,
        ...(parts ? { partial: parts, note: parts.note } : {}),
      });
    };
    let page = await w.draw(epics);
    expect(page.text).toContain(`${whole.levelCount.task} Missions`);
    w.press(page.el, `mp-pt-p:${SLUG}-exp`);
    page = await w.draw(epics);
    expect(page.text).toMatch(/Reading the whole plan: \d+ of \d+/);
    expect((await w.poll()).ids.length).toBeGreaterThan(3500);
    page = await w.draw(epics);
    expect(page.text).not.toContain("Reading");
    expect(page.text).toContain(SHIP.title);
    // Left, given back and opened again: what was expanded is read again.
    mock.sharedStore.set("mp.view", { kind: "dashboard" });
    await w.pages.open();
    await w.poll();
    await w.pages.letGo();
    expect(w.values.keys("tasks").length).toBeLessThan(1000);
    // What was given back is not marked as still read.
    expect(w.cursors.has("tasks|pc.Alpha.>")).toBe(false);
    await w.go("epics");
    page = await w.draw(epics);
    await w.poll();
    page = await w.draw(epics);
    expect(page.text).not.toContain("Reading");
    expect(page.text).toContain(SHIP.title);
  }, 60000);
});

test("the summary counts finished Ships, and what each Planet started with", () => {
  const s = new Summaries(() => Date.parse("2026-12-30T00:00:00Z"));
  const put = (id: string, v: object) =>
    s.note("tasks", `pc.A.${id}`, { id, level: "task", parent: "S1", ...v });
  s.note("tasks", "pc.A.P1", { id: "P1", level: "epic", status: "doing" });
  s.note("tasks", "pc.A.S1", {
    id: "S1",
    level: "sprint",
    parent: "P1",
    status: "done",
  });
  put("T1", { status: "done", created: "2026-12-01", started: "2026-12-02" });
  put("T2", { status: "done", created: "2026-12-03" });
  const v = (s.changes()[0] as Any).value;
  expect(v.finished).toEqual({ S1: { done: 2, total: 2 } });
  expect(v.started).toEqual({ P1: 1 });
});
