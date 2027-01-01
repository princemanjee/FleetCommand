// The menu a right press opens on a row or a card of a plan (task P33.SS1.SH2.T1): what stands in it, how the keys walk it, and
// its drawing. planeditview.js says what holds for the item and does what is picked; nothing here reads or writes a plan.
//
// A line that cannot be used is greyed and says why when pointed at. It is never left out, so the menu of one kind of item looks
// the same every time.
import { div } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { T } from "./tokens.js";
import { iconEl } from "./lib.js";

export const MENU_W = 270;
export const ROLL_W = 290;
/** A roll-out with more rows than this scrolls: a plan has dozens of Planets. */
const ROLL_MOST = 12;
/** How long the pointer rests on a line before a roll-out opens or closes: on its way into one it crosses the lines between. */
export const REST_MS = 150;
const SEP_H = 1 + 2 * T.sp.xs;

/**
 * The menu's lines, as data. `f` says what holds for the item:
 *   level; why: why nothing of the plan can be changed from here ("" when it can); saving: whether a change of it is being written;
 *   activate: { label, off, tip }, what pointing at it says while it can be used; start, now, back: { label, off }; prio, status: { rows: [value, words, colour], now }; move: { off, up, down, top }, each why it
 *   cannot be done ("" when it can); editOff; splitOff, of all but a Target; close: { label, off, rows: [value, words], now }, of a Planet.
 * A line: { key, label, icon, off, tip, rows }, `off` the reason it is greyed or "", `rows` its roll-out; { sep: true } between groups.
 */
export function menuLines(f) {
  const line = (key, label, icon, off, rows = null) => ({ key, label, icon, off: off || "", ...(rows ? { rows } : {}) });
  const writes = (off) => f.why || (f.saving ? "Being saved" : "") || off || "";
  const choose = ({ rows, now }) => rows.map(([v, label, color]) => ({ key: v || "parent", value: v, label, color, tick: v === now, off: "" }));
  const step = (key, label, icon) => ({ key, value: key, label, icon, tick: false, off: f.move[key] || "" });
  const sep = { sep: true };
  return [
    line("open", "Open", "eye", ""), sep,
    // A Target has no turn of its own: its Task is the one that is activated.
    ...(f.level === "item" ? [] : [{ ...line("activate", f.activate.label, "check", writes(f.activate.off)), tip: f.activate.tip }]),
    line("start", f.start.label, "play", writes(f.start.off)),
    // A Target stands for its Task and has no line for starting NOW or taking back; those are on the Task.
    ...(f.level === "item" ? [] : [line("now", f.now.label, "zap", writes(f.now.off)), line("back", f.back.label, "rewind", writes(f.back.off))]), sep,
    line("prio", "Change priority", "flame", writes(""), choose(f.prio)),
    // What stands above a Task has the status of what is under it.
    ...(f.level === "task" ? [line("status", "Change status", "check-circle", writes(""), choose(f.status))] : []),
    line("move", "Move", "list", writes(f.move.off), [step("up", "Up", "chevron-up"), step("down", "Down", "chevron-down"), step("top", "To top", null)]), sep,
    line("edit", "Edit…", "pencil", f.why || f.editOff),
    // A Task's own dialog, and one for the three levels above it (planeditview.js openSplit). A Target goes with its Task.
    ...(f.level === "item" ? [] : [line("split", "Split…", "git-branch", writes(f.splitOff))]),
    ...(f.level === "epic" ? [sep, line("close", f.close.label, "lock", writes(f.close.off), f.close.rows.map(([value, label]) => ({ key: value || "again", value, label, tick: value !== "" && value === f.close.now, off: "" })))] : []),
  ];
}

