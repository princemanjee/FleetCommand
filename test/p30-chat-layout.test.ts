// Task P30.SS2.SH1.T12: the full-width chat's width, its Earlier control and its layout memory. All data is made up.
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "bun:test";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import { type Drawn, walk } from "../src/screen-check-host.ts";
import {
  keepModState,
  runCalls,
  setRecordElements,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);
let chat: Any;
let bar: Any;
let putBack = () => {};
beforeAll(async () => {
  chat = await load("chat.js");
  bar = await load("toolbar.js");
  const had = new Map(sharedStore);
  const modState = keepModState();
  // The list under test is the view's `all`: the chat reads its conversation through the prototype.
  const talk = chat.Chat.prototype.talkLines;
  chat.Chat.prototype.talkLines = function (this: Any) {
    return this.all;
  };
  putBack = () => {
    chat.Chat.prototype.talkLines = talk;
    sharedStore.clear();
    for (const [k, v] of had) sharedStore.set(k, v);
    modState();
    runCalls.length = 0;
  };
});
afterAll(() => putBack());
beforeEach(() => {
  for (const k of [
    "mp.chatHidden",
    "mp.chatFull",
    "mp.rightCollapsed",
    "mp.leftCollapsed",
    "mp.modeLayout",
    "mp.winW",
    "mp.view",
  ])
    sharedStore.delete(k);
  runCalls.length = 0;
});

const cx = {
  notify() {},
  spawn: (f: (c: Any) => Any) => f(cx),
  timer: { after: (_ms: number, f: (c: Any) => void) => f(cx) },
};
const T = new Proxy({}, { get: () => "#888" });
const drawn = <R>(f: () => R): R => {
  setRecordElements(true);
  try {
    return f();
  } finally {
    setRecordElements(false);
  }
};
const opsOf = (el: unknown) => (el as Drawn).__ops ?? [];
const byId = (root: unknown, id: string): Drawn | undefined =>
  walk(root).find((el) =>
    opsOf(el).some(([n, v]) => n === "id" && String(v) === id),
  ) as Drawn | undefined;
const click = (el: Drawn | undefined) => {
  const f = [opsOf(el).find(([n]) => n === "on_click")?.[1]].flat()[0];
  if (typeof f !== "function") throw new Error("nothing to click");
  f({}, cx);
};

const line = (i: number) => ({
  id: `made-up-${i}`,
  ts: `2026-12-27T${String(i).padStart(6, "0")}`,
  type: "message",
  from: "first-mate",
  to: "ty",
  text: `line ${i}`,
});
const lines = (n: number) => Array.from({ length: n }, (_, i) => line(i));

/** A chat whose list is `all`, with a scroll area that records what it is asked to show. */
function view(o: Record<string, unknown> = {}): Any {
  const asked: number[] = [];
  const c = Object.create(chat.Chat.prototype);
  Object.assign(c, {
    all: lines(300),
    asked,
    scroll: { scroll_to_item: (i: number) => asked.push(i) },
    w: 380,
    ...o,
  });
  return c;
}
const ids = (l: Any[]) => l.map((e) => e.id);

