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
        if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) if (typeof x === "string" && !mem.has(k)) mem.set(k, x);
      } catch {}
    })();
    return loaded;
  }
  async function flush() {
    if (writing) { dirty = true; return writing; }
    dirty = false;
    writing = (async () => {
      await load();
      for (let i = 0; i < 3; i++) {
        const text = JSON.stringify(Object.fromEntries([...mem].filter(([, x]) => x !== "")), null, 1);
        try { await io.write(io.file, text, snapshot); snapshot = text; return; } catch {
          try { snapshot = await io.read(io.file); } catch { snapshot = null; }
        }
      }
    })().finally(() => { writing = null; if (dirty) flush(); });
    return writing;
  }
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
    set(key, text) {
      const k = String(key), v = String(text ?? "");
      if ((mem.get(k) ?? "") === v) return;
      mem.set(k, v);
      later();
    },
    /** Clears `key`; with `sent`, only when the draft is still those words (a new draft typed since stays). */
    clear(key, sent = null) {
      const k = String(key);
      if (!mem.has(k)) return;
      if (sent != null && mem.get(k).trim() !== "" && mem.get(k).trim() !== String(sent).trim()) return;
      mem.set(k, "");
      later();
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
