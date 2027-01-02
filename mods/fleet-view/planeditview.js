// The part of a plan both of its pages share (task P30.SS1.SH1.T62; Artifacts, and a project's Plan tab): the panel an
// item opens in, its Edit form, the priority set from a row, the rows moved by hand or by key, and the sort choice.
// The rules and the writing are in planedit.js; this file only draws them and takes the clicks.
//
// Each page hands its tree in as `o`: { host, ns, ctx, why, view, sort, names, sel, pick(id, cx), close(cx), refresh(cx) }.
// `ctx` is where the plan is written (planedit.planCtx), or null with `why`, the plain reason it cannot be changed here.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea, Popover } from "gpui-base";
import { closeOverlay, openOverlay, shared, setShared, settings, terminals, theme } from "herdr";
import { T } from "./tokens.js";
import { button, iconButton, iconEl, clear, demo, pause,toast, PRIO, TASK_EN, TASK_COLOR, OK, WARN, BAD, fleetctlUrgent, fleetctlFor, readFileOn, isLocalFleet, machineShort, liveDown, liveProjectsNow, rememberFocus, silentText, fleetUnreachable, livePollNow, sleepMs, livePlanLabels } from "./lib.js";
import { planFileOf, planItemsOf } from "./projectsplan.js";
import { LEVELS, STATUSES, labelsFromExport, levelNames, planLabelsCall, plural, tallied, treeOf } from "./planmodel.js";
import { keepInput, sentOk, sentSuperseded } from "./ownerkeep.js";
import { draftsStore, OTHER_WINDOW } from "./drafts.js";
import {
  SORTS, PRIORITY_IDS, priorityOf, stepMove, slotMove, dropAt, saveFields, saveOrder, changesWait, saveNote, draftKey, packDraft, unpackDraft, changesOf, savedAlready, clashesOf,
  fullPlan, readFull, FULL_MS, TITLE_MAX, startable, startableNow, activatable, saveActivate, planCtx, authOf, authorizedIn, saveAuthorized, STARTED_MS, splitInto,
} from "./planedit.js";
import { isDecision } from "./counts.js";
import { MENU_KEYS, MENU_W, ROLL_W, menuEl, menuKey, menuLines, menuSign, newMenu } from "./planmenu.js";
import { newParts, partAt, partIs, partsHere, partsLook, partsOff } from "./drawpace.js";

// What is open on screen; no plan data. It outlives a redraw, a page change and a reload of the page's code.
const U = (globalThis.__fvPlanEditUi ??= { forms: new Map(), dropped: new Map(), menu: null, ctx: null, drag: null, dragged: 0, draftsAsked: false });
const formKey = (o, id) => draftKey(o.ctx?.key ?? "", id);
const stop = (_e, cx) => cx.stop_propagation();
const send = (ctx, timeout = 60000) => (argv) => (demo() ? Promise.resolve({ ok: true }) : fleetctlUrgent(ctx.fleet, argv, { timeout }));
/** The machine that holds the plan, by its short name; "" for this one. */
export const placeOf = (ctx) => (!ctx || isLocalFleet(ctx.fleet) ? "" : machineShort(ctx.fleet));

// ---------------------------------------------------------------- the levels' names
// Each plan's own labels, read once per plan and window and shared by every page, so one item has one name everywhere.
const L = (globalThis.__fvPlanLabels ??= new Map());
/** A plan's labels as they were read elsewhere (the Plan tab reads them with its other programs). */
export function keepLabels(ctx, labels) { if (ctx && labels) L.set(ctx.key, { labels, at: Date.now() }); }
/** The plan's labels, or null until they are in; with `cx` they are asked for, again after a minute when that failed. */
export function labelsFor(ctx, cx = null) {
  if (!ctx || demo()) return null;
  const had = L.get(ctx.key), live = livePlanLabels(ctx.fleet, ctx.name, Boolean(cx));
  if (live) keepLabels(ctx, levelNames(live));
  if (live !== undefined) return L.get(ctx.key)?.labels ?? null;
  if (had?.labels || !cx || (had && Date.now() - had.at < FULL_MS)) return had?.labels ?? null;
  L.set(ctx.key, { labels: null, at: Date.now() });
  cx.spawn(async (cx) => {
    const got = await readLabels(ctx);
    if (got) { keepLabels(ctx, got); cx.notify(); }
  });
  return null;
}
/**
 * A plan's level names: from the store's `plan` value, never from an export of the whole plan while there is a store; null
 * where they are not here yet or could not be read.
 */
export async function readLabels(ctx) {
  const live = livePlanLabels(ctx.fleet, ctx.name);
  if (live !== undefined) return live && levelNames(live);
  const [argv, opts] = planLabelsCall(ctx.root);
  const r = await fleetctlFor(ctx.fleet, argv, opts);
  return r.ok ? labelsFromExport(r.out) : null;
}

// ---------------------------------------------------------------- sort
export const planSort = () => (shared("mp.planSort") === "priority" ? "priority" : "mine");
export function sortSwitch(t, ns) {
  const now = planSort();
  return h_flex().id(`mp-pe-${ns}-sort`).flex_none().gap(T.sp.sm).items_center()
    .child(div().text_size(T.text.xs).text_color(t.dim).child("Sort"))
    .child(h_flex().h(T.h.btnSm).p(T.sp.xxs).gap(T.sp.xxs).rounded(T.r.ctrl).items_center().bg(t.raised).children(SORTS.map(([k, label]) => h_flex()
      .id(`mp-pe-${ns}-sort-${k}`).h(T.h.btnSm - 2 * T.sp.xxs).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.xs).font_medium()
      .text_color(now === k ? t.foreground : t.muted).bg(now === k ? t.background : clear)
      .on_mouse_down("left", stop).on_click((_e, cx) => { setShared("mp.planSort", k); draftsStore().set(SORT_KEY, k === "priority" ? k : ""); cx.notify(); }).child(label))));
}
const SORT_KEY = "plan-sort"; // the sort chosen last, kept with the drafts: the same after a restart
/** What stands over the plan of a machine that is offline: since when, and that nothing can be saved there now; else null. */
export function offlineLine(t, o) {
  const words = offlineWords(o);
  if (!words) return null;
  return h_flex().id(`mp-pe-${o.ns}-offline`).gap(T.sp.md).items_center().px(T.pad.card).py(T.sp.sm).rounded(T.r.ctrl).bg(`${WARN}1f`).border_1().border_color(WARN)
    .child(div().flex_none().child(iconEl("alert", WARN, T.icon.row)))
    .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.foreground).whitespace_normal()
      .child(`${words} What you type is kept.`));
}
/** That the plan's machine is offline, in words; "" when it is not. */
function offlineWords(o) {
  const fleet = o.ctx?.fleet;
  if (!fleet || isLocalFleet(fleet) || demo()) return "";
  // The live store away says nothing of the machine itself: its own banner stands over the page then.
  const since = liveDown() ? "" : silentText(fleet);
  if (!since && !fleetUnreachable(fleet)) return "";
  return `${placeOf(o.ctx)} is offline${since ? `: ${since}` : ""}. Changes to this plan cannot be saved now.`;
}

// ---------------------------------------------------------------- the drafts
/** Unsaved edits left from before (a restart, another page) are known once the drafts file is read. */
export function readDrafts(cx) {
  if (U.draftsAsked) return;
  U.draftsAsked = true;
  cx.spawn(async (cx) => { await draftsStore().load();
    if (shared("mp.planSort") == null && draftsStore().get(SORT_KEY) === "priority") setShared("mp.planSort", "priority");
    cx.notify();
  });
}
const otherOf = (o, id) => (o.ctx ? unpackDraft(draftsStore().get(formKey(o, id) + OTHER_WINDOW)) : null);
// This window's own kept words, but none that the plan already says.
function ownDraft(o, id) {
  const d = unpackDraft(draftsStore().get(formKey(o, id))), item = o.view.byId.get(id);
  return d && item && savedAlready(d, item) ? null : d;
}
const draftOf = (o, id) => (o.ctx ? ownDraft(o, id) ?? otherOf(o, id) : null);
/** Whether the item has words typed and not saved. */
export const unsaved = (o, id) => draftOf(o, id) != null;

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
  const f = { base, priority: v.priority ?? "", err: null, saving: false, clash: null };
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
  const f = openDraft(o, x, draftOf(o, id));
  if (o.sel !== id) o.pick(id, cx);
  cx.timer?.after?.(30, () => { try { f.title.focus(); } catch {} });
  cx.notify();
}
/** A row picked: an edit left unsaved comes back as it was typed. */
export function resumeEdit(o, id) {
  const item = o.view.byId.get(id), d = item ? draftOf(o, id) : null;
  if (d && !U.forms.has(formKey(o, id))) openDraft(o, item, d);
}
/** Whether Edit can open the item now: its plan can be changed and its details are in. */
export const canEdit = (o, id) => { const x = o.view.byId.get(id); return Boolean(o.ctx && x && withDetails(o, x).desc !== undefined); };
// Words only another window had typed become this one's as they are opened here.
function openDraft(o, item, d) {
  const k = formKey(o, item.id), s = draftsStore();
  const f = openForm(o, item, d);
  if (d && !s.get(k)) { s.set(k, packDraft(d)); s.set(k + OTHER_WINDOW, ""); }
  return f;
}
/** The other window's words for the same item take the boxes, and the ones in them are put aside in their place. */
function swapDraft(o, item, cx) {
  const k = formKey(o, item.id), s = draftsStore(), other = otherOf(o, item.id), f = U.forms.get(k);
  if (!other || !f) return;
  const mine = typed(f), changed = Object.keys(changesOf(mine)).length > 0;
  U.forms.delete(k);
  openForm(o, item, other);
  s.set(k, packDraft(other));
  s.set(k + OTHER_WINDOW, changed ? packDraft(mine) : "");
  cx.notify();
}

