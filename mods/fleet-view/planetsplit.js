// The dialog that splits a Planet, a Space Station or a Ship (overlay role "planetsplit", props { ctx, id, title, names }; task
// P33.SS1.SH2.T6): columns side by side, and what is in one is dragged to another. Its rules are in planetsplitmodel.js. It is
// opened from the menu of a plan's row (planeditview.js openSplit).
//
// Nothing is in the plan before Save. The steps are kept as a draft on this computer, so closing the dialog or the window loses
// none of them. The save is one `fleetctl plan regroup`, all or nothing.
//
// Herdr has no drag of rows between lists: a press on a row begins it, each list hears every move of the pointer in the window
// against its own box, and the release ends it. A column scrolls by itself and draws only the rows on screen, all of one height,
// so where the pointer is in the box says which row it is on, and a Planet of hundreds of tickets fits in one draw.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { appHome, closeOverlay, props, settings, theme, writeTextFile } from "herdr";
import { T } from "./tokens.js";
import { button, clear, demo, fleetctlFor, fleetctlUrgent, iconButton, iconEl, toast, BAD, OK, PRIO, TASK_COLOR, TASK_EN, WARN } from "./lib.js";
import { draftsStore } from "./drafts.js";
import { priorityOf, whyNot } from "./planedit.js";
import { agentTasks, placeOf as machineOf, planSaved, readPlan, splitSaved } from "./planeditview.js";
import {
  addColumn, addMove, captainWords, changeWords, changesIn, closedWords, columns, dropAt, dropStale, fileOf, headWords, isEmpty, isIdle, isMoved, lay,
  newDraft, others, pack, redo, refusal, rename, rowsOf, savedWords, splitKey, stale, titleProblem, undo, undoAll, unpack, willStart,
} from "./planetsplitmodel.js";
import { plural } from "./planmodel.js";
import * as fs from "./safefs.js";

const SAVE_MS = 120000;
export const ROW = T.h.rowDense;
const COL_LEAST = 320, COL_MOST = 480, ADD_W = 230;
/** The pointer goes so far before a press is a drag. */
const FAR = 5;
/** Near the top and the foot of a column a drag scrolls it. */
const NEAR = 26, SCROLL_MS = 70;
const NOTES = 3;
const stop = (_e, cx) => cx.stop_propagation();
const zoom = () => { try { return Number(settings()?.zoom) || 1; } catch { return 1; } };
let files = 0;

export class PlanetSplit {
  init(cx) {
    this.p = props() ?? {};
    this.ctx = this.p.ctx ?? {};
    this.id = String(this.p.id ?? "");
    this.names = this.p.names ?? {};
    this.items = null; // the plan as it was read
    this.d = null; // the draft
    this.s = null; // the plan with the draft's steps done (lay)
    this.folded = new Set();
    this.chosen = new Set();
    this.cur = null; // where the keyboard is: { col, id }, id null on the column's head
    this.byKey = false;
    this.drag = null; // { ids, x, y, on, ... } from the press to the release
    this.over = null; // what is under the pointer while it drags (dropAt), with its column
    this.top = new Map(); // how far each column is scrolled
    this.high = 600; // the height of a column's rows
    this.wide = 1200;
    this.naming = null; // { id, box, err }: a new Planet's title being typed; id null for one to be added
    this.listed = false; // the list of those that can be brought in
    this.asking = false; // "Drop them?"
    this.back = false; // the draft came back from before
    this.changed = new Map(); // what changed in the plan meanwhile: id to how
    this.launched = new Map(); // the launched Ships: id to whether it has a Captain
    this.agents = new Set();
    this.err = null;
    this.saving = false;
    try { cx.spawn(async (cx) => { await null; try { this.fh = cx.focus_handle(); this.fh.focus(); } catch {} cx.notify(); }); } catch {}
    cx.spawn((cx) => this.read(cx));
    cx.spawn((cx) => this.readShips(cx));
  }
  gone() { this.dead = true; this.drag = null; }
  key() { return splitKey(this.ctx.key ?? "", this.id); }
  keep() { draftsStore().set(this.key(), this.d && !isEmpty(this.d) ? pack(this.d) : ""); }
  close() { try { closeOverlay(this.p.overlay); } catch {} }

