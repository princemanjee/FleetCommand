// The part of a plan both of its pages share (task P30.SS1.SH1.T62; Artifacts, and a project's Plan tab): the panel an
// item opens in, its Edit form, the priority set from a row, the rows moved by hand or by key, and the sort choice.
// The rules and the writing are in planedit.js; this file only draws them and takes the clicks.
//
// Each page hands its tree in as `o`: { host, ns, ctx, why, view, sort, names, sel, pick(id, cx), close(cx), refresh(cx) }.
// `ctx` is where the plan is written (planedit.planCtx), or null with `why`, the plain reason it cannot be changed here.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea, Popover } from "gpui-base";
import { shared, setShared } from "herdr";
import { T } from "./tokens.js";
import { button, iconButton, iconEl, clear, demo, toast, PRIO, OK, WARN, BAD, fleetctlUrgent, fleetctlFor, readFileOn, isLocalFleet, machineShort, liveDown, livePollNow } from "./lib.js";
import { planFileOf, planItemsOf } from "./projectsplan.js";
import { LEVELS } from "./planmodel.js";
import { keepInput, sentOk, sentSuperseded } from "./ownerkeep.js";
import { draftsStore } from "./drafts.js";
import {
  SORTS, PRIORITY_IDS, priorityOf, stepMove, slotMove, dropAt, saveFields, saveOrder, saveNote, draftKey, packDraft, unpackDraft, changesOf,
  fullPlan, readFull, FULL_MS,
} from "./planedit.js";

// What is open on screen; no plan data. It outlives a redraw, a page change and a reload of the page's code.
const U = (globalThis.__fvPlanEditUi ??= { forms: new Map(), dropped: new Map(), menu: null, drag: null, dragged: 0, draftsAsked: false });
const formKey = (o, id) => draftKey(o.ctx?.key ?? "", id);
const stop = (_e, cx) => cx.stop_propagation();
const send = (ctx) => (argv) => (demo() ? Promise.resolve({ ok: true }) : fleetctlUrgent(ctx.fleet, argv, { timeout: 60000 }));
/** The machine that holds the plan, by its short name; "" for this one. */
export const placeOf = (ctx) => (!ctx || isLocalFleet(ctx.fleet) ? "" : machineShort(ctx.fleet));

// ---------------------------------------------------------------- sort
export const planSort = () => (shared("mp.planSort") === "priority" ? "priority" : "mine");
export function sortSwitch(t, ns) {
  const now = planSort();
  return h_flex().id(`mp-pe-${ns}-sort`).flex_none().gap(T.sp.sm).items_center()
    .child(div().text_size(T.text.xs).text_color(t.dim).child("Sort"))
    .child(h_flex().h(T.h.btnSm).p(T.sp.xxs).gap(T.sp.xxs).rounded(T.r.ctrl).items_center().bg(t.raised).children(SORTS.map(([k, label]) => h_flex()
      .id(`mp-pe-${ns}-sort-${k}`).h(T.h.btnSm - 2 * T.sp.xxs).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.xs).font_medium()
      .text_color(now === k ? t.foreground : t.muted).bg(now === k ? t.background : clear)
      .on_mouse_down("left", stop).on_click((_e, cx) => { setShared("mp.planSort", k); cx.notify(); }).child(label))));
}

// ---------------------------------------------------------------- the drafts
/** Unsaved edits left from before (a restart, another page) are known once the drafts file is read. */
export function readDrafts(cx) {
  if (U.draftsAsked) return;
  U.draftsAsked = true;
  cx.spawn(async (cx) => { await draftsStore().load(); cx.notify(); });
}
const draftOf = (o, id) => (o.ctx ? unpackDraft(draftsStore().get(formKey(o, id))) : null);
/** Whether the item has words typed and not saved. */
export const unsaved = (o, id) => Boolean(o.ctx && draftsStore().get(formKey(o, id)));

