// Editing a proposal on the Plan page before it counts (task P36.SS9.SH1.T1, spec part 4.4): rename, drop, add, move,
// merge two and split one. Each change is one `fleetctl project proposal set`, which checks the whole proposal and writes
// nothing it refuses; the proposal is then read again. proposalview.js draws what is made here.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { button, iconEl, WARN, BAD } from "./lib.js";

const stop = (_e, cx) => cx.stop_propagation();

// ------------------------------------------------------------ the entries
// An entry is named by the number `project proposal show` prints: 2, 2.1, 2.1.d1, 2.1.l3.
const REF = /^(\d+)(?:\.(\d+)(?:\.([dl])(\d+))?)?$/;

/** { kind: area|feature|done|left, entry } of `ref`, or null. */
export function entryAt(proposal, ref) {
  const m = REF.exec(ref ?? "");
  if (!m) return null;
  const [, a, f, side, w] = m;
  const area = proposal?.areas?.[a - 1];
  const feature = area?.features?.[f - 1];
  const [kind, entry] = f === undefined ? ["area", area] : side === undefined ? ["feature", feature]
    : side === "d" ? ["done", feature?.done?.[w - 1]] : ["left", feature?.left?.[w - 1]];
  return entry ? { kind, entry } : null;
}
/** Every entry as { ref, kind, entry }, in the order `show` prints them. */
export function entries(proposal) {
  const out = [];
  const add = (ref, kind, entry) => out.push({ ref, kind, entry });
  (proposal?.areas ?? []).forEach((area, i) => {
    add(`${i + 1}`, "area", area);
    (area.features ?? []).forEach((f, k) => {
      const at = `${i + 1}.${k + 1}`;
      add(at, "feature", f);
      (f.done ?? []).forEach((w, n) => add(`${at}.d${n + 1}`, "done", w));
      (f.left ?? []).forEach((w, n) => add(`${at}.l${n + 1}`, "left", w));
    });
  });
  return out;
}
const WHAT = { area: "area", feature: "feature", done: "piece of done work", left: "piece of work left" };
const isWork = (kind) => kind === "done" || kind === "left";
const under = (kind) => (kind === "area" ? ["feature"] : kind === "feature" ? ["done", "left"] : []);
/** What `ref` can move under: a feature to another area, a piece of work to another feature. */
export function moveTargets(proposal, ref) {
  const at = entryAt(proposal, ref);
  if (!at || at.kind === "area") return [];
  const want = at.kind === "feature" ? "area" : "feature";
  const parent = ref.slice(0, ref.lastIndexOf("."));
  return entries(proposal).filter((x) => x.kind === want && x.ref !== parent);
}
/** What `ref` can be merged into: another of its kind. */
export function mergeTargets(proposal, ref) {
  const at = entryAt(proposal, ref);
  return at ? entries(proposal).filter((x) => x.kind === at.kind && x.ref !== ref) : [];
}
/** What stands right under `ref`, which a split can take to the new one. */
export function childrenOf(proposal, ref) {
  const at = entryAt(proposal, ref);
  const kinds = at ? under(at.kind) : [];
  return entries(proposal).filter((x) => kinds.includes(x.kind) && x.ref.startsWith(`${ref}.`));
}

// ------------------------------------------------------------ the command
const FROM = "added by hand on the Plan page";
/** The words after `project proposal set <project>` for a change. */
export function changeArgs(c) {
  if (c.op === "rename") return ["rename", c.ref, c.title];
  if (c.op === "drop") return ["drop", c.ref];
  if (c.op === "move") return ["move", c.ref, c.to];
  if (c.op === "merge") return ["merge", c.ref, c.into];
  if (c.op === "split") return ["split", c.ref, c.title, ...(c.take ?? []).flatMap((x) => ["--take", x])];
  const work = c.work ? [c.work.date ? "--done" : "--left", c.work.title, ...(c.work.date ? ["--date", c.work.date] : [])] : [];
  const tail = ["--from", FROM];
  if (c.kind === "area") return ["add", "area", c.title, "--feature", c.feature, ...work, ...tail];
  if (c.kind === "feature") return ["add", "feature", c.to, c.title, ...work, ...tail];
  return ["add", c.kind, c.to, c.title, ...(c.kind === "done" ? ["--date", c.date] : []), ...tail];
}
const said = (err) => String(err ?? "").split(/\r?\n/)[0].replace(/^fleetctl project proposal: /, "").replace(/^the proposal is refused: /, "").slice(0, 300);
/**
 * Makes one change with `run(argv)` (as fleetctlUrgent resolves). The numbers are places in a list, so first it is checked
 * that `c.ref` still names the entry that was on screen (`seen`, the proposal drawn). { ok, err }.
 */
