// Bug B31 (task P2.SS1.SH1.T54): the Ship's Log stopped drawing with "this input state has been released and
// can no longer be rendered". Its reply field and scroll handle were kept once for the whole module, made by
// whichever copy of the screen ran init first; when that copy closed its handles were released and the next
// draw threw. These tests render the Ship's Log twice across a release, with stand-in handles that throw after
// release() as the real ones do.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
const src = (f: string) => readFileSync(joinPath(p, modDir, f), "utf8");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;

const RELEASED =
  "this input state has been released and can no longer be rendered";
type Handle = { released: boolean; release: () => boolean };
const made: { inputs: Handle[]; scrolls: Handle[] } = {
  inputs: [],
  scrolls: [],
};
const drawn: Handle[] = [];

function fakeInput(): Handle & Any {
  const h: Any = {
    released: false,
    value: () => {
      if (h.released) throw new Error("released handle");
      return "";
    },
    set_value: () => {},
    on: () => {},
    focus: () => {},
    release: () => {
      h.released = true;
      return true;
    },
  };
  made.inputs.push(h);
  return h;
}
function fakeScroll(): Handle & Any {
  const h: Any = {
    released: false,
    offset: () => {
      if (h.released) throw new Error("released handle");
      return { x: 0, y: 0 };
    },
    scroll_to_item: () => {
      if (h.released) throw new Error("released handle");
    },
    release: () => {
      h.released = true;
      return true;
    },
  };
  made.scrolls.push(h);
  return h;
}

const t = {
  surface: "#111",
  border: "#333",
  foreground: "#fff",
  muted: "#aaa",
  dim: "#777",
  accent: "#4af",
  hover: "#222",
  raised: "#1a1a1a",
  popover: "#1c1c1c",
  input: "#444",
  background: "#000",
};
// A context whose timers wait until the test runs them, as the window runs them after the draw.
const timers: Array<(cx: Any) => void> = [];
const cx: Any = {
  spawn: () => {},
  notify: () => {},
  timer: { after: (_ms: number, fn: (cx: Any) => void) => timers.push(fn) },
};
const runTimers = () => {
  while (timers.length) timers.shift()?.(cx);
};