const typed = (f) => ({ title: String(f.title.value() ?? ""), desc: String(f.desc.value() ?? ""), priority: f.priority, base: f.base });
function keepDraft(k, f) {
  const d = typed(f);
  draftsStore().set(k, Object.keys(changesOf(d)).length ? packDraft(d) : "");
}
// Its two boxes are made in a click, never in a draw (InputState.new cannot run in one).
function openForm(o, item, from = null) {
  const k = formKey(o, item.id);
  if (U.forms.has(k)) return U.forms.get(k);
  const base = from?.base ?? { title: item.title, desc: item.desc ?? "", priority: item.priority ?? "" };
  const v = from ?? { ...base, base };
  const f = { base, priority: v.priority ?? "", err: null, saving: false };
  f.title = InputState.new({ placeholder: "Title", value: v.title });
  f.desc = TextareaState.new({ placeholder: "What it is, and how to know it is done", value: v.desc, rows: 14 });
  try { f.desc.set_soft_wrap(true); } catch {}
  for (const box of [f.title, f.desc]) box.on("change", (_e, cx) => {
    const had = Boolean(draftsStore().get(k));
    try { keepDraft(k, f); } catch {}
    if (had !== Boolean(draftsStore().get(k))) { try { cx?.notify?.(); } catch {} } // the row's "Unsaved edit"
  });
  f.title.on("submit", (_e, cx) => f.save?.(cx));
  // Ctrl+Enter (Cmd+Enter on the Mac) saves; Enter alone is a new line. The box has put a line break in by then: it goes out again.
  f.desc.on("submit", (e, cx) => {
    if (!e?.secondary) return;
    try {
      const { start } = f.desc.selected_range();
      if (start > 0 && f.desc.value()[start - 1] === "\n") { f.desc.set_selected_range({ start: start - 1, end: start }); f.desc.replace(""); }
    } catch {}
    f.save?.(cx);
  });
  U.forms.set(k, f);
  U.dropped.delete(k);
  return f;
}
function closeForm(k) {
  const f = U.forms.get(k);
  U.forms.delete(k);
  draftsStore().set(k, "");
  for (const box of [f?.title, f?.desc]) { try { box?.blur?.(); } catch {} }
  toView();
}
// The keyboard goes back to the page, so the arrows move among the rows again.
function toView() { try { globalThis.__fvFH?.view?.focus(); } catch {} }
export const isEditing = (o, id) => U.forms.has(formKey(o, id));

/** Opens the item for editing: once its details are in, and only where the plan can be changed. */
export function startEdit(o, id, cx) {
  const item = o.view.byId.get(id);
  if (!item || !o.ctx) return;
  const x = withDetails(o, item);
  if (x.desc === undefined) return;
  const f = openForm(o, x, draftOf(o, id));
  if (o.sel !== id) o.pick(id, cx);
  cx.timer?.after?.(30, () => { try { f.title.focus(); } catch {} });
  cx.notify();
}
/** A row picked: an edit left unsaved comes back as it was typed. */
export function resumeEdit(o, id) {
  const item = o.view.byId.get(id), d = item ? draftOf(o, id) : null;
  if (d && !U.forms.has(formKey(o, id))) openForm(o, item, d);
}

// ---------------------------------------------------------------- the whole plan, for a page that has its short rows
/** Reads the plan's own file (else `plan ls`) when it is due; the page is drawn again once it is in. */
export function wantFull(ctx, cx, force = false) {
  if (!ctx || demo()) return;
  const f = fullPlan(ctx.key);
  if (!force && f && (f.loading || Date.now() - f.at < FULL_MS)) return;
  cx.spawn(async (cx) => {
    const read = async () => {
      if (!isLocalFleet(ctx.fleet) && liveDown()) return { err: `the live store is away, and ${placeOf(ctx)} is not asked until it is back` };
      const file = await readFileOn(isLocalFleet(ctx.fleet) ? null : ctx.fleet, planFileOf(ctx.root)).catch(() => null);
      const known = (list) => list.filter((x) => x && x.id != null && x.title && LEVELS.includes(x.level));
      const items = file?.ok ? planItemsOf(file.text) : null;
      if (items) return { items: known(items) };
      const r = await fleetctlFor(ctx.fleet, ["plan", "ls"], { json: true, root: ctx.root });
      return r.ok && Array.isArray(r.json) ? { items: known(r.json) } : { err: r.err || file?.err };
    };
    if (await readFull(ctx.key, read, { force })) cx.notify();
  });
}
/** The item with its details, from the page's row or else the plan's own file; `desc` stays undefined while neither has it. */
function withDetails(o, item) {
  if (item.desc !== undefined || !o.ctx) return item;
  if (demo()) return { ...item, desc: "" };
  const full = fullPlan(o.ctx.key)?.items?.find((x) => String(x.id) === item.id);
  return full ? { ...item, desc: full.desc ?? "" } : item;
}