export async function applyChange(root, c, seen, run) {
  const named = [c.ref, c.to, c.into, ...(c.take ?? [])].filter(Boolean);
  if (named.length) {
    const shown = await run(["project", "proposal", "show", root, "--json"]);
    let now = null;
    try { now = shown.ok ? JSON.parse(shown.out) : null; } catch {}
    if (!now) return { ok: false, err: said(shown.err) || "The proposal could not be read, so nothing was changed." };
    if (named.some((r) => entryAt(now, r)?.entry.title !== entryAt(seen, r)?.entry.title))
      return { ok: false, err: "The proposal was changed elsewhere, so nothing was changed. Look at it again." };
  }
  const done = await run(["project", "proposal", "set", root, ...changeArgs(c)]);
  return done.ok ? { ok: true, err: null } : { ok: false, err: said(done.err) || "fleetctl gave no reason." };
}
/** Where the entry `ref` of `before` is in `after`, once `c` is made; null when it is gone. */
export function placeAfter(before, after, ref, c) {
  const was = entryAt(before, ref);
  if (!was || !after) return null;
  if (c.op === "drop" && (ref === c.ref || ref.startsWith(`${c.ref}.`))) return null;
  // The one merged away is now in the one it went into.
  const want = c.op === "merge" && ref === c.ref ? entryAt(before, c.into)?.entry : was.entry;
  const title = c.op === "rename" && ref === c.ref ? c.title : want?.title;
  const same = entries(after).filter((x) => x.kind === was.kind && x.entry.title === title);
  const from = (e) => JSON.stringify([e.from, e.date]);
  return (same.find((x) => x.ref === ref) ?? same.find((x) => from(x.entry) === from(want)) ?? same[0])?.ref ?? null;
}

// ------------------------------------------------------------ the forms
// Their boxes are made in a click, never in a draw (InputState.new cannot run in one).
const box = (placeholder, value = "") => InputState.new({ placeholder, value });
export function openForm(ed, what, ref, proposal) {
  const f = { what, ref, take: new Set(), isDone: false, kind: "left" };
  if (what === "rename") f.title = box("Title", entryAt(proposal, ref)?.entry.title ?? "");
  if (what === "split") f.title = box("Title of the new one");
  if (what === "add") {
    const at = ref ? entryAt(proposal, ref) : null;
    f.adds = !at ? "area" : at.kind === "area" ? "feature" : "work";
    if (f.adds === "area") { f.title = box("Name of the area"); f.feature = box("Name of its first feature"); f.work = box("First piece of work in it"); }
    if (f.adds === "feature") { f.title = box("Name of the feature"); f.work = box("First piece of work in it"); }
    if (f.adds === "work") f.title = box("The piece of work");
  }
  ed.form = f;
  ed.error = null;
  return f;
}
const typed = (b) => String(b?.value() ?? "").trim();
const today = () => new Date().toISOString().slice(0, 10);
/** The change an open form asks for, or { err } with what is missing. */
export function formChange(f) {
  if (f.what === "move") return { op: "move", ref: f.ref, to: f.to };
  if (f.what === "merge") return { op: "merge", ref: f.ref, into: f.into };
  if (f.what === "drop") return { op: "drop", ref: f.ref };
  const title = typed(f.title);
  if (!title) return { err: "Type a title first." };
  if (f.what === "rename") return { op: "rename", ref: f.ref, title };
  if (f.what === "split") return { op: "split", ref: f.ref, title, take: [...f.take] };
  if (f.adds === "work") return { op: "add", kind: f.kind, to: f.ref, title, ...(f.kind === "done" ? { date: today() } : {}) };
  const work = typed(f.work);
  if (!work) return { err: "Type its first piece of work: nothing in a proposal is empty." };
  const more = { work: { title: work, ...(f.isDone ? { date: today() } : {}) } };
  if (f.adds === "feature") return { op: "add", kind: "feature", to: f.ref, title, ...more };
  const feature = typed(f.feature);
  if (!feature) return { err: "Type the name of its first feature." };
  return { op: "add", kind: "area", title, feature, ...more };
}

