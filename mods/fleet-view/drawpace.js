// When the window draws, and how often (task P30.SS1.SH1.T64). The runtime cuts off a draw at about 50 ms by the clock, and a
// view it cut off says "could not be re-rendered". Every write of a shared value draws every view again, and the start wrote
// a dozen notes for proofs (its steps, their times) one by one, so a loaded PC drew the whole window for each of them just
// while its first data came in. Now a note waits for the next redraw, and redraws are as far apart as draws are slow.
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared } from "herdr";
import { wordsBegin, wordsEnd, wordsGone } from "./words.js";

/** `cut`, `slow`, `never`: counts by view; `open`: views whose last draw did not end; `recent`: the slow draws of late. */
export const DRAWS = (globalThis.__fvDraws ??= { cut: {}, slow: {}, said: "" });
DRAWS.open ??= new Map();
DRAWS.never ??= {};
DRAWS.recent ??= { ms: 0, at: 0 };

/** A draw took `ms`: the slowest of the last RECENT_MS sets the pace. */
const RECENT_MS = 10000;
export function drawTook(ms, now = Date.now()) {
  if (ms >= DRAWS.recent.ms || now - DRAWS.recent.at > RECENT_MS) DRAWS.recent = { ms, at: now };
}
export const PACE_MS = 250;
export const PACE_MAX_MS = 1500;
/** How far apart redraws are: 250 ms, and 25 times the slowest draw of late where that is longer (a 40 ms draw: 1 s). */
export const drawPace = () => Math.min(PACE_MAX_MS, Math.max(PACE_MS, 25 * DRAWS.recent.ms));
/** Whether a view's last draw was cut off: it is drawn again first, before the whole window is. */
export const drawsOpen = () => [...DRAWS.open.keys()].some((v) => v.drawing);

// A short draw: only what fills a screen (the parts read `this.shortDraw`). Every view draws so while the window opens, when the
// first data comes in and the PC is at its busiest (28 to 65 draws were cut off per restart), and a view after a cut-off draw
// of all of it, each time for longer; then it draws all again. So a PC too slow for the full draw seldom tries it.
globalThis.__fvOpenedAt ??= Date.now();
export const LIGHT_OPEN_MS = 15000;
export const LIGHT_MS = 10000;
const LIGHT_MAX_MS = 30 * 60000;
export function wasCut(v, now = Date.now()) {
  if (now - (v.cutAt ?? now) > 2 * LIGHT_MAX_MS) v.lightFor = undefined;
  if (now >= (v.lightUntil ?? 0)) v.lightFor = Math.min(LIGHT_MAX_MS, (v.lightFor ?? LIGHT_MS / 2) * 2);
  v.lightUntil = Math.max(v.lightUntil ?? 0, now + (now >= (v.lightUntil ?? 0) ? v.lightFor : LIGHT_MS));
  v.cutAt = now;
}
/** How long `v` still draws short (ms), 0 when it draws all. */
export const lightLeft = (v, now = Date.now(), opened = globalThis.__fvOpenedAt) => Math.max(0, opened + LIGHT_OPEN_MS - now, (v.lightUntil ?? 0) - now);

// A page in parts (task P30.SS2.SH2.T6). A page too long for one draw was drawn by halves, for up to 30 minutes, and the owner
// saw a Dashboard with most of its tiles gone. Now each panel is a view of its own inside the page: the runtime gives every view
// its own 50 ms, keeps what it drew, and draws it again only when it is told to. So the page itself has only the places.
//
//   place  stands in the page for good, and keeps the room of a panel that has no picture yet.
//   copy   draws the panel. A place has two: what the runtime cut off shows "could not be re-rendered" instead of its last
//          picture, so new values are drawn in the copy nobody sees, and it takes the other's place once it is whole.
//          Under the pointer the shown copy is drawn itself, or a press would lose the button it began on, and while something is typed in it (`stay`); not a slow one.
//
// The page says with `partIs` what each panel shows (`sig`: its values as text) and how it is drawn; what changed is drawn a
// few panels a frame. A host without `cx.new` (the screen check, most tests) draws the panels in the page (`partsHere`).
const PLACES = (globalThis.__fvPlaces ??= { n: 0, by: new Map() });
/** What one frame may take of panels, by their last times. */
export const FRAME_MS = 40;
/** A panel that took this long last time is drawn out of sight, under the pointer too. */
export const PART_SLOW_MS = 20;
const PART_CUT_MS = 10 * 60000;
/** An asked draw that never came (a window nobody sees draws none) may be asked for again after this. */
const ASKED_MS = 2000;
const PART_RETRY_MAX_MS = 1000;
/** The copies' times and cut-off draws, by "<page>#<panel>". */
DRAWS.parts ??= {};

