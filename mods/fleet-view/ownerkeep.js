// The window's side of "every owner input kept three times" (task P10.SS1.SH1.T234; the file format is in
// ownerinputs.js, fleetctl's side in src/owner-inputs.ts).
//
// Every box that takes the owner's words calls keepInput() when he presses send, before it does anything else:
//   1. the backup: one line in the window's own file, read back (ownerinputs.js). Only then does the box clear and the
//      line show as sent; a backup that cannot be written leaves his words in the box and sends nothing.
//   2. and 3. the redundancy and the contingency: `fleetctl owner-inputs keep --id <id>` writes it into the ledger and
//      copies it to the second machine (the Mac), each read back; a "kept" receipt goes in the backup once both hold it.
// The box then sends as before and calls sentOk() or sentFailed(). An input that carries `act` (how to send it again)
// and has no "delivered" receipt is sent again every RETRY_MS, after a window restart too, until it lands; fleetctl
// knows it by its id (`say --input`, `answer --input`), so a send that did land before a crash is not written twice.
// Until then the line carries the mark inputMark() gives ("Not yet delivered, retrying"). Nothing is ever dropped.
import { appHome, readTextFile, writeTextFile, setShared } from "herdr";
import * as fs from "./safefs.js";
import { makeBackup, newInputId, standing, inputMark, plainError, RETRYING } from "./ownerinputs.js";
import { fleetctlUrgent, sleepMs, freeTask } from "./lib.js";

export { RETRYING };
/** How long between two tries of what has not landed yet. */
export const RETRY_MS = 10000;

const S = (globalThis.__fvOwnerInputs ??= { states: new Map(), listeners: new Set(), looping: false, started: false, version: 0 });

export const backupFolder = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/owner-inputs`;
let BACKUP = null;
function backup() {
  BACKUP ??= makeBackup({
    dir: backupFolder(),
    list: (d) => fs.readdir(d),
    read: (p) => readTextFile(p).catch(() => fs.readFile(p, "utf8").catch(() => null)),
    write: (p, text, expected) => writeTextFile(p, text, expected),
    mkdir: (d) => fs.mkdir(d, { recursive: true }),
    log: (m) => trace(`backup: ${m}`),
    // Task P30.SS1.SH1.T13: a write never ends with the dialog that started it; each step noted (backupStep) for a proof.
    run: (fn) => { backupStep("run: handed to a task of no view"); return freeTask(() => { backupStep("run: the task runs"); return fn(); }); },
    step: backupStep,
  });
  return BACKUP;
}
// Task P30.SS1.SH1.T13: each step of each backup append, with its time, in shared "mp.backupSteps" (the last 80), so a proof
// run can see which step of an answer's backup line never ended.
const STEPS = (globalThis.__fvBackupSteps ??= []);
function backupStep(m) {
  STEPS.push(`${new Date().toISOString().slice(11, 23)} ${String(m).slice(0, 200)}`);
  while (STEPS.length > 80) STEPS.shift();
  try { setShared("mp.backupSteps", [...STEPS]); } catch {}
}
/** Tests point the backup at their own files. */
export function setBackupForTest(b) { BACKUP = b; S.states.clear(); S.started = false; }

// What happened to each input, one line each, in `.gen/owner-inputs.log` (the last TRACE_LINES lines): the restore at a
// window start, each send again and each copy, with why one failed. A failure here is never silent.
const TRACE_LINES = 400;
let tracing = Promise.resolve();
export const traceFile = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/owner-inputs.log`;
export function trace(line) {
  const text = `${new Date().toISOString()} ${String(line).replace(/\s*\n\s*/g, " ").slice(0, 600)}\n`;
  tracing = tracing.then(() => freeTask(async () => {
    for (let i = 0; i < 4; i++) {
      try {
        const was = await readTextFile(traceFile()).catch(() => null);
        const keep = (was ?? "").split("\n").filter(Boolean).slice(-(TRACE_LINES - 1)).join("\n");
        await writeTextFile(traceFile(), `${keep ? `${keep}\n` : ""}${text}`, was);
        return;
      } catch {}
    }
  })).catch(() => {});
  return tracing;
}

function changed() {
  S.version++;
  for (const f of S.listeners) { try { f(); } catch {} }
}
/** Called after any input's state changes (a box redraws its marks). Returns the function that stops it. */
export function onInputs(fn) { S.listeners.add(fn); return () => S.listeners.delete(fn); }
export const inputsVersion = () => S.version;

