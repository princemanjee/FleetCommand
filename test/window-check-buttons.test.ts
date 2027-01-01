// Task P30.SS2.SH1.T2 (ticket G2): the check presses every button. First the window's side: each control a part draws has
// a name, one command presses it with the page's own handlers, and in a window that is not a check's it is refused.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
import type { Capture, Part } from "../src/window-check.ts";
import {
  type ButtonRule,
  type ButtonsRow,
  badRules,
  buttonFindings,
  DIALOGS,
  judgePress,
  named,
  RULES,
  ruleFor,
  unwritten,
  wordsOn,
} from "../src/window-check-buttons.ts";
import {
  notifyCalls,
  resetSharedStore,
  setHomes,
  sharedStore,
} from "./herdr-mod-mock.ts";

const p = { platform: process.platform as Platform };
const modDir = joinPath(p, import.meta.dir, "..", "mods", "fleet-view");
// biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
type Any = any;
const load = (f: string): Promise<Any> =>
  import(pathToFileURL(joinPath(p, modDir, f)).href);
const words = await load("words.js");

/** A stand-in for the runtime's elements: every method gives the element back, as there. */
class El {}
for (const name of [
  "child",
  "children",
  "content",
  "trigger",
  "id",
  "tooltip",
  "open",
  "cursor_not_allowed",
  "key_context",
  "on_click",
  "on_mouse_down",
  "on_mouse_up",
  "on_mouse_down_out",
  "on_open_change",
  "on_item_click",
  "on_key_down",
  "on_action",
  "track_focus",
])
  Object.defineProperty(El.prototype, name, {
    configurable: true,
    writable: true,
    value(this: El) {
      return this;
    },
  });
const div = (): Any => new El();
/** The makers a page calls by name, as the runtime has them. */
const makers = () => {
  const state = (o: { value?: string } = {}) => {
    let v = o.value ?? "";
    const on: Record<string, ((e: Any, cx: Any) => void)[]> = {};
    return {
      value: () => v,
      set_value: (x: string) => {
        v = x;
        for (const f of on.change ?? []) f({}, {});
      },
      on: (e: string, f: (e: Any, cx: Any) => void) => {
        on[e] = [...(on[e] ?? []), f];
        return true;
      },
      focus: () => {},
    };
  };
  return {
    Popover: { new: (_id: string) => div() },
    Input: { new: (_s: Any) => div() },
    Textarea: { new: (_s: Any) => div() },
    InputState: { new: state },
    TextareaState: { new: state },
  };
};

const appHome = mkdtempSync(join(tmpdir(), "fv-press-"));
const gen = join(appHome, "mods", "fleet-view", ".gen");
const read = (f: string): Any =>
  existsSync(join(gen, f))
    ? JSON.parse(readFileSync(join(gen, f), "utf8"))
    : undefined;
afterAll(() => {
  words.resetWords();
  setHomes({ appHome: null });
  rmSync(appHome, { recursive: true, force: true });
});
beforeEach(() => {
  words.resetWords();
  resetSharedStore();
  notifyCalls.length = 0;
  setHomes({ appHome });
  rmSync(gen, { recursive: true, force: true });
});

/** A part of the window, drawn the way views.js draws one; its clock is turned by hand. */
function part(name: string, draw: () => Any) {
  const ticks: ((cx: Any) => void)[] = [];
  const real: string[] = [];
  const cx: Any = {
    notified: 0,
    notify() {
      cx.notified++;
    },
    stop_propagation() {
      real.push("stop");
    },
    write_to_clipboard(x: string) {
      real.push(`clipboard ${x}`);
    },
    open_url(x: string) {
      real.push(`url ${x}`);
    },
    spawn: (body: (cx: Any) => unknown) => body(cx),
    timer: {
      every: (_ms: number, f: (cx: Any) => void) => ticks.push(f),
      after: (ms: number, f: (cx: Any) => void) =>
        setTimeout(() => f(cx), Math.min(ms, 50)),
    },
  };
  const v: Any = { roleName: name.split(" ")[0], part: { render: draw } };
  return {
    cx,
    /** What really left the window. */
    real,
    draw() {
      words.wordsBegin(v, div);
      v.part.render(cx);
      words.wordsEnd(v, name);
    },
    tick() {
      for (const f of ticks) f(cx);
    },
  };
}
const checkWindow = async () => {
  sharedStore.set("mp.windowCheck", true);
  const m = makers();
  await words.loadPress(m);
  return m;
};
const press = async (at: ReturnType<typeof part>, job: Any) => {
  const going = words.sayWords(`press:${JSON.stringify({ tag: "p", ...job })}`);
  const clock = setInterval(() => at.tick(), 20);
  at.tick();
  await going;
  clearInterval(clock);
  return read("window-press.json");
};
const controls = async (name: string) => {
  await words.sayWords("c");
  return read("window-words.json").parts.find((x: Any) => x.part === name)
    .controls;
};

