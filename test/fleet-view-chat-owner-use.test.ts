// Task P30.SS2.SH4.T7: the chat, used as the owner uses it. 27 Dec 09:17, the owner's words: "chat is broken in lotws of
// ways i have to click onthe first mate button at the top to open the full chat etc". Each break of
// .scratch/chat-breaks/breaks.md that the window makes has its test here; src/typed-lines.ts has its own. All data is made up.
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
  openOverlayCalls,
  runCalls,
  setRecordElements,
  setTerminalsList,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JS
type Any = any;
const load = (f: string): Promise<Any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);
let chat: Any;
let lib: Any;
let bar: Any;
let mate: Any;
let palette: Any;
beforeAll(async () => {
  chat = await load("chat.js");
  lib = await load("lib.js");
  bar = await load("toolbar.js");
  mate = await load("mateline.js");
  palette = await load("palette.js");
  const had = new Map(sharedStore);
  const modState = keepModState();
  // One process runs many test files over the same store: the next one finds it as this one did.
  putBack = () => {
    sharedStore.clear();
    for (const [k, v] of had) sharedStore.set(k, v);
    modState();
    setTerminalsList([]);
    runCalls.length = 0;
    openOverlayCalls.length = 0;
  };
});
let putBack = () => {};
afterAll(() => putBack());
const KEYS = [
  "mp.chatHidden",
  "mp.chatFull",
  "mp.rightCollapsed",
  "mp.modeLayout",
  "mp.fmTalk",
  "mp.view",
  "mp.project",
  "mp.winW",
];
beforeEach(() => {
  for (const k of KEYS) sharedStore.delete(k);
  runCalls.length = 0;
  setTerminalsList([]);
});
const cx = {
  notify() {},
  spawn: (f: (c: Any) => Any) => f(cx),
  timer: { after: (_ms: number, f: (c: Any) => void) => f(cx) },
};
const T = new Proxy({}, { get: () => "#888" });
const box = () => {
  let v = "";
  return {
    value: () => v,
    set_value: (x: string) => {
      v = x;
    },
    focus() {},
  };
};
const say = (i: number, from: string, to: string, text: string) => ({
  v: 1,
  id: `made-up-${i}`,
  ts: `2026-12-27T15:${String(10 + i)}:00.000Z`,
  kind: "message.say",
  actor: from,
  data: { from, to, text },
});
const LEDGER = [
  say(0, "ty", "first-mate", "is the pier lit?"),
  say(1, "first-mate", "admiral", "The pier is lit."),
  say(2, "orchestrator", "first-mate", "Order: light the quay."),
  say(3, "first-mate", "orchestrator", "Report: the quay is lit."),
  say(4, "orchestrator", "admiral", "Both are lit, Fleet Admiral."),
  say(5, "ty", "orchestrator", "and the buoy?"),
  say(6, "cmd-P1.SS1.SH1.T1", "first-mate", "The pier is drawn."),
];
const PROJECT = {
  slug: "local:FleetCommand",
  name: "FleetCommand",
  agents: [],
};
function view(o: Record<string, unknown> = {}): Any {
  const c = Object.create(chat.Chat.prototype);
  Object.assign(c, {
    project: null,
    events: lib.mapLedgerEvents(LEDGER),
    eventsSlug: chat.FM_CHAT,
    fmTo: { name: "first-mate", machine: null, label: "First Mate" },
    tab: "chat",
    filter: null,
    pair: null,
    w: 380,
    draft: "",
    scroll: { scroll_to_item() {} },
    teamInput: box(),
    fmInput: box(),
    orchInput: box(),
    reload() {},
    ...o,
  });
  c.pickInput();
  return c;
}
const words = (l: Any[]) => l.map((e) => e.text);
const drawn = <R>(f: () => R): R => {
  setRecordElements(true);
  try {
    return f();
  } finally {
    setRecordElements(false);
  }
};
const byId = (root: unknown, id: string): Drawn | undefined =>
  walk(root).find((el) =>
    ((el as Drawn).__ops ?? []).some(
      ([n, v]) => n === "id" && String(v) === id,
    ),
  ) as Drawn | undefined;
