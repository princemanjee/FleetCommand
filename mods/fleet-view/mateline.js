// The owner's lines to a First Mate, kept until it has them (task P30.SS1.SH1.T96).
//
// On 25 Dec 2026 three of them were typed into the bare shell that stood where the First Mate had been, and were marked
// as delivered. Now a line is typed only where an agent runs (lib.js agentInTerminal). Until it has it, the line is kept
// in the owner-input backup (ownerkeep.js), so a restart of the window loses none, and the chat gives the kept lines one
// after the other, oldest first, when the First Mate is back. A line is never sent beside another one: two programs
// that type at the same time come out in any order.
import { keepInput, waitingInputs, inputState } from "./ownerkeep.js";
import { later } from "./lib.js";

/** How a line kept for a First Mate is sent again: by the chat, into its terminal (ownerkeep.js leaves these alone). */
export const MATE_ACT = "first-mate";
/** A line the core holds this long (someone types in that terminal) no longer holds up the ones after it. With no view to time it, it does. */
export const HOLD_MS = 90000;

const Q = (globalThis.__fvMateLines ??= { keeping: new Set(), running: new Map() });
/**
 * Whose queue a line is in: the machine of the First Mate it is for (null: this one), or the Orchestrator's own (task
 * P30.SS2.SH4.T7): a line for the one never waits behind a line for the other.
 */
export const ORCHESTRATOR_LANE = "orchestrator:";
export const laneOf = (to, machine = null) => (String(to ?? "").toLowerCase() === "orchestrator" ? ORCHESTRATOR_LANE : machine ?? null);
const machineOf = (input) => laneOf(input?.to, input?.machine);

/** Keeps a line for the First Mate on `machine` (null: this one): keepInput, with its place in the order held meanwhile. */
export function keepMateLine({ machine = null, context = null, ...fields }) {
  const k = { at: Date.now(), machine: laneOf(fields.to, machine) };
  k.done = keepInput({ kind: "first-mate", machine, ...fields, act: { type: MATE_ACT, context } });
  Q.keeping.add(k);
  const over = () => Q.keeping.delete(k);
  k.done.then(over, over);
  return k.done;
}

/** The kept lines no First Mate has yet, oldest first; with `machine`, those for that one. */
export function mateLines(machine = undefined) {
  return waitingInputs((x) => x.act?.type === MATE_ACT && (machine === undefined || machineOf(x) === machine)).filter((s) => !s.delivered);
}

/**
 * Gives the First Mate on `machine` its kept lines, oldest first, with `send(state)` -> { ok }: the first one that does
 * not reach it stops the rest, which wait behind it. One run at a time per machine; a call meanwhile joins it.
 */
export function giveMateLines(machine, send, hold = HOLD_MS) {
  const going = Q.running.get(machine);
  if (going) return going;
  const run = (async () => {
    await null; // the run is known before it does anything
    try {
      for (;;) {
        const next = mateLines(machine).find((s) => !s.busy);
        // One pressed before it is still being written to the backup: that one goes first.
        const before = [...Q.keeping].filter((k) => k.machine === machine && (!next || k.at <= Date.parse(next.input.at)));
        if (before.length) { await Promise.allSettled(before.map((k) => k.done)); continue; }
        if (!next) return;
        const known = new Set(mateLines(machine).map((s) => s.input.id));
        next.busy = true;
        const sent = Promise.resolve().then(() => send(next)).catch(() => ({ ok: false })).finally(() => { next.busy = false; });
        const r = await Promise.race([sent, new Promise((r) => { later(hold, () => r({ ok: true, held: true })); })]);
        // A line kept while this send was failing joined this run, and nobody has said yet why it waits: one more look, the
        // oldest line first as ever. Only a new line asks for it, so the run ends while the First Mate stays away.
        if (!r?.ok && mateLines(machine).some((s) => !known.has(s.input.id))) continue;
        if (!r?.ok || (!r.held && !inputState(next.input.id)?.delivered)) return;
      }
    } finally {
      Q.running.delete(machine);
    }
  })();
  Q.running.set(machine, run);
  return run;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./mateline.js";
import { registerMod } from "./modreg.js";
registerMod("mateline", SELF_MOD);
