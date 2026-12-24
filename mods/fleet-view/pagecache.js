// The opened pages' caches (task P30.SS1.SH1.T13; the owner's order of 23 Dec 12:16): "cash the pages ... like web sites have
// been doing". Each opened page (and project, where the page shows one) keeps its data in a small copy of its own under
// <fleet home>/live/pages/<name>/, with how far each of its reads had come. Opening the page puts that copy into the
// window's values at once; the next read then brings only what changed. A page that is not open loads nothing.
//
// What every page shares (pagereads.js BASE) is a cache of its own, "base". The window's parts (files, its clock, what is on
// screen) come in as functions; livestart.js passes them.
import { BASE, keepsSummaries, cacheName, chatCache, chatReads, inReads, openReads, readsOf, WASTE_LIST } from "./pagereads.js";
import { liveTmpName, PART_CHARS, readSaved } from "./livestore.js";
import { copyPartsSliced, loadCopySliced } from "./localcopy.js";
import { splitKey } from "./livestore-read.js";

export const BASE_NAME = "base";

/**
 * What the summaries say of the decisions: { open, recent } as keys, and the machines `without` a summary their watcher keeps
 * (an older one) though they list spacedocks; `leftover` are those of them with an old summary still there.
 */
export function decisionsNamed(values) {
  const open = [], recent = [], listed = new Set(), summed = new Set();
  for (const [k, v] of values.entries("spacedocks")) {
    const p = splitKey(k);
    if (p?.id === "listing") listed.add(p.machine);
    if (p?.id !== "summary" || !v) continue;
    summed.add(p.machine);
    for (const id of v.open ?? []) open.push(`${p.machine}.${p.spacedock}.${id}`);
    for (const id of v.recent ?? []) recent.push(`${p.machine}.${p.spacedock}.${id}`);
  }
  const leftover = [...summed].filter((m) => !keepsSummaries(values, m)).sort();
  return { open, recent, without: [...listed].filter((m) => !summed.has(m) || leftover.includes(m)).sort(), leftover };
}

/** Whether a machine's watcher (an older one) put a waste report in parts with no totals on its head: then its list is needed for the total. */
const wasteHeadBare = (values) => values.entries("spend").some(([k, v]) => /\._\.waste$/.test(k) && v?.parts > 0 && !v.brief);

/** The shared cache is saved at most this often: every machine's heartbeat moves it on every read. */
export const BASE_SAVE_EVERY_MS = 60000;

/**
 * - values, cursors: the window's values and the client's cursors
 * - view(), project(): what is on screen, and the project in view: { name, machine } (whose copy the page shows) or null
 * - wasteList(): whether the waste report's list is open
 * - meta(): { here, home }; readFile(page, name): a cache file's text or null
 * - writeFile(name, text), commit(name, page): a new file in the fleet home, and `fleetctl screen live-save <name> <page>`
 */
export function createPages({ values, cursors, view, project, wasteList = () => false, meta, readFile, writeFile, commit, sleep, now = Date.now, partChars = PART_CHARS, onError }) {
  const opened = new Map(); // name -> the load of its cache (a promise)
  const ready = new Set(); // names whose data is here, from the cache or a read
  const dirty = new Set(); // names whose values moved since their last save
  let loading = 0, saves = 0, baseSavedAt = -Infinity;
  const base = () => [...BASE, ...openReads(decisionsNamed(values))];
  let reading = null; // the page a read is on now: the page on screen may change while it runs
  const inView = () => { const p = project(); return { project: p?.name ?? null, machine: p?.machine ?? null }; };
  const current = () => cacheName(view(), inView());
  // A page with no reads of its own (Mailbox, Topology, ...) is drawn from what every page shares.
  const sharedOnly = () => readsOf(view(), inView()).length === 0;

  const unsub = values.onChange((bucket, key) => {
    if (loading) return; // a cache going in is not a change of it
    if (bucket === "log") {
      const c = inView();
      if (inReads(chatReads(c), bucket, key)) dirty.add(chatCache(c));
      if (!inReads(readsOf(view(), c), bucket, key)) return;
    }
    if (inReads(BASE, bucket, key)) dirty.add(BASE_NAME);
    else if (bucket === "decisions") { dirty.add(BASE_NAME); dirty.add(reading ?? current()); }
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
    const ids = new Set(reads.filter((r) => !r.tail && r.kept !== false).map((r) => `${r.bucket}|${r.keys ? `keys|${r.name ?? ""}` : r.filter}`));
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
      const chat = chatCache(inView());
      const [shared] = await Promise.all([once(BASE_NAME), once(current()), chat ? once(chat) : null]);
      return shared || null;
    },
    /**
     * One read of the page on screen now: { name, reads, done() }. The page is fixed here, so a page opened while the read
     * runs neither changes what is asked for nor is taken for read. Its own reads are worked out after the shared ones are
     * in. `done` after a read that went well: the data is here, and what moved is saved.
     */
    plan() {
      const v = view(), p = inView(), name = cacheName(v, p);
      let own = [];
      reading = name;
      return {
        name,
        reads: [...BASE, () => openReads(decisionsNamed(values)),
          () => (own = readsOf(v, { ...p, recent: decisionsNamed(values).recent, wasteList: Boolean(wasteList()) })),
          () => (v?.kind === "dashboard" && !wasteList() && wasteHeadBare(values) ? [WASTE_LIST] : []),
          ...chatReads(p)],
        async done() {
          const first = !ready.has(name);
          ready.add(BASE_NAME); ready.add(name);
          reading = null;
          if (dirty.has(BASE_NAME) && now() - baseSavedAt >= BASE_SAVE_EVERY_MS) { baseSavedAt = now(); await save(BASE_NAME, base()); }
          const chat = chatCache(p), newChat = Boolean(chat) && !ready.has(chat);
          if (chat) ready.add(chat);
          if (own.length && (dirty.has(name) || first)) await save(name, own);
          if (chat && (dirty.has(chat) || newChat)) await save(chat, chatReads(p));
        },
      };
    },
    stop() { unsub(); },
    /** Whether the page on screen has its data (else it is being read for the first time, never "none"). */
    /** Whether what every page shares is here (from its cache or a read). */
    baseReady: () => ready.has(BASE_NAME),
    ready: () => ready.has(current()) || (ready.has(BASE_NAME) && sharedOnly()),
    /** Whether the messages of the project in view are here. */
    chatReady: () => { const c = chatCache(inView()); return Boolean(c) && ready.has(c); },
    saves: () => saves,
  };
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./pagecache.js";
import { registerMod } from "./modreg.js";
registerMod("pagecache", SELF_MOD);