const click = (el: Drawn | undefined) => {
  const f = [(el?.__ops ?? []).find(([n]) => n === "on_click")?.[1]].flat()[0];
  if (typeof f !== "function") throw new Error("nothing to click");
  f({}, cx);
};

describe("1: the full chat opens from the chat itself, on every page", () => {
  it("the closed chat's strip stands on every kind of page", () => {
    for (const [mode, want] of Object.entries(bar.MODES))
      expect([mode, (want as Any).right]).not.toEqual([mode, "hidden"]);
  });
  for (const state of ["hidden", "rail"])
    it(`the command opens a ${state} chat full width, and the page remembers it`, async () => {
      sharedStore.set("mp.chatHidden", state === "hidden");
      sharedStore.set("mp.rightCollapsed", true);
      await palette.ACTIONS.find((a: Any) => a.cmd === "chat-full").go();
      expect(sharedStore.get("mp.chatFull")).toBe(true);
      expect(bar.chatState()).toBe("open");
      expect(bar.wantedLayout("dash").right).toBe("open");
      if (state === "hidden")
        expect(runCalls.map((c) => c.name)).toContain("layout.show");
    });
  it("the strip opens the chat with one click anywhere on it, and has a full-width button", () => {
    sharedStore.set("mp.rightCollapsed", true);
    const rail = drawn(() => view().rail(T));
    click(byId(rail, "mp-chat"));
    expect(bar.chatState()).toBe("open");
    sharedStore.set("mp.rightCollapsed", true);
    click(byId(rail, "mp-chat-rail-full"));
    expect(bar.chatState()).toBe("open");
    expect(sharedStore.get("mp.chatFull")).toBe(true);
  });
  it("12: a full chat that closes gives its full width up", () => {
    sharedStore.set("mp.chatFull", true);
    bar.setChat("rail", cx);
    expect(sharedStore.get("mp.chatFull")).toBe(false);
    expect(bar.chatState()).toBe("rail");
  });
  it("10: the First Mate button's chat is remembered for the page", () => {
    sharedStore.set("mp.rightCollapsed", true);
    bar.talkFromHeader(null, cx);
    expect(bar.wantedLayout("dash").right).toBe("open");
  });
});

describe("9: the full chat stays inside the window", () => {
  it("leaves the LCARS frame's columns out", () => {
    const g = globalThis as Any;
    const had = g.window;
    g.window = { viewport_size: () => ({ width: 4096 }) };
    sharedStore.set("mp.winW", 3750);
    try {
      expect(view().fullPx()).toBeLessThanOrEqual(3750);
    } finally {
      g.window = had;
    }
  });
});

describe("2 and 6: what the main chat lists", () => {
  const MAIN = [
    "is the pier lit?",
    "The pier is lit.",
    "Both are lit, Fleet Admiral.",
    "and the buoy?",
  ];
  it("the Orchestrator's words to the owner, and nothing the two say to each other", () => {
    expect(words(view().visible())).toEqual(MAIN);
  });
  it("the same on FleetCommand's own page, with and without the First Mate picked", () => {
    const o = { project: PROJECT, eventsSlug: PROJECT.slug };
    expect(words(view(o).visible())).toEqual(MAIN);
    expect(words(view({ ...o, fmTo: null }).visible())).toEqual(MAIN);
  });
  it("a list saved before the Orchestrator was a voice shows it after a restart", () => {
    const c = view({ events: [], homeVoices: null });
    c.showSaved(
      {
        at: "2026-12-27T15:30:00.000Z",
        voices: ["first-mate", "director"],
        events: lib.mapLedgerEvents(LEDGER),
      },
      chat.FM_CHAT,
    );
    expect(words(c.visible())).toEqual(MAIN);
  });
  it("the Orchestrator's own box has all of it, and what is written there goes to it", () => {
    const c = view();
    c.openBox("orchestrator", cx);
    expect(words(c.visible())).toEqual([
      "Order: light the quay.",
      "Report: the quay is lit.",
      "Both are lit, Fleet Admiral.",
      "and the buoy?",
    ]);
    expect(c.fmTo.role).toBe("orchestrator");
    c.openBox(null, cx);
    expect(words(c.visible())).toEqual(MAIN);
  });
  it("no other agent's line is there", () => {
    expect(
      chat.mainLine({ from: "cmd-x", to: "ty" }, chat.mainVoices(null)),
    ).toBe(false);
  });
});

