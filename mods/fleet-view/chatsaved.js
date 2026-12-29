// The chat's last list, saved on disk (task P10.SS1.SH1.T176; the live store's D10: "The last values the window saved
// on disk, marked 'as of', replaced as soon as the store answers"). The owner, 19 Dec 15:54: "chat window is empty
// AGAIN.. when are we going to have apermenant fix for this??". When the window starts it knows no spacedock yet (that
// list comes from fleetctl, slow when the machine is busy), so it had nothing to draw. Now the chat saves what it
// shows, with the copy's folder, and a restarted window draws that at once, marked "as of <time>", then reads the
// copy's chat file (lib.js readChatFile) itself, then the whole conversation as before.
//
// Written under the mod's own folder (`<app home>/mods/fleet-view/.gen/chat-last/<slug>.json`): mods write only there.
import { appHome, readTextFile, shared, setShared } from "herdr";
import * as fs from "./safefs.js";

/** The lines kept per project: the chat lists 300 at most (chat.js SHOW). */
export const SAVED_MAX = 400;
/** The saved file stays under this many characters: under the app's 1 MiB read even at 3 bytes a character. */
export const SAVED_BYTES = 320 * 1024;
/** The shared-store copy: the newest lines of the main chat only, at most this many and about this many characters. */
export const SHARED_KEY = "mp.chatLast";
export const SHARED_MAX = 100;
const SHARED_CHARS = 48 * 1024;

// The main chat's lines (chat.js mainLine: the owner's and the main voices'), newest SHARED_MAX, about SHARED_CHARS.
function tailFor(list, voices) {
  const v = new Set(voices);
  const main = list.filter((e) => e.from === "ty" || v.has(e.from) || e.answers != null).slice(-SHARED_MAX);
  let size = 0;
  let from = main.length;
  while (from > 0 && size + JSON.stringify(main[from - 1]).length <= SHARED_CHARS) size += JSON.stringify(main[--from]).length;
  return main.slice(from);
}

/** The shared-store copy for `slug`, or null: the same shape as readSavedChat's. Read at once, no file read. */
export function sharedSaved(slug) {
  try {
    const s = shared(SHARED_KEY);
    if (!s || savedKey(s.slug) !== savedKey(slug) || !Array.isArray(s.events) || !s.events.length || typeof s.at !== "string") return null;
    return { at: s.at, slug, path: typeof s.path === "string" ? s.path : null, fleet: s.fleet ?? null, voices: Array.isArray(s.voices) ? s.voices : [], events: s.events };
  } catch {
    return null;
  }
}
const MAINSET = new Set(["ty", "first-mate", "director", "orchestrator"]);
// Task P30.SS2.SH1.T13: a voice is the same whatever its case ("Orchestrator", as chat.js sameName reads it): its lines were
// counted among the others' and the oldest of them dropped from the saved list first.
const MAIN = { has: (from) => MAINSET.has(String(from ?? "").toLowerCase()) };
const CHAT_TYPES =new Set(["message", "task", "approval"]);

