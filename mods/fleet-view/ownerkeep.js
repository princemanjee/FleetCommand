// The window's side of "every owner input kept three times" (task P10.SS1.SH1.T234; the file format is in
// ownerinputs.js, fleetctl's side in src/owner-inputs.ts).
//
// Every box that takes the owner's words calls keepInput() when he presses send, before it does anything else:
//   0. the first write (task P30.SS1.SH1.T24): `fleetctl owner-inputs first` appends the whole input to
//      `<fleet home>/owner-inputs/first.jsonl`. With it on disk, a backup that fails or never answers loses nothing: the
//      input goes on, and is written into the backup later, by this window or the next.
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
import { temporaryFolder } from "./livestore.js";
import { makeBackup, newInputId, standing, inputMark, plainError, RETRYING } from "./ownerinputs.js";
import { fleetctlUrgent, sleepMs, later, freeTask, loadProject, projectListed, isHerdrSlug, liveAgent, sendToAgent, UNSURE, unsureText } from "./lib.js";

export { RETRYING };
/** How long between two tries of what has not landed yet. */
export const RETRY_MS = 10000;

// `loop`: the loop that sends again, { at: its last step }, or null; `start`: the newest startOwnerInputs. Both are marks:
// work that finds another one in its place is over (takeOver).
const S = (globalThis.__fvOwnerInputs ??= { states: new Map(), listeners: new Set(), started: false, version: 0 });
S.loop ??= null;
S.start ??= null;
/** The inputs keepInput is writing now, by id. */
S.writing ??= new Map();
/** A loop that took no step for this long waits for an answer that never comes: the longest step is a send of 45 s. */
const LOOP_LOST_MS = 150000;
/** `busy` of a line whose send into a terminal nobody waits for any more: whether it arrived is not known (takeOver). */
const LOST = "lost";

