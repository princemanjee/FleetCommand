// Room for Herdr's "Updated to <version>" note (task P30.SS2.SH4.T5, review point 1).
//
// After an update, or in a Herdr home that has not run this version, Herdr shows a note in the window's bottom right
// corner for that whole launch, until its own × is clicked ("Updated to 0.1.21 · What changed · ×"). It is the app's
// own: no layout part places it, no command closes it and no call says whether it is still there. It sat over the right
// end of FleetView's status bar (machines online, CPU, RAM, disk, F6), in the owner's window and in every proof picture.
//
// So the status bar keeps out from under it. FleetView remembers the Herdr version it last ran with (its own small
// file); a launch with another version is a launch with the note, and for that launch the status bar's right end leaves
// the note's width free. A click on that free room gives it back (the owner closed the note): FleetView cannot see
// the note close.
//
// The decisions are pure functions; the file and the Herdr calls are at the end.
import * as herdr from "herdr";

/** The note's width with its margin, in the status bar's units: 363 wide and 20 from the window's edge in the pictures. */
export const NOTE_ROOM = 392;
export const NOTE_ROOM_TIP = "Herdr's \"Updated\" note sits over this corner until its × is clicked, so the status bar leaves it room.\nClick here once the note is closed.";

/** Whether this launch shows the note: Herdr runs a version FleetView has not run with before (never: also a new home). */
export const noteShows = ({ seen, version }) => Boolean(version) && String(seen ?? "") !== String(version);

/** What the status bar leaves free at its right end: the note's room while it shows and was not given back, else 0. */
export const noteRoom = (s) => (s?.shows && !s.closed ? NOTE_ROOM : 0);

const state = () => (globalThis.__fvUpdateNote ??= { asked: false, shows: false, closed: false, version: null });
/** This launch's state: { shows, closed, version }. */
export const noteState = () => state();
/** The owner clicked the free room: the note is closed, the room goes back to the bar. */
export function giveRoomBack() { state().closed = true; }
/** Tests start from nothing. */
export function resetNoteForTest() { globalThis.__fvUpdateNote = undefined; }

const file = () => `${String(herdr.appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/herdr-version.json`;
/**
 * Reads the version FleetView last ran with, once a launch, and keeps this launch's. Returns the state; `io` is for
 * tests ({ version(), read(path), write(path, text) }).
 */
export async function loadNote(io = null) {
  const s = state();
  if (s.asked) return s;
  s.asked = true;
  let version = null;
  try { version = io ? io.version() : herdr.updates?.()?.app?.version ?? null; } catch {}
  if (!version) return s;
  let seen = null;
  try { seen = JSON.parse((await (io ? io.read(file()) : herdr.readTextFile(file()))) || "{}").version ?? null; } catch {}
  s.version = String(version);
  s.shows = noteShows({ seen, version });
  if (s.shows) try { await (io ? io.write(file(), JSON.stringify({ version: s.version })) : herdr.writeTextFile(file(), JSON.stringify({ version: s.version }))); } catch {}
  return s;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./updatenote.js";
import { registerMod } from "./modreg.js";
registerMod("updatenote", SELF_MOD);