export const partsHere = (cx) => typeof cx?.new !== "function";
export const newParts = (name) => ({ name, places: new Map(), queue: new Set(), on: false, look: null });

/** What panel `name` shows from now on. `draw(cx)` gives its element, until the first picture its place
 * is `room` high and has what `blank()` gives (the panel with its title: an empty place looked like a missing one). A `frame`
 * holds the places of the others: it has one copy, for a place can stand in one only, and is a few elements to draw.
 * A panel with `fill` takes the whole height of the column its place stands in. */
export function partIs(host, name, sig, draw, { room = 80, blank = null, frame = false, stay = false, fill = false } = {}) {
  let p = host.places.get(name);
  if (!p) { p = { no: ++PLACES.n, name, host, copies: [], front: -1, back: -1, over: false, ms: 0, cutAt: 0, cutRow: 0, asked: 0, frame }; host.places.set(name, p); PLACES.by.set(p.no, p); }
  p.room = room;
  p.blank = blank;
  p.stay = stay;
  p.fill = fill;
  p.off = false;
  p.want = { sig, draw };
  if (oldCopy(p) || p.front < 0 || p.copies[p.front].bad || p.copies[p.front].sig !== sig) host.queue.add(p);
  else host.queue.delete(p);
}
/**
 * Every panel is drawn again, both its copies, also where its words did not change: what a copy drew holds the project as it was then,
 * and one that was let go stayed for as long as the panel stood still (task P30.SS2.SH2.T9). The pages ask for it at their next look.
 */
export function drawAnew() { for (const p of PLACES.by.values()) for (const c of p.copies) if (c) c.old = true; }
/** Whether a copy waits to be drawn anew. Where only the shown one is drawn (under the pointer) the other waits until that ends. */
const oldCopy = (p) => p.copies.some((c, i) => c?.old && (i === p.front || !drawnInPlace(p)));
const bare = (p, room) => div().w_full().h(p?.room ?? room);
/** Panel `name` as a child of the page: its place, or as much room before there is one. */
export const partAt = (host, name, room = 80) => { const p = host.places.get(name); return (p?.frame ? p.copies[0]?.entity : p?.entity) ?? bare(null, room); };
/** How long a page in parts waits for its frame before it asks for it again. */
export const FRAME_WAIT_MS = 1000;
const FRAME_LOOK_MS = 50;
/**
 * The page's frame `name`; until that has its first picture, `reading()` with the frame beside it at no height. The frame is made
 * only after the draw that asks for it, and that draw left the page empty: a window that is not seen draws no other by itself.
 * A frame that does not come (a step was lost, there were no numbers yet) is asked for again every FRAME_WAIT_MS.
 */
export function pageAt(host, name, cx, reading) {
  const p = host.places.get(name), entity = p?.copies[0]?.entity;
  host.on = p?.front >= 0;
  if (host.on) { host.waits = 0; return entity; }
  host.waits ||= Date.now();
  // One look at a time; one that was lost is not waited for.
  if (!host.lookedAt || Date.now() - host.lookedAt > FRAME_WAIT_MS) {
    const turn = (host.waitTurn = (host.waitTurn ?? 0) + 1);
    // By its own name: one that calls itself by the outer name holds itself, and the page, for good (P30.SS1.SH1.T94).
    const look = function look(cx) {
      if (host.waitTurn !== turn) return;
      host.lookedAt = 0;
      const now = host.places.get(name);
      if (now?.front >= 0 || now?.copies[0]?.entity !== host.drawnWith) { cx.notify(); return; }
      if (Date.now() - host.waits >= FRAME_WAIT_MS) {
        host.waits = Date.now();
        host.looking = 0;
        host.look?.(cx);
        cx.notify();
      }
      host.lookedAt = Date.now();
      cx.timer.after(FRAME_LOOK_MS, look);
    };
    host.lookedAt = Date.now();
    cx.timer.after(FRAME_LOOK_MS, look);
  }
  host.drawnWith = entity;
  const el = div().relative().w_full().child(reading());
  return entity ? el.child(div().absolute().top(0).left(0).w_full().h(0).overflow_hidden().child(entity)) : el;
}
/**
 * Every panel but `names` is gone from the page. One that was asked to draw and is gone before it did draws no more: it is not
 * waited for, or the panels that came in its place stayed empty (a plan's rows passed by quickly; task P30.SS2.SH1.T11).
 */
