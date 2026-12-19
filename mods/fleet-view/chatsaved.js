// The chat's last list, saved on disk (task P10.SS1.SH1.T176; the live store's D10: "The last values the window saved
// on disk, marked 'as of', replaced as soon as the store answers"). The owner, 19 Dec 15:54: "chat window is empty
// AGAIN.. when are we going to have apermenant fix for this??". When the window starts it knows no spacedock yet (that
// list comes from fleetctl, slow when the machine is busy), so it had nothing to draw. Now the chat saves what it
// shows, with the copy's folder, and a restarted window draws that at once, marked "as of <time>", then reads the
// copy's chat file (lib.js readChatFile) itself, then the whole conversation as before.
//
// Written under the mod's own folder (`<app home>/mods/fleet-view/.gen/chat-last/<slug>.json`): mods write only there.
import { appHome, readTextFile } from "herdr";
import * as fs from "./safefs.js";

/** The lines kept per project: the chat lists 300 at most (chat.js SHOW). */
export const SAVED_MAX = 400;
/** The saved file stays under this many characters: under the app's 1 MiB read even at 3 bytes a character. */
export const SAVED_BYTES = 320 * 1024;
const CHAT_TYPES = new Set(["message", "task", "approval"]);

const genDir = () => `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/chat-last`;
export const savedFile = (slug) => `${genDir()}/${String(slug).replace(/[^A-Za-z0-9._-]/g, "_")}.json`;

/** The lines worth keeping: the chat's own kinds (an approval's answer too: it closes the ask), the newest SAVED_MAX. */
export function savedList(events) {
  const keep = (Array.isArray(events) ? events : []).filter((e) => e && (CHAT_TYPES.has(e.type) || e.answers != null));
  return keep.slice(-SAVED_MAX).map(({ src: _src, ...e }) => e);
}

// What was saved last per slug (its newest line and count), so a reload that changed nothing writes nothing.
const LAST = (globalThis.__fvChatSaved ??= new Map());
const sig = (list) => `${list.length}|${list.at(-1)?.id ?? ""}|${list.at(-1)?.ts ?? ""}`;

/**
 * Save the list the chat shows for `slug`. `path` and `fleet`: the copy whose chat file a restarted window reads;
 * `voices`: the names the main chat lists (chat.js mainVoices) before the project is known again.
 */
export async function saveChat(slug, { path = null, fleet = null, voices = [], events = [] } = {}, now = new Date()) {
  if (!slug) return false;
  const list = savedList(events);
  if (!list.length) return false;
  const s = `${path}|${fleet}|${[...voices].join(",")}|${sig(list)}`;
  if (LAST.get(slug) === s) return false;
  // Kept under the app's 1 MiB read (readTextFile): the oldest lines go first.
  let body = "";
  for (let from = 0; from < list.length; from += Math.max(1, Math.ceil((list.length - from) / 4))) {
    body = JSON.stringify({ v: 1, at: now.toISOString(), slug, path, fleet, voices: [...voices], events: list.slice(from) });
    if (body.length < SAVED_BYTES) break;
  }
  if (body.length >= SAVED_BYTES) return false;
  try {
    await fs.mkdir(genDir(), { recursive: true }).catch(() => {});
    await fs.writeFile(savedFile(slug), body);
    LAST.set(slug, s);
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
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "as of earlier";
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return `as of ${hm}`;
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getMonth()];
  return `as of ${d.getDate()} ${mon} ${hm}`;
}