describe("the controls a window draws, by name", () => {
  it("lists each button, menu, field and key that is on the screen, and none that is not", async () => {
    const m = await checkWindow();
    const st = m.InputState.new({ placeholder: "Why" } as Any);
    const at = part("view decisions", () => {
      div()
        .id("built-and-not-drawn")
        .on_click(() => {});
      return div()
        .key_context("HvView")
        .on_key_down(() => {})
        .child(
          div()
            .id("decide")
            .on_mouse_down("left", (_e: Any, cx: Any) => cx.stop_propagation())
            .on_click(() => {})
            .child("Decide"),
        )
        .child(
          (m.Popover.new as Any)("shut")
            .open(false)
            .on_open_change(() => {})
            .trigger(div().child("Options"))
            .content(
              div()
                .id("in-a-shut-menu")
                .on_click(() => {}),
            ),
        )
        .child((m.Input.new as Any)(st))
        .child(div().id("off").cursor_not_allowed().child("Not now"))
        .child(
          div()
            .id("only-keeps-the-press")
            .on_mouse_down("left", (_e: Any, cx: Any) => cx.stop_propagation()),
        )
        .children([
          div()
            .id("row")
            .on_click(() => {}),
          div()
            .id("row")
            .on_click(() => {}),
        ]);
    });
    at.draw();
    expect(await controls("view decisions")).toEqual([
      { kind: "keys", name: "keys:HvView" },
      { kind: "button", name: "decide", label: "Decide" },
      { kind: "menu", name: "shut", label: "Options" },
      { kind: "field", name: "field:Why", label: "Why" },
      { kind: "off", name: "off", label: "Not now" },
      { kind: "button", name: "row" },
      { kind: "button", name: "row#2" },
    ]);
  });
});

