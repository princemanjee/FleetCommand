// A Merge press (task P30.SS2.SH5.T14), the same from the Task panel and the Plan page. A Task's check can take
// twenty minutes, so the press runs no merge: `fleetctl land queue` puts the accepted Task on the landing queue and
// returns, and `fleetctl land show` is read until the Task is merged or refused. The reading is done by each view's
// own repeating look (landTick), for the Task on show and every press still open, so it holds no timer of its own: a
// reload of the screens takes it up again, and a landing pressed elsewhere is seen too.
import { fleetctlFor, forgetMerged } from "./lib.js";
// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./landpress.js";
import { registerMod } from "./modreg.js";
registerMod("landpress", SELF_MOD);

export const LAND_EVERY_MS = 5000; // while it lands
export const LAND_IDLE_MS = 30000; // a Task on show with nothing landing
// A call's 90 s and some: past it, a read or a send was left by a build that went away and is not waited for.
export const LAND_LOST_MS = 120000;
// Kept on globalThis, so a press is still followed after a reload of the screens.
const PRESSES = (globalThis.__fvLandPresses ??= new Map());
const SHOWN = (globalThis.__fvLandShown ??= new Map()); // screen -> the Task it has on show
export const resetLandPresses = () => { PRESSES.clear(); SHOWN.clear(); };
export const forgetShown = (screen) => { SHOWN.delete(screen); };
const keyOf = (p, task) => `${p?.slug ?? ""}/${task}`;
export const landPress = (p, task) => PRESSES.get(keyOf(p, task)) ?? null;
// What a record stands for: a new status or accept makes an ended record old.
const markOf = (x) => `${x.status}|${x.accepted?.at ?? x.accepted ?? ""}`;

const OPEN = new Set(["sending", "unknown", "queued", "landing", "catching-up"]);
/** A press whose landing is not over: Merge is not pressed again. */
export const stillLanding = (r) => Boolean(r) && OPEN.has(r.state) && !r.stopped;
// Read every few seconds: it lands, or it stopped and may be taken up again.
const busy = (r) => stillLanding(r) || Boolean(r.stopped) || r.state === "unstarted";

/** What the screens say of a Task's landing; "" for nothing to say. */
export function landWords(r) {
  if (!r) return "";
  if (!r.pressed && (r.state === "none" || r.state === "unknown")) return "";
  if (r.stopped) return "The landing run stopped. Press Merge again to take it up.";
  if (r.state === "sending") return "Handing it to the landing queue…";
  const unread = r.unread ? ` Its state could not be read just now: ${r.unread}` : "";
  if (r.state === "unknown") return `Not known whether it was handed to the landing queue.${unread}`;
  if (r.state === "queued") return `Landing: it waits in the landing queue.${unread}`;
  if (r.state === "landing") return `Landing: it is being checked and merged.${unread}`;
  if (r.state === "catching-up") return `Landing: it waits for a catch-up worker. ${r.reason}${unread}`;
  if (r.state === "landed") return "Merged.";
  if (r.state === "unstarted") return `Not landing: ${r.reason}`;
  if (r.state === "stuck") return r.merged ? `Merged, but the landing stopped at ${r.step}: ${r.reason}` : `Refused: ${r.reason}`;
  if (r.state === "none") return "It is not on the landing queue: nothing is landing.";
  return `Refused: ${r.reason}`;
}
export const landFailed = (r) => Boolean(r) && (r.stopped || r.state === "refused" || r.state === "stuck" || r.state === "unstarted");

const at = (p) => ({ repo: p.path ?? p.root ?? p.repo });
// Both commands spelled out: one is a read, the other a change.
const show = (p, task) => fleetctlFor(p.fleet, ["land", "show", task], { ...at(p), json: true }, 90000);
const queue = (p, task) => fleetctlFor(p.fleet, ["land", "queue", task], at(p), 90000);

const seen = (r) => [r.state, r.step, r.reason, r.merged, r.stopped, r.unread].join("|");
const record = (p, x, more) => ({ p, task: x.id, mark: markOf(x), state: "none", reason: "", step: "", merged: false, stopped: false, unread: "", pressed: false, told: false, at: 0, ...more });

