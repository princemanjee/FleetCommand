// A plan's breakdown that holds only what is on screen (task P31.SS1.SH1.T37; the owner's design of 30 Dec 2026 20:27: "only
// load what it needs at the moment ... the details only display when i click the individual item").
//
// FleetCommand's plan is some 3,150 items with 5.6 MB of long texts. Held whole (as values, as a project, laid out again for
// Artifacts) and read again from its file every 10 s, it took the window to its 256 MiB limit. Here a plan is three things:
//   - a summary: of every item its id, parent, level, status and what its counts, its place and its priority need. No title and
//     no text. The counts and progress of a closed level are worked out from it;
//   - the rows (the summary's fields and the title) of the top level and of the children of each open level, read when the
//     level is opened and given back when it is closed;
//   - the details of the one item that is clicked, read then and given back when it is closed.
// Pure: no store, no file, no window. Where the items come from is a `source` (storePlanSource below reads the live store).
import { isClosedDuplicate } from "./counts.js";
import { idPlace } from "./planedit.js";
import { token } from "./livestore-read.js";

/** What the summary keeps of an item, beside its id, parent, level and status: short fields a count, a sort or a mark reads. */
const KEPT = ["priority", "order", "machine", "created", "started", "completed", "held", "with", "holder", "since", "woken", "authorized", "after", "ref", "agent", "lands_with", "comments"];
const text = (x) => (x == null ? null : String(x));

/** An item as the summary has it. */
export function summaryOf(v) {
  const s = { id: String(v.id), parent: text(v.parent), level: v.level ?? "task", status: v.status ?? "backlog" };
  for (const k of KEPT) if (v[k] !== undefined) s[k] = v[k];
  // A plan's own file keeps the question on the item; the live store says only how it stands (src/livestore-keys.ts taskValue).
  if (s.held === undefined && v.hold != null) s.held = text(v.hold.state) ?? "open";
  // What tells a Task closed as a duplicate (counts.js isClosedDuplicate): the words that say so, not what else was accepted.
  if (isClosedDuplicate(v)) s.accepted = { words: String(v.accepted.words).slice(0, 48) };
  return s;
}
/** An item as a row of the breakdown draws it: the summary's fields and its title. */
export const rowOf = (v) => ({ ...summaryOf(v), title: String(v.title ?? "") });
/** An item with its details: all of it. One without details recorded has none, and is not one still being read. */
const wholeOf = (v) => ({ ...v, ...summaryOf(v), title: String(v.title ?? ""), desc: v.desc ?? "" });

/**
 * The breakdown of one plan.
 * `source`: { outline(put), rows(refs, put), close() }. `outline` gives every item of the plan the first time and after that only
 * what changed; `rows` gives the items named. Both call `put(ref, item)` (null: it is gone) and resolve { ok, err }. A `ref` is
 * the source's own name for an item, its id unless the source says otherwise.
 * `changed()`: something that is drawn moved.
 */