// ---------------------------------------------------------------- the whole plan, for a page that has its short rows
/** The plan's items as its own file (else `plan ls`) has them now: { items } or { err }. */
export async function readPlan(ctx) {
  if (!isLocalFleet(ctx.fleet) && liveDown()) return { err: `the live store is away, and ${placeOf(ctx)} is not asked until it is back` };
  const file = await readFileOn(isLocalFleet(ctx.fleet) ? null : ctx.fleet, planFileOf(ctx.root)).catch(() => null);
  const known = (list) => list.filter((x) => x && x.id != null && x.title && LEVELS.includes(x.level));
  const items = file?.ok ? planItemsOf(file.text) : null;
  if (items) return { items: known(items) };
  const r = await fleetctlFor(ctx.fleet, ["plan", "ls"], { json: true, root: ctx.root });
  return r.ok && Array.isArray(r.json) ? { items: known(r.json) } : { err: r.err || file?.err };
}
/** Reads the plan's own file (else `plan ls`) when it is due; the page is drawn again once it is in. */
export function wantFull(ctx, cx, force = false) {
  if (!ctx || demo()) return;
  const f = fullPlan(ctx.key);
  if (!force && f && (f.loading || Date.now() - f.at < FULL_MS)) return;
  cx.spawn(async (cx) => {
    // Laid out in a step of its own before any draw can have it: in the first draw of it that took 13 ms (task P30.SS1.SH1.T101).
    const read = async () => {
      const r = await readPlan(ctx);
      // Not while a change made here waits for the copy that is drawn: this one has it first, and laid out it would let go of it,
      // so the row sprang back under "Place saved" until the page's own copy had it too (task P33.SS1.SH2.T6).
      if (r?.items?.length && !changesWait(ctx.key)) { await pause(1); tallied(treeOf(ctx.key, r.items, planSort())); await pause(1); }
      return r;
    };
    if (await readFull(ctx.key, read, { force })) cx.notify();
  });
}
/**
 * While an authorized Task of the open plan has not started, its plan is read every FOLLOW_MS, so the panel says soon what the
 * Director did (task P30.SS1.SH1.T109): the page's own list is up to a minute old. Gives the newer copy of the two.
 */
export const FOLLOW_MS = 10000;
const following = new Set(); // the plans a next look is already asked for
export function followAuthorized(ctx, items, readAt, cx) {
  if (!ctx || demo()) return items;
  const f = fullPlan(ctx.key), now = f?.items && f.at > (readAt ?? 0) ? f.items : items;
  if (!now.some((x) => x.authorized?.at && !x.authorized.off && ["backlog", "todo", "blocked"].includes(x.status))) return now;
  if (!f || (!f.loading && Date.now() - f.at >= FOLLOW_MS)) wantFull(ctx, cx, true);
  if (!following.has(ctx.key)) {
    following.add(ctx.key);
    cx.timer.after(FOLLOW_MS, (cx) => { following.delete(ctx.key); cx.notify(); });
  }
  return now;
}
/** The item as the plan's own file has it at this moment, or null when that cannot be read. */
async function itemNow(o, id) {
  if (demo()) return null;
  const r = await readPlan(o.ctx).catch(() => null);
  const x = r?.items?.find((y) => String(y.id) === id);
  return x ? { ...x, desc: x.desc ?? "" } : null;
}
/** The item with its details, from the page's row or else the plan's own file; `desc` stays undefined while neither has it. */
function withDetails(o, item) {
  if (item.desc !== undefined || !o.ctx) return item;
  if (demo()) return { ...item, desc: "" };
  const full = fullPlan(o.ctx.key)?.items?.find((x) => String(x.id) === item.id);
  return full ? { ...item, desc: full.desc ?? "" } : item;
}

// ---------------------------------------------------------------- saving
const HOW = { title: "title", desc: "details", priority: "priority", status: "status", order: "place", authorized: "authorization", closed: "next Planet" };
const failTitle = (item, what) => `${item.id}: ${what.map((w) => HOW[w]).join(" and ")} not saved`;

async function saveForm(o, item, cx) {
  const k = formKey(o, item.id), f = U.forms.get(k), ctx = o.ctx;
  if (!f || f.saving || !ctx) return;
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
  item = withDetails(o, item); // a short row does not say what the details are now; the plan's own file does
  const d = typed(f), changes = changesOf(d);
  if (!d.title.trim()) { f.err = "The title is empty. Give it one, then save."; cx.notify(); return; }
  if ((changes.title?.length ?? 0) > TITLE_MAX) { f.err = `The title has ${changes.title.length} characters; ${TITLE_MAX} is the most. Put the rest in the details, then save.`; cx.notify(); return; }
  if (!Object.keys(changes).length) { closeForm(k); cx.notify(); return; }
  f.saving = true;
  f.err = null;
  cx.notify();
  // Someone else may have changed the same field since this edit began: his change is shown before it is written over. The plan
  // is read again for that, for 8 seconds at most; a plan that cannot be read now is compared as the page has it.
  const fresh = await Promise.race([itemNow(o, item.id), sleepMs(8000).then(() => null)]);
  const clash = clashesOf(d, fresh ?? item).filter((c) => !f.clash?.some((s) => s.name === c.name && s.theirs === c.theirs));
  if (clash.length) {
    f.saving = false;
    f.clash = clashesOf(d, fresh ?? item);
    cx.notify();
    return;
  }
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
    f.clash = null;
    if (Object.keys(changesOf(typed(f))).length) keepDraft(k, f); else closeForm(k);
    o.refresh(cx);
  }
  cx.notify();
  if (!why) await fadeSaved(cx);
}
/** The row says "Saved" for a while, then is drawn again without it. */
const SAVED_MS = 8000;
async function fadeSaved(cx) { await sleepMs(SAVED_MS + 200); cx.notify(); }
/** Sets one item's own priority at once ("" takes it off); what it shows may still come from above. */
export function setPriority(o, item, value, cx) {
  U.menu = null;
  cx.notify();
  if (!o.ctx || String(item.priority ?? "") === value) return;
  const f = U.forms.get(formKey(o, item.id));
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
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
    if (!why) await fadeSaved(cx);
  });
}
/** Sets one item's status at once; only where it is the item's own (followsBelow). */
export function setStatus(o, item, value, cx) {
  U.menu = null;
  cx.notify();
  if (!o.ctx || item.status === value) return;
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
  cx.spawn(async (cx) => {
    const why = await saveFields(o.ctx, item, { status: value }, send(o.ctx), { where: placeOf(o.ctx), redraw: () => cx.notify() });
    if (why) toast(failTitle(item, ["status"]), sentence(why), "error"); else o.refresh(cx);
    cx.notify();
    if (!why) await fadeSaved(cx);
  });
}
/** Whether an item's status comes from what is under it: any but a Task or work item, once it has more than work items below. */
const followsBelow = (o, item) => item.level !== "task" && item.level !== "item" && (o.view.kids.get(item.id) ?? []).some((x) => x.level !== "item");
/** Closes a Planet for new Tasks, which then go to `next`; "" opens it again (task P33.SS1.SH2.T9). */
function setClosed(o, item, next, cx) {
  if (!o.ctx || next === closedTo(o, item)) return;
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
  cx.spawn(async (cx) => {
    const why = await saveFields(o.ctx, item, { closed: next }, send(o.ctx), { where: placeOf(o.ctx), redraw: () => cx.notify() });
    if (why) toast(failTitle(item, ["closed"]), sentence(why), "error"); else o.refresh(cx);
    cx.notify();
    if (!why) await fadeSaved(cx);
  });
}
/** The Planet a closed one sends new Tasks to; "" while it is open. A short row does not say: the plan's own file does. */
function closedTo(o, x) {
  const row = x.desc === undefined && !x.detail && o.ctx ? fullPlan(o.ctx.key)?.items?.find((y) => String(y.id) === x.id) ?? x : x;
  return String(row.detail?.closed_next ?? "");
}
/** Start work NOW waits so long for its answer: the Director looks at once, and a start takes up to a minute. */
const NOW_MS = 120000;
const NOW_LOOK_MS = 1500;
/** Resolves once the plan holds the press on `tasks`: the command writes it first and answers when the Director has looked. */
function pressWritten(ctx, tasks) {
  const was = new Map(tasks.map((x) => [x.id, String(x.authorized?.at ?? "")]));
  return async () => {
    for (const end = Date.now() + NOW_MS; Date.now() < end; ) {
      await sleepMs(NOW_LOOK_MS);
      const r = await readPlan(ctx).catch(() => null);
      if (r?.items?.some((x) => was.has(String(x.id)) && x.authorized?.first && !x.authorized.off && x.authorized.at !== was.get(String(x.id)))) return;
    }
  };
}
/** Start work NOW: the same word, first in line, and the Director looks at once. The row says what came of it. */
function startNow(o, item, tasks, cx) {
  if (!o.ctx || !tasks.length || saveNote(o.ctx.key, item.id)?.state === "saving") return;
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
  cx.spawn(async (cx) => {
    const why = await saveAuthorized(o.ctx, item, tasks, true, send(o.ctx, NOW_MS), { where: placeOf(o.ctx), redraw: () => cx.notify(), now: true, written: demo() ? null : pressWritten(o.ctx, tasks) });
    if (why) toast(failTitle(item, ["authorized"]), sentence(why), "error"); else o.refresh(cx);
    cx.notify();
    if (!why) { await sleepMs(STARTED_MS + 200); cx.notify(); } // the row's "Started" goes
  });
}
/** Authorizes the item's work to start, or takes that back (task P30.SS1.SH1.T109). One press is the owner's word. */
function authorize(o, item, tasks, on, cx) {
  if (!o.ctx || !tasks.length || saveNote(o.ctx.key, item.id)?.state === "saving") return;
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
  cx.spawn(async (cx) => {
    const why = await saveAuthorized(o.ctx, item, tasks, on, send(o.ctx), { where: placeOf(o.ctx), redraw: () => cx.notify() });
    if (why) toast(failTitle(item, ["authorized"]), sentence(why), "error"); else o.refresh(cx);
    cx.notify();
  });
}
const sentence = (s) => s[0].toUpperCase() + s.slice(1);
/**
 * What Activate says of `n` Tasks: `tip` on the menu's line, `said` after the press, under "... is ready" (short, as a
 * notice cuts a longer line off). A start by itself is said only where the plan's project is known to have them on
 * (`[director] start = true`): elsewhere nothing starts until the First Mate does it.
 */
