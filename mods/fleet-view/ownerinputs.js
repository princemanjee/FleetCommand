// Every owner input kept three times (task P10.SS1.SH1.T234): the backup, written before anything else runs.
// The owner, 21 Dec 2026 08:54: "FROM NOW ON EVERY MESSAGE I SEND GETS TREATED LIKE GOLD AND HAS A BACK UP, A
// REDUNDANCY TO THE BACK UP, AND A CONTINGENCY TO THE REDUNDANCY.. JUST LOOK AT HOW MUICH INFORMNATION WAS LOST WHEN
// YO U DIDNHT SAVE THE DECISION WINBDOW INPUTS I MADE".
//
// The backup is an append-only folder of JSON-line files under the mod's own `.gen` (mods write only there):
// `<day>.jsonl`, then `<day>-2.jsonl` and on, each kept under PART_MAX so the app's 1 MiB read takes it whole. A line is
// an input (`id`, `at`, `kind`, `text`, where it went and how to send it again) or a receipt (`receipt`: the input's
// id, `step`: "delivered", "kept" or "superseded"). The app has no append: a line goes in by writing the whole file
// only if it still holds what was read (writeTextFile's snapshot), then the file is read back and must hold the line.
// Lines are never removed, shortened or merged; an input is known by its id alone, so the same words sent twice are
// two inputs.
//
// No imports: the same file runs under Bun (tests, against real files) and in the window; the files, the clock and
// the random part of an id come in as functions (ownerkeep.js passes the window's own).

/** A part file grows to about this many characters, then the next part starts (the app reads 1 MiB at most). */
export const PART_MAX = 512 * 1024;
/** Names every part file, one per line, for a window whose folder listing fails. */
export const INDEX = "parts.txt";
/** Tries of one append when another write got there first (the snapshot no longer matched). */
export const APPEND_TRIES = 6;

const pad = (n, w = 2) => String(n).padStart(w, "0");
/** The day a time falls on, in this machine's time: the part files are named by it. */
export function dayOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
/** A new input's id: its time and a random part, so two presses in one millisecond still differ. */
export function newInputId(ms, rand = Math.random) {
  const d = new Date(ms);
  const t = `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}${pad(d.getUTCMilliseconds(), 3)}`;
  let r = "";
  for (let i = 0; i < 6; i++) r += "abcdefghijkmnpqrstuvwxyz23456789"[Math.floor(rand() * 32) % 32];
  return `oi-${t}-${r}`;
}
export const partName = (day, n) => (n <= 1 ? `${day}.jsonl` : `${day}-${n}.jsonl`);
/** The part number of a file name of `day`, or 0 when it is not one. */
export function partOf(name, day) {
  if (name === `${day}.jsonl`) return 1;
  const m = new RegExp(`^${day}-(\\d+)\\.jsonl$`).exec(name);
  return m ? Number(m[1]) : 0;
}