export const backupFolder = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/owner-inputs`;
let BACKUP = null;
let TEST_BACKUP = null;
function backup() {
  if (TEST_BACKUP) return TEST_BACKUP;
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
export function setBackupForTest(b, { keepStates = false } = {}) {
  TEST_BACKUP = b;
  if (!keepStates) { S.states.clear(); S.writing.clear();S.started = false; S.start = null; S.loop = null; }
}

/** How long the first write and one backup step may take before the input goes on without them. */
export const WAITS = { first: 15000, backup: 10000 };
function within(promise, ms) {
  return new Promise((resolve, reject) => {
    promise.then(resolve, reject);
    const over = () => reject(new Error(`no answer within ${ms / 1000} s`));
    if (later(ms, over)) return;
    // No view lends a timer: a program waits instead. One that ends early (it could not be started) says nothing.
    const from = Date.now();
    sleepMs(ms).then(() => { if (Date.now() - from >= ms / 2) over(); });
  });
}
// One line into the backup. A step that never answers would hold every later one behind it (they run one at a time),
// so it is given up on and the next one starts fresh.
async function save(obj, now) {
  const b = backup();
  try {
    await within(b.append(obj, now), WAITS.backup);
  } catch (e) {
    if (b === BACKUP) BACKUP = null;
    throw e;
  }
}
// The first write: null once the line is on disk in the fleet home, else why not. Work of no view, as the backup is, so
// it never ends with the dialog that started it. The line goes as an argument: the app's exec takes no standard input
// and drops one without a word.
async function writeFirst(obj) {
  try {
    const r = await within(freeTask(() => fleetctlUrgent("local", ["owner-inputs", "first", "--dir", backupFolder(), "--line", JSON.stringify(obj)], { timeout: WAITS.first, write: false })), WAITS.first);
    if (r.ok && String(r.out ?? "").includes('"first"')) return null;
    return r.err || "fleetctl owner-inputs first did not confirm the write";
  } catch (e) {
    return String(e?.message ?? e);
  }
}
// A receipt goes in the backup, or beside the input's first line when the backup cannot take it.
async function receipt(obj) {
  try { await save(obj); } catch (e) {
    trace(`receipt ${obj.receipt} (${obj.step}): the backup could not be written: ${String(e?.message ?? e)}`);
    await writeFirst(obj);
  }
}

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
 * { type: "fleetctl", argv }, { type: "decision", decision, pick, text } or { type: "first-mate", context } (mateline.js).
 */
export async function keepInput(fields) {
  const now = Date.now();
  const id = newInputId(now);
  const rec = { v: 1, id, at: new Date(now).toISOString(), ...fields, text: String(fields?.text ?? "") };
  // Task P30.SS1.SH1.T21: a proof or test window's words are nobody's; every reader knows them by this mark.
  if (temporaryFolder(appHome())) rec.proof = true;
  if (rec.act?.type === "fleetctl") rec.act = { ...rec.act, argv: withInput(rec.act.argv, id) };
  S.writing.set(id, rec);
  // Nothing that can fail or hang runs before this: not the trace, not the backup.
  const firstErr = await writeFirst(rec);
  trace(`keep ${id} (${rec.kind}): ${firstErr ? `the first write failed: ${firstErr}; ` : ""}writing the backup`);
  let backedUp = true;
  try {
    await save(rec, now);
    trace(`keep ${id} (${rec.kind}): in the backup`);
  } catch (e) {
    trace(`keep ${id} (${rec.kind}): the backup could not be written: ${String(e?.message ?? e)}`);
    if (firstErr && !S.states.has(id)) { S.writing.delete(id); throw e; }
    backedUp = false;
  }
  // New views took the line over (takeOver), and the old write answered after all. They type it, so a caller that would
  // type it too hears nothing. Any other goes on: fleetctl and mateline.js know the line by its id and send it once.
  if (S.states.has(id)) return rec.act?.type === "terminal" ? new Promise(() => {}) : id;
  S.writing.delete(id);
  S.states.set(id, { input: rec, delivered: null, kept: null, superseded: null, err: null, copyErr: null, busy: false, backedUp });
  changed();
  copySoon();
  if (!backedUp) loop();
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
  await receipt({ v: 1, receipt: id, step: "delivered", at: s.delivered });
}
/** The box's send failed: the input stays marked and, when it can be sent again, is retried until it lands. */
export function sentFailed(id, err) {
  const s = S.states.get(id);
  if (!s) return;
  if (s.busy === LOST) { // it did not arrive after all, so it goes again
    s.busy = false;
    if (s.superseded === UNSURE) s.superseded = null; // takeOver's mark
  }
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
  await receipt({ v: 1, receipt: id, step: "superseded", err: s.superseded, at: new Date().toISOString() });
}

export const inputState = (id) => S.states.get(id) ?? null;
export const markOf = (id) => {
  const s = S.states.get(id);
  return s && !s.delivered && (s.superseded ?? s.err) === UNSURE ? unsureText : inputMark(s);
};
/** Inputs not yet delivered or not yet kept three times, oldest first; `pred` picks some (by kind, where). */
export function waitingInputs(pred = () => true) {
  return [...S.states.values()].filter((s) => !s.superseded && (!s.delivered || (!s.kept && s.copyErr)) && pred(s.input)).sort((a, b) => a.input.at.localeCompare(b.input.at));
}
/** Inputs that were not delivered and are not tried any more, oldest first; `pred` picks some (task P31.SS1.SH1.T17). */
export function refusedInputs(pred = () => true) {
  return [...S.states.values()].filter((s) => s.superseded && !s.delivered && pred(s.input)).sort((a, b) => a.input.at.localeCompare(b.input.at));
}

/**
 * Task P30.SS1.SH1.T91: the owner's lines typed into a terminal from the chat of one of the spaces `wheres` (a Herdr space's
 * slug), oldest first, as chat lines. They are in no ledger: the backup is their only record, so a chat that lists only
 * what this window sent lost them at every restart (the owner's lines to the First Mate of 25 Dec 17:52 and 18:01). A line
 * whose words went back into the box (superseded) is not listed; a proof window's lines only in a proof window.
 */
const TYPED = { key: null, list: [] };
export function typedLines(wheres) {
  const set = new Set((Array.isArray(wheres) ? wheres : [wheres]).filter(Boolean).map(String));
  const key = `${S.version}|${S.states.size}|${[...set].join("|")}`;
  if (TYPED.key === key) return TYPED.list;
  let proofWindow = false;
  try { proofWindow = Boolean(temporaryFolder(appHome())); } catch {}
  const list = [...S.states.values()]
    // Task P30.SS2.SH1.T13: "*" is every project: the First Mate's conversation lists the lines typed into any agent's terminal.
    // A plain Herdr space has a chat of its own, and its lines are no part of that conversation (task P30.SS1.SH1.T91).
    .filter((s) => s.input?.kind === "terminal" && ((set.has("*") && !isHerdrSlug(s.input.where)) || set.has(String(s.input.where))) && (!s.superseded || s.superseded === UNSURE) && (proofWindow || !s.input.proof))
    .sort((a, b) => String(a.input.at).localeCompare(String(b.input.at)))
    .map(typedLine);
  TYPED.key = key;
  TYPED.list = list;
  return list;
}
const typedLine = (s) => ({ type: "message", from: "ty", to: String(s.input.to ?? "all"), text: String(s.input.text ?? ""), ts: s.input.at, id: `input:${s.input.id}`, input: s.input.id, typed: true,
  // One for the agent on show (chat.js sendTerminal) is typed once and never again by itself (task P30.SS2.SH4.T12).
  ...(s.input.act ? {} : { once: true }),
  // Task P30.SS2.SH4.T7: on screen from the press, with how its sending stands.
  ...(Number.isFinite(Date.parse(s.delivered ?? "")) ? { delivered: s.delivered } : s.delivered ? {} : s.err || s.superseded ? { failed: s.err ?? s.superseded } : { wait: "sending" }) });
/** The owner's lines typed from the chat into the terminal of the agent `to` ({ address, name }), oldest first (task P30.SS2.SH4.T12). */
export function terminalLines(to) {
  return [...S.states.values()]
    .filter((s) => s.input?.kind === "terminal" && s.input.terminal === to.address && s.input.to === to.name && (!s.superseded || s.superseded === UNSURE))
    .sort((a, b) => String(a.input.at).localeCompare(String(b.input.at)))
    .map(typedLine);
}

/**
 * Task P30.SS1.SH1.T132: a layout switch or a mod reload drops the views, and nothing they waited for ever answers (lib.js
 * dropAskedRuns). The loop, the copy and the read of the start stayed "running" for good, so a line not yet delivered
 * waited until the app was started again. The new views take it all over; what still answers the old ones changes nothing.
 */
function takeOver() {
  S.loop = null;
  const waiters = copying?.waiters ?? [];
  copying = null;
  backingUp = null;
  BACKUP = null; // its appends run one at a time, behind one that may never end
  tracing = Promise.resolve();
  for (const w of waiters) w();
  for (const s of S.states.values()) {
    const how = s.input.act?.type;
    if (!how || s.delivered || s.superseded || how === "first-mate") continue; // those are the chat's (mateline.js)
    // fleetctl knows an input by its id, so it goes again. A terminal does not: a line whose send had not ended may be
    // there already, so it is marked and never typed twice, unless that send still says that it failed (sentFailed).
    if (how !== "terminal") s.busy = false;
    else if (s.busy || !(s.err || s.restored)) {
      s.busy = LOST;
      s.err = UNSURE;
      // Task P30.SS2.SH1.T13: marked in the backup too, as mateline.js does: kept in memory only, the line was typed again
      // after a restart of the app. The line stays in the chat (typedLine says it may have arrived).
      sentSuperseded(s.input.id, UNSURE).catch(() => {});
    }
  }
  // Task P30.SS1.SH1.T133: a line whose write had not ended was in no state, so it waited for the next start of the app. It
  // was not sent yet: it stands among the others now, under its own id, and is written into the backup again. One that is
  // never sent again by itself (no `act`) says so.
  for (const [id, input] of S.writing) {
    S.states.set(id, { input, delivered: null, kept: null, superseded: null, err: input.act ? null : "the window changed before it was sent", copyErr: null, busy: false, restored: true, backedUp: false });
  }
  S.writing.clear();
}

/** As the window's views start: reads the backup once, and sends again whatever has not landed. */
export async function startOwnerInputs() {
  takeOver();
  const mine = (S.start = {});
  if (S.started) { changed(); loop(true); return; }
  trace(`start: reading ${backupFolder()}`);
  let all = null;
  try { all = await within(backup().readAll(), WAITS.backup); } catch (e) {
    trace(`start: the backup could not be read: ${String(e?.message ?? e)}`);
  }
  // What only the first write holds: the backup step failed for it, or the window died before it ended.
  const first = await firstOnly();
  if (S.start !== mine) return; // newer views read it themselves
  // Nothing could be read: read again at the next start; said in the trace, never silent.
  if (!all && !first.inputs.length) return;
  S.started = true;
  const have = new Set((all?.inputs ?? []).map((x) => x.id));
  const unsaved = new Set(first.inputs.filter((x) => !have.has(x.id)).map((x) => x.id));
  all = { inputs: [...(all?.inputs ?? []), ...first.inputs.filter((x) => unsaved.has(x.id))], receipts: [...(all?.receipts ?? []), ...first.receipts] };
  for (const s of standing(all.inputs, all.receipts)) {
    if (S.states.has(s.input.id)) continue;
    // Inputs with no way to send them again (typed into a terminal, a dialog that is not a message) and no receipt
    // are kept; they are not re-run.
    if (!s.delivered && !s.input.act) s.delivered = "not re-sent";
    S.states.set(s.input.id, { ...s, err: null, copyErr: null, busy: false, restored: true, backedUp: !unsaved.has(s.input.id) });
  }
  const st = [...S.states.values()];
  trace(`start: ${all.inputs.length} inputs, ${all.receipts.length} receipts in the backup; to send again ${st.filter((s) => !s.delivered && !s.superseded && s.input.act).map((s) => s.input.id).join(" ") || "none"}; not yet kept ${st.filter((s) => !s.kept).length}`);
  changed();
  loop(true);
}

async function firstOnly() {
  const none = { inputs: [], receipts: [] };
  try {
    const r = await within(fleetctlUrgent("local", ["owner-inputs", "first", "--missing", "--dir", backupFolder()], { write: false }), WAITS.first);
    const v = JSON.parse(String(r.out ?? "").trim().split("\n").pop());
    return Array.isArray(v?.inputs) ? { inputs: v.inputs, receipts: v.receipts ?? [] } : none;
  } catch (e) {
    trace(`start: the first writes could not be read: ${String(e?.message ?? e)}`);
    return none;
  }
}

// ---- the copies: `fleetctl owner-inputs keep`
let copying = null;
function copySoon() {
  if (copying) { copying.again = true; return; }
  const mine = (copying = { again: false });
  // Task P30.SS1.SH1.T13: work of no view, so the copy and its receipts never end with the dialog that started them.
  freeTask(async () => {
    try {
      do {
        mine.again = false;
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
            await receipt({ v: 1, receipt: row.id, step: "kept", at: s.kept });
          } else s.copyErr = row.ledger !== "ok" ? `ledger: ${row.ledger}` : `copy: ${row.copy}`;
        }
      } while (mine.again && copying === mine);
    } finally {
      if (copying === mine) {
        copying = null;
        for (const w of mine.waiters ?? []) w();
        if ([...S.states.values()].some((s) => !s.kept)) loop();
      }
      changed();
    }
  }).catch(() => {});
}

// ---- into the backup again, for what only the first write holds; one pass at a time, so no line goes in twice.
let backingUp = null;
function backUp() {
  if (backingUp) return backingUp;
  const run = (async () => {
    for (const s of [...S.states.values()].filter((x) => x.backedUp === false)) {
      try {
        await save(s.input, Date.parse(s.input.at));
        s.backedUp = true;
        trace(`keep ${s.input.id}: in the backup`);
      } catch (e) {
        trace(`keep ${s.input.id}: the backup could not be written: ${String(e?.message ?? e)}`);
      }
    }
  })().finally(() => { if (backingUp === run) backingUp = null; });
  backingUp = run;
  return run;
}

// ---- sending again until it lands
/**
 * Why no try can ever deliver this answer: its project is a test project or no machine lists it any more. "" while one still can,
 * and while the lists are not known (task P30.SS2.SH2.T1: an answer to a made-up project that was gone stood in red for good).
 * The answer itself stays in the backup and the ledger.
 */
async function projectGone(input) {
  const d = input.act?.decision ?? {}, name = d.spacedock ?? d.project ?? input.project;
  let proofWindow = true;
  try { proofWindow = Boolean(temporaryFolder(appHome())); } catch {}
  // In a proof window every project is a test project, and each answer counts.
  if (!proofWindow && temporaryFolder(d.path)) return `${name || "its project"} is a test project in a temporary folder`;
  if (!name) return "";
  return (await projectListed(d.fleet ?? input.fleet ?? "local", name).catch(() => null)) === false ? `the project ${name} is no longer listed on any machine` : "";
}
async function resend(s) {
  const a = s.input.act;
  if (!a) return;
  const mine = (s.busy = {});
  const id = s.input.id;
  try {
    if (a.type === "fleetctl") {
      const r = await fleetctlUrgent("local", a.argv);
      trace(`send again ${id} (${s.input.kind}): ${r.ok ? "delivered" : `not delivered: ${r.err}`}`);
      if (r.ok) await sentOk(id);
      else sentFailed(id, r.err);
    } else if (a.type === "terminal") {
      // A line for an agent of a Herdr space (chat.js sendDirect): typed again once it runs.
      const p = await loadProject(s.input.where), l = p ? liveAgent(p, s.input.to) : null;
      const err = l ? await sendToAgent(p, s.input.to, l, s.input.text) : `${s.input.to} is not running`;
      if (err) sentFailed(id, err); else await sentOk(id);
    } else if (a.type === "decision") {
      const { saveDecision } = await modOf("decisions", () => import("./decisions.js"));
      const err = await saveDecision(a.decision, a.pick, a.text, id);
      trace(`send again ${id} (decision ${a.decision?.id ?? ""}): ${err ? `not delivered: ${err}` : "delivered"}`);
      if (!err) await sentOk(id);
      else if (/already answered/i.test(err)) await sentSuperseded(id, "the decision was already answered");
      else {
        const why = await projectGone(s.input);
        if (why) { trace(`send again ${id}: no more tries: ${why}`); await sentSuperseded(id, why); } else sentFailed(id, err);
      }
    }
  } catch (e) {
    trace(`send again ${id}: ${String(e?.message ?? e)}`);
    sentFailed(id, String(e?.message ?? e));
  } finally {
    if (s.busy === mine) s.busy = false;
  }
}
// A line for a First Mate goes into its terminal, in order and only while it runs: the chat gives it those (mateline.js).
// One the chat types into a terminal is due only once that send failed, or at the next start: a terminal knows no ids, so
// one typed here meanwhile would be there twice (task P30.SS1.SH1.T132).
const dueNow = () => [...S.states.values()].filter((s) => !s.delivered && !s.superseded && s.input.act && s.input.act.type !== "first-mate" && !s.busy && (s.input.act.type !== "terminal" || s.err || s.restored));
/** One pass: every input not yet delivered is sent again, and the copies brought up to date. */
export async function retryNow() {
  await backUp();
  for (const s of dueNow()) if (!s.delivered && !s.busy) await resend(s);
  if ([...S.states.values()].some((s) => !s.kept)) copySoon();
  while (copying) await new Promise((r) => (copying?.waiters ?? (copying.waiters = [])).push(r));
}
// The loop's own pass (task P30.SS1.SH1.T132): the lines first, and no wait for the copies: a copy that does not answer held
// back every line for 90 s. One that runs is left to run.
async function pass(mine) {
  for (const s of dueNow()) {
    if (S.loop !== mine) return;
    mine.at = Date.now();
    if (!s.delivered && !s.busy) await resend(s);
  }
  if (S.loop !== mine) return;
  mine.at = Date.now();
  await backUp();
  if (S.loop === mine && !copying && [...S.states.values()].some((s) => !s.kept)) copySoon();
}
// The wait between two passes; false when none could be had. The timer a view lends needs no program, so the loop goes on
// while fleetctl cannot be started (an upgrade puts it back a moment later); it ended there, and the line waited for the
// next send. With no timer lent the wait runs through fleetctl.
async function waitTurn() {
  const from = Date.now(), t = globalThis.__fvTimer;
  if (t && (!t.alive || t.alive())) {
    let atOnce = true; // a stand-in timer that calls back in the same step is no wait
    const waited = new Promise((r) => { if (!later(RETRY_MS, () => r(!atOnce))) r(false); });
    atOnce = false;
    if (await waited) return true;
  }
  await sleepMs(RETRY_MS);
  return Date.now() - from >= RETRY_MS / 2;
}
// `first`: the window just started, so what was left over is sent at once; otherwise the next try is RETRY_MS away.
// One loop at a time; it ends when nothing waits, or once another has taken its place.
function loop(first = false) {
  if (S.loop) {
    if (Date.now() - S.loop.at < LOOP_LOST_MS) return;
    takeOver();
  }
  const mine = (S.loop = { at: Date.now() });
  freeTask(async () => { // work of no view (task P30.SS1.SH1.T13)
    try {
      if (first) await pass(mine);
      while (S.loop === mine) {
        if (!dueNow().length && ![...S.states.values()].some((s) => !s.kept || s.backedUp === false)) break;
        mine.at = Date.now();
        // No wait to be had: it stops rather than spin; the next send, failure or window start runs it again.
        if (!(await waitTurn())) break;
        if (S.loop === mine) await pass(mine);
      }
    } finally {
      if (S.loop === mine) S.loop = null;
    }
  }).catch(() => {});
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./ownerkeep.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("ownerkeep", SELF_MOD);
