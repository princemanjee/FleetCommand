// Task P39.SS2.SH2.T7, the owner's words of 1 Jan 2027: "First make each page ask only for what it shows". The Tasks page is
// drawn from the project's summary: its open tasks and running agents. The finished ones are read when asked for. The store
// is a made-up one that holds a plan as large as the owner's largest, and what it sends is counted in bytes.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
const view: Any = await import(mod("tasksview.js"));

const MB = 1024 * 1024;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const W = { machine: "pc", spacedock: "Alpha" };
const SLUG = "local:Alpha";

const plan = madeUpPlan("Alpha", 3600);
const tasks = plan.items.filter((x) => x.level === "task") as Any[];
const started = tasks.filter((x) => x.status === "doing");
/** Finished long ago: the summary has no row of it. */
const OLD = tasks[0];
const REFUSED = started[0];

const changes = planChanges(W, null, plan);
const line = "a line of what the agent last said. ".repeat(20);
const agent = (task: string, more: Any) => ({
  bucket: "agents",
  key: `pc.Alpha.${task}`,
  op: "put" as const,
  value: {
    task,
    name: `cmd-${task}`.toLowerCase(),
    rank: "commander",
    class: "claude-code",
    terminal: `t-${task}`,
    line,
    ...more,
  },
});
const at = new Date().toISOString();
// Seven agents at work; 600 that ended, as a project that ran for some weeks has; and one ended one whose proof was refused.
const agents = [
  ...tasks
    .filter((x) => x.status !== "done" && x.id !== REFUSED.id)
    .slice(0, 7)
    .map((x) => agent(x.id, { live: { status: "working", at } })),
  ...tasks.slice(0, 600).map((x) => agent(x.id, { state: "done" })),
  agent(REFUSED.id, {
    state: "done",
    proof: { state: "refused", why: "the second command failed", at },
  }),
];
const summaries = new Summaries();
for (const c of [...changes, ...agents])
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

const s = new CountingStore();
s.put("fleet", "pc._.machine", { version: "1", watcher: { lastPassAt: at } });
s.put("spacedocks", "pc.Alpha.listing", { name: "Alpha", path: "/x/Alpha" });
for (const c of [...changes, ...agents, ...summaries.changes()])
  if (c.op === "put") s.put(c.bucket, c.key, c.value);
// A second machine whose watcher is from before the summaries: its listing and its records, and no summary.
s.put("fleet", "mac._.machine", {
  version: "0.10.3 (e384aa41 2026-12-23)",
  watcher: { lastPassAt: at },
});
s.put("spacedocks", "mac.Old.listing", {
  name: "Old",
  path: "/x/Old",
  planAt: Date.parse(at),
});
const oldTask = (n: number, status: string) => ({
  id: `P1.SS1.SH1.T${n}`,
  level: "task",
  title: `Old machine task ${n}`,
  status,
});
for (const x of [oldTask(1, "backlog"), oldTask(2, "done")])
  s.put("tasks", `mac.Old.${x.id}`, x);

let restore: () => void;
let client: Any;
let pages: Any;
let asOf: unknown;

/** One poll, and how many bytes the store sent for it. */
async function poll() {
  s.bytes = 0;
  const p = pages.plan();
  expect((await client.pollOne(p.reads, p.urgent)).ok).toBe(true);
  await p.done({ save: false });
  return s.bytes;
}
/** The page reads its values, asks for what it lacks, and reads them again; the bytes that took. */
async function settle() {
  let bytes = 0;
  for (let i = 0; i < 3; i++) {
    await view.refreshTasksPage();
    bytes += await poll();
  }
  await view.refreshTasksPage();
  return bytes;
}
const rows = () => {
  const S = view.tasksPage();
  const all = view.tasksNow(S.tasks);
  return {
    open: all
      .filter((x: Any) => x.state !== "done" && x.state !== "accepted")
      .map((x: Any) => [x.id, x.title.slice(0, 200), x.state])
      .sort(),
    agents: view
      .agentsNow()
      .map((a: Any) => [a.name, a.task, a.title.slice(0, 200), a.state])
      .sort(),
  };
};

/** The page as it is drawn: its texts, the click of the element that holds one, and the right press of the one of an id. */
function draw() {
  const found: { text: string; click?: Any }[] = [];
  const presses = new Map<string, Any>();
  const walk = (e: Any, click: Any) => {
    if (typeof e === "string") return void found.push({ text: e, click });
    if (Array.isArray(e)) return void e.map((x) => walk(x, click));
    const ops: [string, Any[]][] = e?.__ops ?? [];
    const own = ops.find(([n]) => n === "on_click")?.[1][0] ?? click;
    const id = ops.find(([n]) => n === "id")?.[1][0];
    const right = ops.find(
      ([n, a]) => n === "on_mouse_down" && a[0] === "right",
    );
    if (id && right) presses.set(id, right[1][1]);
    for (const [n, a] of ops)
      if (n === "child" || n === "children") walk(a[0], own);
  };
  const t = new Proxy({}, { get: () => "#123456" });
  const cx = { timer: { after() {} }, spawn() {}, notify() {} };
  mock.setRecordElements(true);
  try {
    walk(view.tasksView({}, t, cx), null);
  } finally {
    mock.setRecordElements(false);
  }
  return {
    text: found.map((x) => x.text).join("\n"),
    click(text: RegExp) {
      const hit = found.find((x) => text.test(x.text));
      expect(hit?.click).toBeDefined();
      hit?.click(null, cx);
    },
    rightPress(id: string) {
      const press = presses.get(id);
      expect(press).toBeDefined();
      press?.({ button: "right" }, { ...cx, stop_propagation() {} });
    },
  };
}