// ------------------------------------------------------------ the drawing
const heading = (t, text) => div().text_size(T.text.xs).font_medium().text_color(t.muted).child(text);
const note = (t, text, color) => div().text_size(T.text.xs).text_color(color ?? t.muted).whitespace_normal().child(text);
const field = (t, label, state, send) => {
  state.on("submit", (_e, cx) => send(cx));
  return v_flex().gap(T.sp.xs).child(heading(t, label))
    .child(Input.new(state).w_full().h(T.h.inputLg).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background).text_size(T.text.sm).text_color(t.foreground));
};
/** A row that is picked by a press: `mark` is "on", "off" or null. */
const choice = (t, id, on, words, click) => h_flex().id(id).min_h(T.h.btnSm).px(T.sp.md).py(T.sp.xxs).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
  .border_1().border_color(on ? t.accent : t.border).text_size(T.text.sm).text_color(t.foreground).hover((s) => s.bg(t.hover))
  .on_mouse_down("left", stop).on_click(click)
  .child(div().flex_none().w(T.icon.sm).child(on ? iconEl("check", t.accent, 12) : div()))
  .child(div().flex_1().min_w(0).whitespace_normal().child(words));
const numbered = (x) => `${x.ref}  ${x.entry.title}`;

/** What an entry was read from, and why the scan is not sure of it. */
export function sourceOf(t, id, entry) {
  return v_flex().id(id).gap(T.sp.xs)
    .when(entry.sure === false, (el) => el.child(h_flex().id(`${id}-unsure`).gap(T.sp.md).items_start().p(T.sp.md).rounded(T.r.ctrl).border_1().border_color(WARN).bg(`${WARN}1f`)
      .child(div().flex_none().child(iconEl("alert", WARN, T.icon.row)))
      .child(v_flex().flex_1().min_w(0).child(div().text_size(T.text.sm).font_semibold().child("Not sure")).child(note(t, entry.why ?? "", t.foreground)))))
    .child(heading(t, "Read from"))
    .children((entry.from ?? []).map((x) => div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(x)));
}

/**
 * The controls for `ref` (null: only "Add an area"). `ed` is the editor's state ({ form, error, busy }); `send(change, cx)`
 * makes a change, `off` is why nothing can be changed now.
 */
