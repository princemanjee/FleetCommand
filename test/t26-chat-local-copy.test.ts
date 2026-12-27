// Task P30.SS1.SH1.T26: on the Mac a PC agent's chat said "No messages yet": its read had failed. Every agent's chat reads the
// store's log through the local copy (its inbox too), and a read that fails keeps the lines and says why they are not new.
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recordChanges } from "../src/livestore-keys.ts";
import { type Drawn, walk } from "../src/screen-check-host.ts";
import { liveSave } from "../src/screen-helpers.ts";
import { clientOf, FakeStore, forgetLive } from "./fake-live-store.ts";

// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const mod = (f: string) =>
  new URL(`../mods/fleet-view/${f}`, import.meta.url).href;
const mock: Any = await import("./herdr-mod-mock.ts");
const lib: Any = await import(mod("lib.js"));
const live: Any = await import(mod("livepages.js"));
const chat: Any = await import(mod("chat.js"));
const taskpanel: Any = await import(mod("taskpanel.js"));
const store: Any = await import(mod("livestore.js"));
const cache: Any = await import(mod("pagecache.js"));

const TASK = "P1.SS1.SH1.T5";
const NOW = Date.now();
const at = (min: number) => new Date(NOW - min * 60_000).toISOString();
const PC = "pc:Alpha";

let chatRead = true;
/** The Mac's window, joined to the store, showing the project Alpha that the PC holds. */
function macWindow() {
  const v = lib.liveValues();
  v.set("fleet", "mac._.machine", { watcher: { lastPassAt: at(0) } });
  v.set("fleet", "pc._.machine", { watcher: { lastPassAt: at(0) } });
  v.set("spacedocks", "pc.Alpha.listing", { name: "Alpha", path: "W:/Alpha" });
  v.set("log", "pc.Alpha.r1", {
    id: "r1",
    ts: at(9),
    kind: "ship.report",
    from: `cmd-${TASK}`,
    task: TASK,
    state: "working",
    text: "the PC agent's report",
  });
  lib.setLiveWho({ here: "mac", home: "pc" });
  lib.setLiveState({ phase: "live" });
  lib.setLivePages({
    ready: () => true,
    baseReady: () => true,
    opening: () => false,
    chatReady: (name: string) => name === "Alpha",
    chatRead: () => chatRead,
  });
  mock.sharedStore.set("mp.project", PC);
  return v;
}

const T = new Proxy({}, { get: () => "#123456" });
function boxOf(name: string, o: Record<string, unknown> = {}): Any {
  const c = Object.create(chat.Chat.prototype);
  return Object.assign(c, {
    project: { slug: PC, name: "Alpha", fleet: "pc", agents: [{ name }] },
    convCopies: [PC],
    events: [],
    tab: "chat",
    filter: name,
    pair: null,
    draft: "",
    scroll: { scroll_to_item() {} },
    input: { value: () => "" },
    ...o,
  });
}
/** Every text the conversation draws. */
function drawn(c: Any): string {
  mock.setRecordElements(true);
  try {
    const el = c.conversationBody(
      T,
      { spawn() {}, notify() {} },
      {
        p: c.project,
        full: false,
        read: (x: unknown) => x,
        list: c.visible(),
        at: false,
        fLabel: null,
        pill: () => null,
      },
    );
    return textOf(el);
  } finally {
    mock.setRecordElements(false);
  }
}
const textOf = (el: Any) =>
  (walk(el) as Drawn[])
    .flatMap((x: Any) => x.__ops ?? [])
    .filter(([n]: [string]) => n === "child")
    .map(([, x]: [string, unknown]) => String(x))
    .join("\n");

// The chat puts its lines on disk: under a folder of its own, not the home folder.
const appHome = mkdtempSync(join(tmpdir(), "t26-app-"));
beforeAll(() => mock.setHomes({ appHome }));
afterAll(() => {
  mock.setHomes({ appHome: null });
  rmSync(appHome, { recursive: true, force: true });
});

let calls: string[][] = [];
beforeEach(() => {
  calls = [];
  mock.setExecHandler(async (_c: string, args: string[] = []) => {
    calls.push([...args]);
    return { code: 1, stdout: "", stderr: "no answer" };
  });
});
afterEach(() => {
  mock.setMachinesList([]);
  mock.sharedStore.delete("mp.taskPanel");
  forgetLive(lib, mock.sharedStore);
  chatRead = true;
});