function activatedWords(o, n) {
  const key = planCtx(o.ctx)?.key, auto = (o.projects ?? liveProjectsNow()).some((p) => p?.director?.start === true && planCtx(p)?.key === key);
  const [it, its] = n > 1 ? ["them", "their"] : ["it", "its"];
  if (!auto) return { tip: `Ready; the First Mate starts ${it} in ${its} turn.`, said: `The First Mate starts ${it} in ${n > 1 ? "" : "its "}turn.` };
  const starts = n > 1 ? "they start" : "it starts";
  return { tip: `Ready: ${starts} in ${its} turn, after the ones you started.`, said: `${sentence(starts)} after the ones you started.` };
}
/** Activate (task P33.SS1.SH2.T4): ready, to start in its turn. It is not the owner's word to start, and changes no setting. */
function activate(o, item, tasks, cx) {
  if (!o.ctx || !tasks.length || saveNote(o.ctx.key, item.id)?.state === "saving") return;
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
  const words = activatedWords(o, tasks.length).said;
  cx.spawn(async (cx) => {
    const why = await saveActivate(o.ctx, item, tasks, send(o.ctx), { where: placeOf(o.ctx), redraw: () => cx.notify() });
    if (why) toast(failTitle(item, ["status"]), sentence(why), "error");
    else {
      toast(tasks.length > 1 ? `${tasks.length} ${plural(o.names("task"), tasks.length)} are ready` : `${item.level === "task" ? item.id : tasks[0].id} is ready`, words, "info");
      o.refresh(cx);
    }
    cx.notify();
    if (!why) await fadeSaved(cx);
  });
}
const siblingsOf = (o, item) => (o.view.kids.get(item.parent != null && o.view.byId.has(item.parent) ? item.parent : "") ?? []).map((x) => x.id);
function moveTo(o, item, move, cx) {
  if (!o.ctx || !move) return;
  const was = siblingsOf(o, item);
  o = { ...o }; // as it is now: a plan that is left meanwhile empties the page's own (planview.js letPlansGo)
  cx.spawn(async (cx) => {
    const why = await saveOrder(o.ctx, item, move, was, send(o.ctx), { where: placeOf(o.ctx), redraw: () => cx.notify() });
    if (why) toast(failTitle(item, ["order"]), sentence(why), "error"); else o.refresh(cx);
    cx.notify();
    if (!why) await fadeSaved(cx);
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
  return p?.from ? `It shows and counts as ${WORD(p.value)}, from its ${levelWord(o, p.from)} ${p.from.id}.` : "";
}
const levelWord = (o, x) => String(o.names(x.level));
/** Where the priority an item shows comes from, when it is not its own: "from its Planet P1; its own is Normal". */
function fromWords(o, item) {
  const p = priorityOf(o.view.byId, item);
  return p.from ? `from its ${levelWord(o, p.from)} ${p.from.id}${item.priority ? `; its own is ${WORD(item.priority)}` : ""}` : "";
}
/** The priorities to choose from; an item under another can also go back to its parent's. */
function choices(o, item) {
  const up = parentOf(o, item);
  return [...PRIORITY_IDS.map((v) => [v, WORD(v), COLOR(v)]), ...(up ? [["", `Same as ${up.id} (${WORD(priorityOf(o.view.byId, up).value)})`, "#00000000"]] : [])];
}
// Asked once a draw (`o` is made for each), not five times a row.
const pageW = (o) => (o.pageW ??= o.host?.layoutW?.() ?? 1000);
/** Whether the rows leave words out so the titles keep their room: beside an open panel, or in a narrow window. */
export const tight = (o) => Boolean(o.sel) || pageW(o) < 900;
/**
 * Whether the page is so narrow that a row's level is its colour alone. The LCARS layout's page is just under 700 in a window of
 * 1900, and a limit there moved the columns under the mouse.
 */
export const cramped = (o) => pageW(o) < 600;
const CHIP_W = 98;
export function priorityChip(o, t, item, where = "row") {
  const id = `mp-pe-${o.ns}-${where}-prio-${item.id}`, open = U.menu === id;
  const p = priorityOf(o.view.byId, item);
  // One it has from above says so on the row: "Urgent, from Planet"; beside an open panel or in a narrow window an arrow stands
  // for the words, so the titles keep their room.
  const worded = !tight(o);
  let chip = h_flex().id(id).flex_none().h(22).px(T.sp.sm).gap(T.sp.sm).rounded(T.r.chip).items_center().text_size(T.text.xs)
    .child(div().flex_none().size(T.dot).rounded_full().bg(COLOR(p.value)))
    .child(div().flex_none().text_color(p.from ? t.muted : t.foreground).child(WORD(p.value)));
  if (where === "row") {
    chip = chip.w(worded ? CHIP_W + 130 : CHIP_W);
    if (p.from) chip = chip.child(div().flex_none().text_color(t.dim).child(worded ? `from ${levelWord(o, p.from)}` : "↑"));
  }
  chip = chip.tooltip(p.from ? `${WORD(p.value)}, ${fromWords(o, item)} (${p.from.title ?? p.from.id})` : `Priority: ${WORD(p.value)}`);
  if (!o.ctx) return chip;
  const live = chip.cursor_pointer().hover((s) => s.bg(t.raised)).on_mouse_down("left", stop).child(iconEl("chevron-down", t.dim, 10));
  // A plan draws hundreds of rows: only the one whose list is open has a popover.
  if (!open) return live.on_click((_e, cx) => openMenu(id, pageCx(o, cx)));
  return pickList(t, id, live, choices(o, item), String(item.priority ?? ""), (v, cx) => setPriority(o, item, v, pageCx(o, cx)), (cx) => pageCx(o, cx));
}
/** An open list under `trigger`: `rows` are [value, words, colour], each with the number that picks it. */
function pickList(t, id, trigger, rows, now, pick, whose = (cx) => cx) {
  return Popover.new(`${id}-menu`).anchor("top_left").open(true).on_open_change((on, cx) => { if (!on && U.menu === id) { U.menu = null; whose(cx).notify(); } })
    .trigger(trigger)
    .content(v_flex().id(`${id}-list`).w(210).py(T.sp.xs).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover ?? t.surface).border_1().border_color(t.border).shadow_md()
      .children(rows.map(([v, label, color], i) => h_flex().id(`${id}-${v || "parent"}`).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
        .text_size(T.text.sm).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => pick(v, cx))
        .child(div().flex_none().size(T.dot).rounded_full().bg(color))
        .child(div().flex_1().min_w(0).truncate().child(label))
        .child(now === v ? iconEl("check", t.accent, 12) : div().w(12))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(String(i + 1))))));
}
const statusRows = STATUSES.map((s) => [s, TASK_EN[s], TASK_COLOR[s]]);
/** The open item's status: a list to change it where it is the item's own, else the word alone with where it comes from. */
function statusChip(o, t, item, [word, color]) {
  const id = `mp-pe-${o.ns}-panel-status-${item.id}`, open = U.menu === id;
  const chip = h_flex().id(id).flex_none().h(22).gap(T.sp.sm).rounded(T.r.chip).items_center().text_size(T.text.xs).text_color(t.foreground)
    .child(div().flex_none().size(T.dot).rounded_full().bg(color)).child(word);
  if (!o.ctx) return chip;
  if (followsBelow(o, item)) return chip.tooltip("Its status follows what is under it");
  const live = chip.px(T.sp.sm).cursor_pointer().hover((s) => s.bg(t.raised)).tooltip(`Status: ${word}`).on_mouse_down("left", stop).child(iconEl("chevron-down", t.dim, 10));
  if (!open) return live.on_click((_e, cx) => openMenu(id, cx));
  return pickList(t, id, live, statusRows, item.status, (v, cx) => setStatus(o, item, v, cx));
}
// An open list takes the keyboard when it is drawn; the page gets it back at once, so the page's list keys pick from it.
function openMenu(id, cx) {
  U.menu = id;
  closeCtx();
  cx.notify();
  if (id) cx.timer?.after?.(60, () => { if (U.menu === id) toView(); });
}
/** While a list of priorities or statuses is open, its numbers pick one and Esc closes it, whichever row the keyboard is on. */
function menuKeys(o) {
  const m = o.host && U.menu?.startsWith(`mp-pe-${o.ns}-`) ? /-(prio|status)-(.+)$/.exec(U.menu) : null;
  const item = m && o.ctx ? o.view.byId.get(m[2]) : null;
  if (!item) return;
  const [rows, set] = m[1] === "prio" ? [choices(o, item), setPriority] : [statusRows, setStatus];
  o.host.navKeys = Object.fromEntries(rows.map(([v], i) => [String(i + 1), (cx) => set(o, item, v, cx)]));
  o.host.navEsc = () => { U.menu = null; };
}
// ---------------------------------------------------------------- the menu of a right press (task P33.SS1.SH2.T1)
// One is open at a time, in U.ctx: which row or card (`where`) of which page's plan it is on, and what planmenu.js keeps of it.
const ctxOn = (o, item, where) => (U.ctx && U.ctx.id === item.id && U.ctx.where === where && U.ctx.ns === o.ns && U.ctx.plan === o.ctx?.key ? U.ctx : null);
function closeCtx() { if (U.ctx) U.ctx.gone = true; U.ctx = null; }
/** Why Start work can do nothing for a Task that is not authorized; "" when it can. `it`: "It", or whose Task it is. */
function notToStart(x, it) {
  if (x.status === "done") return `${it} is done`;
  if (isDecision(x)) return `${it} is a decision: it is answered, not started`;
  if (x.kind === "rea") return `${it} is a REA task: no agent is started for it`;
  if (x.status === "review") return it === "It" ? "Its work is finished and waits for a look" : `The work of ${it[0].toLowerCase()}${it.slice(1)} is finished and waits for a look`;
  return x.status === "doing" ? `${it} is being worked on` : "";
}
/** The Tasks an agent has a terminal for, in small letters, as this window lists them. */
export function agentTasks(ctx) {
  const low = (x) => String(x ?? "").toLowerCase();
  try { return new Set(terminals().filter((x) => x?.state !== "finished" && x?.labels?.["fleet.task"] && low(x.labels["fleet.spacedock"]) === low(ctx?.name)).map((x) => low(x.labels["fleet.task"]))); } catch { return new Set(); }
}
/** Why it cannot be split; "" when it can. Of a Task src/task-split.ts refuses the same. */
function notToSplit(o, x) {
  if (x.level !== "task") return (o.view.kids.get(x.id) ?? []).some((y) => y.level !== "item") ? "" : "It has nothing inside";
  if (x.withdrawn) return splitInto(x).length ? `It was split into ${splitInto(x).join(", ")}` : "It is withdrawn";
  if (x.status === "done" || x.status === "review") return "Its work is finished";
  if (isDecision(x)) return "It is a decision: it is answered, not split";
  if (x.kind === "rea") return "It is a REA task: it is not split";
  return ""; // with an agent at work too: it keeps one of the tickets (task P33.SS1.SH2.T3)
}
/** The Planets another can send its new Tasks to: open ones that are not done, and the one it names. */
function closeLine(o, item) {
  const now = closedTo(o, item), planet = o.names("epic");
  const to = (o.view.kids.get("") ?? []).filter((x) => x.level === "epic" && x.id !== item.id && (x.id === now || (x.status !== "done" && !closedTo(o, x))));
  return { now, label: now ? `Closed: new ${plural(o.names("task"), 2)} go to ${now}` : `Close for new ${plural(o.names("task"), 2)}`,
    rows: [...to.map((x) => [x.id, `${x.id} ${x.title}`]), ...(now ? [["", "Open again"]] : [])],
    off: !now && !to.length ? `Add a ${planet} first: new ${plural(o.names("task"), 2)} need one to go to` : "" };
}
/**
 * Opens the dialog that splits a Task (ticketsplit.js), or a Planet, Space Station or Ship (planetsplit.js). It is a view of its
 * own, so what it needs goes with it as plain values.
 */