/** Part files oldest first: by day, then part ("2026-12-21.jsonl" before "2026-12-21-2.jsonl"). */
export function partKey(name) {
  const m = /^(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.jsonl$/.exec(name);
  return m ? `${m[1]}#${String(Number(m[2] ?? 1)).padStart(6, "0")}` : name;
}
export const byPart = (a, b) => partKey(a).localeCompare(partKey(b));

/** The inputs and receipts of one file's text; a torn line (a write cut short) costs only that line. */
export function parseBackup(text) {
  const inputs = [];
  const receipts = [];
  for (const line of String(text ?? "").split("\n")) {
    if (!line.trim()) continue;
    let v;
    try { v = JSON.parse(line); } catch { continue; }
    if (!v || typeof v !== "object") continue;
    if (typeof v.receipt === "string") receipts.push(v);
    else if (typeof v.id === "string" && typeof v.text === "string" && typeof v.at === "string") inputs.push(v);
  }
  return { inputs, receipts };
}

/** Where each input stands, from the receipts: delivered (its reader has it), kept (all three copies), superseded. */
export function standing(inputs, receipts) {
  const by = new Map(inputs.map((x) => [x.id, { input: x, delivered: null, kept: null, superseded: null }]));
  for (const r of receipts) {
    const s = by.get(r.receipt);
    if (!s) continue;
    if (r.step === "delivered" && !s.delivered) s.delivered = r.at;
    if (r.step === "kept" && !s.kept) s.kept = r.at;
    if (r.step === "superseded" && !s.superseded) s.superseded = r.err || r.at;
  }
  return [...by.values()];
}

/**
 * The backup over the files `io` gives: { dir, list(dir) -> names, read(path) -> text or null, write(path, text,
 * expected) (rejects when the file no longer holds `expected`), mkdir(dir) }. Appends run one at a time.
 */
export function makeBackup(io) {
  let chain = Promise.resolve();
  const path = (name) => `${io.dir}/${name}`;
  // The part files are named in INDEX, and the window finds them there, never by listing the folder: in the proof
  // window on 21 Dec the app's listing of a home under /var/folders (a link to /private/var/folders) came back empty
  // (a window started again found none of the inputs on disk) or never answered (a line stayed on "Saving…").
  const indexed = new Set();
  async function fromIndex() {
    let text = null;
    try { text = await io.read(path(INDEX)); } catch {}
    for (const n of String(text ?? "").split("\n").map((x) => x.trim()).filter((x) => x.endsWith(".jsonl"))) indexed.add(n);
    return text;
  }
  /** The part files: INDEX's; with `list`, the folder is listed when there is no INDEX (a backup made before it). */
  async function names(list = true) {
    const text = await fromIndex();
    if (list && text == null && io.list) {
      try { for (const n of (await io.list(io.dir)) ?? []) if (String(n).endsWith(".jsonl")) indexed.add(String(n)); } catch {}
    }
    return [...indexed];
  }
  /** Names `name` in INDEX before its first line is written; rejects when it cannot (the input is then not kept). */
  async function index(name) {
    if (indexed.has(name)) return;
    let last = null;
    for (let i = 0; i < APPEND_TRIES; i++) {
      const was = await fromIndex();
      if (indexed.has(name)) return;
      try {
        await io.write(path(INDEX), `${was ?? ""}${was && !was.endsWith("\n") ? "\n" : ""}${name}\n`, was ?? null);
        indexed.add(name);
        return;
      } catch (e) {
        last = e;
        io.log?.(`index ${name}: ${String(e?.message ?? e)}`);
        if (i === 0) { try { await io.mkdir(io.dir); } catch (e2) { io.log?.(`mkdir ${io.dir}: ${String(e2?.message ?? e2)}`); } }
      }
    }
    throw last ?? new Error(`${path(INDEX)} could not be written`);
  }
  async function appendNow(obj, now) {
    const line = `${JSON.stringify(obj)}\n`;
    const tag = String(obj?.id ?? `${obj?.receipt ?? ""} ${obj?.step ?? ""}`);
    const st = (m) => { try { io.step?.(`${tag}: ${m}`); } catch {} };
    st("start");
    const day = dayOf(now);
    let last = null;
    let made = false;
    for (let i = 0; i < APPEND_TRIES; i++) {
      st(`try ${i}: INDEX`);
      const parts = (await names(false)).map((n) => partOf(n, day)).filter((n) => n > 0);
      let n = parts.length ? Math.max(...parts) : 1;
      st(`read part ${n}`);
      let old = await io.read(path(partName(day, n)));
      st(`part read: ${old == null ? "none" : old.length}`);
      if (old != null) await index(partName(day, n)); // a part on disk that INDEX does not name yet
      if (old != null && old.length > 0 && old.length + line.length > PART_MAX) { n++; old = await io.read(path(partName(day, n))); }
      const lead = old && !old.endsWith("\n") ? "\n" : ""; // a torn last line must not swallow this one
      const file = path(partName(day, n));
      await index(partName(day, n));
      try {
        st("write");
        await io.write(file, (old ?? "") + lead + line, old ?? null);
        st("written");
      } catch (e) {
        last = e;
        io.log?.(`write ${file}: ${String(e?.message ?? e)}`);
        // The folder is made the first time a write needs it; otherwise another write got there first: read again
        // and add to what is there now.
        if (!made) { made = true; try { await io.mkdir(io.dir); } catch (e2) { io.log?.(`mkdir ${io.dir}: ${String(e2?.message ?? e2)}`); } }
        continue;
      }
      const back = await io.read(file);
      st(`read back: ${back == null ? "none" : back.includes(line) ? "holds it" : "lacks it"}`);
      if (back != null && back.includes(line)) return { file, line };
      last = new Error(`${file} did not hold the line when read back`);
      io.log?.(last.message);
    }
    throw last ?? new Error("the backup could not be written");
  }
  return {
    /** Adds one line (an input or a receipt); resolves once it is on disk and read back, else rejects. */
    append(obj, now = Date.now()) {
      // Task P30.SS1.SH1.T13: through io.run, work that belongs to no view, so a dialog that closes mid-write never leaves
      // the write (and every append after it) waiting for ever.
      try { io.step?.(`${String(obj?.id ?? obj?.receipt ?? "")}: queued`); } catch {}
      const run = chain.then(() => (io.run ? io.run(() => appendNow(obj, now)) : appendNow(obj, now)));
      chain = run.catch(() => {});
      return run;
    },
    /** Every input and receipt in the folder, oldest file first. */
    async readAll() {
      const all = { inputs: [], receipts: [] };
      const list = (await names()).filter((n) => n.endsWith(".jsonl")).sort(byPart);
      for (const n of list) {
        let text = null;
        try { text = await io.read(path(n)); } catch {}
        const r = parseBackup(text);
        all.inputs.push(...r.inputs);
        all.receipts.push(...r.receipts);
      }
      return all;
    },
  };
}

/**
 * The one line of a failure the owner can read. A crash prints its source first ("590 |   }", "^", "at f (...)"), and
 * the mark showed "Not yet delivered, retrying: 590 | }" in the proof window, 21 Dec; the error itself
 * ("EISDIR: illegal operation on a directory, read") is the line wanted.
 */
export function plainError(err) {
  const lines = String(err ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const noise = (l) => /^\d+\s*\|/.test(l) || /^\^+$/.test(l) || /^at\s/.test(l) || /^Bun v\d/.test(l) || /^[a-z]+:\s*("|-?\d)/.test(l);
  const said = lines.filter((l) => !noise(l));
  const pick = said.find((l) => /^(error:|[A-Z][A-Z0-9_]+:|[A-Za-z]*Error:)/.test(l)) ?? said[0] ?? lines[0] ?? "not sent";
  return pick.replace(/^error:\s*/, "").slice(0, 200);
}

/** The words shown on a line the owner sent that has not reached its reader yet. */
export const RETRYING = "Not yet delivered, retrying";
/**
 * Whether an input has no copy on a second machine only because none is set: what `fleetctl owner-inputs keep` answers for
 * the copy then (src/owner-inputs.ts). Nothing is being sent, so no page says that something is (tasks P30.SS2.SH4.T11 and
 * P30.SS2.SH2.T2).
 */
export const noSecondMachine = (s) => /^copy: no second machine\b/.test(s?.copyErr ?? "");
/** One line for an input's state: null once delivered and kept three times, or twice where no second machine is set. */
export function inputMark(s) {
  if (!s) return null;
  if (s.superseded) return `Kept, not delivered: ${s.superseded}`;
  if (!s.delivered) return s.err ? `${RETRYING} (${s.err})` : RETRYING;
  // A copy that failed (the ledger, the second machine) keeps the mark too, until it lands.
  if (!s.kept && s.copyErr && !noSecondMachine(s)) return `${RETRYING} (${s.copyErr})`;
  return null;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./ownerinputs.js";
import { registerMod } from "./modreg.js";
registerMod("ownerinputs", SELF_MOD);