describe("the press command", () => {
  it("runs the page's own handlers as a click does: inside out, until one stops it", async () => {
    await checkWindow();
    const did: string[] = [];
    const at = part("view bugs", () =>
      div()
        .id("card")
        .on_mouse_down("left", () => did.push("card down"))
        .on_click(() => did.push("card click"))
        .child(
          div()
            .id("open")
            .on_mouse_down("left", (_e: Any, cx: Any) => {
              did.push("down");
              cx.stop_propagation();
            })
            .on_click((e: Any, cx: Any) => {
              did.push(`click ${e.click_count}`);
              cx.notify();
            }),
        ),
    );
    at.draw();
    const said = await press(at, { part: "view", name: "open" });
    expect(said).toMatchObject({ tag: "p", ok: true, out: [] });
    expect(did).toEqual(["down", "click 1"]);
    expect(at.cx.notified).toBeGreaterThan(0);
  });

  it("clicks what lies around too, where nothing stops the press", async () => {
    await checkWindow();
    const did: string[] = [];
    const at = part("view bugs", () =>
      div()
        .id("card")
        .on_click(() => did.push("card"))
        .child(
          div()
            .id("open")
            .on_click(() => did.push("open")),
        ),
    );
    at.draw();
    await press(at, { part: "view", name: "open" });
    expect(did).toEqual(["open", "card"]);
  });

  it("does not press what opens the browser or the Finder of this computer", async () => {
    await checkWindow();
    let opened = 0;
    const openPath = (_x: string) => {
      opened++;
    };
    const at = part("form", () =>
      div()
        .id("docs")
        .on_click(() => openPath("https://example.com")),
    );
    at.draw();
    const said = await press(at, { part: "form", name: "docs" });
    expect(said.ok).toBe(false);
    expect(said.error).toContain("opens something on this computer");
    expect(opened).toBe(0);
  });

  // Task P31.SS1.SH1.T30: a box is pressed as a person presses it before it is typed in.
  it.each([
    ["does not keep the press", false],
    ["keeps the press", true],
  ])(
    "types in a box only where the keyboard stays in it: its frame %s",
    async (_name, keeps) => {
      const m = await checkWindow();
      let keyboard = "";
      const st = m.InputState.new({ placeholder: "number" } as Any);
      st.focus = () => {
        keyboard = "box";
      };
      const pane = {
        focus: () => {
          keyboard = "pane";
        },
        is_focused: () => keyboard === "pane",
      };
      const at = part("view limits", () => {
        const frame = div();
        if (keeps)
          frame.on_mouse_down("left", (_e: Any, cx: Any) =>
            cx.stop_propagation(),
          );
        return div()
          .id("mp-view")
          .track_focus(pane)
          .on_mouse_down("left", () => pane.focus())
          .child(frame.child((m.Input.new as Any)(st)));
      });
      at.draw();
      const said = await press(at, {
        part: "view",
        name: "field:number",
        text: "12",
      });
      expect(said.ok).toBe(keeps);
      expect(st.value()).toBe(keeps ? "12" : "");
      if (!keeps)
        expect(said.error).toContain("the keyboard did not stay in the box");
    },
  );

  it("types in a field, gives it Enter, and gives a part a key", async () => {
    const m = await checkWindow();
    const got: string[] = [];
    const st = m.InputState.new({ placeholder: "Reply" } as Any);
    st.on("change", () => got.push(`now ${st.value()}`));
    st.on("submit", () => got.push(`sent ${st.value()}`));
    const at = part("form", () =>
      div()
        .id("mp-form")
        .on_key_down((e: Any) => got.push(`key ${e.keystroke} ${e.key}`))
        .child((m.Input.new as Any)(st)),
    );
    at.draw();
    await press(at, { part: "form", name: "field:Reply", text: "Yes" });
    await press(at, { part: "form", name: "field:Reply", key: "enter" });
    await press(at, { part: "form", name: "keys:mp-form", key: "cmd-escape" });
    expect(got).toEqual(["now Yes", "sent Yes", "key cmd-escape escape"]);
  });

  it("typed text reaches the page once, also from a field that says nothing when its text is set", async () => {
    const m = await checkWindow();
    const got: string[] = [];
    const quiet = m.TextareaState.new({ placeholder: "Own words" } as Any);
    // As the runtime's long field: a text set from code is kept, and no change is told.
    quiet.set_value = (x: string) => {
      quiet.value = () => x;
    };
    quiet.on("change", () => got.push(`long ${quiet.value()}`));
    const st = m.InputState.new({ placeholder: "Reply" } as Any);
    st.on("change", () => got.push(`short ${st.value()}`));
    const at = part("form", () =>
      div()
        .child((m.Textarea.new as Any)(quiet))
        .child((m.Input.new as Any)(st)),
    );
    at.draw();
    await press(at, { part: "form", name: "field:Own words", text: "Both" });
    await press(at, { part: "form", name: "field:Reply", text: "Yes" });
    expect(got).toEqual(["long Both", "short Yes"]);
  });

  it("answers though the pressed part closed itself and its clock with it", async () => {
    await checkWindow();
    const page = part("view bugs", () => div().id("page"));
    page.draw();
    const at = part("form", () =>
      div()
        .id("cancel")
        .on_click(() => new Promise(() => {})),
    );
    at.draw();
    const answer = words.sayWords(
      `press:${JSON.stringify({ tag: "c", part: "form", name: "cancel" })}`,
    );
    // The press closes the dialog: what it still had on its clock never comes, and only the page's clock runs on.
    at.cx.timer.after = () => undefined;
    at.tick();
    const clock = setInterval(() => page.tick(), 100);
    await answer;
    clearInterval(clock);
    expect(read("window-press.json")).toMatchObject({ tag: "c", ok: true });
  });

  it("opens a menu by its trigger, and a press elsewhere closes an open one", async () => {
    const m = await checkWindow();
    const did: string[] = [];
    let open = false;
    const at = part("form", () =>
      div()
        .child(
          (m.Popover.new as Any)("choose")
            .open(open)
            .on_open_change((o: boolean) => {
              open = o;
              did.push(`open ${o}`);
            })
            .trigger(div().child("Pick one"))
            .content(
              div().child(
                div()
                  .id("a")
                  .on_click(() => did.push("a"))
                  .child("Option A"),
              ),
            ),
        )
        .child(
          div()
            .id("ok")
            .on_click(() => did.push("ok")),
        ),
    );
    at.draw();
    await press(at, { part: "form", name: "choose" });
    at.draw();
    expect(await controls("form")).toContainEqual({
      kind: "menu item",
      name: "a",
      label: "Option A",
    });
    await press(at, { part: "form", name: "a" });
    await press(at, { part: "form", name: "ok" });
    expect(did).toEqual(["open true", "a", "open false", "ok"]);
  });

  it("lets nothing out of the window: a link and the clipboard are written down, not used", async () => {
    await checkWindow();
    const at = part("view bugs", () =>
      div()
        .id("copy")
        .on_click((_e: Any, cx: Any) => {
          cx.open_url("https://example.test/");
          cx.spawn((c: Any) => c.write_to_clipboard("a text"));
        }),
    );
    at.draw();
    const said = await press(at, { part: "view", name: "copy" });
    expect(said.out).toEqual([
      { url: "https://example.test/" },
      { clipboard: "a text" },
    ]);
    expect(at.real).toEqual([]);
  });

  it("says what went wrong: no such control, one that is off, a handler that threw", async () => {
    await checkWindow();
    const at = part("view bugs", () =>
      div()
        .child(
          div()
            .id("bad")
            .on_click(() => {
              throw new Error("boom");
            }),
        )
        .child(div().id("off").cursor_not_allowed()),
    );
    at.draw();
    const error = async (name: string) =>
      (await press(at, { part: "view", name })).error;
    expect(await error("gone")).toBe('no control "gone" on the view bugs');
    expect(await error("off")).toBe('"off" is off: it takes no press');
    expect(await error("bad")).toBe("boom");
    expect((await press(at, { part: "chat", name: "x" })).error).toBe(
      'no part "chat" in this window',
    );
  });

  it("is refused in the owner's window: nothing is pressed, kept or loaded, and the window says so", async () => {
    // As in the window: lib.js is loaded, the kept value of a check is not set.
    await load("lib.js");
    let pressed = 0;
    const before = Object.getOwnPropertyDescriptor(
      El.prototype,
      "on_click",
    )?.value;
    await words.loadPress(makers());
    const at = part("view decisions", () =>
      div()
        .id("decide")
        .on_click(() => {
          pressed++;
        }),
    );
    at.draw();
    const said = await press(at, { part: "view", name: "decide" });
    expect(pressed).toBe(0);
    expect(said).toBeUndefined();
    expect(
      Object.getOwnPropertyDescriptor(El.prototype, "on_click")?.value,
    ).toBe(before);
    expect((globalThis as Any).__fvWords.press).toBeUndefined();
    expect(notifyCalls).toMatchObject([
      { title: "Press command refused", body: words.PRESS_REFUSED },
    ]);
  });
});