export function editor(t, ed, proposal, ref, send, off = "") {
  const at = ref ? entryAt(proposal, ref) : null;
  const id = (x) => `mp-art-edit-${x}`;
  const f = ed.form && ed.form.ref === (at ? ref : null) ? ed.form : null;
  const open = (what) => (_e, cx) => { openForm(ed, what, at ? ref : null, proposal); cx.notify(); };
  const cancel = (_e, cx) => { ed.form = null; ed.error = null; cx.notify(); };
  const submit = (cx) => {
    const c = formChange(f);
    if (c.err) { ed.error = { at: f.ref, text: c.err }; cx.notify(); return; }
    send(c, cx);
  };
  const act = (what, label, can, why) => button(t, id(what), label, open(what), { small: true, disabled: Boolean(off) || !can }).tooltip(off || why);
  const out = v_flex().id(id(at ? "entry" : "new")).gap(T.sp.md).on_mouse_down("left", stop)
    .on_key_down((e, cx) => { if (e.key === "escape" && f) { cancel(e, cx); cx.stop_propagation(); } });
  if (!f) {
    const buttons = h_flex().gap(T.sp.sm).flex_wrap();
    if (!at) buttons.child(act("add", "Add an area", true, "A new area, with its first feature"));
    else {
      const what = WHAT[at.kind], targets = moveTargets(proposal, ref), others = mergeTargets(proposal, ref);
      buttons.child(act("rename", "Rename", true, `Give this ${what} another title`));
      if (!isWork(at.kind)) buttons.child(act("add", at.kind === "area" ? "Add a feature" : "Add work", true, `Put something new under this ${what}`));
      if (at.kind !== "area") buttons.child(act("move", "Move to…", targets.length > 0, targets.length ? `Put this ${what} somewhere else` : "There is nowhere else for it to go"));
      buttons.child(act("merge", "Merge into…", others.length > 0, others.length ? `Make this and another ${what} one` : `There is no other ${what}`));
      const parts = childrenOf(proposal, ref);
      buttons.child(act("split", "Split…", isWork(at.kind) || parts.length > 1, isWork(at.kind) || parts.length > 1 ? `Make two of this ${what}` : "It has only one thing under it"));
      buttons.child(act("drop", "Drop", true, `Take this ${what} out of the proposal`));
    }
    out.child(buttons);
  } else {
    const go = (label, more = {}) => h_flex().gap(T.sp.sm).flex_wrap()
      .child(button(t, id("save"), ed.busy ? "Saving…" : label, (_e, cx) => submit(cx), { small: true, primary: true, disabled: Boolean(off), ...more }))
      .child(button(t, id("cancel"), "Cancel", cancel, { small: true, ghost: true }));
    const pick = (key, list, label) => v_flex().gap(T.sp.xs).child(heading(t, label))
      .child(v_flex().id(id("targets")).gap(T.sp.xxs).max_h(240).overflow_y_scroll()
        .children(list.map((x) => choice(t, id(`to-${x.ref}`), f[key] === x.ref, numbered(x), (_e, cx) => { f[key] = x.ref; ed.error = null; cx.notify(); }))));
    if (f.what === "rename") out.child(field(t, "New title", f.title, submit)).child(go("Rename"));
    if (f.what === "drop") {
      const n = entries(proposal).filter((x) => x.ref.startsWith(`${ref}.`)).length;
      out.child(note(t, `Drop "${at.entry.title}"${n ? ` and the ${n} ${n === 1 ? "entry" : "entries"} under it` : ""} from the proposal?`, t.foreground))
        .child(go("Drop", { primary: false, danger: true }));
    }
    if (f.what === "move") out.child(pick("to", moveTargets(proposal, ref), at.kind === "feature" ? "Move to which area?" : "Move to which feature?")).child(go("Move", { disabled: Boolean(off) || !f.to }));
    if (f.what === "merge") out.child(pick("into", mergeTargets(proposal, ref), "Merge into which one? Its title is the one that stays.")).child(go("Merge", { disabled: Boolean(off) || !f.into }));
    if (f.what === "split") {
      out.child(field(t, "Title of the new one", f.title, submit));
      const parts = childrenOf(proposal, ref);
      if (parts.length) out.child(v_flex().gap(T.sp.xs).child(heading(t, "What goes to the new one?"))
        .child(v_flex().id(id("takes")).gap(T.sp.xxs).max_h(240).overflow_y_scroll()
          .children(parts.map((x) => choice(t, id(`take-${x.ref}`), f.take.has(x.ref), numbered(x), (_e, cx) => { if (!f.take.delete(x.ref)) f.take.add(x.ref); ed.error = null; cx.notify(); })))));
      out.child(go("Split", { disabled: Boolean(off) || (parts.length > 0 && !f.take.size) }));
    }
    if (f.what === "add") {
      const kinds = (label, now, set) => v_flex().gap(T.sp.xs).child(heading(t, label)).child(h_flex().gap(T.sp.sm).flex_wrap()
        .children([["left", "Left to do"], ["done", "Done already"]].map(([v, words]) => choice(t, id(`kind-${v}`), now === v, words, (_e, cx) => { set(v); cx.notify(); }))));
      out.child(field(t, f.adds === "area" ? "Area" : f.adds === "feature" ? "Feature" : "Piece of work", f.title, submit));
      if (f.adds === "area") out.child(field(t, "Its first feature", f.feature, submit));
      if (f.adds !== "work") out.child(field(t, "First piece of work", f.work, submit)).child(kinds("That work is", f.isDone ? "done" : "left", (v) => { f.isDone = v === "done"; }));
      else out.child(kinds("It is", f.kind, (v) => { f.kind = v; }));
      out.child(go("Add"));
    }
  }
  if (off && !ed.busy) out.child(note(t, off));
  if (ed.error && ed.error.at === (at ? ref : null)) out.child(div().id(id("error")).text_size(T.text.xs).text_color(BAD).whitespace_normal().child(`Not changed: ${ed.error.text}`));
  return out;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./proposaledit.js";
import { registerMod } from "./modreg.js";
registerMod("proposaledit", SELF_MOD);