describe("fleet-view: the Ship's Log draws again after its field is released (bug B31)", () => {
  let m: Any;
  let lib: Any;
  let fleetsel: Any;
  let base: Any;
  const orig: Any = {};
  beforeAll(async () => {
    const gpuiBase = "gpui-base"; // the stand-in from herdr-mod-mock.ts; no types for it here
    base = await import(gpuiBase);
    orig.InputState = base.InputState.new;
    orig.ScrollHandle = base.ScrollHandle.new;
    orig.Input = base.Input.new;
    base.InputState.new = () => fakeInput();
    base.ScrollHandle.new = () => fakeScroll();
    base.Input.new = (st: Handle) => {
      if (st?.released) throw new Error(RELEASED);
      drawn.push(st);
      return orig.Input(st);
    };
    m = await import(pathToFileURL(joinPath(p, modDir, "shipslog.js")).href);
    lib = await import(pathToFileURL(joinPath(p, modDir, "lib.js")).href);
    fleetsel = await import(
      pathToFileURL(joinPath(p, modDir, "fleetsel.js")).href
    );
  });
  afterAll(() => {
    base.InputState.new = orig.InputState;
    base.ScrollHandle.new = orig.ScrollHandle;
    base.Input.new = orig.Input;
  });
  afterEach(() => {
    m.resetShipsLogState();
    timers.length = 0;
    drawn.length = 0;
  });

  // A loaded log with one line, so the conversation column (and its reply field) is drawn.
  function loaded() {
    const st = m.shipslogState();
    st.at = Date.now();
    st.loadedFleet = fleetsel.selectedFleet();
    st.sd = {
      slug: "local:FleetCommand",
      name: "FleetCommand",
      path: "/work/FleetCommand",
      fleet: "local",
    };
    st.log = {
      nodes: [
        {
          id: "admiral",
          rank: "fleet-admiral",
          label: "Fleet Admiral",
          parent: null,
          count: 1,
        },
      ],
      entries: [
        {
          id: "a",
          ts: "2026-12-03T10:00:00Z",
          kind: "say",
          from: "P1.SS1.SH1.T1",
          to: "admiral",
          text: "hello",
        },
      ],
      multi: false,
      sources: [],
    };
    return st;
  }

  it("a second copy of the screen draws its own field after the first copy's is released", () => {
    loaded();
    const first = {}; // the copy that ran init first (one layout)
    const second = {}; // the other layout's copy
    m.shipslogInput(first);
    m.shipslogInput(second);
    expect(m.shipslogView(first, t, cx)).toBeTruthy();
    const firstInput = m.shipslogHandles(first).input;
    expect(drawn).toContain(firstInput);

    // The first copy closes: everything it made is released.
    firstInput.release();
    m.shipslogHandles(first).scroll.release();
    drawn.length = 0;

    expect(() => m.shipslogView(second, t, cx)).not.toThrow();
    const secondInput = m.shipslogHandles(second).input;
    expect(secondInput).not.toBe(firstInput);
    expect(drawn).toEqual([secondInput]);
  });

  it("the same view draws without the released field, then its tick makes a new one", () => {
    loaded();
    const view = {};
    m.shipslogInput(view);
    expect(m.shipslogView(view, t, cx)).toBeTruthy();
    runTimers();
    const old = m.shipslogHandles(view).input;
    old.release(); // a reload or a switch released it while the view kept its fields
    m.shipslogHandles(view).scroll.release();
    drawn.length = 0;

    // The draw across the release does not throw; it leaves the field out rather than drawing a released one.
    expect(() => m.shipslogView(view, t, cx)).not.toThrow();
    expect(drawn).toEqual([]);
    // The view's reload tick (outside render) makes the field and the scroll handle again; a second call has
    // nothing to do.
    expect(m.shipslogRepair(view)).toBe(true);
    expect(m.shipslogRepair(view)).toBe(false);
    const fresh = m.shipslogHandles(view).input;
    expect(fresh).not.toBe(old);
    expect(fresh.released).toBe(false);
    expect(m.shipslogHandles(view).scroll.released).toBe(false);
    expect(() => m.shipslogView(view, t, cx)).not.toThrow();
    expect(drawn).toEqual([fresh]);
  });

  it("switching fleets and spacedocks between draws keeps drawing", () => {
    const st = loaded();
    const view = {};
    m.shipslogInput(view);
    m.shipslogView(view, t, cx);
    m.shipslogHandles(view).input.release();
    lib.chooseFleet("local");
    st.sdKey = "local:FleetCommand";
    expect(() => m.shipslogView(view, t, cx)).not.toThrow();
    m.shipslogRepair(view);
    lib.chooseFleet("all");
    st.sdKey = null;
    expect(() => m.shipslogView(view, t, cx)).not.toThrow();
  });

  it("the view's reload tick repairs the Ship's Log field, outside render", () => {
    const ws = src("workspace.js");
    // The method by its name, whatever it takes, to the brace that closes it.
    const reload = /^ {2}reload\(.*\) \{$[\s\S]*?^ {2}\}$/m.exec(ws)?.[0] ?? "";
    expect(reload).toContain("shipslogRepair(this)");
    expect(ws).toContain("shipslogInput(this)");
  });

  it("liveHandle: a released handle reads as gone, a live one is returned", () => {
    const a = fakeInput();
    const s = fakeScroll();
    expect(lib.liveHandle(a)).toBe(a);
    expect(lib.liveHandle(s)).toBe(s);
    expect(lib.liveHandle(null)).toBe(null);
    a.release();
    s.release();
    expect(lib.liveHandle(a)).toBe(null);
    expect(lib.liveHandle(s)).toBe(null);
  });
});

describe("fleet-view: other screens keeping a field in module state check it first (bug B31)", () => {
  // The same pattern elsewhere: a field kept for the whole module is checked with liveHandle before it is drawn
  // or reused, so a released one is made again instead of throwing.
  it.each([
    [
      "dashboard.js",
      "S.input = liveHandle(S.input);",
      "liveHandle(S.input) ? Input.new(S.input)",
    ],
    [
      "mailbox.js",
      "S.input = liveHandle(S.input);",
      "liveHandle(S.input) ? Input.new(S.input)",
    ],
    [
      "review.js",
      "s.input = liveHandle(s.input);",
      "s.asking && liveHandle(s.input)",
    ],
    [
      "review.js",
      "WI[k] = liveHandle(WI[k]);",
      "Boolean(liveHandle(ix?.input))",
    ],
    [
      "assimilationsview.js",
      "S.inputs[k] = liveHandle(S.inputs[k]);",
      "liveHandle(S.inputs[k])\n",
    ],
    [
      "assimilationsview.js",
      "editing && liveHandle(S.editInput)",
      "editing && liveHandle(S.editInput)",
    ],
  ])("%s checks its field", (file, reuse, draw) => {
    const s = src(file);
    expect(s).toContain(reuse);
    expect(s).toContain(draw);
  });
  it("no screen draws a field it made with replyInput() during render", () => {
    for (const f of ["dashboard.js", "mailbox.js"])
      expect(src(f)).not.toContain("Input.new(replyInput())");
  });
});
