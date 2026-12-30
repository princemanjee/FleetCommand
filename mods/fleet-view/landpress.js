// A Merge press (task P30.SS2.SH5.T14), the same from the Task panel and the Plan page. A Task's check can take
// twenty minutes, so the press runs no merge: `fleetctl land queue` puts the accepted Task on the landing queue and
// returns, and `fleetctl land show` is read until the Task is merged or refused.
import { fleetctlFor } from "./lib.js";

export const LAND_EVERY_MS = 5000;
// Kept on globalThis, so a press is still followed after a reload of the screens.
const PRESSES = (globalThis.__fvLandPresses ??= new Map());
export const resetLandPresses = () => PRESSES.clear();
const keyOf = (p, task) => `${p?.slug ?? ""}/${task}`;
export const landPress = (p, task) => PRESSES.get(keyOf(p, task)) ?? null;

const OPEN = new Set(["sending", "unknown", "queued", "landing", "catching-up"]);
/** A press whose landing is not over: Merge is not pressed again. */
export const stillLanding = (r) => Boolean(r) && OPEN.has(r.state) && !r.stopped;

/** What the screens say of a press. */
export function landWords(r) {
  if (!r) return "";
  if (r.stopped) return "The landing run stopped. Press Merge again to take it up.";
  if (r.state === "sending") return "Handing it to the landing queue…";
  const unread = r.unread ? ` Its state could not be read just now: ${r.unread}` : "";
  if (r.state === "unknown") return `Not known whether it was handed to the landing queue.${unread}`;
  if (r.state === "queued") return `Landing: it waits in the landing queue.${unread}`;
  if (r.state === "landing") return `Landing: it is being checked and merged.${unread}`;
  if (r.state === "catching-up") return `Landing: it waits for a catch-up worker. ${r.reason}${unread}`;
  if (r.state === "landed") return "Merged.";
  if (r.state === "stuck") return r.merged ? `Merged, but the landing stopped at ${r.step}: ${r.reason}` : `Refused: ${r.reason}`;
  if (r.state === "none") return "It is not on the landing queue: nothing is landing.";
  return `Refused: ${r.reason}`;
}
export const landFailed = (r) => Boolean(r) && (r.stopped || r.state === "refused" || r.state === "stuck");

const at = (p) => ({ repo: p.path ?? p.root ?? p.repo });
// Both commands spelled out: one is a read, the other a change.
const show = (p, task) => fleetctlFor(p.fleet, ["land", "show", task], { ...at(p), json: true }, 90000);
const queue = (p, task) => fleetctlFor(p.fleet, ["land", "queue", task], at(p), 90000);

async function read(p, task, rec) {
  const r = await show(p, task);
  if (!r.ok || !r.json?.state) { rec.unread = String(r.err || "no answer"); return; }
  const { state, step, reason, merged, runner_died } = r.json;
  Object.assign(rec, { state, step: step ?? "", reason: String(reason ?? ""), merged: Boolean(merged), stopped: Boolean(runner_died), unread: "" });
}

// Reads again after a while until the landing is over. `changed(cx)` redraws the screen that pressed.
function follow(cx, p, task, rec, changed) {
  if (!stillLanding(rec)) return;
  cx.timer.after(LAND_EVERY_MS, (cx) => cx.spawn(async (cx) => {
    if (PRESSES.get(keyOf(p, task)) !== rec) return; // pressed again meanwhile
    await read(p, task, rec);
    changed(cx);
    follow(cx, p, task, rec, changed);
  }));
}

/** The press: queue the Task, say it is landing, and follow it. Resolves with the press's record. */
export async function pressLand(cx, p, task, changed) {
  const rec = { state: "sending", reason: "", step: "", merged: false, stopped: false, unread: "" };
  PRESSES.set(keyOf(p, task), rec);
  changed(cx);
  const r = await queue(p, task);
  if (r.ok) {
    rec.state = "queued";
    changed(cx);
    await read(p, task, rec);
  } else if (r.error?.kind === "exec_failed") {
    // No answer says nothing of the queue (stopped at its time limit, say): read it, never call it refused.
    rec.state = "unknown";
    await read(p, task, rec);
  } else {
    Object.assign(rec, { state: "refused", reason: String(r.err ?? "") });
  }
  changed(cx);
  follow(cx, p, task, rec, changed);
  return rec;
}