/**
 * Keeps one input before anything else runs: resolves to its id once the backup holds it (read back), else rejects
 * with why. `fields`: { kind, text, to?, where?, task?, choice?, act? } — `act` is how to send it again:
 * { type: "fleetctl", argv } or { type: "decision", decision, pick, text }.
 */
export async function keepInput(fields) {
  const now = Date.now();
  const id = newInputId(now);
  const rec = { v: 1, id, at: new Date(now).toISOString(), ...fields, text: String(fields?.text ?? "") };
  if (rec.act?.type === "fleetctl") rec.act = { ...rec.act, argv: withInput(rec.act.argv, id) };
  trace(`keep ${id} (${rec.kind}): writing the backup`);
  try {
    await backup().append(rec, now);
  } catch (e) {
    trace(`keep ${id} (${rec.kind}): the backup could not be written: ${String(e?.message ?? e)}`);
    throw e;
  }
  trace(`keep ${id} (${rec.kind}): in the backup`);
  S.states.set(id, { input: rec, delivered: null, kept: null, superseded: null, err: null, copyErr: null, busy: false });
  changed();
  copySoon();
  return id;
}
/** The argv with `--input <id>`, so fleetctl writes it once however often it is sent. */
export function withInput(argv, id) {
  const a = (argv ?? []).map(String);
  return a.includes("--input") ? a : [...a, "--input", id];
}

/** The box's send reached its reader: the "delivered" receipt goes in the backup. */
export async function sentOk(id) {
  const s = S.states.get(id);
  if (!s || s.delivered) return;
  s.delivered = new Date().toISOString();
  s.err = null;
  changed();
  await backup().append({ v: 1, receipt: id, step: "delivered", at: s.delivered }).catch(() => { s.receiptLost = true; });
}
/** The box's send failed: the input stays marked and, when it can be sent again, is retried until it lands. */
export function sentFailed(id, err) {
  const s = S.states.get(id);
  if (!s) return;
  s.err = plainError(err || "not sent");
  if (!s.busy) trace(`send ${id} (${s.input.kind}): not delivered: ${s.err}`);
  changed();
  loop();
}
/** Its reader can never take it (the decision was answered another way): kept, marked, no more tries. */
export async function sentSuperseded(id, why) {
  const s = S.states.get(id);
  if (!s) return;
  s.superseded = String(why);
  changed();
  await backup().append({ v: 1, receipt: id, step: "superseded", err: s.superseded, at: new Date().toISOString() }).catch(() => {});
}

export const inputState = (id) => S.states.get(id) ?? null;
export const markOf = (id) => inputMark(S.states.get(id));
/** Inputs not yet delivered or not yet kept three times, oldest first; `pred` picks some (by kind, where). */
export function waitingInputs(pred = () => true) {
  return [...S.states.values()].filter((s) => !s.superseded && (!s.delivered || (!s.kept && s.copyErr)) && pred(s.input)).sort((a, b) => a.input.at.localeCompare(b.input.at));
}

/** At the window's start: reads the backup, and sends again whatever had not landed when the window last closed. */
export async function startOwnerInputs() {
  if (S.started) return;
  S.started = true;
  trace(`start: reading ${backupFolder()}`);
  let all;
  try { all = await backup().readAll(); } catch (e) {
    // Read again on the next send (keepInput) or window start; said in the trace, never silent.
    S.started = false;
    trace(`start: the backup could not be read: ${String(e?.message ?? e)}`);
    return;
  }
  for (const s of standing(all.inputs, all.receipts)) {
    if (S.states.has(s.input.id)) continue;
    // Inputs with no way to send them again (typed into a terminal, a dialog that is not a message) and no receipt
    // are kept; they are not re-run.
    if (!s.delivered && !s.input.act) s.delivered = "not re-sent";
    S.states.set(s.input.id, { ...s, err: null, copyErr: null, busy: false });
  }
  const st = [...S.states.values()];
  trace(`start: ${all.inputs.length} inputs, ${all.receipts.length} receipts in the backup; to send again ${st.filter((s) => !s.delivered && !s.superseded && s.input.act).map((s) => s.input.id).join(" ") || "none"}; not yet kept ${st.filter((s) => !s.kept).length}`);
  changed();
  loop(true);
}