const genDir = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/chat-last`;
/**
 * One name per project however the view spells it: "FleetCommand" and "local:FleetCommand" are the same copy. The
 * window renames the first to the second once its spacedocks are read, and a restart then looked under the new name
 * for what the first start saved under the old (the PC, 19 Dec: start 2 of 6 drew nothing saved).
 */
export function savedKey(slug) {
  const s = String(slug ?? "");
  const i = s.indexOf(":");
  return i <= 0 ? `local:${s}` : s;
}
export const savedFile = (slug) => `${genDir()}/${savedKey(slug).replace(/[^A-Za-z0-9._-]/g, "_")}.json`;

/**
 * The lines worth keeping: the chat's own kinds (an approval's answer too: it closes the ask), the newest SAVED_MAX. The main
 * chat's voices come first, in three quarters of the room: one machine's reports filled the list, and the lines written on the
 * other machines were in no saved one (task P30.SS1.SH1.T96).
 */
export function savedList(events, max = SAVED_MAX) {
  let keep = (Array.isArray(events) ? events : []).filter((e) => e && (CHAT_TYPES.has(e.type) || e.answers != null));
  if (keep.length > max) {
    const main = keep.filter((e) => MAIN.has(e.from)), rest = keep.filter((e) => !MAIN.has(e.from));
    const n = Math.min(main.length, Math.max(Math.floor(max * 0.75), max - rest.length));
    const kept = new Set([...main.slice(main.length - n), ...rest.slice(Math.max(0, rest.length - (max - n)))]);
    keep = keep.filter((e) => kept.has(e));
  }
  return keep.map(({ src: _src, ...e }) => e);
}

// What was saved last per slug (its newest line and count), so a reload that changed nothing writes nothing.
const LAST = (globalThis.__fvChatSaved ??= new Map());
// Every line counts: with only the length and the newest line, lines of another machine that came in between were never saved
// (task P30.SS1.SH1.T96).
export function sig(list) {
  let h = 0;
  for (const e of list) for (const c of `${e.id ?? e.text}|${e.ts}`) h = (Math.imul(h, 31) + c.charCodeAt(0)) | 0;
  return `${list.length}|${h}`;
}

/**
 * Save the list the chat shows for `slug`. `path` and `fleet`: the copy whose chat file a restarted window reads;
 * `voices`: the names the main chat lists (chat.js mainVoices) before the project is known again.
 */
export async function saveChat(slug, { path = null, fleet = null, voices = [], events = [] } = {}, now = new Date()) {
  if (!slug) return false;
  const list = savedList(events);
  if (!list.length) return false;
  const s = `${path}|${fleet}|${[...voices].join(",")}|${sig(list)}`;
  if (LAST.get(savedKey(slug)) === s) return false;
  // Kept under the app's 1 MiB read (readTextFile): the oldest lines go first.
  let body = "";
  for (let from = 0; from < list.length; from += Math.max(1, Math.ceil((list.length - from) / 4))) {
    body = JSON.stringify({ v: 1, at: now.toISOString(), slug, path, fleet, voices: [...voices], events: list.slice(from) });
    if (body.length < SAVED_BYTES) break;
  }
  if (body.length >= SAVED_BYTES) return false;
  // The newest lines also go in the window's shared store, which the app reads from disk before the first frame: a
  // restarted chat draws them in its first frame (a file read at start waits behind every other read of the window).
  try {
    setShared(SHARED_KEY, { slug, at: now.toISOString(), path, fleet, voices: [...voices], events: tailFor(list, voices) });
  } catch {}
  try {
    await fs.mkdir(genDir(), { recursive: true }).catch(() => {});
    await fs.writeFile(savedFile(slug), body);
    LAST.set(savedKey(slug), s);
    return true;
  } catch {
    return false;
  }
}

/** What was saved for `slug`, or null: { at, slug, path, fleet, voices, events }. */
export async function readSavedChat(slug) {
  if (!slug) return null;
  try {
    // readTextFile, not fs: the app's fs reads only inside the home folder, and an app home may be outside it.
    const o = JSON.parse((await readTextFile(savedFile(slug))) ?? "null");
    if (!o || !Array.isArray(o.events) || typeof o.at !== "string") return null;
    return { at: o.at, slug: o.slug ?? slug, path: typeof o.path === "string" ? o.path : null, fleet: o.fleet ?? null, voices: Array.isArray(o.voices) ? o.voices : [], events: o.events };
  } catch {
    return null;
  }
}

/** "as of 15:54" (today) or "as of 18 Dec 15:54": the header's mark over a saved list. */
export function asOfText(at, now = new Date()) {
  const d = new Date(at ?? NaN); // no time is no date: null read as 1 January 1970
  if (Number.isNaN(d.getTime())) return "as of earlier";
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return `as of ${hm}`;
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
  return `as of ${d.getDate()} ${mon} ${hm}`;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./chatsaved.js";
import { registerMod } from "./modreg.js";
registerMod("chatsaved", SELF_MOD);