export function createPlanTree(source, { changed = () => {} } = {}) {
  const summary = new Map(), rows = new Map(), refs = new Map(), ids = new Map(); // refs: id -> ref, ids: ref -> id, where they differ
  let detail = null; // { id, item }: the item that is clicked
  let want = { open: new Set(), all: false, pick: null, also: new Set() };
  let list = null, order = null, rev = 0, whole = false, err = null, labels = null, at = 0, over = false;
  let reading = null, settling = null, again = false;
  const moved = (members = false) => { list = null; if (members) order = null; rev++; };
  const isTop = (s) => s.parent == null || !summary.has(s.parent);
  const shown = (s) => want.all || isTop(s) || want.open.has(s.parent) || want.also.has(s.id);
  const refOf = (id) => refs.get(id) ?? id;

  // One item as a read gave it. `first`: of the summary's own read, which may not know yet what stands at the top.
  function take(ref, v, first) {
    if (over) return;
    if (v == null) {
      const id = ids.get(ref) ?? ref;
      ids.delete(ref); refs.delete(id); rows.delete(id);
      if (detail?.id === id) detail = null;
      if (summary.delete(id)) moved(true);
      return;
    }
    // The plan's own name and its names for the levels: one value beside its items.
    if (v.id == null) { if (first && v.labels !== undefined) labels = v.labels; return; }
    const id = String(v.id), had = summary.get(id), s = summaryOf(v);
    if (ref !== id) { refs.set(id, ref); ids.set(ref, id); }
    summary.set(id, s);
    if (rows.has(id) || (first ? want.all || s.parent == null || want.open.has(s.parent) || want.also.has(id) : shown(s))) rows.set(id, rowOf(v));
    if (want.pick === id) detail = { id, item: wholeOf(v) };
    moved(!had || had.parent !== s.parent);
  }

  // What the page shows and is not here yet is read, one read at a time; what it asks for meanwhile is read after it.
  function settle() {
    if (settling) { again = true; return settling; }
    settling = (async () => {
      const failed = new Set();
      do {
        again = false;
        const need = [];
        for (const [id, s] of summary) if (!rows.has(id) && !failed.has(id) && shown(s)) need.push(id);
        const pick = want.pick && summary.has(want.pick) && detail?.id !== want.pick && !failed.has(want.pick) ? want.pick : null;
        if (pick && !need.includes(pick)) need.push(pick);
        if (!need.length) break;
        const got = new Set();
        const r = await source.rows(need.map(refOf), (ref, v) => { got.add(ids.get(ref) ?? ref); take(ref, v, false); });
        if (over) return;
        if (!r?.ok) { err = String(r?.err ?? "it could not be read"); break; }
        // One the source did not give is gone from the plan: the summary's next read says so.
        for (const id of need) if (!got.has(id)) failed.add(id);
        again = true;
      } while (again);
      changed();
    })().finally(() => { settling = null; });
    return settling;
  }

  return {
    /** The summary: every item the first time, after that what changed. Resolves when the rows on show are in too. */
    read() {
      if (over) return Promise.resolve();
      reading ??= (async () => {
        const r = await source.outline((ref, v) => take(ref, v, true));
        if (over) return;
        if (r?.ok) { whole = true; err = null; at = Date.now(); } else err = String(r?.err ?? "it could not be read");
        changed();
        await settle();
      })().finally(() => { reading = null; });
      return reading;
    },
    /**
     * What the page shows now: the levels that are `open` (ids), `all` rows (Expand all, the Map), the item that is clicked
     * (`pick`), and the rows of `also` (ids) wherever they stand: the Tasks the clicked one waits for, named in its panel.
     * Rows and details no longer shown are given back at once; the new ones are read. Resolves when they are in.
     */
    show({ open = [], all = false, pick = null, also = [] } = {}) {
      if (over) return Promise.resolve();
      want = { open: new Set([...open].map(String)), all: Boolean(all), pick: pick == null ? null : String(pick), also: new Set([...also].map(String)) };
      let gave = false;
      for (const id of [...rows.keys()]) { const s = summary.get(id); if (!s || !shown(s)) { rows.delete(id); gave = true; } }
      if (detail && detail.id !== want.pick) { detail = null; gave = true; }
      if (gave) moved();
      return settle();
    },
    /** Every item, in the order of their ids: its row where that is here, the clicked one with its details, else its summary. */
    items() {
      if (list) return list;
      order ??= [...summary.keys()].map((id) => [id, idPlace(id)]).sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)).map(([id]) => id);
      return (list = order.map((id) => (detail?.id === id ? detail.item : rows.get(id) ?? summary.get(id))));
    },
    /** A number that moves with every change of `items()`. */
    rev: () => rev,
    /** Whether the summary was read to its end once: until then nothing may be counted. */
    whole: () => whole,
    /** Whether every row and the details the page shows are here. */
    ready: () => {
      for (const [id, s] of summary) if (shown(s) && !rows.has(id)) return false;
      return !want.pick || !summary.has(want.pick) || detail?.id === want.pick;
    },
    /** Why the last read failed, or null. */
    err: () => err,
    /** Whether a read runs now. */
    busy: () => Boolean(reading || settling),
    /** When the summary was last read to its end (ms). */
    at: () => at,
    size: () => summary.size,
    has: (id) => summary.has(String(id)),
    /** The plan's own names for its levels, or null. */
    labels: () => labels,
    /** The ids from the top down to `id`, itself last: the levels a link to it opens. Null when the plan has no such item. */
    path(id) {
      const out = [];
      for (let s = summary.get(String(id)), hops = 0; s && hops < 64; hops++) { out.unshift(s.id); s = s.parent == null ? null : summary.get(s.parent); }
      return out.length ? out : null;
    },
    /** Gives back all it holds. */
    close() {
      over = true;
      summary.clear(); rows.clear(); refs.clear(); ids.clear();
      detail = null; list = []; order = [];
      try { source.close?.(); } catch {}
    },
  };
}

