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
// Of the mod this module imports only safefs.js.
import { shared, appHome } from "herdr";
// The app's fs, by way of safefs.js as every file of the mod takes it (a refusal reaches .catch).
import * as fs from "./safefs.js";

const W = (globalThis.__fvWords ??= { on: null, patched: false, cur: null, parts: new Map() });

/** Whether this window is a check's. Read once: the value is written before the window starts. */
function on() {
  if (W.on === null) { try { W.on = Boolean(shared("mp.windowCheck")); } catch { W.on = false; } }
  return W.on;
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
}

/** The part's draw finished: its words are those of this draw. `name` is the part, and for the page its page too. */
export function wordsEnd(v, name) {
  if (!on()) return;
  const e = W.parts.get(v);
  if (!e) return;
  e.part = name;
  e.words = e.next ?? [];
  e.marks = [...new Set(e.next?.marks ?? [])];
  e.drawing = false;
  W.open = (W.open ?? []).filter((a) => a !== e.next);
  W.cur = W.open[W.open.length - 1] ?? null;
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
  if (!on()) return;
  const said = JSON.stringify({
    tag: String(tag),
    at: Date.now(),
    parts: [...W.parts.values()].map((e) => ({ part: e.part, words: [...e.words], drawing: e.drawing, ...(e.marks?.length ? { marks: e.marks } : {}) })),
    // What the caller adds: the app's own list of pages (palette.js).
    ...more,
  });
  try {
    const file = wordsFile();
    await fs.mkdir(file.slice(0, file.lastIndexOf("/")), { recursive: true }).catch(() => {});
    await fs.writeFile(file, said);
  } catch {}
}

/** Tests: as a window just started. */
export function resetWords() {
  W.undo?.();
  W.on = null; W.patched = false; W.cur = null; W.open = []; W.undo = undefined;
  W.parts = new Map();
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./words.js";
import { registerMod } from "./modreg.js";
registerMod("words", SELF_MOD);