describe("8: who gets the line", () => {
  it("one click over the box changes it, and the unsent words go along", () => {
    const c = view();
    c.input.set_value("made-up words");
    const row = drawn(() => c.recipients(T));
    click(byId(row, "mp-chat-to-orchestrator"));
    expect(c.fmTo.role).toBe("orchestrator");
    expect(c.input).toBe(c.orchInput);
    expect(c.input.value()).toBe("made-up words");
    expect(c.fmInput.value()).toBe("");
    expect((sharedStore.get("mp.fmTalk") as Any).role).toBe("orchestrator");
    click(byId(row, "mp-chat-to-first-mate"));
    expect(c.fmTo.role).toBeUndefined();
    expect(c.input.value()).toBe("made-up words");
  });
  it("the pill's × is kept too: a restart does not go back to the First Mate", () => {
    const c = view({ project: PROJECT, eventsSlug: PROJECT.slug });
    sharedStore.set("mp.fmTalk", { name: "first-mate", at: 1 });
    c.leaveFirstMate();
    expect(sharedStore.get("mp.fmTalk")).toBeNull();
  });
  it("back from the full width the newest line is on show, unless earlier ones were asked for", () => {
    const seen: number[] = [];
    const c = view({ scroll: { scroll_to_item: (i: number) => seen.push(i) } });
    c.newestAfterWidth(cx);
    expect(seen.at(-1)).toBe(c.visible().length); // the mark after the last line
    seen.length = 0;
    c.back = 20;
    c.newestAfterWidth(cx);
    expect(seen).toEqual([]);
  });
  it("a project page offers its team as well", () => {
    const c = view({ project: PROJECT, eventsSlug: PROJECT.slug });
    click(
      byId(
        drawn(() => c.recipients(T)),
        "mp-chat-to-team",
      ),
    );
    expect(c.fmTo).toBeNull();
    expect(c.input).toBe(c.teamInput);
  });
});

describe("a line for the Orchestrator goes to the Orchestrator", () => {
  const terms = [
    {
      address: "t1",
      name: "first-mate",
      labels: { "fleet.role": "first-mate" },
    },
    {
      address: "t2",
      name: "orchestrator",
      labels: { "fleet.role": "orchestrator" },
    },
  ];
  it("each is found by its own role, and the one never stands in for the other", () => {
    setTerminalsList(terms);
    expect(lib.firstMateTerminal()?.address).toBe("t1");
    expect(lib.orchestratorTerminal()?.address).toBe("t2");
    expect(lib.liveFirstMate({ role: "orchestrator" })?.address).toBe("t2");
    setTerminalsList([terms[1] as Any]);
    expect(lib.firstMateTerminal()).toBeNull();
  });
  it("its lines wait in a queue of their own", () => {
    expect(mate.laneOf("orchestrator")).not.toBe(mate.laneOf("first-mate"));
    expect(mate.laneOf("first-mate", "other")).toBe("other");
  });
});