// ---- the check's side: what is written down for each control, and what is held against it
const drawn = (name: string, words: string[], controls: string[] = []): Part =>
  ({
    part: name,
    words,
    controls: controls.map((c) => ({ kind: "button", name: c })),
  }) as unknown as Part;
const shot = (...parts: Part[]): Capture =>
  ({ second: 1, picture: "", parts }) as unknown as Capture;
const rule = (more: Partial<ButtonRule>): ButtonRule => ({
  page: "bugs",
  part: "view",
  name: "mp-bug-new",
  what: "Report a bug",
  see: "A form opens.",
  after: { opens: "form" },
  ...more,
});
const nothing = (more: Partial<ButtonsRow>): ButtonsRow => ({
  pressed: [],
  skipped: [],
  alike: new Map(),
  unwritten: [],
  notSeen: [],
  ...more,
});

describe("a control with no written expectation is a fault", () => {
  it("says a new button by name, once, and is quiet about one that is written", () => {
    const page = shot(drawn("view bugs", ["Bugs"], ["mp-bug-new", "mp-bug-x"]));
    const found = unwritten("bugs", [page, page], [rule({})]);
    expect(found.map((f) => f.control.name)).toEqual(["mp-bug-x"]);
    const said = buttonFindings(nothing({ unwritten: found }));
    expect(said.map((f) => f.text)).toEqual([
      'the button "mp-bug-x" has no written expectation',
    ]);
    expect(said[0]?.level).toBeUndefined(); // a fault, not a thing left open
  });

  it("a line for another page or another part does not cover it", () => {
    const page = shot(drawn("view bugs", [], ["mp-bug-new"]));
    expect(unwritten("bugs", [page], [rule({ page: "tasks" })])).toHaveLength(
      1,
    );
    expect(unwritten("bugs", [page], [rule({ part: "form" })])).toHaveLength(1);
    expect(unwritten("bugs", [page], [rule({ page: "frame" })])).toEqual([]);
  });

  it("the page's own line goes before the frame's, and * stands for any text", () => {
    const wide = rule({ page: "frame", name: "mp-bug-*" });
    const own = rule({});
    const c = { kind: "button", name: "mp-bug-new" };
    expect(ruleFor("bugs", "view bugs", c, [wide, own])).toBe(own);
    expect(named("mp-bug-*", "mp-bug-p-all")).toBe(true);
    expect(named("mp-bug-?", "mp-bug-x")).toBe(false); // only * is special
    expect(named("mp-bug", "mp-bug-x")).toBe(false);
  });

  it("a line whose control is nowhere is left open, never passed over", () => {
    const [f] = buttonFindings(nothing({ notSeen: [rule({})] }));
    expect(f?.level).toBe("unproven");
  });
});