// ---- the copies: `fleetctl owner-inputs keep`
let copying = null;
function copySoon() {
  if (copying) { copying.again = true; return; }
  copying = { again: false };
  // Task P30.SS1.SH1.T13: work of no view, so the copy and its receipts never end with the dialog that started them.
  freeTask(async () => {
    try {
      do {
        copying.again = false;
        const ids = [...S.states.values()].filter((s) => !s.kept).map((s) => s.input.id);
        if (!ids.length) break;
        const r = await fleetctlUrgent("local", ["owner-inputs", "keep", "--dir", backupFolder(), "--json", ...(ids.length <= 40 ? ids.flatMap((id) => ["--id", id]) : [])], { timeout: 90000, write: false });
        let rows = null;
        try { rows = JSON.parse(String(r.out ?? "").trim().split("\n").pop()); } catch {}
        if (!Array.isArray(rows)) {
          const why = r.err || "fleetctl owner-inputs keep did not answer";
          for (const id of ids) { const s = S.states.get(id); if (s) s.copyErr = why; }
          trace(`keep ${ids.length}: ${why}`);
          continue;
        }
        trace(`keep: ${rows.map((x) => `${x.id} ledger ${x.ledger === "ok" ? "ok" : x.ledger} copy ${x.copy === "ok" ? "ok" : x.copy}`).join("; ")}`);
        for (const row of rows) {
          const s = S.states.get(row.id);
          if (!s) continue;
          if (row.ledger === "ok" && row.copy === "ok") {
            s.kept = new Date().toISOString();
            s.copyErr = null;
            await backup().append({ v: 1, receipt: row.id, step: "kept", at: s.kept }).catch(() => {});
          } else s.copyErr = row.ledger !== "ok" ? `ledger: ${row.ledger}` : `copy: ${row.copy}`;
        }
      } while (copying.again);
    } finally {
      const waiters = copying?.waiters ?? [];
      copying = null;
      for (const w of waiters) w();
      changed();
      if ([...S.states.values()].some((s) => !s.kept)) loop();
    }
  }).catch(() => {});
}

// ---- sending again until it lands
async function resend(s) {
  const a = s.input.act;
  if (!a) return;
  s.busy = true;
  const id = s.input.id;
  try {
    if (a.type === "fleetctl") {
      const r = await fleetctlUrgent("local", a.argv);
      trace(`send again ${id} (${s.input.kind}): ${r.ok ? "delivered" : `not delivered: ${r.err}`}`);
      if (r.ok) await sentOk(id);
      else sentFailed(id, r.err);
    } else if (a.type === "decision") {
      const { saveDecision } = await modOf("decisions", () => import("./decisions.js"));
      const err = await saveDecision(a.decision, a.pick, a.text, id);
      trace(`send again ${id} (decision ${a.decision?.id ?? ""}): ${err ? `not delivered: ${err}` : "delivered"}`);
      if (!err) await sentOk(id);
      else if (/already answered/i.test(err)) await sentSuperseded(id, "the decision was already answered");
      else sentFailed(id, err);
    }
  } catch (e) {
    trace(`send again ${id}: ${String(e?.message ?? e)}`);
    sentFailed(id, String(e?.message ?? e));
  } finally {
    s.busy = false;
  }
}
const dueNow = () => [...S.states.values()].filter((s) => !s.delivered && !s.superseded && s.input.act && !s.busy);
/** One pass: every input not yet delivered is sent again, and the copies brought up to date. */
export async function retryNow() {
  for (const s of dueNow()) if (!s.delivered && !s.busy) await resend(s);
  if ([...S.states.values()].some((s) => !s.kept)) copySoon();
  while (copying) await new Promise((r) => (copying?.waiters ?? (copying.waiters = [])).push(r));
}
// `first`: the window just started, so what was left over is sent at once; otherwise the next try is RETRY_MS away.
function loop(first = false) {
  if (S.looping) return;
  S.looping = true;
  freeTask(async () => { // work of no view (task P30.SS1.SH1.T13)
    try {
      if (first) await retryNow();
      for (;;) {
        if (!dueNow().length && ![...S.states.values()].some((s) => !s.kept)) break;
        const before = Date.now();
        await sleepMs(RETRY_MS);
        // The wait runs through fleetctl (the mod has no timer): when it returns at once (fleetctl missing, a test's
        // stand-in) the loop stops rather than spin; the next send, failure or window start runs it again.
        if (Date.now() - before < RETRY_MS / 2) break;
        await retryNow();
      }
    } finally {
      S.looping = false;
    }
  }).catch(() => {});
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./ownerkeep.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("ownerkeep", SELF_MOD);