function openSplit(o, item) {
  // Never one on another: the one still open, of either kind, is closed first. Its words are kept as its draft.
  if (globalThis.__fvSplitId) { try { closeOverlay(globalThis.__fvSplitId); } catch {} }
  const task = item.level === "task", role = task ? "ticketsplit" : "planetsplit";
  const ctx = { key: o.ctx.key, name: o.ctx.name, fleet: o.ctx.fleet, root: o.ctx.root };
  const names = task ? {} : { names: Object.fromEntries(["epic", "feature", "sprint"].map((l) => [l, String(o.names(l))])) };
  rememberFocus(role);
  globalThis.__fvSplitId = openOverlay({ mod: "fleet-view", props: { role, ctx, id: item.id, title: item.title, ...names }, kind: "dialog", modal: true, ...(task ? { width: 860, height: 0.88 } : { width: 0.9, height: 0.9 }) });
}
/** The lines of an item's menu (planmenu.js menuLines), with what holds for it now. */
export function menuOf(o, item) {
  const task = o.names("task"), fresh = startable(o.view, item), all = authorizedIn(o.view, item), back = all.filter((x) => !x.started);
  const ready = activatable(o.view, item), act = { label: "Activate", off: "", tip: activatedWords(o, ready.length).tip };
  const start = { label: "Start work", off: "" }, now = { label: "Start work NOW", off: "" }, take = { label: "Take back", off: "" };
  if (item.level === "task" || item.level === "item") {
    const x = item.level === "task" ? item : o.view.byId.get(item.parent), a = all[0];
    const it = item.level === "task" ? "It" : `Its ${task}`;
    start.off = item.status === "done" ? "It is done" : x ? notToStart(x, it) : `It has no ${task}`;
    // One authorized that waits can still be put in front.
    now.off = start.off || (a?.started ? "An agent has started" : "");
    if (item.level === "task" && !ready.length) act.off = item.status === "todo" ? "It is already To do" : item.hold != null || item.held ? "It is a decision: it is answered, not started" : notToStart(item, "It") || "It is blocked: it goes to To do when what it waits for is gone";
    if (a && !start.off) { start.label = `${authorizedAt(a.at)} · ${a.words}`; start.off = `${authorizedAt(a.at)}. ${a.words}`; }
    if (!back.length) take.off = a ? "An agent has started" : "It is not authorized";
  } else {
    const some = (n) => `${n} ${plural(task, n)}`, first = startableNow(o.view, item).length;
    if (ready.length) act.label = `Activate ${some(ready.length)}`; else act.off = `No ${task} inside is in Backlog`;
    if (first) now.label = `Start work NOW on ${some(first)}`; else now.off = `No ${task} inside is still to start`;
    if (fresh.length) start.label = `Start work on ${some(fresh.length)}`;
    else start.off = back.length ? `Every ${task} inside that is still to start is authorized` : `No ${task} inside is still to start`;
    if (back.length) take.label = `Take back for ${some(back.length)}`; else take.off = `No ${task} inside is authorized and still to start`;
  }
  const ids = siblingsOf(o, item), i = ids.indexOf(item.id), first = i > 0 ? "" : "It is the first";
  return menuLines({
    level: item.level, why: o.ctx ? offlineWords(o) : o.why || "This plan cannot be changed from here", activate: act, start, now, back: take,
    saving: Boolean(o.ctx) && saveNote(o.ctx.key, item.id)?.state === "saving",
    prio: { rows: choices(o, item), now: String(item.priority ?? "") }, status: { rows: statusRows, now: item.status },
    move: { off: o.sort === "priority" ? "Rows move only when the sort is My order" : "", up: first, down: i < ids.length - 1 ? "" : "It is the last", top: first },
    editOff: o.ctx && withDetails(o, item).desc === undefined ? "Its details are still being read" : "",
    splitOff: item.level === "item" ? "" : notToSplit(o, item), ...(item.level === "epic" ? { close: closeLine(o, item) } : {}),
  });
}
/** Opens the menu on an item's row or card, at `x`, `y` in it; `byKey` with its first line marked. */
export function openMenuOn(o, item, where, more, cx) {
  closeCtx();
  U.menu = null;
  U.ctx = newMenu({ id: item.id, where, ns: o.ns, plan: o.ctx?.key, ...more, ...(more.byKey ? { at: 0 } : {}) });
  if (o.ctx && !o.partial && withDetails(o, item).desc === undefined) wantFull(o.ctx, cx); // Edit needs them; a part of a plan reads the open one (planview.js)
  toView(); // Esc and the arrows are the menu's from here
  cx.notify();
}
function pickInMenu(o, item, line, row, cx) {
  closeCtx();
  if (line.key === "open") showRow(o, item, cx);
  if (line.key === "activate") activate(o, item, activatable(o.view, item), cx);
  if (line.key === "start") authorize(o, item, startable(o.view, item), true, cx);
  if (line.key === "now") startNow(o, item, startableNow(o.view, item), cx);
  if (line.key === "split") openSplit(o, item);
  if (line.key === "close") setClosed(o, item, row.value, cx);
  if (line.key === "back") authorize(o, item, authorizedIn(o.view, item).filter((x) => !x.started).map((x) => x.task), false, cx);
  if (line.key === "prio") setPriority(o, item, row.value, cx);
  if (line.key === "status") setStatus(o, item, row.value, cx);
  if (line.key === "move") moveStep(o, item, row.value, cx);
  if (line.key === "edit") startEdit(o, item.id, cx);
  cx.notify();
}
const ZOOM = () => { try { return Number(settings()?.zoom) || 1; } catch { return 1; } };
/** The right button on a row or card `el`, and the menu on it while it is open there. */
function withMenu(o, t, el, item, where) {
  el = el.on_mouse_down("right", (e, own) => {
    own.stop_propagation(); // the frame around the page has a menu of its own
    // The pointer is given in the window's pixels, and what is drawn is scaled by the zoom.
    const zoom = ZOOM(), at = e?.local_position ?? { x: 0, y: 0 }, wide = globalThis.window?.viewport_size?.()?.width;
    openMenuOn(o, item, where, { x: at.x / zoom, y: at.y / zoom, left: Boolean(wide) && (e?.position?.x ?? 0) + (MENU_W + ROLL_W) * zoom > wide }, pageCx(o, own));
  });
  const m = ctxOn(o, item, where);
  if (!m) return el;
  t ??= theme();
  return el.relative().border_color(t.accent).child(menuEl(t, `mp-pe-${o.ns}-ctx`, m, menuOf(o, item), {
    pick: (line, row, cx) => pickInMenu(o, item, line, row, pageCx(o, cx)),
    close: (cx) => { if (U.ctx === m) closeCtx(); pageCx(o, cx).notify(); },
    redraw: (cx) => pageCx(o, cx).notify(),
  }));
}
/** What an open menu shows, as text, for the block its row or card stands in; null when it is not open there. */
const ctxSign = (o, item, where) => { const m = ctxOn(o, item, where); return m && menuSign(m, menuOf(o, item)); };
/** The keys of a row or card that open its menu, hung `y` down from its top. While one is open the keys are the menu's. */
const ctxKeys = (o, item, where, y) => {
  const open = (cx) => openMenuOn(o, item, where, { x: T.sp.xxl, y, byKey: true }, cx);
  return { menu: open, f10: open }; // Shift+F10: the page's keys come here with no word of Shift
};
/** While the menu is open the arrows, Enter and Esc are its own, whichever row the keyboard is on. */
function ctxMenuKeys(o) {
  const m = o.host && U.ctx?.ns === o.ns ? U.ctx : null;
  if (!m) return;
  const item = m.plan === o.ctx?.key ? o.view.byId.get(m.id) : null;
  if (!item) { closeCtx(); return; } // it was taken out of the plan, or this is another plan
  o.host.navKeys = Object.fromEntries(MENU_KEYS.map((k) => [k, (cx) => {
    const got = U.ctx === m ? menuKey(m, menuOf(o, item), k) : null;
    if (got?.pick) pickInMenu(o, item, ...got.pick, cx);
  }]));
  o.host.navEsc = closeCtx;
}

