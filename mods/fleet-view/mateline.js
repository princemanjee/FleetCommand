// The owner's lines to a First Mate, kept until it has them (task P30.SS1.SH1.T96).
//
// On 25 Dec 2026 three of them were typed into the bare shell that stood where the First Mate had been, and were marked
// as delivered. Now a line is typed only where an agent runs (lib.js agentInTerminal). Until it has it, the line is kept
// in the owner-input backup (ownerkeep.js), so a restart of the window loses none, and the chat gives the kept lines one
// after the other, oldest first, when the First Mate is back. A line is never sent beside another one: two programs
// that type at the same time come out in any order.
//
// Task P31.SS1.SH1.T17: a line is kept only on the machine its First Mate comes back to (`act.here`). Any other goes to the
// machine that has one, or is refused at once (refuseMateLine): the chat says that it was not delivered, and it is never sent
// again by itself. On 30 Dec 2026 an approval was kept on a machine that has no First Mate, "until he is back".
import { keepInput, waitingInputs, refusedInputs, inputState, sentSuperseded } from "./ownerkeep.js";
import { later, localLine, toast, FIRST_MATE, UNSURE } from "./lib.js";

/** How a line kept for a First Mate is sent again: by the chat, into its terminal (ownerkeep.js leaves these alone). */
export const MATE_ACT = "first-mate";
/** A line the core holds this long (someone types in that terminal) no longer holds up the ones after it. With no view to time it, it does. */
export const HOLD_MS = 90000;

const Q = (globalThis.__fvMateLines ??= { keeping: new Set(), running: new Map() });
/**
 * The window's views on show: each set of them lends a timer of its own (lib.js lendTimer). Task P30.SS1.SH1.T133: a layout
 * switch or a mod reload drops the views, and nothing they waited for ever answers. The run, the write and the send of a
 * line carry the views they are of; once other views are there, those take over (takeOver, giveMateLines).
 */
const views = () => globalThis.__fvTimer ?? null;
/**
 * Whose queue a line is in: the machine of the First Mate it is for (null: this one), or the Orchestrator's own (task
 * P30.SS2.SH4.T7): a line for the one never waits behind a line for the other.
 */
export const ORCHESTRATOR_LANE = "orchestrator:";
export const laneOf = (to, machine = null) => (String(to ?? "").toLowerCase() === "orchestrator" ? `${ORCHESTRATOR_LANE}${machine ?? ""}` : machine ?? null);
/** Whose lane it is: { role, machine }, as lib.js liveFirstMate and reachMate take it. */
export const laneMate = (lane) => (String(lane ?? "").startsWith(ORCHESTRATOR_LANE) ? { role: "orchestrator", machine: lane.slice(ORCHESTRATOR_LANE.length) || null } : { machine: lane ?? null });
const machineOf = (input) => laneOf(input?.to, input?.machine);

/**
 * Keeps a line for the First Mate on `machine` (null: this one): keepInput, with its place in the order held meanwhile. `here`:
 * whether it may wait on this machine for that First Mate; `answers`: the message it answers, { id, from, ts, text }.
 */
export function keepMateLine({ machine = null, context = null, here = !machine, answers = null, ...fields }) {
  const k = { at: Date.now(), machine: laneOf(fields.to, machine), views: views() };
  k.done = keepInput({ kind: "first-mate", machine, ...fields, act: { type: MATE_ACT, context, here: Boolean(here), ...(answers ? { answers } : {}) } });
  Q.keeping.add(k);
  const over = () => Q.keeping.delete(k);
  k.done.then(over, over);
  return k.done;
}

const waiting = (machine) => waitingInputs((x) => x.act?.type === MATE_ACT && (machine === undefined || machineOf(x) === machine)).filter((s) => !s.delivered);

// What dropped views left (task P30.SS1.SH1.T133). A write of theirs holds back no line: ownerkeep.js takes over the line
// itself. A line they were sending may be in its terminal already, and a terminal knows no ids: it is marked, also for the
// next start of the app, and never typed twice. Only one that the chat still shows as "away" was not typed yet: chat.js
// says "sending" as soon as an agent is found there, before it types.
function takeOver() {
  const now = views();
  for (const k of Q.keeping) if (k.views !== now) Q.keeping.delete(k);
  for (const s of waiting()) {
    if (!s.busy || s.busy.views === now) continue;
    s.busy = false;
    const line = localLine(`fm:${s.input.to ?? FIRST_MATE}`, s.input.id);
    if (line?.wait === "away") continue;
    if (line) Object.assign(line, { wait: null, failed: UNSURE, once: true });
    sentSuperseded(s.input.id, UNSURE);
  }
}