describe("the words sent to an agent's inbox are in the store's log", () => {
  const w = { machine: "pc", spacedock: "Alpha" };
  const receipt = (id: string, kind: string, data: object) => ({
    v: 1,
    id,
    ts: at(5),
    kind,
    actor: "supervisor",
    data: { task: TASK, num: 1, request: "q1", ...data },
  });
  const into = (v: Any, r: Any) => {
    for (const c of recordChanges(w as Any, r))
      if (c.bucket === "log" && c.op !== "delete") v.set("log", c.key, c.value);
  };

  test("the message shows with its words and its last state, from any machine", () => {
    const v = new store.LiveValues();
    into(v, receipt("a", "inbox.accepted", { text: "merge origin first" }));
    expect(live.liveInbox(v, "Alpha", TASK)).toMatchObject([
      { id: "a", machine: "pc", line: "merge origin first", state: "accepted" },
    ]);
    into(v, receipt("c", "inbox.completed", {}));
    into(v, receipt("b", "inbox.delivered", {}));
    expect(live.liveInbox(v, "Alpha", TASK)[0].state).toBe("completed");
    into(v, receipt("d", "inbox.cancelled", {}));
    expect(live.liveInbox(v, "Alpha", TASK)[0].state).toBe("cancelled");
    expect(live.liveInbox(v, "Alpha", "P1.SS1.SH1.T6")).toEqual([]);
    expect(live.liveInbox(v, "Beta", TASK)).toEqual([]);
  });

  test("a receipt without its words says so, and is not left out", () => {
    const v = new store.LiveValues();
    into(v, receipt("a", "inbox.accepted", {}));
    expect(live.liveInbox(v, "Alpha", TASK)[0].line).toBe(live.NO_INBOX_WORDS);
  });
});

describe("another machine's agent's box", () => {
  test("its Task is found behind its machine's name", () => {
    const p = { agents: [{ name: `${TASK}@pc`, task: `${TASK}@pc` }] };
    expect(chat.boxTask(p, [], `${TASK}@pc`)).toBe(TASK);
    expect(chat.boxTask({ agents: [] }, [], `${TASK}@pc`)).toBe(TASK);
    expect(chat.boxTask({ agents: [] }, [], "first-mate@pc")).toBeNull();
  });

  test("its inbox comes from the local copy: no program is asked", () => {
    const v = macWindow();
    v.set("log", "pc.Alpha.i1", {
      id: "i1",
      ts: at(8),
      kind: "inbox.accepted",
      from: "supervisor",
      task: TASK,
      request: "q1",
      text: "steer left",
    });
    const name = `${TASK}@pc`;
    const c = boxOf(name);
    c.loadBoxInbox({ spawn: (f: Any) => f({ notify() {} }) }, name);
    expect(c.visible().map((e: Any) => e.text)).toEqual(["steer left"]);
    expect(calls).toEqual([]);
    expect(c.note(c.visible())).toBeNull();
  });

  test("a message carried here from another machine is one line: this machine's own (T85)", () => {
    const v = macWindow();
    const row = (id: string, request: string, text: string) => ({
      id,
      ts: at(8),
      kind: "inbox.accepted",
      from: "supervisor",
      task: TASK,
      request,
      text,
    });
    v.set("log", "pc.Alpha.i1", row("i1", "q1", "carried"));
    v.set("log", "pc.Alpha.i2", row("i2", "q2", "only there"));
    v.set("log", "mac.Alpha.i3", row("i3", "q1", "carried"));
    const name = `cmd-${TASK}`;
    const own = [
      {
        num: 1,
        request: "q1",
        line: "carried",
        acceptedAt: at(7),
        state: "delivered",
      },
    ];
    const c = boxOf(name, { boxInbox: { [name]: { own } } });
    c.loadBoxInbox({ spawn() {} }, name);
    const lines = c.boxInbox[name].lines;
    expect(lines.map((e: Any) => e.text)).toEqual(["only there", "carried"]);
    expect(lines[1].state).toBe("delivered");
  });

  test("a failed inbox read keeps the lines there were and says so, never an empty chat", async () => {
    mock.sharedStore.set("mp.project", PC); // no live store on this machine: the inbox is asked of the PC
    const name = `cmd-${TASK}`;
    const c = boxOf(name);
    let done: Promise<unknown> = Promise.resolve();
    const cx = {
      spawn: (f: Any) => {
        done = f({ notify() {} });
      },
    };
    c.loadBoxInbox(cx, name);
    await done;
    expect(drawn(c)).not.toContain("No messages yet");
    expect(drawn(c)).toContain("could not be read");
    c.boxInbox[name].lines = chat.inboxLines(
      [{ num: 1, line: "kept" }],
      TASK,
      name,
    );
    c.loadBoxInbox(cx, name, { force: true });
    await done;
    expect(c.visible().map((e: Any) => e.text)).toEqual(["kept"]);
    expect(drawn(c)).toContain("could not be read");
  });
});