beforeAll(async () => {
  asOf = lib.liveValues().asOf;
  restore = mock.keepModState();
  mock.setExecHandler(async () => ({ code: 1, stdout: "", stderr: "" }));
  const values = lib.liveValues();
  const cursors = new Map();
  pages = cache.createPages({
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
  await pages.open();
  await poll();
});
afterAll(() => {
  client?.stop();
  lib.setLiveStepper(null);
  lib.setLivePoll(null);
  forgetLive(lib, mock.sharedStore);
  mock.sharedStore.delete("mp.center");
  restore();
  lib.liveValues().asOf = asOf;
});

describe("the Tasks page", () => {
  test("opening it sends at most 0.25 MB; the finished tasks come when asked for", async () => {
    mock.sharedStore.set("mp.view", { kind: "tasks-page" });
    await pages.open();
    const bytes = (await poll()) + (await settle());
    expect(bytes).toBeLessThanOrEqual(0.25 * MB);

    const short = rows();
    expect(short.open.length).toBeGreaterThan(20);
    expect(short.agents.length).toBe(7);
    expect(short.open.find((x: Any) => x[0] === REFUSED.id)?.[2]).toBe(
      "proof refused: the second command failed",
    );
    const finished = tasks.filter((x) => x.status === "done").length;
    const before = draw();
    expect(before.text).toContain(`${finished} finished · show`);
    expect(before.text).not.toContain(OLD.title);
    expect(before.text).not.toContain("Reading");

    before.click(/finished · show$/);
    const meanwhile = draw();
    expect(meanwhile.text).toContain("Reading the finished tasks…");
    expect(meanwhile.text).toContain(REFUSED.title);
    await settle();

    const after = draw();
    expect(after.text).toContain(`Hide the ${finished} finished`);
    expect(after.text).not.toContain("Reading");
    // The same agents and open tickets as with the whole plan read.
    expect(rows()).toEqual(short);
    const done = view.tasksPage().tasks.filter((x: Any) => x.state === "done");
    expect(done.length).toBe(finished);
    expect(done.some((x: Any) => x.id === OLD.id)).toBe(true);

    after.click(/^Hide the/);
    expect(draw().text).toContain(`${finished} finished · show`);
  }, 60000);

  test("an open ticket menu reads that ticket and those beside it, once", async () => {
    // What the finished tasks brought is let go, so that the page has the summary's short rows alone again.
    await pages.letGo();
    await settle();
    const values = lib.liveValues();
    expect(values.keys("tasks")).toEqual([]);

    const ticket = started[1];
    let asked = 0;
    lib.setLivePoll(() => asked++);
    const row = view.tasksPage().tasks.find((x: Any) => x.id === ticket.id);
    draw().rightPress(`mp-tasks-${row.key}`);
    expect(asked).toBe(0); // the press opens the menu; its draw asks
    draw();
    draw();
    // Two asks, once each: the tickets, and the plan's own level names, which the menu says (task P39.SS2.SH2.T1).
    expect(asked).toBe(2);
    s.sent = [];
    await poll();
    const beside = plan.items
      .filter((x) => String(x.id).startsWith(`${ticket.parent}.`))
      .map((x) => `$KV.tasks.pc.Alpha.${x.id}`);
    expect(beside.length).toBeGreaterThan(5);
    expect(s.sent.filter((x) => x.startsWith("$KV.tasks.")).sort()).toEqual(
      [...beside, "$KV.tasks.pc.Alpha.plan"].sort(),
    );
    expect(values.get("tasks", `pc.Alpha.${ticket.id}`).desc).toBe(ticket.desc);

    s.sent = [];
    draw();
    await poll();
    expect(asked).toBe(2);
    expect(s.sent.filter((x) => x.startsWith("$KV.tasks."))).toEqual([]);
  }, 60000);

  test("a project whose machine keeps no summary has its tasks read whole", async () => {
    mock.sharedStore.set("mp.project", "mac:Old");
    await pages.open();
    await poll();
    await view.refreshTasksPage();
    s.sent = [];
    draw(); // it has no rows to draw from, and says so to the reads
    await settle();

    expect(s.sent.filter((x) => x.startsWith("$KV.tasks.mac.")).sort()).toEqual(
      ["$KV.tasks.mac.Old.P1.SS1.SH1.T1", "$KV.tasks.mac.Old.P1.SS1.SH1.T2"],
    );
    const drawn = draw();
    expect(drawn.text).toContain("Old machine task 1");
    expect(drawn.text).toContain("1 finished · show");
    expect(drawn.text).not.toContain("Reading");
  }, 60000);
});