export function partsOff(host, names) { for (const p of host.places.values()) if (!p.frame && !names.has(p.name)) { p.off = true; p.asked = 0; host.queue.delete(p); } }

/** Draws what changed, as many panels as fit a frame; the rest when those are done. Not from inside a draw. */
export function drawParts(host, cx, now = Date.now()) {
  let made = false;
  for (const p of host.places.values()) if (!p.entity && !p.frame) { p.entity = cx.new(Place, { no: p.no }); made = true; }
  for (const p of host.places.values()) if (p.asked && now - p.asked < ASKED_MS) return made;
  let ms = 0;
  for (const p of [...host.queue].sort((a, b) => Number(b.frame) - Number(a.frame))) {
    if (p.notBefore > now) continue;
    // First pictures come in one frame, each in its own time: by eight a frame a page of twenty panels stood half empty for
    // three frames, and a window nobody sees draws a frame only when a picture is asked for (task P30.SS2.SH2.T4).
    const cost = p.ms || (p.front < 0 ? 1 : 5);
    if (ms > 0 && ms + cost > FRAME_MS) break;
    ms += cost;
    host.queue.delete(p);
    if (askPart(p, cx, now)) made = true;
  }
  return made;
}
function drawnInPlace(p, now = Date.now()) {
  const slow = p.ms > PART_SLOW_MS || now - p.cutAt < PART_CUT_MS;
  return p.frame || (p.front >= 0 && (p.over || p.stay) && !slow && !p.copies[p.front].bad);
}
function askPart(p, cx, now) {
  const here = drawnInPlace(p, now);
  const i = p.frame ? 0 : here ? p.front : p.front === 0 ? 1 : 0;
  p.asked = now;
  if (!here) p.back = i;
  const c = p.copies[i];
  if (c) cx.notify(c.entity);
  else { const made = (p.copies[i] = { p, i, sig: null, open: false, bad: false }); made.entity = cx.new(Copy, { no: p.no, i }); }
  if (!here) cx.notify(p.entity);
  return p.frame && !c;
}
/** After a copy's draw, by a timer set as it began: a draw cut off sets nothing itself. */
function partDrawn(c, cx) {
  if (c.p.gone) return;
  const p = c.p, host = p.host, now = Date.now(), asked = p.asked > 0;
  const said = (DRAWS.parts[`${host.name}#${p.name}`] ??= { ms: 0, cut: 0 });
  p.asked = 0;
  if (c.open) {
    c.open = false;
    c.bad = true;
    said.cut++;
    wordsEnd(c, "?"); wordsGone(c);
    p.cutAt = now;
    const wait = p.cutRow ? Math.min(PART_RETRY_MAX_MS, 50 * 2 ** (p.cutRow - 1)) : 1;
    p.cutRow = Math.min(10, p.cutRow + 1);
    p.notBefore = now + wait;
    host.queue.add(p);
    cx.timer.after(wait + 1, (cx) => drawParts(host, cx));
  } else {
    said.ms = Math.max(said.ms, c.ms);
    drawTook(c.ms);
    p.ms = c.ms;
    p.cutRow = 0;
    p.notBefore = 0;
    if (p.frame) p.front = 0;
    else if (p.back === c.i) { p.front = c.i; p.back = -1; cx.notify(p.entity); }
    // A page drawn while its first picture was made had asked for it a second time.
    c.old = false;
    if (oldCopy(p) || c.sig !== p.want.sig) host.queue.add(p); else host.queue.delete(p);
    pageWords(host);
    // Drawn because something in it was pressed: what that changed may stand in other panels too.
    if (!asked) host.look?.(cx);
  }
  drawParts(host, cx);
}

/**
 * A frame is drawn only once the page itself is drawn with it, and the one redraw asked for when it was made got lost at a
 * window's first open: the Dashboard said "Reading the charts…" until its next retry, 7 s later (task P39.SS2.SH2.T8). So
 * it is asked again while there is no picture of it, each time with the `cx` that turn was handed: one kept from an
 * earlier call throws.
 */
function redrawUntilFramed(host, cx, tries = 0) {
  if (tries >= FRAME_ASKS) return;
  cx.timer.after(FRAME_ASK_MS, (cx) => {
    if (![...host.places.values()].some((p) => p.frame && p.front < 0)) return;
    cx.notify();
    redrawUntilFramed(host, cx, tries + 1);
  });
}
const FRAME_ASK_MS = 100, FRAME_ASKS = 10;

const LOOK_MS = 12;
/**
 * Works out what the panels show, after the draw that asks for it, then draws what changed. `first(cx)` is the first step; a
 * step may give a list of steps to be done next. The next turn is set before each: the runtime ends a turn that ran too long
 * without a word, and the step it was at is then tried again.
 */