/** How wide the words of a Task pressed Start work NOW may be on its row; a page under 780, as the LCARS layout's, has less room. */
const nowWide = (o) => (pageW(o) < 780 ? 250 : 340);
/** What a row says of its last change: being saved, not saved (with why), or an edit not yet saved. */
export function rowMark(o, t, item) {
  if (!o.ctx) return null;
  const n = saveNote(o.ctx.key, item.id);
  const mark = (icon, text, color, tip) => h_flex().id(`mp-pe-${o.ns}-mark-${item.id}`).flex_none().gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(color).tooltip(tip).child(iconEl(icon, color, 11)).when(o.sel !== item.id && !cramped(o), (el) => el.child(text)); // the open one's panel has the words; its title keeps its room
  if (n?.state === "saving") return mark("loader", "Saving", t.muted, "Being written to the plan");
  if (n?.state === "failed") return mark("alert", "Not saved", BAD, sentence(n.why ?? ""));
  // `o` is made for one draw: whether the plan has any words not saved is asked once in it, not twice a row.
  if ((o.anyDraft ??= draftsStore().any(draftKey(o.ctx.key, ""))) && unsaved(o, item.id)) return mark("pencil", "Unsaved edit", WARN, "Words typed here are not saved yet. Open it to go on.");
  if (n?.state === "saved" && Date.now() - n.at < SAVED_MS) return mark("check", "Saved", OK, savedWords(o, n));
  const a = authOf(o.view, item), into = splitInto(item);
  if (into.length) return mark("git-branch", `Split into ${into.map((id, i) => (i ? id.slice(id.lastIndexOf(".") + 1) : id)).join(", ")}`, t.muted, `Closed: split into ${into.join(", ")}`);
  if (a?.words === "Started") return mark("check", "Started", OK, `${authorizedAt(a.at)}. An agent has started on it`);
  // Pressed Start work NOW: what it waits for stands on the row, not only under the pointer. Beside an open panel the title needs the room.
  if (a?.now && !a.started && !o.sel && !cramped(o)) return h_flex().id(`mp-pe-${o.ns}-now-mark-${item.id}`).flex_none().max_w(nowWide(o)).gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(a.state === "waiting" ? WARN : OK)
    .tooltip(`${authorizedAt(a.at)}. ${a.words}`).child(div().flex_none().child(iconEl("play", a.state === "waiting" ? WARN : OK, 11))).child(div().min_w(0).truncate().child(a.words));
  if (a && !a.started) return h_flex().id(`mp-pe-${o.ns}-auth-mark-${item.id}`).flex_none().items_center().tooltip(`${authorizedAt(a.at)}. ${a.words}`).child(iconEl("play", a.state === "waiting" ? WARN : OK, 11));
  return null;
}

/**
 * How many rows of a plan one draw makes; a press on "N more rows" adds as many. A plan half read, or with all of it opened, is
 * hundreds of rows, more than the runtime lets one draw do: the page then said it could not be drawn (task P30.SS1.SH1.T98).
 */
export const ROWS = 140;
export const moreRows = (t, ns, left, more) => button(t, `mp-pe-${ns}-more-rows`, `${left} more rows`, (_e, cx) => { more(); cx.notify(); }, { small: true, ghost: true });

// ---------------------------------------------------------------- the rows: click, keys, drag
/** Whether the open item's panel stands over the rows, not beside them (workspace.js takeSide). */
const panelCovers = (o) => Boolean(o.sel && o.host?.layoutW && o.host.sideW >= Math.floor(o.host.layoutW()));
const showRow = (o, item, cx) => { o.pick(item.id, cx); resumeEdit(o, item.id); cx?.notify?.(); };
const rowMenu = (o, item) => `mp-pe-${o.ns}-row-prio-${item.id}`;
/** One row as the page's list keys know it, drawn or not. */
function rowNav(o, item, { toggle = null, open = false } = {}) {
  const down = (e) => {
    if (o.ctx && o.sort !== "priority" && e?.position) U.drag = { ns: o.ns, id: item.id, y0: e.position.y, on: false, drop: null };
  };
  const keys = {
    e: (cx) => startEdit(o, item.id, cx),
    p: (cx) => {
      if (!o.ctx) return;
      // The open item's panel covers the rows (a narrow page, as in the LCARS layout): the list opens at the priority in it. While
      // the item is edited the form has the priorities themselves.
      const over = panelCovers(o), id = over ? `mp-pe-${o.ns}-panel-prio-${o.sel}` : rowMenu(o, item);
      if (over && U.forms.has(formKey(o, o.sel))) return;
      openMenu(U.menu === id ? null : id, cx);
    },
    ...(toggle && !open ? { right: toggle } : {}), ...(toggle && open ? { left: toggle } : {}),
    ...ctxKeys(o, item, "row", T.h.rowTall),
  };
  // The open menu has the keys: a row's own come before the page's (workspace.js onKey), so it has none then.
  return { key: `${o.ns}:${item.id}`, open: () => showRow(o, item, { notify() {} }), keys: U.ctx?.ns === o.ns ? {} : keys, move: (way, cx) => moveStep(o, item, way, cx), down };
}
/** One row's click, keys and drag: `el` the drawn row, `toggle(cx)` opens or closes its branch, `open` whether it is. */
export function planRow(o, t, el, item, how = {}) {
  const { host } = o, { toggle = null, open = false } = how;
  const click = (_e, own) => {
    if (Date.now() - U.dragged < 300) return; // the release that ended a drag
    const cx = pageCx(o, own);
    if (o.sel === item.id && toggle) toggle(cx); else { if (toggle && !open) toggle(cx); showRow(o, item, cx); }
    cx.notify();
  };
  // The open one has an outline, as an open Task's card has: the row under the mouse is shaded too.
  el = el.border_1().border_color(o.sel === item.id ? t.accent : clear).cursor_pointer().on_click(click);
  if (U.drag?.on && U.drag.ns === o.ns && U.drag.id === item.id) el = el.opacity(0.45);
  el = withMenu(o, t, el, item, "row");
  const nav = rowNav(o, item, how);
  if (o.blocks && host?.navShow) return host.navShow(el, nav);
  return host?.navMark ? host.navMark(el, nav) : el.on_mouse_down("left", nav.down);
}
/**
 * The title of a tree's row. It wraps onto a second line; the row's height is fixed (the rows are placed by it), so a title
 * longer than that stops at the row's edge, covers nothing, and is read whole when pointed at (task P30.SS2.SH3.T3).
 */