describe("7: a line's state", () => {
  const now = Date.parse("2026-12-27T15:30:00.000Z");
  const line = (o: Any) =>
    lib.sentLineState({ ts: new Date(now - 31_000).toISOString(), ...o }, now);
  it("says not delivered when no terminal has taken it in time", () => {
    const s = line({ wait: "sending", to: "first-mate" });
    expect(s.kind).toBe("failed");
    expect(s.text).toStartWith("Not delivered yet");
  });
  it("a line queued for the Orchestrator's turn says whose turn", () => {
    expect(line({ wait: "queued", to: "orchestrator" }).text).toContain(
      "the Orchestrator's turn",
    );
  });
  it("keeps its mark once the ledger has the line", () => {
    // A name of its own: the window's lines are one store for every test file of the process.
    lib.logLocalChat("fm:made-up-mate", {
      to: "made-up-mate",
      text: "marked",
      input: "oi-marked",
      delivered: "2026-12-27T15:30:00.000Z",
    });
    const e = lib.mapLedgerEvent({
      ...say(8, "ty", "made-up-mate", "marked"),
      data: {
        from: "ty",
        to: "made-up-mate",
        text: "marked",
        input: "oi-marked",
      },
    });
    expect(lib.sentLineState(chat.ownCopy(e)).text).toBe("Delivered");
    expect(chat.ownCopy({ to: "first-mate" })).toEqual({ to: "first-mate" });
  });
  it("a failed one stays, says so, and is tried again", async () => {
    const keep = await load("ownerkeep.js");
    const id = await keep.keepInput({
      kind: "terminal",
      where: "herdr-made-up",
      to: "helper",
      text: "made-up line for a helper",
      act: { type: "terminal" },
    });
    const shown = () =>
      keep.typedLines(["herdr-made-up"]).find((l: Any) => l.input === id);
    expect(shown().wait).toBe("sending");
    keep.sentFailed(id, "its terminal is gone");
    expect(lib.sentLineState(shown()).text).toContain(
      "Not yet delivered, retrying",
    );
    await keep.sentSuperseded(id, "test over");
  });
});

describe("4: a tool's name on the screen is no answer", () => {
  const ctx = "[Screen: page dashboard]";
  it("the reader waits for the words", () => {
    const at = (more: string) =>
      lib.firstMateReply(`❯ ${ctx}\n  made up\n\n${more}`, ctx).text;
    expect(at("● Read\n")).toBeNull();
    expect(at("● Read\n\n● The real answer.\n")).toBe("The real answer.");
  });
});

describe("one line, once", () => {
  it("a ledger line carries its input, so the backup's copy of it is not listed too", () => {
    const e = lib.mapLedgerEvent({
      ...say(7, "ty", "orchestrator", "typed"),
      data: { from: "ty", to: "orchestrator", text: "typed", input: "oi-1" },
    });
    expect(e.input).toBe("oi-1");
    expect(
      chat.withTyped([e], [{ input: "oi-1", ts: e.ts, text: "typed" }]).length,
    ).toBe(1);
  });
  it("11: a name cut short says so", () => {
    expect(chat.shortLabel(null, [], "orchestrator")[0]).toEndWith("…");
  });
});