// ---------------------------------------------------------------- saving
const HOW = { title: "title", desc: "details", priority: "priority", order: "place" };
const failTitle = (item, what) => `${item.id}: ${what.map((w) => HOW[w]).join(" and ")} not saved`;

async function saveForm(o, item, cx) {
  const k = formKey(o, item.id), f = U.forms.get(k), ctx = o.ctx;
  if (!f || f.saving || !ctx) return;
  item = withDetails(o, item); // a short row does not say what the details are now; the plan's own file does
  const d = typed(f), changes = changesOf(d);
  if (!d.title.trim()) { f.err = "The title is empty. Give it one, then save."; cx.notify(); return; }
  if (!Object.keys(changes).length) { closeForm(k); cx.notify(); return; }
  f.saving = true;
  f.err = null;
  cx.notify();
  // Every word the owner types is kept before it goes anywhere (task P10.SS1.SH1.T234).
  let kept = null;
  if (!demo() && (changes.title !== undefined || changes.desc !== undefined)) {
    const text = [changes.title, changes.desc].filter((x) => x !== undefined).join("\n\n");
    try { kept = await keepInput({ kind: "plan-edit", where: ctx.root, fleet: ctx.fleet, to: item.id, task: item.id, text }); } catch (e) {
      f.saving = false;
      f.err = `Not saved: your words could not be kept on this computer first (${String(e?.message ?? e)}). They are still here.`;
      cx.notify();
      return;
    }
  }
  const why = await saveFields(ctx, item, changes, send(ctx), { where: placeOf(ctx), redraw: () => cx.notify() });
  f.saving = false;
  if (why) {
    f.err = `Not saved: ${why} Your words are still here; press Save to try again.`;
    if (kept) sentSuperseded(kept, `not saved (${why}); the words are still in the box`);
  } else {
    if (kept) sentOk(kept);
    // Words typed while it was being saved are a new edit on top of the saved one.
    f.base = { title: d.title.trim(), desc: d.desc, priority: d.priority };
    if (Object.keys(changesOf(typed(f))).length) keepDraft(k, f); else closeForm(k);
    o.refresh(cx);
  }
  cx.notify();
}
/** Sets one item's own priority at once ("" takes it off); what it shows may still come from above. */
export function setPriority(o, item, value, cx) {
  U.menu = null;
  cx.notify();
  if (!o.ctx || String(item.priority ?? "") === value) return;
  const f = U.forms.get(formKey(o, item.id));
  cx.spawn(async (cx) => {
    const why = await saveFields(o.ctx, item, { priority: value }, send(o.ctx), { where: placeOf(o.ctx), redraw: () => cx.notify() });
    if (why) toast(failTitle(item, ["priority"]), sentence(why), "error");
    else {
      if (f && f.priority === f.base.priority) { f.priority = value; f.base = { ...f.base, priority: value }; }
      const over = overOwn(o, item, value);
      if (over) toast(`${item.id}: its own priority is now ${WORD(value)}`, over, "info");
      o.refresh(cx);
    }
    cx.notify();
  });
}
const sentence = (s) => s[0].toUpperCase() + s.slice(1);
const siblingsOf = (o, item) => (o.view.kids.get(item.parent != null && o.view.byId.has(item.parent) ? item.parent : "") ?? []).map((x) => x.id);
function moveTo(o, item, move, cx) {
  if (!o.ctx || !move) return;
  const was = siblingsOf(o, item);
  cx.spawn(async (cx) => {
    const why = await saveOrder(o.ctx, item, move, was, send(o.ctx), { where: placeOf(o.ctx), redraw: () => cx.notify() });
    if (why) toast(failTitle(item, ["order"]), sentence(why), "error"); else o.refresh(cx);
    cx.notify();
  });
}
/** Moves an item one place "up" or "down", or to the "top", among its siblings. */
export function moveStep(o, item, way, cx) {
  if (o.sort === "priority") { toast("Sorted by priority", "Rows move only when the sort is My order.", "info"); return; }
  moveTo(o, item, stepMove(siblingsOf(o, item), item.id, way), cx);
}

