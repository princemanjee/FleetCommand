// The words each part of the window draws, for `fleetctl window check` (task P30.SS2.SH1.T1).
//
// The app can save a picture of the window (`herdr-app shot`) but cannot say what text is in it. So in a check's own
// window, and only there, every text a part hands to an element while it draws is kept: the header, the side list, the
// page, the chat, the status bar, the bottom line and each dialog, each under its own name. The check asks for them with
// the command `fleet-view.words:<tag>` and reads them from a file in the window's own Herdr home (wordsFile).
//
// A check's window is one whose kept value mp.windowCheck is set; the check writes it into the Herdr home it made before
// the window starts. In any other window nothing here runs: no element is touched and nothing is kept.
//
// Beside the words it says the controls each part drew, by name, and `fleet-view.words:press:<json>` presses one (task
// P30.SS2.SH1.T2). That is press.js, which only a check's window loads; in any other window the command is refused.
//
// Of the mod this module imports only safefs.js and modreg.js.
import { shared, appHome } from "herdr";
// A namespace: a Herdr without one of its names must still load this file.
import * as base from "gpui-base";
import { modOf } from "./modreg.js";
// The app's fs, by way of safefs.js as every file of the mod takes it (a refusal reaches .catch).
import * as fs from "./safefs.js";

const W = (globalThis.__fvWords ??= { on: null, patched: false, cur: null, parts: new Map() });

/** Whether this window is a check's. Read once: the value is written before the window starts. */
function on() {
  if (W.on === null) { try { W.on = Boolean(shared("mp.windowCheck")); } catch { W.on = false; } }
  return W.on;
}

/**
 * Load press.js, in a check's window only. It is done while this module loads, so the fields a part makes before its first
 * draw are known too.
 */
export async function loadPress(makers = base) {
  if (!on() || W.press) return;
  W.press = await modOf("press", () => import("./press.js"));
  W.undoMakers = [];
  W.press.hookMakers(makers, W.undoMakers);
}

const keep = (x) => { if (W.cur && (typeof x === "string" || typeof x === "number") && String(x).trim() !== "") W.cur.push(String(x)); };

/**
 * An element's child() and children() are where a text is handed over. The elements of gpui-kit (div) and of gpui-base
 * (h_flex, v_flex) do not share a prototype, so each maker's own chain is looked through, once.
 */
function patch(makers) {
  W.patched = true;
  const undo = [];
  const done = new Set();
  for (const make of makers) {
    let P;
    try { P = Object.getPrototypeOf(make()); } catch { continue; }
    for (; P && P !== Object.prototype && !done.has(P); P = Object.getPrototypeOf(P)) {
      done.add(P);
      const proto = P;
      for (const name of ["child", "children"]) {
        if (!Object.prototype.hasOwnProperty.call(proto, name) || typeof proto[name] !== "function") continue;
        const was = proto[name];
        proto[name] = function (...a) { for (const x of a.flat()) keep(x); return was.apply(this, a); };
        undo.push(() => { proto[name] = was; });
      }
      W.press?.hookElements(proto, undo);
    }
  }
  W.undo = () => { for (const u of undo) u(); };
}

/** A part begins to draw. `makers` give one element of each kind (div, h_flex, v_flex): their prototypes are found the first time. */
export function wordsBegin(v, ...makers) {
  if (!on()) return;
  if (!W.patched) { try { patch(makers); } catch {} }
  const e = W.parts.get(v) ?? { part: v.roleName ?? "?", words: [], drawing: false };
  W.parts.set(v, e);
  e.drawing = true;
  // A draw of this part that never ended (the runtime cut it off) is no longer open.
  W.open = (W.open ?? []).filter((a) => a !== e.next);
  e.next = [];
  // Another part may draw in the middle of this one's draw (a kept value set while a page draws makes the header draw
  // at once): the draws open are a stack, and a word belongs to the innermost.
  W.open.push(e.next);
  W.cur = e.next;
  W.press?.watchPart(v, e, W);
}

/** The part's draw finished: its words are those of this draw. `name` is the part, and for the page its page too. */
export function wordsEnd(v, name) {
  if (!on()) return;
  const e = W.parts.get(v);
  if (!e) return;
  e.part = name;
  e.words = e.next ?? [];
  e.els = e.next?.els ?? [];
  e.root = e.next?.root;
  e.at = Date.now();
  e.marks = [...new Set(e.next?.marks ?? [])];
  e.drawing = false;
  W.open = (W.open ?? []).filter((a) => a !== e.next);
  W.cur = W.open[W.open.length - 1] ?? null;
}