const live = (lines) => lines.filter((x) => !x.sep);
/** The menu's state as it opens: `at` the line the keys are on, `sub` the roll-out that is open, `subAt` the row in it. */
export const newMenu = (more = {}) => ({ x: 0, y: 0, at: -1, sub: null, subAt: 0, inSub: false, byKey: false, left: false, hot: null, over: false, gone: false, ...more });
/**
 * What a key does in the open menu: moves in `m`, and gives { pick: [line, row] }, { close: true } or {}; null for a key that is not
 * the menu's. A greyed line is walked over too, so that its reason can be read, and Enter does nothing on it.
 */
export function menuKey(m, lines, key) {
  const k = { j: "down", k: "up", l: "right", h: "left", space: "enter" }[key] ?? key;
  const all = live(lines), cur = all[m.at], roll = m.inSub ? all.find((x) => x.key === m.sub) : null, n = (roll?.rows ?? all).length;
  if (k === "escape") return { close: true };
  if (!["up", "down", "left", "right", "enter", "home", "end"].includes(k)) return null;
  m.byKey = true;
  const now = roll ? m.subAt : m.at, to = { up: now < 0 ? n - 1 : (now - 1 + n) % n, down: (now + 1) % n, home: 0, end: n - 1 }[k];
  if (to !== undefined) {
    if (roll) m.subAt = to;
    else Object.assign(m, { at: to, sub: null, over: false });
    return {};
  }
  if (roll) {
    if (k === "left") Object.assign(m, { sub: null, inSub: false, over: false });
    return k === "enter" && !roll.rows[m.subAt].off ? { pick: [roll, roll.rows[m.subAt]] } : {};
  }
  if (!cur || cur.off) return {};
  if (cur.rows) { if (k !== "left") Object.assign(m, { sub: cur.key, subAt: 0, inSub: true }); return {}; }
  return k === "enter" ? { pick: [cur, null] } : {};
}
/** The keys the open menu takes from the page's own lists. */
export const MENU_KEYS = ["up", "down", "left", "right", "enter", "home", "end", "j", "k", "l", "h", "space"];

/** The pointer came onto a line or left it: a roll-out opens, or the open one closes, once it has rested there. */
export function menuPoint(m, lines, line, on, cx, redraw) {
  if (!on) { if (m.hot === line.key) m.hot = null; return; }
  m.hot = line.key;
  m.at = live(lines).findIndex((x) => x.key === line.key); // the keys go on from here
  if (m.byKey) { Object.assign(m, { byKey: false, inSub: false }); redraw(cx); }
  const want = line.rows && !line.off ? line.key : null;
  if (m.sub === want) return;
  cx.timer.after(REST_MS, (cx) => {
    if (m.gone || m.byKey || m.over || m.hot !== line.key || m.sub === want) return;
    Object.assign(m, { sub: want, inSub: false });
    redraw(cx);
  });
}
/** All that the open menu shows, as text: the row it hangs from is drawn again when that changes. */
export const menuSign = (m, lines) => [m.x, m.y, m.left, m.sub, m.byKey && [m.at, m.inSub, m.subAt], lines];

const stop = (_e, cx) => cx.stop_propagation();
const box = (t, id, w) => v_flex().id(id).w(w).py(T.sp.xs).rounded(T.r.panel).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md()
  .on_mouse_down("left", stop).on_mouse_down("right", stop); // the rows under it get no press
