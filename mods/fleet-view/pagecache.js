// The opened pages' caches (task P30.SS1.SH1.T13; the owner's order of 23 Dec 12:16): "cash the pages ... like web sites have
// been doing". Each opened page (and project, where the page shows one) keeps its data in a small copy of its own under
// <fleet home>/live/pages/<name>/, with how far each of its reads had come. Opening the page puts that copy into the
// window's values at once; the next read then brings only what changed. A page that is not open loads nothing.
//
// What every page shares (pagereads.js BASE) is a cache of its own, "base". The window's parts (files, its clock, what is on
// screen) come in as functions; livestart.js passes them.
import { BASE, cacheName, inReads, readsOf } from "./pagereads.js";
import { liveTmpName, PART_CHARS, readSaved } from "./livestore.js";
import { copyPartsSliced, loadCopySliced } from "./localcopy.js";
import { splitKey } from "./livestore-read.js";

export const BASE_NAME = "base";

/** The decisions the summaries name (open, and the newest answered ones), as keys; null when no machine has put one. */
export function openDecisionKeys(values) {
  let any = false;
  const out = [];
  for (const [k, v] of values.entries("spacedocks")) {
    const p = splitKey(k);
    if (p?.id !== "summary" || !v) continue;
    any = true;
    for (const id of [...(v.open ?? []), ...(v.recent ?? [])]) out.push(`${p.machine}.${p.spacedock}.${id}`);
  }
  return any ? out : null;
}

/**
 * - values, cursors: the window's values and the client's cursors
 * - view(), project(): what is on screen, and the name of the project in view (or null)
 * - meta(): { here, home }; readFile(page, name): a cache file's text or null
 * - writeFile(name, text), commit(name, page): a new file in the fleet home, and `fleetctl screen live-save <name> <page>`
 */
export function createPages({ values, cursors, view, project, meta, readFile, writeFile, commit, sleep, now = Date.now, partChars = PART_CHARS, onError }) {
  const opened = new Map(); // name -> the load of its cache (a promise)
  const ready = new Set(); // names whose data is here, from the cache or a read
  const dirty = new Set(); // names whose values moved since their last save
  let loading = 0, saves = 0;
  let reading = null; // the page a read is on now: the page on screen may change while it runs
  const current = () => cacheName(view(), { project: project() ?? null });

  const unsub = values.onChange((bucket, key) => {
    if (loading) return; // a cache going in is not a change of it
    if (inReads(BASE, bucket, key)) dirty.add(BASE_NAME);
    else dirty.add(reading ?? current());
  });

  async function load(name) {
    const text = await readSaved((f) => readFile(name, f)).catch(() => null);
    if (text == null) return false;
    loading++;
    let r;
    try { r = await loadCopySliced(values, text, { sleep, merge: true }); } finally { loading--; }
    if (!r.ok) return false;
    // A read already made this run is further than the cache's; the cache's own cursor only where there is none.
    for (const [id, c] of r.meta.cursors ?? []) if (!cursors.has(id)) cursors.set(id, c);
    ready.add(name);
    return r.meta;
  }
  const once = (name) => opened.get(name) ?? opened.set(name, load(name)).get(name);

  async function save(name, reads) {
    dirty.delete(name);
    const buckets = new Map();
    for (const b of new Set(reads.map((r) => r.bucket))) {
      const m = new Map();
      for (const [k, v] of values.entries(b)) if (inReads(reads, b, k)) m.set(k, v);
      buckets.set(b, m);
    }
    const ids = new Set(reads.filter((r) => !r.tail).map((r) => `${r.bucket}|${r.keys ? "keys" : r.filter}`));
    const part = { buckets, asOf: values.asOf, complete: true };
    const tmp = liveTmpName();
    try {
      const { index } = await copyPartsSliced(part, { ...meta(), cursors: [...cursors].filter(([id]) => ids.has(id)) }, now(), tmp,
        { write: writeFile, sleep, now, partChars });
      await commit(index, name);
      saves++;
    } catch (e) {
      dirty.add(name);
      onError?.(name, e);
    }
  }

  return {
    current,
    /** The page on screen (and what every page shares) from their caches, each read from disk once per window. Resolves with the base's meta. */
    async open() {
      const [base] = await Promise.all([once(BASE_NAME), once(current())]);
      return base || null;
    },
    /**
     * One read of the page on screen now: { name, reads, done() }. The page is fixed here, so a page opened while the read
     * runs neither changes what is asked for nor is taken for read. Its own reads are worked out after the shared ones are
     * in. `done` after a read that went well: the data is here, and what moved is saved.
     */
    plan() {
      const v = view(), p = project() ?? null, name = cacheName(v, { project: p });
      let own = [];
      reading = name;
      return {
        name,
        reads: [...BASE, () => (own = readsOf(v, { project: p, openDecisions: openDecisionKeys(values) }))],
        async done() {
          const first = !ready.has(name);
          ready.add(BASE_NAME); ready.add(name);
          reading = null;
          if (dirty.has(BASE_NAME)) await save(BASE_NAME, BASE);
          if (dirty.has(name) || first) await save(name, own);
        },
      };
    },
    stop() { unsub(); },
    /** Whether the page on screen has its data (else it is being read for the first time, never "none"). */
    ready: () => ready.has(current()),
    saves: () => saves,
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./pagecache.js";
import { registerMod } from "./modreg.js";
registerMod("pagecache", SELF_MOD);