describe("a notice never covers the chat's box (review of 9fe7e6ef, D)", () => {
  const W = { w: 2730, h: 1408, zoom: 1, lcars: true, chatW: 0 };
  let toast: Any;
  beforeAll(async () => {
    toast = await load("toast.js");
  });
  beforeEach(() => {
    openOverlayCalls.length = 0;
  });
  const NOTICE = {
    overlay: "ov-made-up",
    title: "Message from first-mate",
    body: "made-up",
    timeout: 10000,
  };
  const last = () => openOverlayCalls.at(-1) as Any;

  it("the chat closed: it stays where Herdr puts it", () => {
    sharedStore.set("mp.rightCollapsed", true);
    expect(toast.moveNotice(NOTICE, undefined, W)).toBeNull();
    expect(openOverlayCalls.length).toBe(0);
  });

  it("the chat open: it opens again left of the whole chat, with its words, its click and its time", () => {
    const from = Date.now();
    toast.moveNotice(
      { ...NOTICE, action: { name: "fleet-view.mailbox" } },
      undefined,
      W,
    );
    const o = last();
    expect(o.kind).toBe("window"); // takes no keyboard: the owner may be typing
    expect(o.at.x + o.width).toBeLessThan(W.w - 380);
    expect(o.at.y + o.height).toBeLessThan(W.h);
    expect(o.props).toMatchObject({
      role: "toast",
      title: NOTICE.title,
      body: "made-up",
      action: { name: "fleet-view.mailbox" },
    });
    expect(o.props.until).toBeGreaterThanOrEqual(from + 10000);
    expect(o.props.overlay).toBeUndefined();
  });

  it("the chat full: it stands at the top, over the box by far; going full moves one that is there", () => {
    sharedStore.set("mp.chatFull", true);
    toast.moveNotice(
      { ...NOTICE, place: "side", until: Date.now() + 5000 },
      undefined,
      W,
    );
    const o = last();
    expect(o.props.place).toBe("full");
    expect(o.at.y + o.height).toBeLessThan(W.h / 2);
    expect(
      toast.moveNotice({ ...NOTICE, place: "full" }, undefined, W),
    ).toBeNull();
  });

  it("two at once do not cover each other, at any zoom", () => {
    for (const zoom of [1, 1.5]) {
      const [a, b] = [0, 1].map((slot) =>
        toast.noticeSpot({ ...W, zoom, place: "side", slot }),
      );
      expect(a.y - b.y).toBeGreaterThanOrEqual(70 * zoom);
      expect(a.x + 340 * zoom).toBeLessThan(W.w - 380 * zoom);
    }
  });

  it("drawn with the chat open it moves by itself, once", async () => {
    const mock: Any = await import("./herdr-mod-mock.ts");
    const vp = (globalThis as Any).window;
    (globalThis as Any).window = {
      viewport_size: () => ({ width: W.w, height: W.h }),
    };
    mock.setProps(NOTICE);
    try {
      const v = new toast.HvToast();
      v.init(cx);
      v.render(cx);
      v.render(cx);
      expect(openOverlayCalls.length).toBe(1);
    } finally {
      mock.setProps({});
      (globalThis as Any).window = vp;
    }
  });
});