/** One line of the menu or of a roll-out; `lit` marks the one the keys are on, or whose roll-out is open. */
function drawn(t, id, x, { lit, byKey, click }) {
  let el = h_flex().id(id).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).text_size(T.text.sm).text_color(x.off ? t.dim : t.foreground);
  if (lit) el = el.bg(t.hover);
  if (x.off) el = el.tooltip(x.off);
  else {
    el = el.cursor_pointer().on_click((_e, cx) => { cx.stop_propagation(); click(cx); });
    if (x.tip) el = el.tooltip(x.tip);
    if (!byKey) el = el.hover((s) => s.bg(t.hover));
  }
  const mark = x.color ? div().flex_none().size(T.dot).rounded_full().bg(x.color)
    : x.icon ? div().flex_none().opacity(x.off ? 0.45 : 1).child(iconEl(x.icon, t.muted, T.icon.sm)) : div().flex_none().w(T.icon.sm);
  el = el.child(mark).child(div().flex_1().min_w(0).truncate().child(x.label));
  if (x.tick) el = el.child(iconEl("check", t.accent, 12));
  return x.rows ? el.child(iconEl("chevron-right", t.dim, 11)) : el;
}
// With the keys there is no pointer to rest on a line: why it is greyed, or what it does, stands under the lines.
const reason = (t, id, x) => (x?.off || x?.tip ? div().id(id).mt(T.sp.xs).pt(T.sp.xs).px(T.sp.lg).border_t_1().border_color(t.border).text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(x.off || x.tip) : null);
/** How far down the menu's box a line begins. */
function lineTop(lines, key) {
  let y = T.sp.xs;
  for (const x of lines) { if (x.key === key) return y; y += x.sep ? SEP_H : T.h.rowDense; }
  return y;
}
/**
 * The open menu, to be put into the row or card it was opened on (which must be `relative`). It hangs from a point of its own where
 * the pointer was, in the layer above the page, as the Copy menu of selectable.js does. `on`: { pick(line, row, cx), close(cx),
 * redraw(cx) }.
 */
export function menuEl(t, id, m, lines, on) {
  const all = live(lines), roll = m.sub ? lines.find((x) => x.key === m.sub && x.rows && !x.off) : null;
  let menu = box(t, id, MENU_W).on_mouse_down_out((e, cx) => {
    if (m.over) return; // the roll-out hangs beside this box and is no part of it
    // The press that closes the menu does nothing else. The right button opens the menu of what it is on.
    if (e?.button !== "right") cx.stop_propagation();
    on.close(cx);
  }).children(lines.map((x, i) => {
    if (x.sep) return div().id(`${id}-sep${i}`).h(1).my(T.sp.xs).bg(t.border);
    return drawn(t, `${id}-${x.key}`, x, { lit: m.sub === x.key || (m.byKey && all[m.at] === x), byKey: m.byKey,
      click: (cx) => { if (x.rows) { Object.assign(m, { sub: x.key, inSub: false }); on.redraw(cx); } else on.pick(x, null, cx); } })
      .on_hover((h, cx) => menuPoint(m, lines, x, h, cx, on.redraw));
  }));
  const why = m.byKey && !m.inSub ? reason(t, `${id}-why`, all[m.at]) : null;
  if (why) menu = menu.child(why);
  if (roll) {
    let list = box(t, `${id}-${roll.key}-roll`, ROLL_W).on_hover((h) => { m.over = Boolean(h); })
      .children(roll.rows.map((r, i) => drawn(t, `${id}-${roll.key}-${r.key}`, r, { lit: m.byKey && m.inSub && m.subAt === i, byKey: m.byKey, click: (cx) => on.pick(roll, r, cx) })));
    if (roll.rows.length > ROLL_MOST) list = list.max_h(ROLL_MOST * T.h.rowDense + 2 * T.sp.xs).overflow_y_scroll();
    const no = m.byKey && m.inSub ? reason(t, `${id}-${roll.key}-why`, roll.rows[m.subAt]) : null;
    if (no) list = list.child(no);
    // At the menu's edge, its first row level with the line; on the left where the window has no room on the right.
    menu = menu.relative().child(div().absolute().left(m.left ? 0 : MENU_W - 3).top(lineTop(lines, roll.key) - T.sp.xs - 1)
      .child(Popup.new(`${id}-roll-pop`, div().w(1).h(1)).anchor(m.left ? "top_right" : "top_left").content(list)));
  }
  return div().absolute().left(m.x).top(m.y).child(Popup.new(`${id}-pop`, div().w(1).h(1)).anchor("top_left").content(menu));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planmenu.js";
import { registerMod } from "./modreg.js";
registerMod("planmenu", SELF_MOD);
