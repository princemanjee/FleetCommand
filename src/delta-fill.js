// The delta sync's fill for a FleetView window (task P30.SS1.SH1.T15, rebuild stage 3).
//
// The window's local copy (mods/fleet-view/localcopy.js, rebuild stage 2) is filled by sources of one shape:
// `{ name, everyMs, downMs, limitMs, read() }`, where read() resolves with whether a value changed. createDeltaSource
// makes such a source over this machine's own copy on disk (`<fleet home>/delta/copy/`), which the watcher keeps in
// step with the master. It reads files only, so a window fills the same with the network, the master or the watcher
// down. The first read takes the whole copy; every later read takes only the lines added since.
//
// `values` is stage 2's LiveValues: set(bucket, key, value, at), a removal being set(..., undefined). The values keep
// the shape the pages read today (src/livestore-keys.ts), so nothing else changes in a page.
//
// No imports, plain JavaScript: it runs under Bun and in the Herdr mod runtime, which has no setTimeout.

/** Joins the parts of a field path (`days<TAB>2026-12-23`): a field inside a field, sent on its own. */
export const PATH = "\t";

// ------------------------------------------------------------------ entity types and the pages' buckets

const TYPES = {
  tasks: (id) => (id === "plan" ? "project" : "task"),
  decisions: (id) =>
    id.startsWith("approval-")
      ? "approval"
      : id.startsWith("suggest.")
        ? "suggestedoptions"
        : id.startsWith("asks-")
          ? "asks"
          : "hold",
  agents: () => "agent",
  fleet: () => "machine",
  spacedocks: () => "project",
  spend: (id) =>
    id.startsWith("workflow.")
      ? "workflowrun"
      : /^(day|sessions)\./.test(id)
        ? "spendday"
        : "spendsource",
  bugs: () => "bug",
  assimilations: () => "assimilation",
  log: () => "logentry",
};

const BUCKETS = {
  task: "tasks",
  approval: "decisions",
  suggestedoptions: "decisions",
  asks: "decisions",
  hold: "decisions",
  agent: "agents",
  machine: "fleet",
  workflowrun: "spend",
  spendday: "spend",
  spendsource: "spend",
  bug: "bugs",
  assimilation: "assimilations",
  logentry: "log",
};

/** The id part of `<machine>.<spacedock>.<id>`. */
export const idOfKey = (key) => key.split(".").slice(2).join(".");

/** The model's entity type of a pages' bucket and key. A bucket the pages do not have is its own type. */
export function typeOf(bucket, key) {
  return Object.hasOwn(TYPES, bucket) ? TYPES[bucket](idOfKey(key)) : bucket;
}

/** The pages' bucket of an entity: typeOf turned round. A type the pages have no bucket for is its own bucket. */
export function bucketOf(type, key) {
  if (type === "project")
    return idOfKey(key) === "plan" ? "tasks" : "spacedocks";
  return Object.hasOwn(BUCKETS, type) ? BUCKETS[type] : type;
}

// ------------------------------------------------------------------ fields inside fields

// Which fields of a type travel as their parts. Only maps with one writer: a field two people may answer (a hold's
// `answer`) always travels whole, so two answers are never mixed into one.
const DEEP = {
  // `tasks` and `agents` are a summary's rows (src/livestore-summary.ts): one task that moved sends its own row.
  project: ["days", "routes", "ready", "tasks", "agents"],
  spendday: ["byTask", "byModel", "byClass"],
  spendsource: ["json"],
};

const isMap = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
/** A list whose items all have their own text id: sent item by item, with the order of the ids under `#`. */
const isIdList = (x) =>
  Array.isArray(x) &&
  x.length > 0 &&
  x.every(
    (i) => isMap(i) && typeof i.id === "string" && !i.id.includes(PATH),
  ) &&
  new Set(x.map((i) => i.id)).size === x.length;

/** A value as its fields: `{ days: { a: 1 } }` becomes `{ "days<TAB>a": 1 }` for the types that travel in parts. */
export function flatten(type, value) {
  const out = {};
  if (!isMap(value)) return { "": value };
  const deep = Object.hasOwn(DEEP, type) ? DEEP[type] : [];
  const put = (path, x) => {
    if (x === undefined) return;
    if (isIdList(x)) {
      out[`${path}${PATH}#`] = x.map((i) => i.id);
      for (const i of x) out[`${path}${PATH}${i.id}`] = i;
    } else if (
      isMap(x) &&
      Object.keys(x).length > 0 &&
      !Object.keys(x).some((k) => k === "#" || k.includes(PATH))
    )
      for (const [k, v] of Object.entries(x)) put(`${path}${PATH}${k}`, v);
    else out[path] = x;
  };
  for (const [k, v] of Object.entries(value)) {
    if (deep.includes(k)) put(k, v);
    else if (v !== undefined) out[k] = v;
  }
  return out;
}

/** The value of a set of fields: flatten turned round. */
export function compose(fields) {
  if (Object.hasOwn(fields, "")) return fields[""];
  const out = {};
  const maps = new Map([["", out]]);
  const lists = [];
  const mapAt = (path) => {
    let m = maps.get(path);
    if (m) return m;
    m = {};
    maps.set(path, m);
    const cut = path.lastIndexOf(PATH);
    mapAt(cut < 0 ? "" : path.slice(0, cut))[path.slice(cut + 1)] = m;
    return m;
  };
  // Shorter paths first, so a part is never put into a map its parent then replaces.
  for (const path of Object.keys(fields).sort(
    (a, b) => a.split(PATH).length - b.split(PATH).length,
  )) {
    const cut = path.lastIndexOf(PATH);
    const parent = cut < 0 ? "" : path.slice(0, cut);
    const name = path.slice(cut + 1);
    if (name === "#" && cut >= 0) {
      lists.push([parent, fields[path]]);
      mapAt(parent);
    } else mapAt(parent)[name] = fields[path];
  }
  for (const [path, order] of lists) {
    const items = mapAt(path);
    const cut = path.lastIndexOf(PATH);
    mapAt(cut < 0 ? "" : path.slice(0, cut))[path.slice(cut + 1)] = order
      .filter((id) => Object.hasOwn(items, id))
      .map((id) => items[id]);
  }
  return out;
}

