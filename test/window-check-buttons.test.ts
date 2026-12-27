// Task P30.SS2.SH1.T2 (ticket G2): the check presses every button. First the window's side: each control a part draws has
// a name, one command presses it with the page's own handlers, and in a window that is not a check's it is refused.
import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { joinPath, type Platform } from "../src/paths.ts";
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
  at.tick();
  await going;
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
    expect(did).toEqual(["down", "click 1", "card click"]);
    expect(at.cx.notified).toBeGreaterThan(0);
  });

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