describe("the newest answer stays whole over the box", () => {
  const list = (o: { y: number; all: number; seen: number }) => {
    const went: number[] = [];
    const v = view({
      back: 0,
      scroll: {
        offset: () => ({ x: 0, y: o.y }),
        content_size: () => ({ width: 300, height: o.all }),
        viewport_size: () => ({ width: 300, height: o.seen }),
        scroll_to_item: (i: number) => went.push(i),
      },
    });
    return { v, went };
  };
  it("a line above that grows, or a box that grows: a list at its end goes back to it", () => {
    const o = { y: 1000, all: 1500, seen: 500 };
    const { v, went } = list(o);
    v.stayAtEnd(cx);
    expect(went).toEqual([]);
    o.all = 1517;
    v.stayAtEnd(cx);
    expect(went).toEqual([v.visible().length]);
    o.y = 1017;
    o.seen = 480;
    v.stayAtEnd(cx);
    expect(went.length).toBe(2);
  });
  it("one the owner scrolled up is left where it is", () => {
    const o = { y: 1000, all: 1500, seen: 500 };
    const { v, went } = list(o);
    v.stayAtEnd(cx);
    o.y = 400;
    o.all = 1600;
    v.stayAtEnd(cx);
    o.all = 1700;
    v.stayAtEnd(cx);
    expect(went).toEqual([]);
  });

  // Task P30.SS2.SH4.T10: the end of a long answer stood under the box.
  it("ends in a mark of its own, for the top of an answer higher than the list is what a jump to it shows", async () => {
    const o = { y: 1000, all: 1500, seen: 500 };
    const { v, went } = list(o);
    v.scroll.release = () => true;
    const chat = await load("chat.js");
    chat.toEnd(v);
    expect(went).toEqual([v.visible().length]);
    const all = drawn(() => v.render(cx));
    expect(byId(all, "mp-chat-end")).toBeDefined();
  });
  it("a height that comes only after the draw is followed, with no new draw", () => {
    const o = { y: 1000, all: 1500, seen: 500 };
    const { v, went } = list(o);
    const later: (() => void)[] = [];
    // As in the window: a cx is good only until what it was given to is over.
    const fresh = () => {
      let over = false;
      const own = {
        ...cx,
        timer: {
          after: (_ms: number, f: (c: Any) => void) => {
            if (over) throw new Error("this context is over");
            later.push(() => {
              const next = fresh();
              f(next.own);
              next.end();
            });
          },
        },
      };
      return {
        own,
        end: () => {
          over = true;
        },
      };
    };
    const draw = fresh();
    v.stayAtEnd(draw.own);
    draw.end();
    later.shift()?.();
    expect(went).toEqual([]);
    o.all = 2600; // the text, the table and the code box have their heights now
    later.shift()?.();
    expect(went.length).toBe(1);
    o.y = 2100;
    later.shift()?.();
    expect(went.length).toBe(1);
    expect(later.length).toBe(0);
  });
  it("a jump that changes nothing is not made again and again", () => {
    const o = { y: 1000, all: 1500, seen: 500 };
    const { v, went } = list(o);
    v.stayAtEnd(cx);
    o.all = 1600;
    for (let i = 0; i < 5; i++) v.stayAtEnd(cx);
    expect(went.length).toBe(1);
  });
  it("a reader who scrolled up keeps the page's first line when new lines come, and gets the newest page at the end", async () => {
    const chat = await load("chat.js");
    const o = { y: 1000, all: 1500, seen: 500 };
    const { v } = list(o);
    const line = (n: number) => ({
      id: `x${n}`,
      type: "message",
      from: "first-mate",
      to: "ty",
      text: `Line ${n}`,
      ts: "2026-12-27T12:00:00.000Z",
    });
    let lines = Array.from({ length: 100 }, (_, n) => line(n));
    const kept = chat.Chat.prototype.lines;
    chat.Chat.prototype.lines = () => lines;
    try {
      v.stayAtEnd(cx);
      expect(v.visible()[0].id).toBe("x20");
      o.y = 300;
      expect(chat.atListEnd(v)).toBe(false);
      v.held = v.page.lines[0];
      lines = [...lines, line(100), line(101)];
      expect(v.visible()[0].id).toBe("x20");
      expect(v.visible().at(-1).id).toBe("x101");
      o.y = 1000;
      v.stayAtEnd(cx);
      expect(v.visible()[0].id).toBe("x22");
    } finally {
      chat.Chat.prototype.lines = kept;
    }
  });
});