  async read(cx) {
    this.err = null;
    const [r] = await Promise.all([readPlan(this.ctx).catch((e) => ({ err: String(e?.message ?? e) })), draftsStore().load()]);
    if (!r.items?.some((x) => x.id === this.id)) {
      this.err = r.items ? `${this.id} is no longer in the plan.` : `The plan could not be read: ${whyNot(r.err, machineOf(this.ctx))}`;
      cx.notify();
      return;
    }
    this.items = r.items;
    const kept = unpack(draftsStore().get(this.key()));
    this.back = Boolean(kept);
    this.d = kept ?? newDraft(this.id);
    this.changed = stale(this.d, this.items);
    this.lay();
    cx.notify();
  }
  /** Which Ships are launched, and which have a Captain: a mark and a line, so nothing waits for it. */
  async readShips(cx) {
    if (demo()) return;
    const r = await fleetctlFor(this.ctx.fleet, ["ship", "ls", "--repo", this.ctx.root], { json: true }).catch(() => null);
    if (!r?.ok || !Array.isArray(r.json)) return;
    this.launched = new Map(r.json.map((x) => [String(x.sprint), x.commanding_officer?.rank === "captain"]));
    cx.notify();
  }
  /** The steps done to the plan anew, after any change of either. */
  lay() {
    this.s = lay(this.items, this.d, this.names);
    this.agents = agentTasks(this.ctx);
    this.rows = new Map(columns(this.s, this.d).map((c) => [c, rowsOf(this.s, c, this.folded)]));
    for (const id of [...this.chosen]) if (!this.s.byId.has(id)) this.chosen.delete(id);
    if (!this.cur || !this.rows.has(this.cur.col)) this.cur = { col: this.id, id: null };
    for (const c of this.rows.keys()) this.scroll(c, 0);
  }
  did(cx) { this.asking = false; this.back = false; this.err = null; this.keep(); this.lay(); cx.notify(); }
  scroll(col, by) { const most = Math.max(0, (this.rows.get(col)?.length ?? 0) * ROW - this.high + ROW); this.top.set(col, Math.max(0, Math.min(most, (this.top.get(col) ?? 0) + by))); }
  name(n = 1) { const l = this.s?.root?.level ?? "epic"; return plural(this.s?.names[l] ?? "Planet", n); }