// ---------------------------------------------------------------- priority, on a row and in the panel
const WORD = (v) => (PRIO[v] ?? PRIO.normal)[0];
const COLOR = (v) => (PRIO[v] ?? PRIO.normal)[1];
const parentOf = (o, item) => (item.parent != null ? o.view.byId.get(item.parent) ?? null : null);
/** Why an item whose own priority is `own` shows another one, in words; "" when it shows its own, or has none. */
function overOwn(o, item, own) {
  const p = own ? priorityOf(o.view.byId, { ...item, priority: own }) : null;
  return p?.from ? `It shows and counts as ${WORD(p.value)}, from ${p.from.id} above it.` : "";
}
/** The priorities to choose from; an item under another can also go back to its parent's. */
function choices(o, item) {
  const up = parentOf(o, item);
  return [...PRIORITY_IDS.map((v) => [v, WORD(v), COLOR(v)]), ...(up ? [["", `Same as ${up.id} (${WORD(priorityOf(o.view.byId, up).value)})`, "#00000000"]] : [])];
}
export function priorityChip(o, t, item, where = "row") {
  const id = `mp-pe-${o.ns}-${where}-prio-${item.id}`, open = U.menu === id;
  const p = priorityOf(o.view.byId, item);
  const chip = h_flex().id(id).flex_none().when(where === "row", (el) => el.w(84)).h(22).px(T.sp.sm).gap(T.sp.sm).rounded(T.r.chip).items_center().text_size(T.text.xs)
    .child(div().flex_none().size(T.dot).rounded_full().bg(COLOR(p.value)))
    .child(div().text_color(p.from ? t.dim : t.foreground).child(WORD(p.value)))
    .tooltip(p.from ? `${WORD(p.value)}, from ${p.from.id} ${p.from.title}${item.priority ? `; its own is ${WORD(item.priority)}` : ""}` : `Priority: ${WORD(p.value)}`);
  if (!o.ctx) return chip;
  const live = chip.cursor_pointer().hover((s) => s.bg(t.raised)).on_mouse_down("left", stop).child(iconEl("chevron-down", t.dim, 10));
  // A plan draws hundreds of rows: only the one whose list is open has a popover.
  if (!open) return live.on_click((_e, cx) => { U.menu = id; cx.notify(); });
  return Popover.new(`${id}-menu`).anchor("top_left").open(true).on_open_change((on, cx) => { if (!on && U.menu === id) { U.menu = null; cx.notify(); } })
    .trigger(live)
    .content(v_flex().id(`${id}-list`).w(210).py(T.sp.xs).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md()
      .children(choices(o, item).map(([v, label, color], i) => h_flex().id(`${id}-${v || "parent"}`).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
        .text_size(T.text.sm).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => setPriority(o, item, v, cx))
        .child(div().flex_none().size(T.dot).rounded_full().bg(color))
        .child(div().flex_1().min_w(0).truncate().child(label))
        .child(String(item.priority ?? "") === v ? iconEl("check", t.accent, 12) : div().w(12))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(String(i + 1))))));
}
/** What a row says of its last change: being saved, not saved (with why), or an edit not yet saved. */
export function rowMark(o, t, item) {
  if (!o.ctx) return null;
  const n = saveNote(o.ctx.key, item.id);
  const mark = (icon, text, color, tip) => h_flex().id(`mp-pe-${o.ns}-mark-${item.id}`).flex_none().gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(color).tooltip(tip).child(iconEl(icon, color, 11)).child(text);
  if (n?.state === "saving") return mark("loader", "Saving", t.muted, "Being written to the plan");
  if (n?.state === "failed") return mark("alert", "Not saved", BAD, sentence(n.why ?? ""));
  if (unsaved(o, item.id)) return mark("pencil", "Unsaved edit", WARN, "Words typed here are not saved yet. Open it to go on.");
  return null;
}