describe("the link to the other machine is cut", () => {
  const events = () => [
    {
      id: "r1",
      type: "task",
      from: `cmd-${TASK}`,
      to: "all",
      text: "the PC agent's report",
      ts: at(9),
      src: PC,
      task: TASK,
    },
  ];
  const name = `${TASK}@pc`;

  test("reachable: the lines, and no note", () => {
    macWindow();
    mock.setMachinesList([{ name: "pc", layout: "ready" }]);
    const text = drawn(boxOf(name, { events: events() }));
    expect(text).toContain("the PC agent's report");
    expect(text).not.toContain("Cannot reach");
  });

  test("this computer's link to it is down: the lines stay and the chat says it cannot reach it", () => {
    macWindow();
    mock.setMachinesList([{ name: "pc", layout: "unavailable" }]);
    const text = drawn(boxOf(name, { events: events() }));
    expect(text).toContain("the PC agent's report");
    expect(text).toContain("Cannot reach pc. These are its last lines, as of ");
  });

  test("the live store does not answer (the PC reading a Mac agent): the same", () => {
    macWindow();
    lib.setLiveState({ phase: "down", error: "x" });
    const text = drawn(boxOf(name, { events: events() }));
    expect(text).toContain("the PC agent's report");
    expect(text).toContain("Cannot reach pc: the live store does not answer.");
  });

  test("the machine writes nothing to the store any more: said, with the time of its last word", () => {
    const v = macWindow();
    v.asOf = NOW;
    v.set("fleet", "pc._.machine", { watcher: { lastPassAt: at(6) } });
    v.asOf = NOW;
    expect(lib.machineCut("pc")).toMatchObject({ why: "quiet" });
    expect(lib.chatNote([PC])).toContain("Nothing new comes from pc.");
    expect(lib.machineCut("local")).toBeNull();
  });

  test("with no line kept the chat says it cannot reach the machine, never 'No messages yet'", () => {
    macWindow();
    mock.setMachinesList([{ name: "pc", layout: "unavailable" }]);
    const text = drawn(boxOf(name));
    expect(text).not.toContain("No messages yet");
    expect(text).toContain("Cannot reach pc. No message of it is kept here");
  });

  test("an open Task's chat keeps its lines and says so too, and is drawn again when that changes", () => {
    macWindow();
    const at = Date.now();
    const task = { id: TASK, title: "T", status: "doing", agent: name };
    const c = boxOf("", {
      tpProject: { ...boxOf(name).project, tasks: [task] },
      tpEvents: events(),
    });
    const panel = (tab: string) => {
      mock.setRecordElements(true);
      try {
        const el = taskpanel.taskPanel(c, T, { slug: PC, id: TASK, at, tab });
        return textOf(el);
      } finally {
        mock.setRecordElements(false);
      }
    };
    expect(panel("chat")).toContain("the PC agent's report");
    expect(panel("chat")).not.toContain("Cannot reach");
    expect(taskpanel.taskNoteMoved(c)).toBe(false);
    mock.setMachinesList([{ name: "pc", layout: "unavailable" }]);
    expect(taskpanel.taskNoteMoved(c)).toBe(true);
    const text = panel("chat");
    expect(text).toContain("the PC agent's report");
    expect(text).toContain("Cannot reach pc. These are its last lines, as of ");
    expect(taskpanel.taskNoteMoved(c)).toBe(false);
  });

  test("a chat that lists only what was sent to the agent's inbox there says so too", () => {
    const v = macWindow();
    v.set("log", "pc.Alpha.i1", {
      id: "i1",
      ts: at(5),
      kind: "inbox.accepted",
      from: "supervisor",
      task: TASK,
      request: "q1",
      text: "merge origin first",
    });
    const c = boxOf(name);
    c.loadBoxInbox({ spawn() {} }, name);
    expect(drawn(c)).toContain("merge origin first");
    expect(drawn(c)).not.toContain("Cannot reach");
    mock.setMachinesList([{ name: "pc", layout: "unavailable" }]);
    expect(drawn(c)).toContain("Cannot reach pc. These are its last lines");
  });

  test("a machine that wrote none of the lines shown is not mentioned", () => {
    macWindow();
    mock.setMachinesList([{ name: "rog", layout: "unavailable" }]);
    const c = boxOf("", {
      filter: null,
      events: events(),
      convCopies: [PC, "rog:Alpha"],
    });
    expect(c.note(events())).toBeNull();
  });

  test("a cache older than the agent holds none of its lines: the chat says it is reading until the store was read", () => {
    macWindow();
    chatRead = false;
    lib.setLiveState({ phase: "loading" });
    const c = boxOf(name);
    const text = drawn(c);
    expect(text).not.toContain("No messages yet");
    expect(text).toContain("Reading the messages of Alpha on pc…");
    chatRead = true;
    lib.setLiveState({ phase: "live" });
    expect(c.note([])).toBeNull(); // another note than the one drawn: it is drawn again
    expect(drawn(c)).toContain("No messages yet");
  });

  test("a chat that was read and holds nothing still says 'No messages yet'", () => {
    macWindow();
    expect(drawn(boxOf(name))).toContain("No messages yet");
  });
});