describe("Earlier shows older lines and keeps the place", () => {
  // The buttons are made when the drawing is walked, so it is walked while elements are recorded.
  const press = (c: Any) =>
    click(drawn(() => byId(c.pager(T), "mp-chat-earlier")));

  it("keeps the line that was on top, with older lines above it", () => {
    const c = view();
    const before = c.visible();
    press(c);
    const after = c.visible();
    expect(after[0].id).toBe("made-up-180");
    expect(ids(after)).toContain(before[0].id);
    // The list is taken to its end and then to a little above the line, which puts that line near the top.
    const target = c.asked.at(-1);
    expect(after[target].id).toBe("made-up-217");
  });

  it("keeps the line of a reader who was further down", () => {
    // Twenty lines of 100 px above the part on screen: line 240 is on top.
    const c = view({
      linePlaceH: Array(80).fill(100),
      scroll: {
        scroll_to_item() {},
        offset: () => ({ y: 2000 }),
        content_size: () => ({ height: 8000 }),
        viewport_size: () => ({ height: 600 }),
      },
    });
    c.visible();
    press(c);
    expect(ids(c.visible())).toContain("made-up-240");
  });

  it("goes further back with each press, to the first line", () => {
    const c = view();
    c.visible();
    for (let i = 0; i < 6; i++) {
      press(c);
      c.visible();
    }
    expect(c.visible()[0].id).toBe("made-up-0");
    expect(c.page.earlier).toBe(0);
  });

  it("the page stays where it is when new lines arrive", () => {
    const c = view();
    c.visible();
    press(c);
    const shown = ids(c.visible());
    c.all = lines(310);
    expect(ids(c.visible())).toEqual(shown);
  });

  it("a ledger read that drops a sent line does not take the reader to the newest", () => {
    const c = view({ sent: [{}] });
    c.visible();
    press(c);
    const shown = ids(c.visible());
    c.sent = [];
    expect(ids(c.visible())).toEqual(shown);
  });

  it("a line just sent goes back to the newest", () => {
    const c = view();
    c.visible();
    press(c);
    c.visible();
    c.sent = [{}];
    expect(c.visible().at(-1).id).toBe("made-up-299");
  });
});

describe("the full chat reads in one column", () => {
  it("Earlier stands in the column of the lines, not at the far edge", () => {
    const c = view({ fullOn: true });
    c.visible();
    const found = drawn(() => {
      const column = walk(c.pager(T)).find((el) =>
        opsOf(el).some(([n]) => n === "max_w"),
      );
      return byId(column, "mp-chat-earlier");
    });
    expect(found).toBeDefined();
  });
});

describe("in a small window nothing is squeezed", () => {
  const open = { left: "open", right: "open" };
  it("the full chat stays open, and the explorer gives way whole", () => {
    expect(bar.fitPanels(open, 1600, true)).toEqual(open);
    expect(bar.fitPanels(open, 900, true)).toEqual(open);
    expect(bar.fitPanels(open, 700, true)).toEqual({
      left: "rail",
      right: "open",
    });
  });

  it("a restart in a small window keeps the full chat", () => {
    sharedStore.set("mp.winW", 900);
    sharedStore.set("mp.chatFull", true);
    sharedStore.set("mp.modeLayout", { dash: { right: "open" } });
    expect(bar.wantedLayout("dash").right).toBe("open");
  });

  it("opening the chat beside a page folds the explorer when both do not fit", () => {
    sharedStore.set("mp.winW", 900);
    sharedStore.set("mp.rightCollapsed", true);
    bar.openChat(cx);
    expect(sharedStore.get("mp.leftCollapsed")).toBe(true);
    expect(bar.chatState()).toBe("open");
  });

  it("opening it in a wide window leaves the explorer open", () => {
    sharedStore.set("mp.winW", 1600);
    sharedStore.set("mp.rightCollapsed", true);
    bar.openChat(cx);
    expect(sharedStore.get("mp.leftCollapsed")).toBeFalsy();
  });
});

describe("the layout is remembered", () => {
  it("a full chat is made full again after the panels are set outright", async () => {
    const g = globalThis as Any;
    const had = g.window;
    g.window = { viewport_size: () => ({ width: 1600 }) };
    sharedStore.set("mp.winW", 1600);
    sharedStore.set("mp.chatFull", true);
    sharedStore.set("mp.modeLayout", { dash: { right: "open" } });
    try {
      const c = view({ fullOn: true, roomOk: true });
      c.px = c.fullPx();
      bar.forceMode("dash");
      runCalls.length = 0;
      c.syncFull(cx);
      await Bun.sleep(0);
      const sizes = runCalls
        .filter((r) => r.name === "layout.resize")
        .map((r) => (r.args as Any).px);
      expect(sizes).toEqual([c.fullPx()]);
    } finally {
      g.window = had;
    }
  });
});
