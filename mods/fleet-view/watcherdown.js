// Task P30.SS1.SH1.T38: this machine's fleet watcher is not running, or was not until just now. Every page says so in its
// header. On 24 Dec 2026 it was down for 2 h 45 min and no page showed it. Read from what the watcher leaves in
// `<fleet home>/watcher/` (src/watch-outage.ts, src/wake-late.ts): five small files, no program is started. With readTextFile, not fs: the
// app's fs reads only inside the user's home folder, and a fleet home may be outside it. Other machines' watchers are not
// this one's to judge: their row on Machines says how old their values are.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { shared, readTextFile } from "herdr";
import { T } from "./tokens.js";
import { demo, fleetHome, primeFleetHome, claimJob, repeat, iconEl, setSharedIf, fmtDate, fmtTime, parseJson, WARN, BAD } from "./lib.js";

export const LOOK_EVERY = 10000;
/** A watcher writes its time every 10 s; a slow pass can hold that up, and a restart takes seconds. */
export const DOWN_AFTER = 90000;
/** How long a page says that the watcher is back, and the shortest time down it says it of. */
export const BACK_FOR = 15 * 60000;
export const BACK_MIN = 2 * 60000;

/** A time down in words, as src/watch-outage.ts says it. */
export function downFor(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  return h % 24 ? `${Math.floor(h / 24)} days ${h % 24} h` : `${Math.floor(h / 24)} days`;
}

/**
 * What to say of the watcher: { kind: "down" | "stopped" | "back", text } or null. `beat`: its last sign of life (ms, null
 * when there is none), `stopped` and `ended`: when it was stopped by hand or ended by itself, `outage`: the last time down.
 * A machine where no watcher ever ran says nothing.
 */
export function watcherNote({ beat = null, stopped = null, ended = null, outage = null } = {}, now = Date.now()) {
  const at = (ms) => { const d = new Date(ms); return d.toDateString() === new Date(now).toDateString() ? fmtTime(d.toISOString()) : fmtDate(d.toISOString()); };
  if (stopped != null)
    return { kind: "stopped", text: `The fleet watcher on this machine was stopped by hand at ${at(stopped)}. It stays stopped until you start it: fleetctl watch --terminal` };
  if (beat == null && ended == null) return null;
  const last = Math.max(beat ?? 0, ended ?? 0);
  if (now - last > DOWN_AFTER)
    return { kind: "down", text: `The fleet watcher on this machine has not run since ${at(last)} (${downFor(now - last)}). Until it runs again, stopped agents here are not resumed and other machines see nothing new from this one. It is normally started again within a minute; if this stays, run: fleetctl watch --terminal` };
  const from = Date.parse(outage?.from), to = Date.parse(outage?.to);
  if (outage?.ms >= BACK_MIN && now - to < BACK_FOR)
    return { kind: "back", text: `The fleet watcher on this machine is running again. It was not running for ${downFor(outage.ms)} (${at(from)} to ${at(to)}).` };
  return null;
}

/**
 * Task P30.SS1.SH1.T66: alerts for the First Mate that have waited on this machine for more than 10 minutes, for the bar:
 * { text, tip } or null. `w` is what the watcher wrote in `watcher/wakes.json` (src/wake-late.ts).
 */
export function wakesNote(w, now = Date.now()) {
  if (!(w?.late > 0)) return null;
  const oldest = Date.parse(w.oldest), n = Number(w.waiting) || w.late;
  const since = Number.isFinite(oldest) ? ` for ${downFor(now - oldest)}` : "";
  return { text: `${n} alert${n === 1 ? "" : "s"} waiting${since}`,
    tip: `The First Mate has not been told of ${n} alert${n === 1 ? "" : "s"} on this machine${since}.${w.why ? `\nWhy: ${w.why}.` : ""}\nThey are kept and tried again. To see them: fleetctl wake ls` };
}

/**
 * Task P30.SS1.SH1.T95: what to say of a First Mate whose program was lost, from `<fleet home>/watcher/first-mate.json`
 * (src/first-mate-back.ts): { kind: "starting" | "back" | "failed" | "held", text } or null.
 */
export function firstMateNote(r, now = Date.now()) {
  const lost = Date.parse(r?.lost), back = Date.parse(r?.back);
  if (!Number.isFinite(lost)) return null;
  const at = (ms) => { const d = new Date(ms); return d.toDateString() === new Date(now).toDateString() ? fmtTime(d.toISOString()) : fmtDate(d.toISOString()); };
  const seen = `The First Mate on this machine stopped (a crash or a restart, seen at ${at(lost)})`;
  if (r.state === "starting") return { kind: "starting", text: `${seen}. It is being started again${r.how === "fresh" ? "" : " in the same conversation"}.` };
  if (r.state === "back") {
    if (!(now - back < BACK_FOR)) return null;
    return { kind: "back", text: `${seen} and was started again at ${at(back)}, ${r.how === "fresh" ? "in a new conversation: there was no earlier one to go on with" : "in the same conversation"}.` };
  }
  if (r.state === "failed") return { kind: "failed", text: `${seen} and could not be started again: ${r.why ?? "no reason was given"}. To start it yourself, run: fleetctl hq` };
  // One that a person starts by hand is seen running within seconds.
  if (r.state === "held" && now - lost > DOWN_AFTER) return { kind: "held", text: `${seen} and was not started again: ${r.why ?? "its terminal is in use"}. End that program and the First Mate is started again by itself.` };
  return null;
}

async function look() {
  await primeFleetHome();
  const dir = `${fleetHome()}/watcher`;
  const json = async (name) => parseJson((await readTextFile(`${dir}/${name}`).catch(() => null)) ?? "") ?? null;
  const time = (v) => { const ms = Date.parse(v?.at); return Number.isFinite(ms) ? ms : null; };
  return { beat: time(await json("beat.json")), stopped: time(await json("stopped.json")), ended: time(await json("ended.json")), outage: await json("outage.json"), wakes: await json("wakes.json"), mate: await json("first-mate.json") };
}

/** Looks every LOOK_EVERY ms, from the status role; the pages draw again only when what they say changes. */
export function startWatcherLook(cx) {
  const alive = claimJob("watcher-look");
  let busy = false;
  const tick = (cx) => {
    if (busy || !alive()) return;
    busy = true;
    cx.spawn(async () => {
      try {
        const seen = await look();
        setSharedIf("mp.watcher", watcherNote(seen));
        setSharedIf("mp.wakes", wakesNote(seen.wakes));
        setSharedIf("mp.firstmate-back", firstMateNote(seen.mate));
      } catch {}
      busy = false;
    });
  };
  cx.timer.after(2000, (cx) => tick(cx));
  repeat(cx, LOOK_EVERY, (cx) => tick(cx), alive);
}

/** The notice over every page, or null while the watcher runs. */
export function watcherBanner(t) { return banner(t, "mp-watcher-down", shared("mp.watcher")); }

/** The notice that the First Mate stopped, is back or could not be started; null when there is nothing to say. */
export function firstMateBanner(t) { return banner(t, "mp-firstmate-back", shared("mp.firstmate-back")); }

function banner(t, id, n) {
  if (demo() || !n?.text) return null;
  const color = ["down", "failed", "held"].includes(n.kind) ? BAD : WARN;
  return h_flex().id(id).gap(10).items_start().px(T.pad.card).py(6).rounded(T.r.panel)
    .bg(t.surface).border_1().border_color(color)
    .child(div().flex_none().pt(1).child(iconEl("alert", color, 14)))
    .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(n.text));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./watcherdown.js";
import { registerMod } from "./modreg.js";
registerMod("watcherdown", SELF_MOD);
