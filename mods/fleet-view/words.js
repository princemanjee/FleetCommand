// The words each part of the window draws, for `fleetctl window check` (task P30.SS2.SH1.T1).
//
// The app can save a picture of the window (`herdr-app shot`) but cannot say what text is in it. So in a check's own
// window, and only there, every text a part hands to an element while it draws is kept: the header, the side list, the
// page, the chat, the status bar, the bottom line and each dialog, each under its own name. The check asks for them with
// the command `fleet-view.words:<tag>` and reads them from the window's kept value mp.words.
//
// A check's window is one whose kept value mp.windowCheck is set; the check writes it into the Herdr home it made before
// the window starts. In any other window nothing here runs: no element is touched and nothing is kept.
//
// This module imports nothing of the mod.
import { shared, setShared } from "herdr";

const W = (globalThis.__fvWords ??= { on: null, patched: false, cur: null, parts: new Map() });

/** Whether this window is a check's. Read once: the value is written before the window starts. */
function on() {
  if (W.on === null) { try { W.on = Boolean(shared("mp.windowCheck")); } catch { W.on = false; } }
  return W.on;
}

const keep = (x) => { if (W.cur && (typeof x === "string" || typeof x === "number") && String(x).trim() !== "") W.cur.push(String(x)); };

/** All elements share one prototype; its child() and children() are where a text is handed over. */
function patch(el) {
  W.patched = true;
  const P = Object.getPrototypeOf(el);
  const child = P.child, children = P.children;
  if (typeof child === "function") P.child = function (...a) { for (const x of a) keep(x); return child.apply(this, a); };
  if (typeof children === "function") P.children = function (...a) { for (const x of a.flat()) keep(x); return children.apply(this, a); };
  W.undo = () => { P.child = child; P.children = children; };
}

/** A part begins to draw. `make` gives any element (div), from which the shared prototype is found the first time. */
export function wordsBegin(v, make) {
  if (!on()) return;
  if (!W.patched) { try { patch(make()); } catch {} }
  const e = W.parts.get(v) ?? { part: v.roleName ?? "?", words: [], drawing: false };
  W.parts.set(v, e);
  e.drawing = true;
  e.next = [];
  W.cur = e.next;
}

/** The part's draw finished: its words are those of this draw. `name` is the part, and for the page its page too. */
export function wordsEnd(v, name) {
  if (!on()) return;
  const e = W.parts.get(v);
  if (!e) return;
  e.part = name;
  e.words = e.next ?? [];
  e.drawing = false;
  if (W.cur === e.next) W.cur = null;
}

/** A text drawn another way than as an element's child (a markdown block). */
export function wordText(text) { keep(text); }

/** The part left the window (a dialog closed). */
export function wordsGone(v) { W.parts.delete(v); }

/** Answer `fleet-view.words:<tag>`: every part's words, into the kept value mp.words. */
export function sayWords(tag) {
  if (!on()) return;
  setShared("mp.words", {
    tag: String(tag),
    at: Date.now(),
    parts: [...W.parts.values()].map((e) => ({ part: e.part, words: [...e.words], drawing: e.drawing })),
  });
}

/** Tests: as a window just started. */
export function resetWords() {
  W.undo?.();
  W.on = null; W.patched = false; W.cur = null; W.undo = undefined;
  W.parts = new Map();
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./words.js";
import { registerMod } from "./modreg.js";
registerMod("words", SELF_MOD);