// ------------------------------------------------------------------ the copy's files

/** What head.json names: `{ v, gen, parts, from, segs }`. */
export const partName = (gen, i) => `copy.${gen}.${i}.jsonl`;
export const segName = (gen, i) => `log.${gen}.${i}.jsonl`;

/**
 * What one line of the log did to the copy: `[type, key, set, unset, removed]`, or null when it changed no value.
 * A log line is `{ e: event, w }`: `w` 1 means every field of the event took, "x" that the entity went, a list
 * `[set names, unset names]` that only those did.
 */
export function effectOf(line) {
  const e = line?.e;
  const w = line?.w;
  if (!e || !w) return null;
  const type = e.type.slice(0, e.type.lastIndexOf("."));
  if (w === "x") return [type, e.key, {}, [], true];
  if (w === 1) return [type, e.key, e.set ?? {}, e.unset ?? [], false];
  const set = {};
  for (const f of w[0]) set[f] = e.set[f];
  return [type, e.key, set, w[1], false];
}

/**
 * The fill source over this machine's copy. `readText(name)` resolves with the text of a file of
 * `<fleet home>/delta/copy/`, or null when it is not there. `onEvent(bucket, key)` is told of each value that moved.
 */
export function createDeltaSource({
  values,
  readText,
  now = Date.now,
  onEvent,
  everyMs = 1000,
  downMs = 2000,
  limitMs = 60000,
}) {
  let at = null; // { gen, seg, chars }
  /** Each entity's fields as they stand, by `<type> <key>`. */
  let fields = new Map();
  /** Entities changed by lines read so far and not yet shown (a read that failed part way leaves them for the next). */
  let touched = new Map();

  const show = (type, key) => {
    const f = fields.get(`${type} ${key}`);
    const bucket = bucketOf(type, key);
    values.set(
      bucket,
      key,
      f && Object.keys(f).length > 0 ? compose(f) : undefined,
      now(),
    );
    try {
      onEvent?.(bucket, key);
    } catch {}
  };
  const take = ([type, key, set, unset, removed]) => {
    const id = `${type} ${key}`;
    if (removed) fields.delete(id);
    else {
      const f = fields.get(id) ?? {};
      fields.set(id, f);
      for (const n of unset) delete f[n];
      Object.assign(f, set);
    }
    touched.set(id, [type, key]);
  };
  const linesOf = (text) =>
    text
      .slice(0, text.lastIndexOf("\n") + 1)
      .split("\n")
      .filter(Boolean);

  async function whole(head) {
    const next = new Map();
    for (let i = 0; i < head.parts; i++) {
      const text = await readText(partName(head.gen, i));
      if (text == null) throw new Error(`the copy's part ${i} is missing`);
      for (const line of linesOf(text)) {
        const j = JSON.parse(line);
        if (!j.t) continue; // the header
        const id = `${j.t} ${j.k}`;
        const f = next.get(id) ?? {};
        next.set(id, f);
        for (const [n, c] of Object.entries(j.f)) if (c.length > 4) f[n] = c[4];
      }
    }
    const old = fields;
    fields = next;
    at = { gen: head.gen, seg: 0, chars: 0 };

    for (const id of new Set([...old.keys(), ...next.keys()])) {
      if (
        old.size > 0 &&
        JSON.stringify(old.get(id)) === JSON.stringify(next.get(id))
      )
        continue;
      const cut = id.indexOf(" ");
      touched.set(id, [id.slice(0, cut), id.slice(cut + 1)]);
    }
  }

  /** The log's new lines from where the last read stopped, to the end of what is written. */
  async function tail(lastSeg) {
    for (;;) {
      const text = await readText(segName(at.gen, at.seg));
      if (text != null) {
        const end = text.lastIndexOf("\n") + 1;
        if (end > at.chars) {
          for (const line of text.slice(at.chars, end).split("\n")) {
            if (!line) continue;
            const eff = effectOf(JSON.parse(line));
            if (eff) take(eff);
          }
          at.chars = end;
        }
      }
      if (
        lastSeg != null
          ? at.seg >= lastSeg
          : (await readText(segName(at.gen, at.seg + 1))) == null
      )
        return;
      // The next file is there, so this one gets no more lines: read what came since, then go on.
      const again =
        lastSeg == null ? await readText(segName(at.gen, at.seg)) : null;
      if (again != null && again.lastIndexOf("\n") + 1 > at.chars) continue;
      at = { gen: at.gen, seg: at.seg + 1, chars: 0 };
    }
  }

  async function read() {
    const text = await readText("head.json");
    if (text == null)
      throw new Error(
        "this machine has no delta copy yet (fleetctl delta join)",
      );
    const head = JSON.parse(text);

    if (at && at.gen !== head.gen && head.from === at.gen && head.segs > 0) {
      // The copy was written anew: finish the old log, and the new copy is exactly what this holds.
      await tail(head.segs - 1);
      at = { gen: head.gen, seg: 0, chars: 0 };
    } else if (!at || at.gen !== head.gen) await whole(head);
    await tail(null);
    for (const [type, key] of touched.values()) show(type, key);
    if (values.complete === false) values.complete = true;
    const moved = touched.size > 0;
    touched = new Map();
    return moved;
  }

  return { name: "delta", everyMs, downMs, limitMs, read };
}