export function partsLook(host, cx, first) {
  if (host.looking && Date.now() - host.looking < 1000) { host.again = true; return; }
  const turn = (host.turn = (host.turn ?? 0) + 1), left = [first];
  let tries = 0;
  host.looking = Date.now();
  host.again = false;
  const step = function step(cx) {
    if (host.turn !== turn) return;
    if (!left.length) {
      host.looking = 0;
      if (drawParts(host, cx)) { cx.notify(); redrawUntilFramed(host, cx); }
      if (host.again) partsLook(host, cx, first);
      return;
    }
    cx.timer.after(1, step);
    host.looking = Date.now();
    for (const to = Date.now() + LOOK_MS; left.length && Date.now() < to; ) {
      if (++tries > 3) { left.shift(); tries = 0; continue; }
      const more = left[0](cx);
      left.shift();
      tries = 0;
      if (Array.isArray(more)) left.unshift(...more);
    }
  };
  cx.timer.after(1, step);
}
/** The page left the window: its places and their copies go. */
export function partsGone(host) {
  host.turn = (host.turn ?? 0) + 1;
  host.waitTurn = (host.waitTurn ?? 0) + 1;
  host.lookedAt = host.waits = 0;
  // The app holds a view while anything has its handle, and the view holds its place here: with the handles left in it the two held
  // each other for good, and what the panel last drew, a whole plan, with them (task P30.SS2.SH2.T9).
  for (const p of host.places.values()) {
    PLACES.by.delete(p.no);
    for (const c of p.copies) if (c) c.entity = c.said = null;
    Object.assign(p, { gone: true, entity: null, copies: [], front: -1, back: -1, shown: -1, blank: null, want: { sig: null, draw: () => div() } });
  }
  host.places.clear();
  host.queue.clear();
}

export class Place extends View {
  init(props) { this.p = PLACES.by.get(props?.no); }
  render() {
    const p = this.p;
    const el = div().id(`fv-part-${p.name}`).relative().w_full().min_w(0).on_hover((h) => { p.over = Boolean(h); });
    if (p.fill) el.flex().flex_col().flex_grow_1();
    // The copies in turn, each by its own entity; the one being drawn stands beside the shown one with no height.
    if (p.front >= 0) el.child(p.copies[p.front].entity); else el.child(p.blank?.() ?? bare(p));
    if (p.back >= 0 && p.back !== p.front) el.child(div().absolute().top(0).left(0).w_full().h(0).overflow_hidden().child(p.copies[p.back].entity));
    if (p.shown !== p.front) { p.shown = p.front; pageWords(p.host); }
    return el;
  }
}
export class Copy extends View {
  init(props) { this.c = PLACES.by.get(props?.no)?.copies[props?.i]; this.no = props?.no; this.i = props?.i; }
  render(cx) {
    const c = (this.c ??= PLACES.by.get(this.no).copies[this.i]), { sig, draw } = c.p.want;
    const from = Date.now();
    c.open = true;
    cx.timer.after(1, (cx) => partDrawn(c, cx));
    wordsBegin(c, div, h_flex, v_flex);
    const el = draw(cx);
    wordsEnd(c, "?");
    const W = globalThis.__fvWords;
    if (W?.on) { c.said = W.parts.get(c); c.said.root = el; wordsGone(c); }
    c.sig = sig;
    c.ms = Date.now() - from;
    c.open = c.bad = false;
    return el;
  }
}
/** In a check's own window the page's words and controls are those of its panels too (words.js, press.js). */
export function pageWords(host) {
  const W = globalThis.__fvWords, e = W?.on && host.view ? W.parts.get(host.view) : null;
  if (!e || !host.on) return;
  if (e.words !== host.joined) host.own = { words: e.words, els: e.els ?? [], marks: e.marks ?? [] };
  // A part that stands `before` the view's own words (the side list's mode icons) has its words first: the check reads a
  // part's words in their order.
  const all = [host.own], first = [];
  for (const p of host.places.values()) {
    // What its place was last drawn with (`shown`): a copy just finished is in no picture before the next frame.
    const i = p.frame ? p.front : (p.shown ?? -1), s = i >= 0 ? p.copies[i].said : null;
    // A panel with no picture yet is still being read: a check waits for it, as for grey bars.
    if (i < 0 && !p.off && !p.frame) all.push({ words: [], els: [], marks: ["skeleton"] });
    if (!s || p.off) continue;
    (p.before ? first : all).push({ words: s.words, els: s.els ?? [], marks: s.marks ?? [] });
    if (e.root && s.root) (s.root.__press ??= { kids: [] }).up = e.root;
  }
  all.unshift(...first);
  e.words = host.joined = all.flatMap((x) => x.words);
  e.els = all.flatMap((x) => x.els);
  e.marks = [...new Set(all.flatMap((x) => x.marks))];
}