// ---------------------------------------------------------------- the rows: click, keys, drag
/** One row's click, keys and drag: `el` the drawn row, `toggle(cx)` opens or closes its branch, `open` whether it is. */
export function planRow(o, t, el, item, { toggle = null, open = false } = {}) {
  const { host } = o;
  const show = (cx) => { o.pick(item.id, cx); resumeEdit(o, item.id); cx?.notify?.(); };
  const click = (_e, cx) => {
    if (Date.now() - U.dragged < 300) return; // the release that ended a drag
    if (o.sel === item.id && toggle) toggle(cx); else { if (toggle && !open) toggle(cx); show(cx); }
    cx.notify();
  };
  const down = (e) => {
    if (o.ctx && o.sort !== "priority" && e?.position) U.drag = { ns: o.ns, id: item.id, y0: e.position.y, on: false, drop: null };
  };
  const menuId = `mp-pe-${o.ns}-row-prio-${item.id}`;
  const keys = {
    e: (cx) => startEdit(o, item.id, cx),
    p: (cx) => { if (o.ctx) U.menu = U.menu === menuId ? null : menuId; cx.notify(); },
    ...(toggle && !open ? { right: toggle } : {}), ...(toggle && open ? { left: toggle } : {}),
    ...(U.menu === menuId ? Object.fromEntries(choices(o, item).map(([v], i) => [String(i + 1), (cx) => setPriority(o, item, v, cx)])) : {}),
  };
  el = el.cursor_pointer().on_click(click).when(U.drag?.on && U.drag.ns === o.ns && U.drag.id === item.id, (x) => x.opacity(0.45));
  const nav = { key: `${o.ns}:${item.id}`, open: () => show({ notify() {} }), keys, move: (way, cx) => moveStep(o, item, way, cx), down };
  return host?.navMark ? host.navMark(el, nav) : el.on_mouse_down("left", down);
}
/** A Task's card on the board: the keyboard can land on it, Enter opens it and E edits it, as on its row. */
export function planCard(o, el, item, open) {
  return o.host?.navMark ? o.host.navMark(el, { key: `${o.ns}:card:${item.id}`, open, keys: { e: (cx) => startEdit(o, item.id, cx) } }, true) : el;
}
/** The rows' own box: it follows a drag anywhere in the window and draws the line where the row would land. `rowH`: one row's height. */
export function planRows(o, t, rows, els, rowH) {
  const box = v_flex().id(`mp-pe-${o.ns}-rows`).relative().children(els);
  const d = U.drag?.ns === o.ns ? U.drag : null;
  const line = d?.on && d.drop ? div().absolute().left(0).right(0).top(Math.max(0, d.drop.line * rowH - 1)).h(2).rounded_full().bg(t.accent) : null;
  return box
    .on_window_mouse_move((e, cx) => {
      const g = U.drag;
      if (!g || g.ns !== o.ns) return;
      if (e.pressed_button !== "left") { U.drag = null; cx.notify(); return; }
      if (!g.on && Math.abs(e.position.y - g.y0) < 6) return;
      const high = e.bounds?.height;
      if (!high) return;
      // The box is its rows and nothing else, so the pointer's share of its height is its share of the rows, at any zoom.
      const drop = dropAt(rows, g.id, (e.local_position.y / high) * rows.length);
      if (g.on && g.drop?.slot === drop?.slot) return;
      g.on = true;
      g.drop = drop;
      cx.notify();
    })
    .on_window_mouse_up("left", (_e, cx) => {
      const g = U.drag;
      if (!g || g.ns !== o.ns) return;
      U.drag = null;
      if (!g.on) return;
      U.dragged = Date.now();
      const item = o.view.byId.get(g.id);
      if (item && g.drop) moveTo(o, item, slotMove(siblingsOf(o, item), item.id, g.drop.slot), cx);
      cx.notify();
    })
    .when(Boolean(line), (el) => el.child(line));
}

// ---------------------------------------------------------------- the panel
const label = (t, text) => div().text_size(T.text.xs).font_medium().text_color(t.muted).child(text);
const lines = (text) => String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
/** A text as it was typed, its line breaks kept. */
const paragraphs = (t, id, text) => v_flex().id(id).children(lines(text).map((l) => (l.trim() === "" ? div().h(T.sp.md)
  : div().text_size(T.text.sm).line_height(`${T.lh.base}px`).text_color(t.foreground).whitespace_normal().child(l))));
const clock = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };

function noteLine(o, t, item) {
  const n = o.ctx ? saveNote(o.ctx.key, item.id) : null;
  if (!n) return null;
  const at = placeOf(o.ctx);
  const [text, color] = n.state === "saving" ? ["Saving…", t.muted]
    : n.state === "failed" ? [`${sentence(n.what.map((w) => HOW[w]).join(" and "))} not saved: ${n.why}`, BAD]
    : [`${sentence(n.what.map((w) => HOW[w]).join(" and "))} saved at ${clock(n.at)}${demo() ? " (demo: nothing was sent)" : at ? ` on ${at}` : ""}.${!demo() && liveDown() ? " The live store is away; other machines show it once it is back." : ""}`, OK];
  return div().id(`mp-pe-${o.ns}-note`).text_size(T.text.xs).text_color(color).whitespace_normal().child(text);
}