  /** What a column can hold, by its level: "tickets, Ships and Space Stations", of a Ship "tickets". */
  inside() {
    const { names, root } = this.s, ship = plural(names.sprint, 2), all = ["tickets", ...(root.level === "sprint" ? [] : [ship]), ...(root.level === "epic" ? [plural(names.feature, 2)] : [])];
    return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0];
  }

  // ------------------------------------------------------------ choosing, dragging, moving
  /** What is chosen, in the order it is shown. */
  picked() { return [...this.rows.values()].flat().map((r) => r.item.id).filter((id) => this.chosen.has(id)).concat([...this.chosen].filter((id) => ![...this.rows.values()].flat().some((r) => r.item.id === id))); }
  press(col, row, e, cx) {
    if (this.saving) return;
    const id = row.item.id, m = e?.modifiers ?? {}, more = Boolean(m.platform || m.control), had = this.chosen.has(id);
    this.cur = { col, id };
    this.byKey = false;
    if (m.shift && this.anchor) this.run(col, row);
    else {
      if (!more && !had) this.chosen.clear();
      this.chosen.add(id);
      this.anchor = id;
    }
    // Let go where it was pressed: one that was chosen already is the only one left, or with Cmd is taken out.
    this.drag = { ids: null, x: e?.position?.x ?? 0, y: e?.position?.y ?? 0, on: false, click: !had || m.shift ? null : () => { if (more) this.chosen.delete(id); else this.chosen = new Set([id]); } };
    cx.notify();
  }
  /** The rows from the one pressed last to this one, those of its level: a Ship between two tickets is not taken with them. */
  run(col, row) {
    const rows = this.rows.get(col), i = rows.findIndex((r) => r.item.id === this.anchor), j = rows.indexOf(row);
    if (i < 0) { this.chosen.add(row.item.id); this.anchor = row.item.id; return; }
    for (const r of rows.slice(Math.min(i, j), Math.max(i, j) + 1)) if (r.item.level === row.item.level) this.chosen.add(r.item.id);
  }
  /** Every move of the pointer in the window, against the dialog's own box. */
  moved(e, cx) {
    const g = this.drag;
    if (!g) return;
    if (e.pressed_button !== "left") { this.endDrag(); cx.notify(); return; }
    if (!g.on) {
      if (Math.hypot(e.position.x - g.x, e.position.y - g.y) < FAR) return;
      Object.assign(g, { on: true, ids: this.picked() });
    }
    const z = zoom();
    this.at = { x: e.local_position.x / z, y: e.local_position.y / z, w: (e.bounds?.width ?? 0) / z };
    cx.notify();
  }
  /** The same against a column's rows, or its head (`y` null). */
  track(col, e, head, cx) {
    const g = this.drag, b = e.bounds, p = e.local_position;
    if (!g || !b || !p) return;
    const inside = p.x >= 0 && p.y >= 0 && p.x < b.width && p.y < b.height, mine = this.over?.col === col && this.over.head === head;
    if (!inside) { if (mine) { this.over = null; cx.notify(); } return; }
    const ids = g.ids ?? this.picked(), y = p.y / zoom(), rows = head ? [] : this.rows.get(col) ?? [];
    this.over = { col, head, y, ...dropAt(this.s, ids, rows, col, head ? 0 : (y + (this.top.get(col) ?? 0)) / ROW) };
    if (!head) this.nearEdge(cx);
    cx.notify();
  }
  /** A drag held at the top or the foot of a column scrolls it on, with the pointer still. */
  nearEdge(cx) {
    if (this.rolling || !this.rollWay()) return;
    this.rolling = true;
    cx.timer.after(4 * SCROLL_MS, (cx) => this.roll(cx)); // on its way through it does not scroll
  }
  /** -1 with a drag held at the top of a column, 1 at its foot, else 0. */
  rollWay() { const o = this.over; return !this.drag?.on || !o || o.head ? 0 : o.y < NEAR ? -1 : o.y > this.high - NEAR ? 1 : 0; }
  roll(cx) {
    this.rolling = false;
    const by = this.rollWay(), o = this.over;
    if (this.dead || !by) return;
    const was = this.top.get(o.col) ?? 0;
    this.scroll(o.col, by * ROW / 2);
    if (this.top.get(o.col) === was) return;
    this.over = { ...o, ...dropAt(this.s, this.drag.ids, this.rows.get(o.col) ?? [], o.col, (o.y + this.top.get(o.col)) / ROW) };
    cx.notify();
    this.rolling = true;
    cx.timer.after(SCROLL_MS, (cx) => this.roll(cx));
  }
  endDrag() { this.drag = null; this.over = null; }
  release(cx) {
    const g = this.drag, o = this.over;
    if (!g) return;
    this.endDrag();
    if (!g.on) g.click?.();
    else if (o && !o.why) { this.moveTo(g.ids, o.to, o.at, cx); return; }
    cx.notify();
  }
  moveTo(ids, to, how, cx) {
    if (this.saving || !ids.length || refusal(this.s, ids, to, how)) return;
    addMove(this.d, this.s, ids, to, how);
    this.chosen.clear();
    this.did(cx);
  }
  /** The open tickets of a Ship, chosen: a drag of one, or Move here, leaves the finished ones where they are. */
  openOnly(id, cx) {
    this.chosen = new Set((this.s.kids.get(id) ?? []).filter((x) => { const y = this.s.byId.get(x); return y.status !== "done" && !y.hold; }));
    cx.notify();
  }
  fold(id, cx) { if (!this.folded.delete(id)) this.folded.add(id); this.lay(); cx.notify(); }
  step(f, cx) { if (this.saving) return; f(this.d); this.did(cx); }

  // ------------------------------------------------------------ the keyboard
  onKey(e, cx) {
    const m = e.modifiers ?? {}, k = e.key;
    if (this.naming) { if (k === "escape") { this.endName(cx); cx.stop_propagation(); } return; } // the rest is typed
    if (!this.s || this.saving) return;
    const did = () => { cx.stop_propagation(); cx.notify(); };
    if ((m.platform || m.control) && k === "z") { this.step(m.shift ? redo : undo, cx); did(); return; }
    if (m.platform || m.control || m.alt) return;
    if (k === "escape") {
      if (this.drag) this.endDrag(); else if (this.asking) this.asking = false; else if (this.listed) this.listed = false; else if (this.chosen.size) this.chosen.clear(); else return;
      did();
      return;
    }
    const cols = [...this.rows.keys()], c = this.cur, rows = this.rows.get(c.col), i = rows.findIndex((r) => r.item.id === c.id), row = rows[i];
    const go = (n) => {
      const to = rows[Math.max(-1, Math.min(rows.length - 1, n))];
      this.cur = { col: c.col, id: to?.item.id ?? null };
      if (to && m.shift) { this.anchor ??= row?.item.id ?? to.item.id; this.chosen.add(this.anchor); this.run(c.col, to); }
      this.see();
    };
    if (k === "down" || k === "j") go(i + 1);
    else if (k === "up" || k === "k") go(i - 1);
    else if (k === "home") go(-1);
    else if (k === "end") go(rows.length - 1);
    else if (k === "left" || k === "right") this.cur = { col: cols[Math.max(0, Math.min(cols.length - 1, cols.indexOf(c.col) + (k === "left" ? -1 : 1)))], id: null };
    else if (k === "space") { if (row) { if (!this.chosen.delete(c.id)) this.chosen.add(c.id); this.anchor = c.id; } }
    else if (k === "enter" || k === "m") {
      if (this.chosen.size) { const why = refusal(this.s, this.picked(), c.id ?? c.col, "in"); if (why) this.said = why; else this.moveTo(this.picked(), c.id ?? c.col, "in", cx); }
      else if (k === "enter" && row && row.n) this.fold(c.id, cx);
    } else return;
    if (k !== "enter" && k !== "m") this.said = null;
    this.byKey = true;
    did();
  }
  /** The row the keyboard is on is brought on the screen. */
  see() {
    const { col, id } = this.cur, i = this.rows.get(col).findIndex((r) => r.item.id === id), top = this.top.get(col) ?? 0;
    if (i * ROW < top) this.scroll(col, i * ROW - top);
    else if ((i + 1) * ROW > top + this.high) this.scroll(col, (i + 1) * ROW - top - this.high);
  }

  // ------------------------------------------------------------ a new column's title
  startName(id, cx) {
    const box = InputState.new({ placeholder: `Title of the new ${this.name()}`, value: id ? this.s.byId.get(id).title : "" });
    this.naming = { id, box, err: "" };
    this.listed = false;
    box.on("submit", (_e, cx) => this.takeName(cx));
    cx.timer?.after?.(40, () => { try { box.focus(); } catch {} });
    cx.notify();
  }
  takeName(cx) {
    const { id, box } = this.naming ?? {}, title = String(box?.value() ?? ""), err = titleProblem(title);
    if (!box) return;
    if (err) { this.naming.err = err; cx.notify(); return; }
    let col = id;
    if (id) rename(this.d, id, title); else col = addColumn(this.d, title);
    this.did(cx);
    this.cur = { col, id: null };
    this.endName(cx);
  }
  endName(cx) { try { this.naming?.box.blur?.(); } catch {} this.naming = null; try { this.fh?.focus(); } catch {} cx.notify(); }

  // ------------------------------------------------------------ the save
  async save(cx) {
    if (this.saving || !this.canSave()) return;
    Object.assign(this, { saving: true, err: null, back: false });
    cx.notify();
    try { await this.write(cx); } catch (e) { this.err = `Not saved: ${String(e?.message ?? e)}. Your changes are kept.`; } finally { this.saving = false; }
    cx.notify();
  }
  canSave() { const { all, added } = changesIn(this.s); return !this.changed.size && all.length + added.length > 0; }
  async write(cx) {
    if (demo()) { toast("Split", "Demo mode: nothing was changed.", "success"); this.done(); return; }
    // The plan is read again first: what changed under a moved thing is shown, and nothing is written over it.
    const r = await readPlan(this.ctx).catch(() => null);
    if (r?.items) {
      this.fresh = r.items;
      this.changed = stale(this.d, r.items);
      if (this.changed.size) return;
      const steps = pack(this.d), was = changeWords(this.s);
      this.items = r.items;
      this.lay();
      // A step the plan as it is now no longer lets through, as into a Planet closed meanwhile, is not left out unseen.
      if (changeWords(this.s) !== was || steps !== pack(this.d)) { this.err = `Not saved: the plan changed meanwhile, and not every change fits in it any more. The columns show it as it would be now: look, then save again.`; return; }
    }
    const file = `${String(appHome()).replace(/\\/g, "/")}/mods/fleet-view/.gen/planet-split-${Date.now()}-${++files}.json`;
    await writeTextFile(file, JSON.stringify(fileOf(this.s)), null);
    let ran;
    try { ran = await fleetctlUrgent(this.ctx.fleet, ["plan", "regroup", "--file", file, "--json", "--root", this.ctx.root], { timeout: SAVE_MS }); } finally { fs.unlink?.(file)?.catch?.(() => {}); }
    if (!ran.ok) {
      const err = String(ran.err ?? "").replace(/^(error: )?fleetctl plan( regroup)?: /i, ""), one = /^move \d+ of \d+, (\S+): (.*?)(; read the plan again)?$/s.exec(err.trim());
      if (one?.[3]) { this.changed = new Map([[one[1], one[2]]]); return; } // it changed between the reading and the save
      this.err = `Not saved: ${whyNot(err, machineOf(this.ctx))} Nothing was changed, and your changes are kept.`;
      return;
    }
    let got = null;
    try { got = JSON.parse(ran.out); } catch {}
    toast("Split saved", [`${savedWords(this.s, got)}.`, ...(got?.warnings ?? [])].join(" "), got?.warnings?.length ? "info" : "success");
    planSaved(this.ctx, cx);
    splitSaved(this.ctx);
    this.done();
  }
  done() { draftsStore().set(this.key(), ""); this.close(); }
  /** The plan as it is now; what changed in it is taken out of the changes, the others stay. */
  async readAgain(cx) {
    const r = await readPlan(this.ctx).catch(() => null);
    if (!r?.items && !this.fresh) { this.err = "The plan could not be read now. Your changes are kept."; cx.notify(); return; }
    this.items = r?.items ?? this.fresh;
    dropStale(this.d, this.items);
    this.changed = new Map();
    this.did(cx);
  }
  cancel(cx) { if (this.d && !isEmpty(this.d)) { this.asking = true; cx.notify(); } else this.close(); }
  drop(cx) { this.d = newDraft(this.id); this.changed = new Map(); this.chosen.clear(); this.did(cx); }

  // ------------------------------------------------------------ drawing
  render() {
    const t = theme(), s = this.s, g = this.drag?.on ? this.drag : null;
    let root = v_flex().id("fps").size_full().relative().bg(t.background).text_color(t.foreground).key_context("FvPlanetSplit")
      .when(Boolean(this.fh), (el) => el.track_focus(this.fh))
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_mouse_down("left", () => { if (!this.naming) try { this.fh?.focus(); } catch {} })
      .on_window_mouse_move((e, cx) => this.moved(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.release(cx));
    if (g) root = this.over && this.over.why ? root.cursor_no_drop() : root.cursor_grabbing();
    const title = s?.root?.title ?? this.p.title ?? "";
    root = root.child(h_flex().flex_none().px(T.pad.cardRoomy).py(T.sp.lg).gap(T.sp.lg).items_start().border_b_1().border_color(t.border)
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .child(div().text_size(T.text.lg).font_semibold().truncate().child(`Split ${this.id} · ${title}`))
        .child(div().text_size(T.text.sm).text_color(t.muted).truncate().child(s ? `Drag ${this.inside()} to the ${this.name()} they belong to. Nothing is saved before you press Save; everything moved keeps its id.` : this.err ? "" : "Reading the plan…")))
      .child(iconButton(t, "fps-close", "x", () => this.close(), "Close (Esc). Your changes are kept as they are here.")));
    if (!s) return this.err ? root.child(v_flex().p(T.pad.cardRoomy).gap(T.sp.md).items_start().child(this.box(t, "fps-err", BAD, this.err)).child(button(t, "fps-again", "Try again", (_e, cx) => cx.spawn((cx) => this.read(cx)), { small: true }))) : root;
    const cols = [...this.rows.keys()], room = this.wide - ADD_W - 2 * T.pad.cardRoomy - cols.length * T.sp.lg;
    const w = Math.max(COL_LEAST, Math.min(COL_MOST, Math.floor(room / cols.length))), picked = this.chosen.size ? this.picked() : [];
    root = root.children(this.banners(t))
      .child(h_flex().id("fps-strip").flex_1().min_h(0).w_full().overflow_x_scroll().items_start().p(T.pad.cardRoomy).gap(T.sp.lg)
        .on_size_change((size, cx) => { const wide = size.width / zoom(); if (Math.abs(wide - this.wide) > 4) { this.wide = wide; cx.notify(); } })
        .children(cols.map((c, i) => this.column(t, c, i, w, picked)))
        .child(this.more(t)))
      .child(this.foot(t));
    if (g && this.at) {
      const n = g.ids.length, one = s.byId.get(g.ids[0]), levels = new Set(g.ids.map((x) => s.byId.get(x)?.level));
      const text = n === 1 ? one.title : levels.size === 1 ? `${n} ${plural(s.names[one.level], n)}` : `${n} things`, why = this.over?.why;
      root = root.child(v_flex().id("fps-flying").absolute().left(Math.min(this.at.x + 14, Math.max(0, this.at.w - 270))).top(this.at.y + 12).max_w(260).px(T.sp.md).py(T.sp.xs).rounded(T.r.ctrl).shadow_md()
        .bg(t.popover ?? t.surface).border_1().border_color(why ? BAD : t.accent).text_size(T.text.sm)
        .child(div().truncate().child(text)).when(Boolean(why), (el) => el.child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(why))));
    }
    return root;
  }
  box(t, id, color, text, ...buttons) {
    return h_flex().id(id).w_full().gap(T.sp.md).items_center().p(T.sp.md).rounded(T.r.ctrl).border_1().border_color(color).bg(`${color}1a`)
      .child(div().flex_none().child(iconEl("alert", color, 13)))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).whitespace_normal().child(text)).children(buttons);
  }
  /** ["12 changes", "them"]; steps that came to nothing in the end are none. */
  changes() { const n = changeWords(this.s).split(" not saved")[0] || "0 changes"; return [n, n.startsWith("1 ") ? "it" : "them"]; }
  /** What stands over the columns: changes from before, a plan that changed, a save that failed. */
  banners(t) {
    const [n, them] = this.changes(), out = [];
    if (this.back) out.push(this.box(t, "fps-back", t.accent, `${n} from before, not saved. Go on, or drop ${them}?`,
      button(t, "fps-go-on", "Go on", (_e, cx) => { this.back = false; cx.notify(); }, { small: true }), button(t, "fps-drop-old", "Drop", (_e, cx) => this.drop(cx), { small: true, ghost: true })));
    if (this.changed.size) out.push(this.box(t, "fps-changed", WARN, `Not saved: the plan changed meanwhile. ${[...this.changed].slice(0, NOTES).map(([id, why]) => `${id}: ${why}.`).join(" ")}${this.changed.size > NOTES ? ` And ${this.changed.size - NOTES} more.` : ""}`,
      button(t, "fps-read-again", "Read the plan again and keep my other changes", (_e, cx) => cx.spawn((cx) => this.readAgain(cx)), { small: true })));
    if (this.err) out.push(this.box(t, "fps-err", BAD, this.err));
    return out.length ? [v_flex().flex_none().px(T.pad.cardRoomy).pt(T.sp.lg).gap(T.sp.md).children(out)] : [];
  }

  column(t, col, i, w, picked) {
    const { s, d } = this, x = s.byId.get(col), fresh = s.made.has(col), closed = closedWords(s, col), o = this.over?.col === col ? this.over : null, whole = o && o.row === null && o.line === null;
    const lit = whole && this.drag?.on ? (o.why ? BAD : t.accent) : null, here = this.byKey && this.cur.col === col && this.cur.id === null, nth = [...s.made].filter(([, m]) => m.added).findIndex(([id]) => id === col) + 1;
    const named = this.naming?.id === col, takes = picked.length > 0 && !refusal(s, picked, col, "in");
    const head = v_flex().id(`fps-head-${i}`).flex_none().p(T.sp.lg).gap(T.sp.xs).border_b_1().border_color(t.border).rounded_tl(T.r.panel).rounded_tr(T.r.panel).when(here, (el) => el.bg(t.hover))
      .on_window_mouse_move((e, cx) => this.track(col, e, true, cx))
      .child(h_flex().gap(T.sp.sm).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(fresh ? `New ${this.name()} ${nth}` : col))
        .when(takes, (el) => el.child(this.moveHere(t, `fps-here-${i}`, picked, col)))
        .when(fresh && !named, (el) => el.child(iconButton(t, `fps-name-${i}`, "pencil", (_e, cx) => this.startName(col, cx), "Another title", { size: 20 })))
        .when(isIdle(s, d, col), (el) => el.child(iconButton(t, `fps-away-${i}`, "x", (_e, cx) => { d.cols = d.cols.filter((c) => c !== col); this.lay(); cx.notify(); }, "Take this column away; it stays in the plan", { size: 20 }))))
      .child(named ? this.nameBox(t) : div().id(`fps-title-${i}`).text_size(T.text.base).font_semibold().truncate().tooltip(x.title).child(x.title))
      .child(div().text_size(T.text.xs).text_color(t.muted).child(headWords(s, col)))
      .when(Boolean(closed), (el) => el.child(h_flex().gap(T.sp.xs).items_center().text_size(T.text.xs).text_color(WARN).child(iconEl("lock", WARN, 11)).child(`C${closed.slice(1)}`)));
    return v_flex().id(`fps-col-${i}`).flex_none().w(w).h_full().min_h(0).rounded(T.r.panel).bg(t.surface).border_1().border_color(lit ?? (here ? t.accent : t.border))
      .child(head).child(this.list(t, col, i, picked, o));
  }
  list(t, col, i, picked, o) {
    const rows = this.rows.get(col), top = this.top.get(col) ?? 0, from = Math.floor(top / ROW), some = rows.slice(from, from + Math.ceil(this.high / ROW) + 1), all = rows.length * ROW;
    const line = this.drag?.on && o && !o.why && o.line !== null ? o.line * ROW - top - 1 : null, bar = all > this.high ? Math.max(24, (this.high * this.high) / (all + ROW)) : 0;
    return div().id(`fps-rows-${i}`).relative().flex_1().min_h(0).w_full().overflow_hidden()
      .on_size_change((size, cx) => { const high = size.height / zoom(); if (Math.abs(high - this.high) > 4) { this.high = high; cx.notify(); } })
      .on_scroll_wheel((e, cx) => { if (!e.delta?.y) return; this.scroll(col, -e.delta.y / zoom()); cx.stop_propagation(); cx.notify(); })
      .on_window_mouse_move((e, cx) => this.track(col, e, false, cx))
      .child(v_flex().absolute().left(0).right(0).top(from * ROW - top).children(some.map((r, k) => this.row(t, col, r, picked, o && this.drag?.on && o.row === from + k ? o : null))))
      .when(!rows.length, (el) => el.child(div().p(T.sp.lg).text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(this.s.made.has(col) ? "Empty. Drag tickets here, or choose them and press Move here." : "Empty")))
      .when(line !== null, (el) => el.child(div().absolute().left(T.sp.md).right(T.sp.md).top(Math.max(0, line)).h(2).rounded_full().bg(t.accent)))
      .when(bar > 0, (el) => el.child(div().absolute().right(2).top((top / Math.max(1, all + ROW - this.high)) * (this.high - bar)).w(4).h(bar).rounded_full().bg(t.border)));
  }
  moveHere(t, id, picked, to) { return button(t, id, "Move here", (_e, cx) => this.moveTo(picked, to, "in", cx), { small: true }).h(20).px(T.sp.sm).text_size(T.text.xs); }

  row(t, col, r, picked, o) {
    const { s } = this, x = r.item, id = x.id, task = x.level === "task", done = x.status === "done", fresh = s.made.has(id), chosen = this.chosen.has(id), why = this.changed.get(id);
    const cursor = this.byKey && this.cur.col === col && this.cur.id === id, flying = this.drag?.on && this.drag.ids.includes(id), starts = task ? willStart(s, id) : "";
    const mark = (key, icon, color, tip) => div().id(`fps-${key}-${id}`).flex_none().tooltip(tip).child(iconEl(icon, color, 12));
    let el = h_flex().id(`fps-row-${id}`).h(ROW).flex_none().pl(T.sp.md + r.depth * T.sp.xl).pr(T.sp.lg).gap(T.sp.sm).items_center().text_size(T.text.sm).border_1()
      .border_color(why ? BAD : cursor ? t.accent : o ? (o.why ? BAD : t.accent) : clear).bg(o && !o.why ? `${t.accent}22` : chosen ? `${t.accent}33` : clear).opacity(flying ? 0.4 : done ? 0.6 : 1)
      .on_mouse_down("left", (e, cx) => { if (this.naming) return; try { this.fh?.focus(); } catch {} cx.stop_propagation(); this.press(col, r, e, cx); });
    if (!this.drag?.on) el = el.cursor_pointer().hover((h) => h.bg(chosen ? `${t.accent}33` : t.hover));
    el = el.child(task ? div().w(0) : r.n ? h_flex().id(`fps-fold-${id}`).flex_none().size(16).items_center().justify_center().on_mouse_down("left", stop).on_click((_e, cx) => this.fold(id, cx)).child(iconEl(r.open ? "chevron-down" : "chevron-right", t.dim, 12)) : div().flex_none().w(16))
      .child(task ? div().id(`fps-dot-${id}`).flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[x.status] ?? t.dim).tooltip(TASK_EN[x.status] ?? x.status) : iconEl(x.level === "sprint" ? "rocket" : "layers", isMoved(s, id) || fresh ? t.accent : t.dim, 12))
      .child(div().flex_none().text_size(T.text.xs).text_color(isMoved(s, id) ? t.accent : t.dim).child(fresh ? "new" : id))
      .child(div().id(`fps-title-${id}`).flex_1().min_w(0).truncate().text_color(done ? t.muted : t.foreground).when(!task, (e) => e.font_medium()).when(!this.drag?.on, (e) => e.tooltip(x.title)).child(x.title)); // in a drag it would cover what flies along
    if (why) el = el.child(mark("why", "alert", BAD, `Changed meanwhile: ${why}`));
    if (task && this.agents.has(id.toLowerCase())) el = el.child(mark("agent", "bot", OK, "An agent works on it. It goes on wherever the ticket is moved"));
    if (this.launched.has(id)) el = el.child(mark("launched", "send", t.muted, "It is launched; it keeps its branch"));
    if (starts) el = el.child(div().id(`fps-starts-${id}`).flex_none().text_size(T.text.xs).text_color(WARN).tooltip(starts).child("Will start"));
    if (!task) {
      const kids = (s.kids.get(id) ?? []).map((y) => s.byId.get(y)), ended = kids.filter((y) => y.status === "done").length;
      if (x.level === "sprint" && ended && ended < kids.length) el = el.child(iconButton(t, `fps-open-${id}`, "check-square", (_e, cx) => this.openOnly(id, cx), "Move the open ones only: chooses its tickets that are not done. Then drag one of them, or press Move here", { size: 20 }));
      if (picked.length && !chosen && !refusal(s, picked, id, "in")) el = el.child(this.moveHere(t, `fps-here-${id}`, picked, id));
      else el = el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(x.level === "sprint" ? (kids.length ? `${ended}/${kids.length} done` : "empty") : kids.length ? "" : "empty"));
    } else {
      const [word, color] = PRIO[priorityOf(s.byId, x).value] ?? PRIO.normal;
      el = el.child(div().flex_none().text_size(T.text.xs).text_color(color).child(word));
    }
    return el;
  }

  nameBox(t) {
    const { box, err } = this.naming;
    return v_flex().gap(T.sp.xs).on_mouse_down("left", stop)
      .child(div().w_full().h(T.h.inputLg).px(T.sp.md).rounded(T.r.ctrl).border_1().border_color(err ? BAD : t.input).bg(t.background).text_size(T.text.sm).child(Input.new(box)))
      .when(Boolean(err), (el) => el.child(div().id("fps-name-err").text_size(T.text.xs).text_color(BAD).whitespace_normal().child(err)))
      .child(h_flex().gap(T.sp.sm).child(button(t, "fps-name-ok", this.naming.id ? "Rename" : "Add", (_e, cx) => this.takeName(cx), { small: true, primary: true })).child(button(t, "fps-name-no", "Cancel", (_e, cx) => this.endName(cx), { small: true, ghost: true })));
  }
  /** After the last column: a new one, or one that is in the plan. */
  more(t) {
    const adding = this.naming && !this.naming.id, list = this.listed ? others(this.s, this.d) : [];
    return v_flex().id("fps-more").flex_none().w(ADD_W).h_full().min_h(0).gap(T.sp.md)
      .child(adding ? this.nameBox(t) : h_flex().child(button(t, "fps-add", `Add a ${this.name()}`, (_e, cx) => this.startName(null, cx), { iconName: "plus" })))
      .child(h_flex().child(button(t, "fps-bring", `Bring in a ${this.name()}…`, (_e, cx) => { this.listed = !this.listed; cx.notify(); }, { ghost: !this.listed })))
      .when(this.listed, (el) => el.child(v_flex().id("fps-others").flex_1().min_h(0).overflow_y_scroll().rounded(T.r.panel).border_1().border_color(t.border).bg(t.surface).py(T.sp.xs)
        .children(list.length ? list.map((x) => h_flex().id(`fps-bring-${x.id}`).flex_none().min_h(T.h.rowDense).px(T.sp.md).gap(T.sp.sm).items_center().cursor_pointer().hover((h) => h.bg(t.hover)).text_size(T.text.sm).tooltip(x.title)
          .on_mouse_down("left", stop).on_click((_e, cx) => { this.d.cols.push(x.id); this.listed = false; this.lay(); cx.notify(); })
          .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(x.id)).child(div().flex_1().min_w(0).truncate().text_color(x.status === "done" ? t.muted : t.foreground).child(x.title))
          .when(Boolean(closedWords(this.s, x.id)), (el) => el.child(iconEl("lock", WARN, 11))))
          : [div().p(T.sp.md).text_size(T.text.sm).text_color(t.dim).child(`There is no other ${this.name()}.`)])));
  }

  /** What follows the save besides the moves: whom an agent answers to, and what will start. */
  notes() {
    const captains = new Set([...this.launched].filter(([, c]) => c).map(([id]) => id)), agents = { has: (id) => this.agents.has(id.toLowerCase()) };
    const by = new Map();
    for (const x of this.s.byId.values()) { const w = x.level === "task" && willStart(this.s, x.id); if (w) by.set(w, [...(by.get(w) ?? []), x.id]); }
    return [...[...by].map(([w, ids]) => `${ids.length === 1 ? ids[0] : `${ids.length} tickets`} w${w.slice(1)}.`), ...captainWords(this.s, agents, captains)];
  }
  foot(t) {
    const { d, s } = this, words = changeWords(s), n = d.steps.length, notes = words ? this.notes() : [];
    const small = (text, color, id = null) => { const el = div().text_size(T.text.xs).text_color(color).whitespace_normal().child(text); return id ? el.id(id) : el; };
    const row = h_flex().id("fps-foot").flex_none().w_full().border_t_1().border_color(t.border).px(T.pad.cardRoomy).py(T.sp.lg).gap(T.sp.lg).items_center();
    const [many, them] = this.changes();
    if (this.asking) return row
      .child(div().id("fps-ask").flex_1().min_w(0).text_size(T.text.sm).child(`${many} ${them === "it" ? "is" : "are"} not saved. Drop ${them}?`))
      .child(button(t, "fps-drop", `Drop ${them}`, (_e, cx) => { this.drop(cx); this.close(); }, { danger: true })).child(button(t, "fps-stay", "Go on", (_e, cx) => { this.asking = false; cx.notify(); }));
    return row
      .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
        .child(div().id("fps-count").text_size(T.text.sm).text_color(words ? t.foreground : t.dim).whitespace_normal().child(words || "No changes"))
        .children(notes.slice(0, NOTES).map((x) => small(x, WARN))).when(notes.length > NOTES, (el) => el.child(small(`And ${notes.length - NOTES} more of these.`, WARN)))
        .when(Boolean(this.said && this.chosen.size), (el) => el.child(small(`Not there: ${this.said}.`, BAD, "fps-said")))
        .when(this.chosen.size > 0, (el) => el.child(small(`${this.chosen.size} chosen. Drag, or press Move here (M) where ${this.chosen.size === 1 ? "it goes" : "they go"}.`, t.muted, "fps-chosen"))))
      .child(button(t, "fps-undo", "Undo", (_e, cx) => this.step(undo, cx), { ghost: true, disabled: this.saving || !n }))
      .child(button(t, "fps-redo", "Redo", (_e, cx) => this.step(redo, cx), { ghost: true, disabled: this.saving || !d.undone.length }))
      .child(button(t, "fps-undo-all", "Undo all", (_e, cx) => this.step(undoAll, cx), { ghost: true, disabled: this.saving || !n }))
      .child(button(t, "fps-cancel", "Cancel", (_e, cx) => this.cancel(cx), { disabled: this.saving }))
      .child(button(t, "fps-save", this.saving ? "Saving…" : "Save", (_e, cx) => cx.spawn((cx) => this.save(cx)), { primary: true, disabled: this.saving || !this.canSave() }));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planetsplit.js";
import { registerMod } from "./modreg.js";
registerMod("planetsplit", SELF_MOD);
