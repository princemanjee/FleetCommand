// Unsent drafts survive a redraw, a page switch and a window restart (task P10.SS1.SH1.T234, item 4).
//
// Each box that takes the owner's words is bound to a key (bindDraft): what he types is held in memory at once and
// written to `<app home>/mods/fleet-view/.gen/drafts.json` soon after; a box made again (another page, a new dialog,
// a restarted window) starts with its key's draft. Sending clears it (clearDraft) once the words are kept in the
// owner-input backup (ownerkeep.js), never before. A box whose words are a secret is never bound.
//
// makeDrafts() takes its files as functions, so Bun tests it on real files; the window's own is draftsStore().
import { appHome, readTextFile, writeTextFile } from "herdr";

/** How long after the last key press the file is written. */
export const SAVE_AFTER_MS = 400;
/** What another window has typed for the same plan item is kept under the item's key with this after it. */
export const OTHER_WINDOW = "|other window";

export function makeDrafts(io) {
  const mem = new Map();
  let loaded = null;
  let snapshot = null; // the file's text as last read or written (writeTextFile's check)
  let dirty = false;
  let writing = null;
  async function load() {
    loaded ??= (async () => {
      let text = null;
      try { text = await io.read(io.file); } catch {}
      snapshot = text;
      try {
        const v = JSON.parse(text ?? "{}");
        if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (typeof x === "string") { if (!mem.has(k)) mem.set(k, x); if (mem.get(k) === x) seen(k, x); }
      } catch {}
    })();
    return loaded;
  }
  // Several windows share the file (task P30.SS1.SH1.T62): a write takes the file as it is now and changes only the keys this
  // window touched. A plan item both are editing keeps the other window's words too, under its key + OTHER_WINDOW.
  const touched = new Set();
  const had = new Map(); // key -> the texts this window read or wrote under it: words in the file that are not among them are another window's
  const seen = (k, v) => {
    const l = had.get(k) ?? new Set();
    l.delete(v);
    l.add(v);
    if (l.size > 40) l.delete(l.values().next().value);
    had.set(k, l);
  };
  function merged(text) {
    let file = null;
    try { const v = JSON.parse(text ?? ""); if (v && typeof v === "object") file = v; } catch {}
    file ??= Object.fromEntries([...mem].filter(([, x]) => x !== "")); // no file, or one that cannot be read: all this window knows
    const out = { ...file };
    const last = (k) => (k.endsWith(OTHER_WINDOW) ? 1 : 0);
    for (const k of [...touched].sort((a, b) => last(a) - last(b))) {
      const mine = mem.get(k) ?? "", theirs = file[k], other = k + OTHER_WINDOW;
      if (k.startsWith("plan-edit|") && !last(k)) {
        if (theirs && theirs !== mine && !had.get(k)?.has(theirs)) out[other] = theirs;
        if (out[other] && (out[other] === mine || had.get(k)?.has(out[other]))) delete out[other];
      }
      if (mine) out[k] = mine; else delete out[k];
    }
    return out;
  }
  const flush = async function flush() {
    if (writing) { dirty = true; return writing; }
    dirty = false;
    writing = (async () => {
      await load();
      for (let i = 0; i < 3; i++) {
        try { snapshot = await io.read(io.file); } catch { snapshot = null; }
        const sent = new Map([...touched].map((k) => [k, mem.get(k) ?? ""]));
        const out = merged(snapshot), text = JSON.stringify(out, null, 1);
        try { await io.write(io.file, text, snapshot); } catch { continue; }
        snapshot = text;
        for (const [k, v] of sent) if ((mem.get(k) ?? "") === v) touched.delete(k);
        for (const [k, v] of Object.entries(out)) if (typeof v === "string") { if (sent.has(k)) seen(k, v); if (!touched.has(k)) mem.set(k, v); }
        for (const k of mem.keys()) if (!(k in out) && !touched.has(k)) mem.delete(k);
        return;
      }
    })().finally(() => { writing = null; if (dirty) return flush(); }); // ends only when the follow-up save has
    return writing;
  };
  const put = (k, v) => {
    if (mem.get(k)) seen(k, mem.get(k));
    if (v && k.endsWith(OTHER_WINDOW)) had.get(k.slice(0, -OTHER_WINDOW.length))?.delete(v); // put aside here: kept
    mem.set(k, v);
    touched.add(k);
    later();
  };
  let timer = null;
  const later = () => {
    if (timer) return;
    timer = io.after(SAVE_AFTER_MS, () => { timer = null; flush(); });
  };
  return {
    load,
    flush,
    /** The draft under `key`, or "" (after load()). */
    get: (key) => mem.get(String(key)) ?? "",
    /** Whether any draft's key begins with `start`. */
    any(start) {
      for (const [k, v] of mem) if (v && k.startsWith(start)) return true;
      return false;
    },
    set(key, text) {
      const k = String(key), v = String(text ?? "");
      if ((mem.get(k) ?? "") === v) return;
      put(k, v);
    },
    /** Clears `key`; with `sent`, only when the draft is still those words (a new draft typed since stays). */
    clear(key, sent = null) {
      const k = String(key);
      if (!mem.has(k)) return;
      if (sent != null && mem.get(k).trim() !== "" && mem.get(k).trim() !== String(sent).trim()) return;
      put(k, "");
    },
  };
}

let STORE = null;
export function draftsStore() {
  STORE ??= (globalThis.__fvDrafts ??= makeDrafts({
    file: `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/drafts.json`,
    read: (p) => readTextFile(p),
    write: (p, text, expected) => writeTextFile(p, text, expected),
    // The mod has no setTimeout: a small async wait does the same.
    after: (ms, fn) => { (async () => { const { sleepMs } = await modOf("lib", () => import("./lib.js")); await sleepMs(ms); fn(); })(); return true; },
  }));
  return STORE;
}
/** Tests use their own store. */
export function setDraftsForTest(s) { STORE = s; globalThis.__fvDrafts = s; }

/**
 * Binds the input `box` (an InputState or TextareaState) to `key`: it takes the key's draft when it is empty, and each
 * change is kept. `onRestore(text)` is told when a draft was put back (a box keeping its own copy of the text).
 */
export function bindDraft(box, key, onRestore = null) {
  if (!box || !key) return;
  const s = draftsStore();
  const put = () => {
    const d = s.get(key);
    try { if (d && !String(box.value() ?? "")) { box.set_value(d); onRestore?.(d); } } catch {}
  };
  s.load().then(put, () => {});
  try { box.on("change", () => { try { s.set(key, box.value()); } catch {} }); } catch {}
}
/** Clears the draft under `key` once its words are kept; `sent`: those words (a newer draft is left alone). */
export function clearDraft(key, sent = null) { if (key) draftsStore().clear(key, sent); }

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./drafts.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("drafts", SELF_MOD);