describe("what a press must bring", () => {
  const before = shot(drawn("view bugs", ["Bugs", "Open 2"]));
  it("says a dialog or a page that did not open, and a text that is missing", () => {
    expect(judgePress(rule({}), before, before)).toEqual([
      "the form did not open",
    ]);
    const form = shot(drawn("view bugs", []), drawn("form bug", ["Title"]));
    expect(judgePress(rule({}), before, form)).toEqual([]);
    expect(
      judgePress(rule({ after: { page: "map" } }), before, before),
    ).toHaveLength(1);
    const r = rule({ after: { shows: ["Open 1"], lacks: ["Open 2"] } });
    expect(judgePress(r, before, before)).toHaveLength(2);
    expect(judgePress(r, before, shot(drawn("view bugs", ["Open 1"])))).toEqual(
      [],
    );
  });

  it("a button that does nothing is wrong", () => {
    const r = rule({ after: { changes: "view" } });
    expect(judgePress(r, before, before)).toEqual([
      "nothing changed on the view",
    ]);
  });

  it("a clock on the page that moved on is no change", () => {
    const at = (time: string, ...more: string[]) =>
      shot(drawn("view bugs", ["Bugs", `Mac ${time}`, ...more]));
    const r = rule({ after: { changes: "view" } });
    expect(judgePress(r, at("21:19:45"), at("21:19:49"))).toEqual([
      "nothing changed on the view",
    ]);
    expect(
      judgePress(r, at("21:19:45"), at("21:19:49", "Nothing is blocked")),
    ).toEqual([]);
  });

  it("a choice that only lights up has changed, and another control's colours do not count", () => {
    const lit = (mine: string, other: string) =>
      shot({
        part: "view bugs",
        words: ["Open 0", "Closed 0"],
        controls: [
          { kind: "button", name: "mp-bug-new", look: mine },
          { kind: "button", name: "mp-bug-s-closed", look: other },
        ],
      } as unknown as Part);
    const r = rule({ after: { changes: "view" } });
    expect(judgePress(r, lit("grey", "grey"), lit("blue", "grey"))).toEqual([]);
    expect(
      judgePress(r, lit("grey", "grey"), lit("grey", "blue")),
    ).toHaveLength(1);
  });

  it("a line with a label is only for the controls that say it", () => {
    const rules = [rule({ name: "mp-bug-*", label: "Built in" })];
    const c = (label: string) => ({ kind: "button", name: "mp-bug-a", label });
    expect(
      ruleFor("bugs", "view bugs", c("a Built in x"), rules),
    ).toBeDefined();
    expect(ruleFor("bugs", "view bugs", c("New"), rules)).toBeUndefined();
  });

  it("fleetctl must agree, and an answer that was not asked for is wrong too", () => {
    const r = rule({
      after: { fleetctl: { args: ["hold", "list"], lacks: "Which way?" } },
    });
    expect(judgePress(r, before, before, [], "Which way?")).toHaveLength(1);
    expect(judgePress(r, before, before, [], "[]")).toEqual([]);
    expect(judgePress(r, before, before)).toHaveLength(1);
  });

  it("typed text must stand in the field", () => {
    const r = rule({ name: "field:Title", text: "It breaks", after: {} });
    const field = (value?: string) =>
      shot({
        part: "view bugs",
        words: [],
        controls: [{ kind: "field", name: "field:Title", value }],
      } as unknown as Part);
    expect(judgePress(r, before, field())).toHaveLength(1);
    expect(judgePress(r, before, field("It breaks"))).toEqual([]);
  });
});