function editForm(o, t, item, f) {
  const k = formKey(o, item.id);
  f.save = (cx) => cx.spawn((cx) => saveForm(o, item, cx));
  const field = (box, tall) => box.w_full().px(T.sp.md).py(tall ? T.sp.sm : 0).rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground);
  const cancel = (_e, cx) => {
    const d = typed(f);
    if (Object.keys(changesOf(d)).length) U.dropped.set(k, d);
    closeForm(k);
    cx.notify();
  };
  const prio = choices(o, item);
  // A press on the page gives the page the keyboard (workspace.js), so the form keeps its own presses: a box clicked keeps it.
  return v_flex().id(`mp-pe-${o.ns}-form`).gap(T.sp.lg).on_mouse_down("left", stop)
    .child(v_flex().gap(T.sp.xs).child(label(t, "Title")).child(field(Input.new(f.title), false).h(T.h.inputLg)))
    .child(v_flex().gap(T.sp.xs).child(label(t, "Details")).child(field(Textarea.new(f.desc), true).h(300)))
    .child(v_flex().gap(T.sp.xs).child(label(t, "Priority")).child(h_flex().flex_wrap().gap(T.sp.sm).children(prio.map(([v, text, color]) => {
      const on = (String(f.priority ?? "") || (parentOf(o, item) ? "" : "normal")) === v; // a Planet with none set is Normal
      return h_flex().id(`mp-pe-${o.ns}-form-prio-${v || "parent"}`).h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer().border_1()
        .border_color(on ? t.accent : t.border).bg(on ? t.selected ?? t.hover : clear).text_size(T.text.xs).font_medium().text_color(on ? t.foreground : t.muted)
        .on_mouse_down("left", stop).on_click((_e, cx) => { f.priority = v; keepDraft(k, f); cx.notify(); })
        .when(v !== "", (el) => el.child(div().size(T.dot).rounded_full().bg(color))).child(text);
    })))
      .when(Boolean(overOwn(o, item, f.priority)), (el) => el.child(div().id(`mp-pe-${o.ns}-form-prio-over`).text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(overOwn(o, item, f.priority)))))
    .when(Boolean(f.err), (el) => el.child(h_flex().id(`mp-pe-${o.ns}-form-err`).gap(T.sp.md).items_start().p(T.sp.md).rounded(T.r.ctrl).border_1().border_color(BAD).bg(`${BAD}1a`)
      .child(div().flex_none().pt(T.sp.xxs).child(iconEl("alert", BAD, 13)))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(f.err))))
    .child(h_flex().gap(T.sp.md).items_center()
      .child(button(t, `mp-pe-${o.ns}-save`, f.saving ? "Saving…" : "Save", (_e, cx) => f.save(cx), { primary: true }))
      .child(button(t, `mp-pe-${o.ns}-cancel`, "Cancel", cancel, { ghost: true }))
      .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(t.dim).whitespace_normal().child("Kept on this computer as you type.")));
}

function details(o, t, item, cxRead) {
  const x = withDetails(o, item);
  if (x.desc === undefined) {
    const f = o.ctx ? fullPlan(o.ctx.key) : null;
    if (!o.ctx) return div().text_size(T.text.sm).text_color(t.dim).child("No details recorded.");
    if (!f?.err || f.loading) return div().text_size(T.text.sm).text_color(t.dim).child("Reading the details…");
    return v_flex().gap(T.sp.md).items_start()
      .child(div().text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`The details could not be read: ${f.err}`))
      .child(button(t, `mp-pe-${o.ns}-reread`, "Try again", (_e, cx) => cxRead(cx), { small: true }));
  }
  return x.desc.trim() ? paragraphs(t, `mp-pe-${o.ns}-desc`, x.desc) : div().text_size(T.text.sm).text_color(t.dim).child("No details yet.");
}

/**
 * The open item: its title, status, priority and full details, with Edit and the moves; `extra` is what the page adds below
 * (a Task's run, chat and so on), `status` its status line ([word, colour]), `progress` its Tasks done, `path` what is above it.
 */