// One read of `land show`. Says in `rec.ended` that a landing seen open is now over.
async function read(rec) {
  const was = busy(rec) && rec.state !== "unstarted";
  rec.reading ||= Date.now(); // when it began
  const r = await show(rec.p, rec.task);
  rec.reading = 0;
  rec.at = Date.now();
  if (!r.ok || !r.json?.state) { rec.unread = String(r.err || "no answer"); return; }
  const { state, step, reason, merged, runner_died } = r.json;
  rec.unread = "";
  // No run was started for it, so it does not say it waits until something takes it up.
  if (rec.state === "unstarted" && state === "queued") return;
  // A refusal's reason stays, unless the Task is seen landing or landed after all.
  if (rec.state === "refused" && (state === "none" || state === "stuck")) return;
  Object.assign(rec, { state, step: step ?? "", reason: String(reason ?? ""), merged: Boolean(merged), stopped: Boolean(runner_died) });
  // Open again: its end is still to be said. A run called stopped is no end (a new one may not hold the lock yet).
  if (stillLanding(rec)) rec.ended = rec.told = false;
  if (was && (state === "landed" || state === "stuck")) rec.ended = true;
}

function say(cx, rec, ended) {
  if (!rec.ended || rec.told || !ended) return;
  rec.told = true;
  ended(cx, rec);
}

/** A screen's draw: the Task it has on show. Its record, unless the Task has moved on from it. */
export function seeLand(screen, p, x) {
  SHOWN.set(screen, { p, x });
  const key = keyOf(p, x.id);
  const rec = PRESSES.get(key);
  if (!rec) return null;
  rec.p = p;
  const mark = markOf(x);
  if (rec.mark !== mark) {
    // Landing turns the Task done: that is no reason to drop what it says.
    const same = busy(rec) || (rec.state === "landed" && x.status === "done");
    rec.mark = mark;
    if (!same) { PRESSES.delete(key); return null; }
  }
  return rec;
}

/** A view's repeating look: reads what is due, redraws with `changed(cx)` and says a landing's end with `ended`. */
export function landTick(screen, cx, changed, ended, now = Date.now()) {
  const due = new Set();
  const shown = SHOWN.get(screen);
  if (shown) {
    const { p, x } = shown;
    const key = keyOf(p, x.id);
    // Only an accepted Task can be landing.
    if (!PRESSES.has(key) && x.accepted && x.status !== "done") PRESSES.set(key, record(p, x));
    const rec = PRESSES.get(key);
    if (rec && now - rec.at >= (busy(rec) || rec.unread ? LAND_EVERY_MS : LAND_IDLE_MS)) due.add(rec);
  }
  for (const rec of PRESSES.values()) if (busy(rec) && now - rec.at >= LAND_EVERY_MS) due.add(rec);
  for (const rec of due) {
    if (rec.reading && now - rec.reading < LAND_LOST_MS) continue;
    // The next read must not join the lost one, which the calls in flight still hold.
    if (rec.reading) forgetMerged(["land", "show", rec.task]);
    if (rec.state === "sending") {
      if (now - rec.sent < LAND_LOST_MS) continue;
      rec.state = "unknown"; // the press's answer will not come: read where the Task stands
    }
    rec.reading = now;
    cx.spawn(async (cx) => {
      const before = seen(rec);
      await read(rec);
      if (PRESSES.get(keyOf(rec.p, rec.task)) !== rec) return; // pressed again meanwhile
      say(cx, rec, ended);
      if (seen(rec) !== before) changed(cx);
    });
  }
}

/** The press: queue the Task and say where it stands. Resolves with the Task's record. */
export async function pressLand(cx, p, x, changed, ended) {
  const rec = record(p, x, { state: "sending", pressed: true, sent: Date.now() });
  PRESSES.set(keyOf(p, x.id), rec);
  changed(cx);
  const r = await queue(p, x.id);
  const failed = String(r.err ?? "");
  if (r.ok) {
    rec.state = "queued";
    changed(cx);
    await read(rec);
  } else if (r.error?.kind === "exec_failed") {
    // No answer says nothing of the queue (stopped at its time limit, say): read it, never call it refused.
    rec.state = "unknown";
    await read(rec);
  } else if (/no landing run could be started/.test(failed)) {
    Object.assign(rec, { state: "unstarted", reason: failed, ended: true });
  } else {
    Object.assign(rec, { state: "refused", reason: failed, ended: true });
  }
  // A press that ends at once has been watched all along.
  if (rec.state === "landed" || rec.state === "stuck") rec.ended = true;
  say(cx, rec, ended);
  changed(cx);
  return rec;
}