export const rowTitle = (id, title) => div().id(id).flex_1().min_w(0).max_h(T.h.rowTall).overflow_hidden().whitespace_normal()
  .text_size(T.text.sm).tooltip(title).child(title);
const cardNav = (o, item, open) => ({ key: `${o.ns}:card:${item.id}`, open, keys: U.ctx?.ns === o.ns ? {} : { e: (cx) => startEdit(o, item.id, cx), ...ctxKeys(o, item, "card", T.sp.xxl) } });
/** A Task's card on the board: the keyboard can land on it, Enter opens it and E edits it, as on its row. */
export function planCard(o, el, item, open) {
  el = withMenu(o, null, el, item, "card");
  if (o.blocks && o.host?.navShow) return o.host.navShow(el, cardNav(o, item, open), true); // the page's draw has told the keyboard of it
  return o.host?.navMark ? o.host.navMark(el, cardNav(o, item, open), true) : el;
}
/** A card not drawn, far from the part on screen: the keyboard passes over it as over the others. */
export const farCard = (o, item, open) => o.host?.navPush?.(cardNav(o, item, open));

/** About how far down its page the first row stands. A little off does no harm: MORE_PX is drawn on both sides of the screen. */
export const ROWS_TOP = 110;
/** How much of a page is drawn above and below the part on screen, so a turn of the wheel finds rows there (workspace.js looks every 100 ms). */
export const MORE_PX = 400;
/**
 * Which part of the page to draw, { top, bottom } in the page's own pixels, or null for all of it: a page that cannot say where it
 * stands. The host is told, so it draws again once the reader has scrolled on (task P30.SS2.SH2.T3).
 */
export function drawnPart(host, more = MORE_PX) {
  const band = host?.bandFollowed ? host.pageBand?.() ?? null : null;
  if (!band) return null;
  host.bandDrawn = band.top;
  host.bandStep = Math.min(200, more * 0.6); // how far the reader goes before the next draw
  return { top: band.top - more, bottom: band.bottom + more };
}
// ---- rows in blocks, each a view of its own (task P30.SS2.SH1.T11)
/** How wide the column of the counts is, so that the longest stands on one line: "0/209" broke after "0/20" (task P30.SS2.SH1.T11). */
export const countWide = (texts, least) => Math.max(least, ...texts.map((x) => Math.ceil(String(x).length * 7.5)));
/** How many rows one block has: about 1,100 calls, half of what a draw has on a busy machine. */
export const BLOCK = 10;
/**
 * The blocks of the tree `ns` on the page `host`, or null where a view can hold none (the screen check, most tests): the rows are
 * then drawn in the page. The runtime gives every view its own 50 ms and draws it again only when it is told to, so the page's own
 * draw has the places only, and a change in one row draws its block (drawpace.js).
 */
export function rowBlocks(host, ns, cx) {
  if (!host?.navShow || !cx?.timer?.after || partsHere(cx)) return null;
  const name = `tree ${ns}`;
  const b = (host.treeParts ??= newParts(name));
  if (b.name !== name) { restBlocks(b); b.name = name; }
  b.on = true;
  // A timer's `cx` is that of the view that set it, whoever uses it: a press in a block is the page's to answer (pageCx).
  partsLook(b, cx, (cx) => { b.pageCx = cx; });
  return b;
}
/**
 * The plan these blocks showed is left: they hold nothing of it, and wait without a name for the next plan. Their views stay and are
 * used again. The app frees no view that has drawn, so with new ones for every visit each visit's rows and cards stayed for good
 * (task P31.SS1.SH1.T40: 14 places and as many copies more a round).
 */
export function restBlocks(blocks) {
  // What is under way for them ends (a look, a wait for a picture), as when they are gone (drawpace.js partsGone).
  blocks.turn = (blocks.turn ?? 0) + 1;
  Object.assign(blocks, { name: "", on: false, looking: 0, again: false, pageCx: null });
  blocks.queue.clear();
  for (const p of blocks.places.values()) {
    Object.assign(p, { want: { sig: null, draw: () => div() }, blank: null, front: -1, back: -1, shown: -1, asked: 0, off: true, over: false, stay: false, ms: 0, cutAt: 0, cutRow: 0, notBefore: 0 });
    for (const c of p.copies) if (c) Object.assign(c, { sig: null, said: null, open: false, bad: false, old: false });
  }
}
/** Of the blocks whose names begin with `kind`, those not in `names` are gone from the page; the others are not asked about. */
export function blocksOff(blocks, kind, names) {
  partsOff(blocks, new Set([...names, ...[...blocks.places.keys()].filter((x) => !x.startsWith(kind))]));
}
/**
 * The page's own `cx` for a press on a row that is drawn in a block: the block's would draw that block only, as it was. So would
 * the work the press starts: a task belongs to the view that runs as it is begun, which is the block whoever's `cx` begins it, and
 * Herdr lets no other view be named. So what that work draws is the page too. What Start work NOW came to was drawn up to 13 s
 * late, whenever something else drew the page (task P33.SS1.SH2.T10).
 */
export const pageCx = (o, cx) => (o.blocks?.pageCx ? drawsPage(o.blocks.pageCx, o.blocks.pageCx) : cx);
/** `cx`, and that of every task and timer begun with it, whose notify() draws the view of `page`. */
function drawsPage(cx, page) {
  const then = (f) => (c) => f(drawsPage(c ?? cx, page));
  const own = {
    notify: (...to) => page.notify(...to),
    spawn: (body, ...more) => cx.spawn(then(body), ...more),
    timer: { after: (ms, f, ...more) => cx.timer.after(ms, then(f), ...more), every: (ms, f, ...more) => cx.timer.every(ms, then(f), ...more) },
  };
  return new Proxy(own, { get: (_t, k) => own[k] ?? (typeof cx[k] === "function" ? cx[k].bind(cx) : cx[k]) });
}
/** All that a row shows besides its own fields, as text: its block is drawn again when that changes. */
export function rowSign(o, item) {
  const p = priorityOf(o.view.byId, item), n = o.ctx ? saveNote(o.ctx.key, item.id) : null, a = o.ctx ? authOf(o.view, item) : null, menu = U.menu === rowMenu(o, item);
  return [item.id, item.title, item.level, item.status, item.machine, item.priority, p.value, p.from?.id, p.from?.title, o.sel === item.id, o.host?.navSelKey?.() === `${o.ns}:${item.id}`,
    Boolean(U.drag?.on && U.drag.ns === o.ns && U.drag.id === item.id), n && [n.state, n.why, n.state === "saved" && Date.now() - n.at < SAVED_MS && savedWords(o, n)], o.ctx ? unsaved(o, item.id) : false,
    a && [a.at, a.state, a.words, a.started], menu && choices(o, item), ctxSign(o, item, "row")];
}
/** How many cards of a column one block has: about 360 calls. */
export const CARD_BLOCK = 4;
/** One block of a column's cards: `sign(x)` is all that a card shows, as text; `room` how high they are together. */
export function cardBlock(o, t, name, list, card, sign, room, stay) {
  partIs(o.blocks, name, JSON.stringify([t, o.ns, o.ctx?.key, list.map((x) => [sign(x), o.host.navSelKey() === `${o.ns}:card:${x.id}`, ctxSign(o, x, "card")])]),
    () => v_flex().gap(T.sp.sm).children(list.map(card)), { room, stay: stay || list.some((x) => ctxOn(o, x, "card")) });
  (o.cardNames ??= new Set()).add(name);
  return partAt(o.blocks, name, room);
}
/** The rows from `i` on, one block of them: `sign(row)` is the row's own part of its text. */
function rowBlock(o, t, rows, i, draw, rowH, sign, look) {
  const some = rows.slice(i, i + BLOCK), name = `rows${i}`;
  for (const r of some) o.host.navPush(rowNav(o, r.item, r));
  partIs(o.blocks, name, JSON.stringify([look, some.map((r) => [rowSign(o, r.item), sign(r)])]), () => v_flex().children(some.map((r, k) => draw(r, i + k))), { room: some.length * rowH,
    stay: some.some((r) => U.menu === rowMenu(o, r) || ctxOn(o, r, "row")) }); // an open list stays in the picture it was opened in
  o.blockNames.add(name);
  return partAt(o.blocks, name, some.length * rowH);
}
/**
 * The rows' own box: it follows a drag anywhere in the window and draws the line where the row would land. `rows`: every row, as
 * { id, parent, depth, item, toggle, open }; `draw(row, i)` makes one; `rowH`: one row's height; `top`: where the first stands.
 * Only the rows near the part on screen are made: 140 of them took more than half of what a draw has. An empty room as high as
 * the others stands in their place, so the page is as long and every row where it was; the keyboard knows them all.
 */
