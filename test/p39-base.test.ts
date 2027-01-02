// Task P39.SS2.SH1.T3, the owner's words of 30 Dec 2026: "only load what it needs at the moment". What every window reads
// on every page holds each project's counts and only the rows every page draws; the other rows have a key of their own. The
// store is a made-up one that holds a plan as large as the owner's, and what it sends is counted in bytes.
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
const mailbox: Any = await import(mod("mailbox.js"));
const counts: Any = await import(mod("counts.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// The owner's largest project and enough others to make 4,600 rows in the summaries.
const plans = ["Alpha", "Beta", "Gamma"].map((n) =>
  madeUpPlan(n, n === "Alpha" ? 3600 : 1200),
);
const alpha = plans[0] as (typeof plans)[number];
const tasks = alpha.items.filter((x) => x.level === "task") as Any[];
/** One ticket blocked on outside work: the owner's, so the Mailbox counts it. */
const BLOCKED = [...tasks]
  .reverse()
  .find((x) => x.status === "doing" && !x.hold) as Any;
BLOCKED.status = "blocked";
BLOCKED.blocked_reason = "Publish the release";
/** Every blocked ticket of the large plan: what the Mailbox lists of it. */
const ALL_BLOCKED = tasks
  .filter((x) => x.status === "blocked")
  .map((x) => x.id)
  .sort();
const listed = (ids: string[]) => [...ids].sort();

/** What one machine's watcher puts in the store for `plan`; `oldOnly`: a watcher from before the new keys. */
function put(
  s: FakeStore,
  machine: string,
  spacedock: string,
  plan: Any,
  { oldOnly = false } = {},
) {
  const changes = planChanges({ machine, spacedock }, null, plan);
  const summaries = new Summaries();
  for (const c of changes)
    if (c.op === "put") summaries.note(c.bucket, c.key, c.value);
  s.put("fleet", `${machine}._.machine`, { version: "1" });
  s.put("spacedocks", `${machine}.${spacedock}.listing`, {
    name: spacedock,
    path: `/x/${spacedock}`,
  });
  for (const c of [...changes, ...summaries.changes()])
    if (c.op === "put" && !(oldOnly && /\.(head|rows)$/.test(c.key)))
      s.put(c.bucket, c.key, c.value);
}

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

/** The window as livestart.js puts it together, on the page `view`. */
async function windowOn(s: CountingStore, view: Any) {
  const values = lib.liveValues();
  const cursors = new Map();
  const pages = cache.createPages({
    values,
    cursors,
    sleep,
    view: start.pageShown,
    project: start.copyShown,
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
  mock.sharedStore.set("mp.center", "mp-view");
  mock.sharedStore.set("mp.view", view);
  /** One poll, and the bytes the store sent for it. */
  const poll = async () => {
    s.bytes = 0;
    const p = pages.plan();
    expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
    await p.done({ save: false });
    return s.bytes;
  };
  const project = (name: string) =>
    lib.liveProjectsNow().find((p: Any) => p.name === name);
  await pages.open();
  const first = await poll();
  return {
    first,
    async go(to: Any) {
      mock.sharedStore.set("mp.view", to);
      await pages.open();
      return poll();
    },
    /** What the Mailbox, its badge and the side list come to. */
    async numbers() {
      // The blocked and in-review tickets it lists, and sends notices of: read on every page.
      const box = await mailbox.loadMailbox({ live: true });
      const p = project("Alpha");
      return {
        mailbox: box.items
          .filter((x: Any) => x.kind === "task" && x.proj.name === "Alpha")
          .map((x: Any) => x.taskId),
        // The side list's two counts of an opened project.
        side: p.unfinished ?? {
          tasks: counts.openTaskCount(p.tasks),
          planets: counts.openPlanetCount(p.tasks),
        },
      };
    },
    rows: (name: string) => project(name).planItems,
  };
}

const TOPOLOGY = { kind: "topology" };
/** The summary values the store sent that hold every row of a project. */
const everyRow = (s: FakeStore) =>
  s.sent
    .filter((k) => /\.(summary|rows)$/.test(k))
    .map((k) => k.replace("$KV.spacedocks.", ""))
    .sort();

describe("what every window carries", () => {
  test("a page with no rows of its own reads at most 0.25 MB", async () => {
    const s = new CountingStore();
    for (const p of plans) put(s, "pc", p.project, p);
    const w = await windowOn(s, TOPOLOGY);
    expect(w.first).toBeLessThan(0.25 * MB);
  });

  test("the side list and the Mailbox say the same before and after the rows are read", async () => {
    const s = new CountingStore();
    for (const p of plans) put(s, "pc", p.project, p);
    const w = await windowOn(s, TOPOLOGY);
    // Nothing with every row was sent: what is said here comes from what every page carries.
    expect(everyRow(s)).toEqual([]);
    const before = await w.numbers();
    await w.go({ kind: "dashboard" });
    const after = await w.numbers();
    const open = alpha.items.filter((x) => x.status !== "done") as Any[];
    expect(after.side).toEqual({
      tasks: open.filter((x) => x.level === "task").length,
      planets: open.filter((x) => x.level === "epic").length,
    });
    expect(listed(after.mailbox)).toEqual(ALL_BLOCKED);
    expect(before).toEqual(after);
  });

  test("a ticket finished on another copy is not counted blocked", async () => {
    const s = new CountingStore();
    put(s, "pc", "Alpha", alpha);
    put(s, "mac", "Alpha", {
      ...alpha,
      items: alpha.items.map((x) =>
        x.id === BLOCKED.id
          ? { ...x, status: "done", completed: new Date().toISOString() }
          : x,
      ),
    });
    const w = await windowOn(s, TOPOLOGY);
    expect(everyRow(s)).toEqual([]);
    expect(listed((await w.numbers()).mailbox)).toEqual(
      ALL_BLOCKED.filter((id) => id !== BLOCKED.id),
    );
  });

  test("a machine that writes only the old field still shows its tickets", async () => {
    const s = new CountingStore();
    put(s, "mac", "Alpha", alpha, { oldOnly: true });
    put(s, "pc", "Beta", plans[1]);
    const w = await windowOn(s, { kind: "dashboard" });
    // The older machine's whole summary is read; the other machine's rows come under their own key alone.
    expect(everyRow(s)).toEqual(["mac.Alpha.summary", "pc.Beta.rows"]);
    expect(w.rows("Alpha").map((x: Any) => x.id)).toContain(BLOCKED.id);
    expect(listed((await w.numbers()).mailbox)).toEqual(ALL_BLOCKED);
  });
});