// Task P32.SS1.SH2.T23: one change made the chat, the side list, the status bar, the header and the page each read again, and
// each drew when its read came back, at a moment of its own and with nothing new: 16 real changes a minute were 116 to 139
// frames. Now a read that came back draws its view only when what the view shows of it has changed, and those draws go out together.
/** The draws that are asked for within this time go out together (ms). */
export const TOGETHER_MS = 250;
const GROUP = (globalThis.__fvDrawGroup ??= { at: 0 });
/**
 * `view`'s read came back. `news`: all it shows of it, as values JSON can hold, or null where that is not known, which always
 * draws. `now`: another page or conversation, drawn at once. Whether it draws. What was pressed asks for its own draw instead.
 */
export function drawNews(view, cx, news, { now = false } = {}) {
  const text = news === null ? null : JSON.stringify(news), t = Date.now(), first = view.drawnNews === undefined;
  if (!now && text !== null && view.drawnNews === text) return false;
  view.drawnNews = text;
  if (now || first) { cx.notify(); return true; }
  view.newsAt = t;
  if (view.newsDue && t < view.newsDue + 1000) return true; // on its way; one whose timer was lost is not waited for
  if (t >= GROUP.at + TOGETHER_MS || t < GROUP.at) GROUP.at = t;
  const left = GROUP.at + TOGETHER_MS - t;
  view.newsDue = t + left;
  // A redraw of every view that went out meanwhile has drawn it already.
  try { cx.timer.after(left, (c) => { view.newsDue = 0; if (!(GROUP.all >= view.newsAt)) (c ?? cx).notify(); }); } catch { view.newsDue = 0; cx.notify(); }
  return true;
}
/** Every view draws now: a shared value was written. */
export const allDrawn = () => { GROUP.all = Date.now(); };

// Task P32.SS1.SH2.T41: the same for a page that reads in its own module (Decisions, Mailbox, Bugs, ...). Its module keeps,
// in its state, what the page last drew: its render says so (`drawn`), and a read that came back is held against it
// (`drawRead`). `news` is all the page shows of its read, or null where that is not known, which always draws.
/** A page not drawn for this long is drawn at its next read, so that "3 min ago" moves on. */
export const MOVES_MS = 30000;
export function drawn(page, news) {
  page.drawnAt = Date.now();
  page.drawnNews = news === null ? undefined : JSON.stringify([0, news]);
}
export function drawRead(page, cx, news) {
  const moved = Date.now() - (page.drawnAt ?? 0) > MOVES_MS ? Date.now() : 0;
  return drawNews(page, cx, news === null ? null : [moved, news]);
}
/** A number that moves when `text` does: a long list is held against the last one once a read, not at every draw. */
export function revOf(page, name, text) {
  const kept = ((page.revs ??= {})[name] ??= { text: null, rev: 0 });
  if (kept.text !== text) { kept.text = text; kept.rev++; }
  return kept.rev;
}
const NUMBERS = new WeakMap();
let numbers = 0;
/** A number for a list or object: the same one has the same number, another one another. */
export const numberOf = (x) => { if (!x || typeof x !== "object") return 0; if (!NUMBERS.has(x)) NUMBERS.set(x, ++numbers); return NUMBERS.get(x); };

const NOTES = (globalThis.__fvNotes ??= new Map());
const NOTED = (globalThis.__fvNotedAt ??= { at: 0 });
/** A note waits this long for a draw that comes by itself; writing it draws every view. */
export const NOTE_WAIT_MS = 60000;
/** Keep a value no view draws from (a step's time, a proof's count) until the next redraw. */
export function noteLater(key, value) { if (!NOTES.size) NOTED.at = Date.now(); NOTES.set(key, value); }
/** Write the kept notes, all in one turn. Returns how many there were. `late`: only when they have waited NOTE_WAIT_MS. */
export function flushNotes({ late = false } = {}) {
  if (late && Date.now() - NOTED.at < NOTE_WAIT_MS) return 0;
  const all = [...NOTES];
  NOTES.clear();
  for (const [k, v] of all) { try { setShared(k, v); } catch {} }
  return all.length;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./drawpace.js";
import { registerMod } from "./modreg.js";
registerMod("drawpace", SELF_MOD);