/** This many rows or fewer are drawn in the page itself. */
export const SHORT_ROWS = 12;
export function planRows(o, t, rows, draw, rowH, top = ROWS_TOP, sign = null) {
  const part = drawnPart(o.host), els = [];
  let gap = 0;
  // A short list is drawn with the page. A block is drawn a frame after the page that places it and shown a frame later
  // still, and a window nobody sees draws a frame seldom: the Plan page stood without its rows (task P39.SS2.SH2.T8).
  const inBlocks = Boolean(sign && o.blocks) && rows.length > SHORT_ROWS;
  if (!inBlocks && o.blocks && sign) blocksOff(o.blocks, "rows", new Set());
  const look = inBlocks ? [t, o.ns, o.sort, tight(o), cramped(o), nowWide(o),Boolean(o.sel), o.ctx?.key, LEVELS.map(o.names)] : null;
  if (inBlocks) o.blockNames = new Set();
  const room = () => { if (gap) els.push(div().id(`mp-pe-${o.ns}-room-${els.length}`).flex_none().h(gap * rowH)); gap = 0; };
  const near = (i) => !part || (top + (i + 1) * rowH >= part.top && top + i * rowH <= part.bottom) || U.menu === rowMenu(o, rows[i]) || Boolean(ctxOn(o, rows[i], "row"));
  if (inBlocks) {
    for (let i = 0; i < rows.length; i += BLOCK) {
      const n = Math.min(BLOCK, rows.length - i);
      if (Array.from({ length: n }, (_, k) => near(i + k)).some(Boolean)) { room(); els.push(rowBlock(o, t, rows, i, draw, rowH, sign, look)); continue; }
      gap += n;
      for (const r of rows.slice(i, i + n)) o.host.navPush(rowNav(o, r.item, r));
    }
    blocksOff(o.blocks, "rows", o.blockNames);
  } else rows.forEach((r, i) => {
    const y = top + i * rowH;
    // The row whose list of priorities is open keeps it, wherever it is.
    if (!part || (y + rowH >= part.top && y <= part.bottom) || U.menu === rowMenu(o, r) || ctxOn(o, r, "row")) { room(); els.push(draw(r, i)); return; }
    gap++;
    o.host.navPush?.(rowNav(o, r.item, r));
  });
  room();
  const box = v_flex().id(`mp-pe-${o.ns}-rows`).relative().children(els);
  // Esc closes an open list of priorities (menuKeys), else the panel (its unsaved words are kept), else what it did before.
  if (o.host && o.sel && rows.length) o.host.navEsc = () => o.close({ notify() {} });
  menuKeys(o);
  ctxMenuKeys(o);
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Authorized 14:20", with the day when that is not today. */
function authorizedAt(iso) {
  const d = new Date(iso), today = d.toDateString() === new Date().toDateString();
  return `Authorized ${today ? "" : `${d.getDate()} ${MONTHS[d.getMonth()]} `}${clock(d.getTime())}`;
}
const MOST_WAITING = 5; // of a Ship's waiting Tasks, those named in its panel
/** What became of the owner's word on the open item: when it was given, how its Tasks stand, and Take back while one has not started. */
function authLine(o, t, item) {
  const all = o.ctx ? authorizedIn(o.view, item) : [];
  if (!all.length) return null;
  const one = item.level === "task" || item.level === "item"; // a work item says how its Task stands
  const count = (state) => all.filter((x) => x.state === state).length;
  const words = one ? all[0].words : `${all.length} ${plural(o.names("task"), all.length)}: ${["working", "starting", "waiting"].filter(count).map((s) => `${count(s)} ${s}`).join(", ")}`;
  const back = all.filter((x) => !x.started).map((x) => x.task);
  const waiting = one ? [] : all.filter((x) => x.state === "waiting");
  const color = all.some((x) => x.state === "waiting") ? WARN : OK;
  const line = (text) => div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(text);
  return h_flex().id(`mp-pe-${o.ns}-auth`).gap(T.sp.md).items_start()
    .child(div().flex_none().pt(T.sp.sm).child(iconEl("play", color, 13)))
    .child(v_flex().flex_1().min_w(0).pt(T.sp.xs).gap(T.sp.xs)
      .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(`${authorizedAt(all.map((x) => x.at).sort().at(-1))} · ${words}`))
      .children(waiting.slice(0, MOST_WAITING).map((x) => line(`${x.task.id}: ${x.words}`)))
      .when(waiting.length > MOST_WAITING, (el) => el.child(line(`and ${waiting.length - MOST_WAITING} more`))))
    .when(back.length > 0, (el) => el.child(button(t, `mp-pe-${o.ns}-take-back`, "Take back", (_e, cx) => authorize(o, item, back, false, cx), { small: true, ghost: true })
      .tooltip(one ? "No agent has started: take the authorization back" : "Take it back for every Task no agent has started on")));
}

const savedWords = (o, n) => {
  const at = placeOf(o.ctx);
  return `${sentence(n.what.map((w) => HOW[w]).join(" and "))} saved at ${clock(n.at)}${demo() ? " (demo: nothing was sent)" : at ? ` on ${at}` : ""}.${!demo() && liveDown() ? " The live store is away; other machines show it once it is back." : ""}`;
};
function noteLine(o, t, item) {
  const n = o.ctx ? saveNote(o.ctx.key, item.id) : null;
  if (!n) return null;
  const [text, color] = n.state === "saving" ? ["Saving…", t.muted]
    : n.state === "failed" ? [`${sentence(n.what.map((w) => HOW[w]).join(" and "))} not saved: ${n.why}`, BAD]
    : [savedWords(o, n), OK];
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
  const setPrio = (v, cx) => { f.priority = v; keepDraft(k, f); cx.notify(); };
  // Esc drops the edit as Cancel does ("Put them back" stays); Ctrl+1 to 5 (Cmd on the Mac) picks the priority.
  const onKey = (e, cx) => {
    const m = e.modifiers ?? {};
    if (e.key === "escape") cancel(e, cx);
    else if ((m.control || m.platform) && !m.alt && !m.shift && prio[Number(e.key) - 1]) setPrio(prio[Number(e.key) - 1][0], cx);
    else return;
    cx.stop_propagation();
  };
  const other = otherOf(o, item.id);
  const box = (id, color, icon, body) => h_flex().id(id).gap(T.sp.md).items_start().p(T.sp.md).rounded(T.r.ctrl).border_1().border_color(color).bg(`${color}1a`)
    .child(div().flex_none().pt(T.sp.xxs).child(iconEl(icon, color, 13))).child(body);
  const theirs = (c) => (c.name === "priority" ? WORD(c.theirs) : c.theirs.length > 400 ? `${c.theirs.slice(0, 400)}…` : c.theirs || "(empty)");
  const takeTheirs = (c) => (_e, cx) => {
    if (c.name === "title") f.title.set_value(c.theirs); else if (c.name === "desc") f.desc.set_value(c.theirs); else f.priority = c.theirs;
    f.base = { ...f.base, [c.name]: c.theirs };
    f.clash = f.clash.filter((x) => x !== c);
    if (!f.clash.length) f.clash = null;
    keepDraft(k, f);
    cx.notify();
  };
  // A press on the page gives the page the keyboard (workspace.js), so the form keeps its own presses: a box clicked keeps it.
  return v_flex().id(`mp-pe-${o.ns}-form`).gap(T.sp.lg).on_mouse_down("left", stop).on_key_down(onKey)
    .when(Boolean(other), (el) => el.child(box(`mp-pe-${o.ns}-form-other`, WARN, "alert", v_flex().flex_1().min_w(0).gap(T.sp.sm).items_start()
      .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child("Another window has other words typed for this item. Both are kept."))
      .child(button(t, `mp-pe-${o.ns}-form-swap`, "Show the other words", (_e, cx) => swapDraft(o, item, cx), { small: true })))))
    .child(v_flex().gap(T.sp.xs).child(label(t, "Title")).child(field(Input.new(f.title), false).h(T.h.inputLg)))
    .child(v_flex().gap(T.sp.xs).child(label(t, "Details")).child(field(Textarea.new(f.desc), true).h(300)))
    .child(v_flex().gap(T.sp.xs).child(label(t, "Priority")).child(h_flex().flex_wrap().gap(T.sp.sm).children(prio.map(([v, text, color], i) => {
      const on = (String(f.priority ?? "") || (parentOf(o, item) ? "" : "normal")) === v; // an epic with none set is Normal
      return h_flex().id(`mp-pe-${o.ns}-form-prio-${v || "parent"}`).h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer().border_1()
        .border_color(on ? t.accent : t.border).bg(on ? t.selected ?? t.hover : clear).text_size(T.text.xs).font_medium().text_color(on ? t.foreground : t.muted)
        .on_mouse_down("left", stop).on_click((_e, cx) => setPrio(v, cx)).tooltip(`Ctrl+${i + 1}`)
        .when(v !== "", (el) => el.child(div().size(T.dot).rounded_full().bg(color))).child(text);
    })))
      .when(Boolean(overOwn(o, item, f.priority)), (el) => el.child(div().id(`mp-pe-${o.ns}-form-prio-over`).text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(overOwn(o, item, f.priority)))))
    .when(Boolean(f.clash), (el) => el.child(box(`mp-pe-${o.ns}-form-clash`, WARN, "alert", v_flex().flex_1().min_w(0).gap(T.sp.sm).items_start()
      .children((f.clash ?? []).flatMap((c) => [
        div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(`Not saved yet: the ${HOW[c.name]} ${c.name === "desc" ? "were" : "was"} changed elsewhere while you were typing, to:`),
        div().text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(theirs(c)),
        button(t, `mp-pe-${o.ns}-form-take-${c.name}`, `Take that ${HOW[c.name]}`, takeTheirs(c), { small: true }),
      ]))
      .child(div().text_size(T.text.xs).text_color(t.muted).whitespace_normal().child("Press Save again to write yours over it.")))))
    .when(Boolean(f.err), (el) => el.child(box(`mp-pe-${o.ns}-form-err`, BAD, "alert", div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(f.err))))
    .child(h_flex().gap(T.sp.md).items_center()
      .child(button(t, `mp-pe-${o.ns}-save`, f.saving ? "Saving…" : "Save", (_e, cx) => f.save(cx), { primary: true }))
      .child(button(t, `mp-pe-${o.ns}-cancel`, "Cancel", cancel, { ghost: true }))
      .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(t.dim).whitespace_normal().child("Ctrl+Enter saves, Esc cancels. Kept on this computer as you type.")));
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
 * The open item was taken out of the plan while words typed for it were not saved: they stay on screen, to copy or to drop.
 * Null when no words are kept for it.
 */