describe("the chat of a Task whose project is not the one in view", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const line = (n: number) => ({
    id: `m${n}`,
    kind: "message.say",
    text: `line ${n}`,
  });

  test("a chat loaded before the projects are built from the copy waits for them, and has its project and lines", async () => {
    macWindow();
    lib.setLiveStepper({ sleep });
    const cx: Any = {
      spawn: (f: Any) => f(cx),
      notify() {},
      timer: { after: (ms: number, f: () => void) => void setTimeout(f, ms) },
    };
    try {
      const c = boxOf("", { project: null, filter: null });
      const load = c.reload(cx);
      await sleep(60);
      await lib.runProjectsBuild(sleep);
      await load;
      expect(c.project?.name).toBe("Alpha");
      expect(c.events.map((e: Any) => e.text)).toEqual([
        "the PC agent's report",
      ]);
      expect(calls.filter((a) => a.includes("--fleet"))).toEqual([]);
    } finally {
      lib.setLiveStepper(null);
    }
  });

  test("its lines are read too, and are back from its cache in a new window", async () => {
    const home = mkdtempSync(join(tmpdir(), "t26-chat-"));
    try {
      const s = new FakeStore();
      s.put("fleet", "mac._.machine", { version: "1" });
      s.log("pc.Alpha.m1", line(1));
      s.log("pc.Beta.m2", line(2));
      const windowOn = () => {
        const values = new store.LiveValues();
        const cursors = new Map();
        const o = { panel: null as string | null };
        const pages = cache.createPages({
          values,
          cursors,
          view: () => ({ kind: "mailbox" }),
          project: () => ({ name: "Alpha", machine: "mac" }),
          panel: () => o.panel,
          meta: () => ({ here: "mac", home: "pc" }),
          readFile: async (page: string, name: string) => {
            const f = join(home, "live", "pages", page, name);
            return existsSync(f) ? readFileSync(f, "utf8") : null;
          },
          writeFile: async (name: string, text: string) =>
            writeFileSync(join(home, name), text),
          commit: async (name: string, page: string) =>
            liveSave(join(home, name), home, Date.now(), page),
          sleep,
        });
        return { values, cursors, pages, o };
      };
      const w = windowOn();
      const poll = async () => {
        const plan = w.pages.plan();
        expect(
          (await clientOf(s, w.values, w.cursors).pollOne(plan.reads)).ok,
        ).toBe(true);
        await plan.done();
      };
      await w.pages.open();
      await poll();
      expect(w.values.keys("log")).toEqual(["pc.Alpha.m1"]);
      w.o.panel = "Beta";
      expect(w.pages.chatReady("Beta")).toBe(false);
      expect(w.pages.chatRead("Alpha")).toBe(true);
      expect(w.pages.chatsReady()).toBe(false);
      await w.pages.open();
      await poll();
      expect(w.pages.chatsReady()).toBe(true);
      expect(w.values.get("log", "pc.Beta.m2")?.text).toBe("line 2");
      const again = windowOn();
      again.o.panel = "Beta";
      await again.pages.open();
      expect(again.pages.chatReady("Beta")).toBe(true);
      expect(again.pages.chatRead("Beta")).toBe(false); // from the cache only
      expect(again.values.get("log", "pc.Beta.m2")?.text).toBe("line 2");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