/**
 * A plan's items from the live store, beside the window's own values and never in them (task P31.SS1.SH1.T37).
 * `client(values, cursors)`: a reader of the store (livestore.js createLiveClient) that puts what it reads into `values`;
 * `machine`, `project`: whose copy of which plan. What a read brings is handed on as it arrives and not kept here: only the
 * names of the plan's keys stay, so that a later read can tell what is gone.
 */
export function storePlanSource({ client, machine, project }) {
  const base = `${token(machine)}.${token(project)}.`;
  // What a reader needs of the values it fills (livestore.js LiveValues), for the one bucket a plan is in.
  const sinkOf = (put) => {
    const keys = new Set();
    return {
      progress: new Map(), refill: new Map(), complete: false, asOf: null,
      size: () => keys.size,
      has: (_b, k) => keys.has(k),
      get: () => undefined,
      keys: (b) => (b === "tasks" ? [...keys] : []),
      entries: () => [],
      bucket: () => new Map(),
      revOf: () => 0,
      set(b, k, v) {
        if (b !== "tasks" || !k.startsWith(base)) return;
        if (v === undefined) { if (!keys.delete(k)) return; } else keys.add(k);
        put(k.slice(base.length), v === undefined ? null : v);
      },
    };
  };
  const said = (r) => (r?.ok ? { ok: true } : { ok: false, err: String(r?.error?.message ?? r?.error ?? "the live store did not answer") });
  let whole = null; // the summary's own reader: it knows how far its read came, so the next one brings what changed
  return {
    async outline(put) {
      whole ??= (() => { const at = { put }, sink = sinkOf((ref, v) => at.put(ref, v)); return { at, c: client(sink, new Map()) }; })();
      whole.at.put = put;
      return said(await whole.c.pollOne([{ bucket: "tasks", filter: `${base}>` }]));
    },
    async rows(refs, put) {
      const c = client(sinkOf(put), new Map());
      try { return said(await c.pollOne([{ bucket: "tasks", name: "rows", keys: refs.map((r) => base + r) }])); } finally { try { c.stop(); } catch {} }
    },
    close() { try { whole?.c.stop(); } catch {} whole = null; },
  };
}

// The window's own way to read the store, lent by livestart.js when it knows which store this machine joined. Kept beside the
// modules: a build loaded into an open window finds the one that is lent already.
const LENT = (globalThis.__fvPlanTree ??= { client: null });
/** `client(values, cursors)`, or null where the window reads no live store. */
export function lendPlanReader(client) { LENT.client = client ?? null; }
/** The one that is lent now: a breakdown made with another one reads on timers that are gone, and is made again. */
export const planReaderNow = () => LENT.client;
/** A source for one copy of a plan ({ name, machine }), or null where the window reads no live store: the plan is then read whole. */
export const planSourceOf = (copy) => (LENT.client && copy?.name && copy.machine ? storePlanSource({ client: LENT.client, machine: copy.machine, project: copy.name }) : null);

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./plantree.js";
import { registerMod } from "./modreg.js";
registerMod("plantree", SELF_MOD);