describe("the written lines themselves", () => {
  it("each says what it is, what to see and what is held against it", () => {
    expect(RULES.length).toBeGreaterThan(0);
    expect(badRules()).toEqual([]);
  });

  it("the check closes every dialog the app has before the next press", () => {
    // One it does not know stays open, and all later presses of the page sit under it.
    const views = readFileSync(
      join(import.meta.dir, "..", "mods", "fleet-view", "views.js"),
      "utf8",
    );
    const roles = /OVERLAY_ROLES = new Set\((\[[^\]]*\])\)/.exec(views)?.[1];
    const inApp: string[] = JSON.parse(roles ?? "[]");
    expect(inApp).toContain("ticketsplit");
    expect([...DIALOGS].sort()).toEqual(inApp.sort());
  });

  it("the lines of an agent that ended first open what they look for", () => {
    const of = (name: string) => {
      const r = RULES.find((x) => x.page === "frame" && x.name === name);
      return r?.first?.map((s) => s.name);
    };
    // Its box is on the strip only while it is on show: its own page puts it there.
    const box = "fleet-view.go-agent:sample-shop|cmd-p1.ss1.sh1.t1";
    expect(of("mp-cs-cmd-p1.ss1.sh1.t1")).toEqual([box]);
    expect(of("mp-cr-cmd-p1.ss1.sh1.t1")).toEqual([box, "mp-chat-collapse"]);
    // The one that ended with its Task open is of sample-docs (dev/window-check.ts), whose agents are folded.
    expect(of("mp-tr-p:*/agents/ended")).toEqual([
      "mp-tr-p:local:sample-docs",
      "mp-tr-chev-p:local:sample-docs/agents",
    ]);
    expect(of("lcars-ended-label")).toEqual(["mp-tr-p:local:sample-docs"]);
    // That project's agent at work is named by its Task alone.
    expect(of("mp-cs-P*")).toEqual(["mp-tr-p:local:sample-docs"]);
  });

  it("a choice of the new template's form is pressed after another one was chosen", () => {
    // The first of each is the one a new form has: a press on it changes nothing, and passed only by a late draw.
    for (const [name, other] of [
      ["mp-bld-way-*", "mp-bld-way-describe"],
      ["mp-bld-from-*", "mp-bld-from-builder"],
      ["mp-bld-class-*", "mp-bld-class-codex"],
      ["mp-bld-skill-*", "mp-bld-from-builder"],
      ["mp-bld-tool-*", "mp-bld-from-builder"],
      ["mp-bld-scope-*", "mp-bld-scope-fleet"],
      ["mp-bld-reset", "mp-bld-from-builder"],
    ]) {
      const r = RULES.find((x) => x.page === "templates" && x.name === name);
      expect(r?.first?.map((s) => s.name)).toEqual([
        "mp-tpl-new",
        other as string,
      ]);
    }
  });

  it("a line that would excuse any button, stands twice, or holds nothing is refused", () => {
    expect(badRules([rule({ name: "*" })])).toHaveLength(1);
    expect(badRules([rule({}), rule({})])).toHaveLength(1);
    // One name with two labels is two buttons; the same label twice is one written twice.
    const [a, b] = [rule({ label: "Spend" }), rule({ label: "Landed" })];
    expect(badRules([a, b])).toEqual([]);
    expect(badRules([a, rule({ label: "Spend" })])).toHaveLength(1);
    expect(badRules([rule({ after: {} })])).toHaveLength(1);
    const skipped = rule({ after: undefined, skip: "a system window" });
    expect(badRules([skipped])).toEqual([]);
  });
});

describe("the written words of this computer, by the system the check runs on", () => {
  it("names it as the app does, and writes the key the bottom line shows", async () => {
    const at = pathToFileURL(join(modDir, "lib.js")).href;
    // biome-ignore lint/suspicious/noExplicitAny: the mod is plain JavaScript
    const lib: any = await import(at);
    expect(wordsOn("win32")).toEqual({
      computer: lib.thisMachineShort("windows"),
      paletteKey: "CTRL",
    });
    expect(wordsOn("darwin")).toEqual({
      computer: lib.thisMachineShort("macos"),
      paletteKey: "⌘",
    });
    expect(wordsOn("linux")).toEqual({
      computer: lib.thisMachineShort("linux"),
      paletteKey: "CTRL",
    });
  });

  it("the Spend page and the bottom line are written with this computer's words", () => {
    const here = wordsOn(process.platform);
    const second = RULES.find((r) => r.name === "mp-sp-fleet-sample-pc");
    expect(second?.after?.shows).toEqual([`${here.computer} not counted`]);
    const palette = RULES.find((r) => r.name === "lcars-palette");
    expect(palette?.what).toContain(`"${here.paletteKey} SHIFT P"`);
  });
});