/**
 * For rows a lazy list draws after the part's own draw (task P39.SS2.SH2.T8): asked while the part draws, it gives
 * `(key, make)`, which makes a row and keeps its words with that draw's, once for each key.
 */
export function wordsLater() {
  const sink = on() ? W.cur : null, seen = new Set();
  return (key, make) => {
    if (!sink || seen.has(key)) return make();
    seen.add(key);
    const was = W.cur;
    W.cur = sink;
    try { return make(); } finally { W.cur = was; }
  };
}

/** A text drawn another way than as an element's child (a markdown block). */
export function wordText(text) { keep(text); }

/** Something the part drew that is not words: "skeleton" for the grey bars of a part still reading (ide.js). */
export function wordMark(name) { if (on() && W.cur) (W.cur.marks ??= []).push(String(name)); }

/** The part left the window (a dialog closed). */
export function wordsGone(v) { W.parts.delete(v); }

/** Where the answer goes: a file of this window's own Herdr home. */
export const wordsFile = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/window-words.json`;

/**
 * Answer `fleet-view.words:<tag>`: every part's words, into a file. Not into a kept value: setting one makes every part
 * draw again, so the check would change what it looks at (a Dashboard still grey looked drawn in the next picture).
 */
export async function sayWords(tag, more = {}) {
  const m = /^press:([\s\S]*)$/.exec(String(tag));
  if (m) return sayPress(m[1]);
  if (!on()) return;
  await say(wordsFile(), {
    tag: String(tag),
    at: Date.now(),
    parts: [...W.parts.values()].map((e) => {
      const controls = W.press?.sayControls(e) ?? [];
      return { part: e.part, words: [...e.words], drawing: e.drawing, ...(e.marks?.length ? { marks: e.marks } : {}), ...(controls.length ? { controls } : {}) };
    }),
    // How wide the side list's column is, as its top part last measured it (lib.js measure): a slide may stop short.
    ...(globalThis.__fvRects?.lights?.w ? { left: Math.round(globalThis.__fvRects.lights.w) } : {}),
    // What the caller adds: the app's own list of pages (palette.js).
    ...more,
  });
}

/** Where the answer to a press goes. */
export const pressFile = () => wordsFile().replace(/window-words\.json$/, "window-press.json");
export const PRESS_REFUSED = "It works only in a check's own window.";

/**
 * Answer `fleet-view.words:press:{"tag","part","name","text"?,"key"?}`: press that control, then say how it went. In a window
 * that is not a check's it is refused, in that window, and nothing of it is loaded or run.
 */
async function sayPress(json) {
  if (!on() || !W.press) {
    try {
      const lib = await modOf("lib", () => Promise.reject(new Error("no lib.js in this window")));
      lib.toast("Press command refused", PRESS_REFUSED, "warning");
    } catch {}
    return { ok: false, error: PRESS_REFUSED };
  }
  let job;
  try { job = JSON.parse(json); } catch { return { ok: false, error: "the press command takes JSON" }; }
  // The answer is written by whoever carries the press out: this function may end with the dialog the press closes.
  return W.press.press(job, W, (how) => say(pressFile(), { tag: String(job.tag ?? ""), at: Date.now(), ...how }));
}

async function say(file, what) {
  const said = JSON.stringify(what);
  try {
    await fs.mkdir(file.slice(0, file.lastIndexOf("/")), { recursive: true }).catch(() => {});
    await fs.writeFile(file, said);
  } catch {}
}

/** Tests: as a window just started. */
export function resetWords() {
  W.undo?.();
  for (const u of W.undoMakers ?? []) u();
  W.on = null; W.patched = false; W.cur = null; W.open = []; W.undo = undefined; W.press = undefined; W.undoMakers = [];
  W.parts = new Map();
}

// Before any part is made. A window whose Herdr cannot load it goes on without it: the check then finds no control.
try { await loadPress(); } catch {}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./words.js";
import { registerMod } from "./modreg.js";
registerMod("words", SELF_MOD);