export function itemPanel(o, t, item, { path = "", status = null, progress = "", extra = null } = {}) {
  const k = formKey(o, item.id), f = o.ctx ? U.forms.get(k) ?? null : null;
  const ids = siblingsOf(o, item), i = ids.indexOf(item.id);
  const reading = withDetails(o, item).desc === undefined;
  const mine = o.sort !== "priority";
  const act = (id, icon, text, on, click, tip) => {
    if (on) return button(t, `mp-pe-${o.ns}-${id}`, text, click, { small: true, iconName: icon }).tooltip(tip);
    return h_flex().id(`mp-pe-${o.ns}-${id}`).flex_none().gap(T.sp.sm).items_center().h(T.h.btnSm).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.border).opacity(0.45)
      .text_size(T.text.sm).font_medium().text_color(t.muted).tooltip(tip).child(iconEl(icon, t.muted, T.icon.sm)).child(text);
  };
  const step = (way) => (_e, cx) => moveStep(o, item, way, cx);
  const off = mine ? null : "Rows move only when the sort is My order";
  const dropped = U.dropped.get(k);
  return v_flex().id(`mp-pe-${o.ns}-panel`).gap(T.sp.lg)
    .child(h_flex().gap(T.sp.md).items_start()
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .when(Boolean(path), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(path)))
        .child(div().text_size(T.text.xs).text_color(t.muted).child(`${o.names(item.level)} ${item.id}`)))
      .child(iconButton(t, `mp-pe-${o.ns}-close`, "x", (_e, cx) => { o.close(cx); toView(); }, unsaved(o, item.id) ? "Close. Your unsaved words are kept." : "Close")))
    .child(div().text_size(T.text.lg).font_semibold().whitespace_normal().child(item.title))
    .child(h_flex().gap(T.sp.lg).items_center().flex_wrap()
      .when(Boolean(status), (el) => el.child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).text_color(t.foreground).child(div().size(T.dot).rounded_full().bg(status[1])).child(status[0])))
      .when(!f, (el) => el.child(priorityChip(o, t, item, "panel")))
      .when(!f && Boolean(overOwn(o, item, item.priority)), (el) => el.child(div().id(`mp-pe-${o.ns}-prio-from`).text_size(T.text.xs).text_color(t.muted).child(`from ${priorityOf(o.view.byId, item).from?.id}; its own is ${WORD(item.priority)}`)))
      .when(Boolean(progress), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).child(progress))))
    .when(!o.ctx && Boolean(o.why), (el) => el.child(div().id(`mp-pe-${o.ns}-why`).text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(o.why)))
    .when(Boolean(o.ctx) && !f, (el) => el.child(h_flex().gap(T.sp.sm).flex_wrap()
      .child(act("edit", "pencil", "Edit", !reading, (_e, cx) => startEdit(o, item.id, cx), reading ? "Its details are still being read" : "Edit the title, details and priority (E)"))
      .child(act("up", "chevron-up", "Move up", mine && i > 0, step("up"), off ?? (i > 0 ? "Move up (Shift+Up on its row)" : "It is the first")))
      .child(act("down", "chevron-down", "Move down", mine && i >= 0 && i < ids.length - 1, step("down"), off ?? (i < ids.length - 1 ? "Move down (Shift+Down on its row)" : "It is the last")))
      .child(act("top", "pin", "To top", mine && i > 0, step("top"), off ?? (i > 0 ? "Move to the top (Shift+Home on its row)" : "It is the first")))))
    .when(Boolean(noteLine(o, t, item)) && !f?.err, (el) => el.child(noteLine(o, t, item)))
    .when(Boolean(dropped) && !f, (el) => el.child(h_flex().id(`mp-pe-${o.ns}-dropped`).gap(T.sp.md).items_center()
      .child(div().text_size(T.text.xs).text_color(t.muted).child("Your changes were dropped."))
      .child(button(t, `mp-pe-${o.ns}-undrop`, "Put them back", (_e, cx) => { const g = openForm(o, item, dropped); keepDraft(k, g); cx.notify(); }, { small: true, ghost: true }))))
    .when(Boolean(f), (el) => el.child(editForm(o, t, item, f)))
    .when(!f, (el) => el.child(v_flex().gap(T.sp.xs).child(label(t, "Details")).child(details(o, t, item, (cx) => wantFull(o.ctx, cx, true)))))
    .when(Boolean(extra), (el) => el.child(div().h(1).bg(t.border)).child(extra));
}

/** After a save: the pages read the plan again now rather than at their next turn. */
export function planSaved(ctx, cx) {
  if (demo()) return;
  livePollNow();
  if (fullPlan(ctx.key)) wantFull(ctx, cx, true);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planeditview.js";
import { registerMod } from "./modreg.js";
registerMod("planeditview", SELF_MOD);