export function gonePanel(o, t) {
  const k = formKey(o, o.sel ?? ""), f = o.ctx && o.sel ? U.forms.get(k) : null;
  const d = f ? typed(f) : o.sel ? draftOf(o, o.sel) : null;
  if (!d || !Object.keys(changesOf(d)).length) return null;
  const words = [d.title, d.desc].filter((x) => x.trim()).join("\n\n");
  return v_flex().id(`mp-pe-${o.ns}-gone`).gap(T.sp.lg)
    .child(div().text_size(T.text.xs).text_color(t.muted).child(o.sel))
    .child(div().text_size(T.text.sm).text_color(WARN).whitespace_normal().child(`${o.sel} is no longer in the plan: it was removed while you were editing it. Your words are not saved; they are kept here.`))
    .child(v_flex().gap(T.sp.xs).child(label(t, "Title")).child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(d.title || "(empty)")))
    .child(v_flex().gap(T.sp.xs).child(label(t, "Details")).child(paragraphs(t, `mp-pe-${o.ns}-gone-desc`, d.desc)))
    .child(h_flex().gap(T.sp.md).items_center()
      .child(button(t, `mp-pe-${o.ns}-gone-copy`, "Copy the words", (_e, cx) => cx.spawn(async (cx) => {
        const ok = await modOf("clipboard", () => import("./clipboard.js")).then((m) => m.copyText(words, cx)).catch(() => false);
        toast(ok ? "Copied" : "Not copied", ok ? "Your title and details are on the clipboard." : "The clipboard did not take them; they are still in the panel.", ok ? "success" : "error");
      }), { small: true, iconName: "copy" }))
      .child(button(t, `mp-pe-${o.ns}-gone-drop`, "Drop them", (_e, cx) => { closeForm(k); draftsStore().set(k + OTHER_WINDOW, ""); o.close(cx); }, { small: true, ghost: true })));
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
    if (on) return button(t, `mp-pe-${o.ns}-${id}`, text, click, { small: true, ...(icon ? { iconName: icon } : {}) }).tooltip(tip);
    return h_flex().id(`mp-pe-${o.ns}-${id}`).flex_none().gap(T.sp.sm).items_center().h(T.h.btnSm).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.border).opacity(0.45)
      .text_size(T.text.sm).font_medium().text_color(t.muted).tooltip(tip).when(Boolean(icon), (el) => el.child(iconEl(icon, t.muted, T.icon.sm))).child(text);
  };
  const step = (way) => (_e, cx) => moveStep(o, item, way, cx);
  const off = mine ? null : "Rows move only when the sort is My order";
  const dropped = U.dropped.get(k);
  const fresh = o.ctx ? startable(o.view, item) : []; // what Start work covers
  const auth = f ? null : authLine(o, t, item);
  return v_flex().id(`mp-pe-${o.ns}-panel`).gap(T.sp.lg)
    .child(h_flex().gap(T.sp.md).items_start()
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .when(Boolean(path), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(path)))
        .child(div().text_size(T.text.xs).text_color(t.muted).child(`${o.names(item.level)} ${item.id}`)))
      .child(iconButton(t, `mp-pe-${o.ns}-close`, "x", (_e, cx) => { o.close(cx); toView(); }, unsaved(o, item.id) ? "Close (Esc on the list). Your unsaved words are kept." : "Close (Esc)")))
    .child(div().text_size(T.text.lg).font_semibold().whitespace_normal().child(item.title))
    .child(h_flex().gap(T.sp.lg).items_center().flex_wrap()
      .when(Boolean(status), (el) => el.child(statusChip(o, t, item, status)))
      .when(!f, (el) => el.child(priorityChip(o, t, item, "panel")))
      .when(!f && Boolean(fromWords(o, item)), (el) => el.child(div().id(`mp-pe-${o.ns}-prio-from`).text_size(T.text.xs).text_color(t.muted).child(fromWords(o, item))))
      .when(Boolean(progress), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).child(progress))))
    .when(!o.ctx && Boolean(o.why), (el) => el.child(div().id(`mp-pe-${o.ns}-why`).text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(o.why)))
    .when(Boolean(o.ctx) && !f, (el) => el.child(h_flex().gap(T.sp.sm).flex_wrap()
      .when(fresh.length > 0, (x) => x.child(button(t, `mp-pe-${o.ns}-start`, item.level === "task" || item.level === "item" ? "Start work" : `Start work on ${fresh.length} ${plural(o.names("task"), fresh.length)}`, (_e, cx) => authorize(o, item, fresh, true, cx), { small: true, primary: true, iconName: "play" })
        .tooltip(item.level === "item" ? `Starts its ${o.names("task")} ${fresh[0].title}` : "The Director starts it as soon as it can")))
      .child(act("edit", "pencil", "Edit", !reading, (_e, cx) => startEdit(o, item.id, cx), reading ? "Its details are still being read" : "Edit the title, details and priority (E)"))
      .child(act("up", "chevron-up", "Move up", mine && i > 0, step("up"), off ?? (i > 0 ? "Move up (Shift+Up on its row)" : "It is the first")))
      .child(act("down", "chevron-down", "Move down", mine && i >= 0 && i < ids.length - 1, step("down"), off ?? (i < ids.length - 1 ? "Move down (Shift+Down on its row)" : "It is the last")))
      .child(act("top", null, "To top", mine && i > 0, step("top"), off ?? (i > 0 ? "Move to the top (Shift+Home on its row)" : "It is the first")))))
    .when(Boolean(auth), (el) => el.child(auth))
    .when(Boolean(noteLine(o, t, item)) && !f?.err && !(f && saveNote(o.ctx.key, item.id)?.state === "saved"), (el) => el.child(noteLine(o, t, item)))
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
// The dialog that splits a ticket is a view of its own, which on Windows shares nothing with the page: the app's shared values tell
// the page that its plan has changed (task P33.SS1.SH2.T9).
const SPLIT_AT = "mp.planSplitAt", SPLIT_FRESH_MS = 60000;
export const splitSaved = (ctx) => setShared(SPLIT_AT, { key: ctx.key, at: Date.now() });
/** In a page's draw: a split saved since the last one has the plan read again, once a page. */
export function seeSplit(o, cx) {
  const s = shared(SPLIT_AT);
  if (!s || !o.ctx || !o.host || !cx || s.key !== o.ctx.key || o.host.splitSeen === s.at || Date.now() - s.at > SPLIT_FRESH_MS) return;
  o.host.splitSeen = s.at;
  const { refresh } = o;
  cx.spawn(async (cx) => { await sleepMs(1); refresh(cx); }); // after the draw
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planeditview.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("planeditview", SELF_MOD);