describe("P30.SS2.SH4.T8: small faults of the last pictures", () => {
  const nums = (el: Drawn | undefined, op: string) =>
    (el?.__ops ?? []).find(([n]) => n === op)?.[1];

  it("a notice over the full chat stands clear of the strip, at any zoom and in both looks", async () => {
    const toast = await load("toast.js");
    const strip = Number(
      [
        nums(
          byId(
            drawn(() => view().mateStrip(T)),
            "mp-chat-side",
          ),
          "w",
        ),
      ].flat()[0],
    );
    expect(strip).toBeGreaterThan(0);
    // The frame's edge and the chat's own margin stand right of the strip: 19 units in the LCARS look, 11 in the other.
    for (const zoom of [1, 1.5, 2])
      for (const [lcars, edge] of [
        [true, 19],
        [false, 11],
      ] as const) {
        const w = 4096;
        const at = toast.noticeSpot({ place: "full", w, h: 2112, zoom, lcars });
        expect(at.x + 340 * zoom).toBeLessThan(w - (strip + edge) * zoom);
        expect(at.x).toBeGreaterThan(w / 2);
      }
  });

  /** A header whose size the window tells, on a clock of the test's own. */
  const header = () => {
    const waits: ((c: Any) => void)[] = [];
    let asked = 0;
    const c: Any = {
      notify: () => asked++,
      spawn() {},
      focus_handle: () => null,
      timer: { after: (_ms: number, f: (c: Any) => void) => waits.push(f) },
    };
    sharedStore.set("mp.view", { kind: "templates" });
    const h = Object.assign(new bar.Header(), {
      project: null,
      machines: [],
      secrets: [],
    });
    const draw = () => drawn(() => h.render(c));
    const size = (width: number) => {
      const f = [nums(byId(draw(), "mp-header"), "on_size_change")].flat()[0];
      (f as Any)({ width, height: 40 }, c);
    };
    const settle = () => {
      for (const f of waits.splice(0)) f(c);
    };
    const rows = () => {
      draw();
      return h.two ? 2 : 1;
    };
    return { size, settle, rows, asked: () => asked };
  };

  it("the page's bar is one row at once when the full chat is left", () => {
    const h = header();
    h.size(2800);
    h.settle();
    expect(h.rows()).toBe(1);
    // The full chat leaves the page a few pixels: that is no width to choose the rows by.
    sharedStore.set("mp.chatFull", true);
    for (const w of [900, 400, 12]) h.size(w);
    h.settle();
    expect(h.rows()).toBe(1);
    // Its button slides it back: the widths on the way count for nothing either.
    sharedStore.set("mp.chatFull", false);
    for (const w of [300, 700]) {
      h.size(w);
      expect(h.rows()).toBe(1);
    }
    h.size(2800);
    h.settle();
    expect(h.rows()).toBe(1);
  });

  it("a page that is really narrow gets two rows, and one again when it is wide, each without waiting for another draw", () => {
    const h = header();
    h.size(2800);
    h.settle();
    const before = h.asked();
    h.size(600);
    h.settle();
    expect(h.asked()).toBeGreaterThan(before);
    expect(h.rows()).toBe(2);
    const narrow = h.asked();
    h.size(2800);
    h.settle();
    expect(h.asked()).toBeGreaterThan(narrow);
    expect(h.rows()).toBe(1);
  });

  it("the LCARS side list's section names fit their bars", async () => {
    const lcars = await load("lcars.js");
    sharedStore.set("mp.view", { kind: "templates" });
    setTerminalsList([
      {
        address: "t-made-up",
        name: "first-mate",
        state: "live",
        status: "idle",
        labels: { "fleet.role": "first-mate", "fleet.class": "claude-code" },
      },
    ]);
    const root = drawn(() => new lcars.LcarsSide().render());
    const bar20 = byId(root, "lcars-standby-label");
    expect(bar20).toBeDefined();
    const h = Number([nums(bar20, "h")].flat()[0]);
    const line = Number.parseFloat(
      String([nums(bar20, "line_height")].flat()[0]),
    );
    const under = Number([nums(bar20, "pb")].flat()[0]);
    expect(line + under).toBeLessThanOrEqual(h);
    // The 15 px capitals still have their whole height.
    expect(line).toBeGreaterThanOrEqual(15);
  });
});

it("an answer read from the screen does not stand beside the same one in the history, not even for a moment", () => {
  const line = (o: Record<string, unknown>) => ({
    type: "message",
    from: "first-mate",
    to: "ty",
    text: "The made-up pier is lit.",
    ts: "2026-12-27T15:30:04.000Z",
    ...o,
  });
  const kept = [
    line({
      id: "made-up-1",
      ts: "2026-12-27T15:30:00.000Z",
      text: "The made-up **pier** is lit.",
    }),
  ];
  const left = (o: Record<string, unknown>) =>
    lib.unrecordedLocal([line({ fm: true, ...o })], kept).length;
  expect(left({})).toBe(0);
  expect(left({ text: "The quay is lit." })).toBe(1);
  expect(left({ from: "orchestrator" })).toBe(1);
  expect(left({ ts: "2026-12-27T15:40:00.000Z" })).toBe(1);
  expect(left({ from: "ty" })).toBe(1);
});