const OLD = "it was kept on this machine until a First Mate would run here. It is not sent any more; send it again if it still counts";
const CUT = "the window closed before it was sent. Send it again if it still counts";
/** Marks a kept line as not delivered, in the chat and in the backup, for good: nothing sends it again. Its words stay. */
export function refuseMateLine(s, why) {
  const line = localLine(`fm:${s.input.to ?? FIRST_MATE}`, s.input.id);
  if (line) Object.assign(line, { wait: null, waitWhy: null, failed: String(why), once: true });
  sentSuperseded(s.input.id, why);
}
/** The lines that were refused, or may have arrived, oldest first: the chat shows them after a restart too, with why. */
export const refusedMateLines = () => refusedInputs((x) => x.act?.type === MATE_ACT);

// Task P31.SS1.SH1.T17: what waits though nothing will ever take it. A line of before this Task does not say where it may wait
// (no `here`), and one for another machine was cut off by the end of the window: sent now, either would come as if new.
function refuseLeft() {
  const left = waiting().filter((s) => !s.busy && (typeof s.input.act.here !== "boolean" || (!s.input.act.here && s.restored)));
  if (!left.length) return;
  for (const s of left) refuseMateLine(s, typeof s.input.act.here === "boolean" ? CUT : OLD);
  if (left.length === 1) toast("A line of yours was never delivered", "It is marked in the First Mate's chat, at the time you wrote it. It is not sent again by itself.", "error");
  else toast(`${left.length} lines of yours were never delivered`, "They are marked in the First Mate's chat, at the time you wrote them. They are not sent again by themselves.", "error");
}

/** The kept lines no First Mate has yet, oldest first; with `machine`, those for that one. The chat asks every 3 s. */
export function mateLines(machine = undefined) {
  takeOver();
  refuseLeft();
  return waiting(machine);
}

/**
 * Gives the First Mate on `machine` its kept lines, oldest first, with `send(state)` -> { ok }: the first one that does
 * not reach it stops the rest, which wait behind it. One run at a time per machine; a call meanwhile joins it. A run of
 * dropped views is not joined: the new one takes its place, and the old one, should it still answer, sends nothing more.
 */
export function giveMateLines(machine, send, hold = HOLD_MS) {
  const going = Q.running.get(machine);
  if (going?.run && going.views === views()) return going.run;
  const mine = { views: views() };
  Q.running.set(machine, mine);
  mine.run = (async () => {
    await null; // the run is known before it does anything
    try {
      while (Q.running.get(machine) === mine) {
        const next = mateLines(machine).find((s) => !s.busy);
        // One pressed before it is still being written to the backup: that one goes first.
        const before = [...Q.keeping].filter((k) => k.machine === machine && (!next || k.at <= Date.parse(next.input.at)));
        if (before.length) { await Promise.allSettled(before.map((k) => k.done)); continue; }
        if (!next) return;
        const known = new Set(mateLines(machine).map((s) => s.input.id));
        const sending = (next.busy = { views: mine.views });
        const sent = Promise.resolve().then(() => send(next)).catch(() => ({ ok: false })).finally(() => { if (next.busy === sending) next.busy = false; });
        const r = await Promise.race([sent, new Promise((r) => { later(hold, () => r({ ok: true, held: true })); })]);
        // A line kept while this send was failing joined this run, and nobody has said yet why it waits: one more look, the
        // oldest line first as ever. Only a new line asks for it, so the run ends while the First Mate stays away.
        if (!r?.ok && mateLines(machine).some((s) => !known.has(s.input.id))) continue;
        const now = inputState(next.input.id);
        // A refused line holds up none: the next one is looked at, and refused or sent, on its own.
        if (!r?.ok || (!r.held && !now?.delivered && !now?.superseded)) return;
      }
    } finally {
      if (Q.running.get(machine) === mine) Q.running.delete(machine);
    }
  })();
  return mine.run;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./mateline.js";
import { registerMod } from "./modreg.js";
registerMod("mateline", SELF_MOD);
