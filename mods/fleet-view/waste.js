// Dashboard "Dollars wasted" tile and its two dialogs (P8.SS1.SH1.T68).
// The tile: the sum of every Est. cost line in the owner's failure log and the failure tally, from
// `fleetctl waste --json` ({ total, count, costed, newest, entries: [...], file }). The read is kept
// WASTE_EVERY ms and taken again while the Dashboard is drawn, so a new entry shows within 30 s.
// A click opens the list dialog (overlay role "waste", every failure newest first, searchable); a click on a
// failure opens the detail dialog (role "waste", props.id) with its date, project, title, what happened, cause,
// cost words, Est. cost amount and basis, and the log part it came from.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, openOverlay } from "herdr";
import { T } from "./tokens.js";
import { hp, iconEl, rememberFocus, BAD } from "./lib.js";

const MOD = "fleet-view";
export const WASTE_EVERY = 30000;
export const WASTE_RETRY = 5000;
const W = (globalThis.__fvWaste ??= { rep: null, err: null, at: 0, busy: false });

// Dollars with cents and thousands commas, by hand: the mod's runtime ignores toLocaleString's options.
export function wasteUsd(n) {
  const v = Math.round((Number(n) || 0) * 100);
  const abs = Math.abs(v);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${v < 0 ? "-" : ""}$${whole}.${String(abs % 100).padStart(2, "0")}`;
}
const amountText = (a) => (a == null ? "no Est. cost" : wasteUsd(a));

async function readWaste() {
  const r = await hp(["waste"], { json: true }, 30000);
  if (r.ok && r.json) { W.rep = r.json; W.err = null; }
  else W.err = String(r.err || r.error?.message || "fleetctl waste failed").trim();
  // A failed read is tried again in 5 s, not 30: the window's first calls can run before it has found its
  // own fleetctl (an older one on the PATH answered "not a fleetctl command" in the first screenshot).
  W.at = W.err ? Date.now() - WASTE_EVERY + WASTE_RETRY : Date.now();
}

// Read again when the last read is older than WASTE_EVERY (and none is running).
export function ensureWaste(cx, now = Date.now()) {
  if (W.busy || now - W.at < WASTE_EVERY) return;
  W.busy = true;
  cx.spawn(async (cx) => {
    try { await readWaste(); } catch (e) { W.err = String(e?.message ?? e); W.at = Date.now() - WASTE_EVERY + WASTE_RETRY; }
    finally { W.busy = false; cx.notify(); }
  });
}

// { value, sub, tone: "bad" | "dim" | "wait" } for the tile.
export function wasteTile(st = W) {
  const r = st.rep;
  if (r && r.file == null) return { value: "—", sub: r.note || "no failure log on this machine", tone: "dim" };
  if (r) {
    const n = Number(r.count) || 0;
    const nw = r.newest;
    const last = nw ? ` · newest ${nw.date ?? "undated"} ${amountText(nw.amount)}` : "";
    return { value: wasteUsd(r.total), sub: `${n} failure${n === 1 ? "" : "s"}${last}`, tone: n ? "bad" : "dim" };
  }
  if (st.err) return { value: "—", sub: st.err, tone: "dim" };
  return { value: "…", sub: "reading the failure log", tone: "wait" };
}

// The failures a search keeps: every word must be in the date, project, title, part or text.
export function filterFailures(entries, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const list = Array.isArray(entries) ? entries : [];
  if (!words.length) return list;
  return list.filter((e) => {
    const hay = [e.date, e.project, e.title, e.part, e.body].map((x) => String(x ?? "")).join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// The detail dialog's rows, in order: [label, text]; a missing field is left out.
export function failureFields(e) {
  if (!e) return [];
  const est = e.amount == null ? "none recorded" : `${wasteUsd(e.amount)}${e.basis ? ` (${e.basis})` : ""}`;
  return [
    ["Date", e.date ?? "undated"],
    ["Project", e.project || "not named"],
    ["Est. cost", est],
    ["What happened", e.what_happened],
    ["Cause", e.cause],
    ["Cost", e.cost],
    ["Log part", `${e.part}${e.line ? ` · line ${e.line}` : ""}`],
  ].filter(([, v]) => v != null && v !== "");
}

export function openWasteList() {
  rememberFocus();
  return openOverlay({ mod: MOD, props: { role: "waste" }, kind: "dialog", width: 0.7, height: 0.8 });
}
export function openWasteDetail(id) {
  rememberFocus();
  return openOverlay({ mod: MOD, props: { role: "waste", id: String(id) }, kind: "dialog", width: 0.6, height: 0.75 });
}

export class WasteDialog {
  init(cx) {
    this.p = props() ?? {};
    this.id = this.p.id ?? null;
    this.query = "";
    this.err = null;
    try { this.scroll = ScrollHandle.new(); } catch { this.scroll = null; }
    if (!this.id) {
      this.input = InputState.new({ placeholder: "Search failures: date, project, words…" });
      this.input.on("change", (_e, cx) => { const v = this.input.value(); if (v !== this.query) { this.query = v; cx.notify(); } });
      this.input.focus();
      cx.timer.after(250, () => { try { this.input.focus(); } catch {} });
    }
    if (!W.rep || Date.now() - W.at > WASTE_EVERY) {
      cx.spawn(async (cx) => {
        try { await readWaste(); } catch (e) { W.err = String(e?.message ?? e); }
        try { cx.notify(); } catch {}
      });
    }
  }

  close() { try { this.scroll?.release(); } catch {} try { closeOverlay(this.p.overlay); } catch {} }

  render(_cx) {
    const t = theme();
    const r = W.rep;
    const btn = (id, label, icon, fn) => h_flex().id(id).flex_none().gap(4).items_center().px(8).h(T.h.btnSm).rounded(T.r.ctrl)
      .cursor_pointer().text_size(T.text.sm).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => fn())
      .when(Boolean(icon), (el) => el.child(iconEl(icon, t.muted, 13))).child(label);
    const head = (title, sub) => h_flex().flex_none().px(16).h(44).gap(10).items_center().border_b_1().border_color(t.border)
      .child(div().text_size(T.text.base).font_semibold().truncate().child(title))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(t.dim).truncate().child(sub))
      .child(btn("fv-ws-close", "Close", "x", () => this.close()));
    const shell = (...kids) => v_flex().id(this.id ? "fv-waste-detail" : "fv-waste-list").size_full().bg(t.background).text_color(t.foreground).children(kids);
    const note = (s) => div().px(16).py(12).text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(s);

    if (this.id) {
      const e = (r?.entries ?? []).find((x) => x.id === this.id);
      if (!e) return shell(head("Failure", this.id), note(r ? `No failure ${this.id} in the log any more.` : W.err ?? "Reading the failure log…"));
      const rows = failureFields(e).map(([k, v], i) => v_flex().id(`fv-ws-f${i}`).flex_none().gap(2)
        .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(k))
        .child(div().text_size(T.text.sm).text_color(k === "Est. cost" && e.amount != null ? BAD : t.foreground).whitespace_normal().child(String(v))));
      return shell(
        head(e.title, `${e.date ?? "undated"} · ${e.project || "no project"}`),
        v_flex().id("fv-ws-detail-body").flex_1().min_h(0).overflow_y_scroll().px(16).py(12).gap(12)
          .children(rows)
          .child(v_flex().flex_none().gap(2).pt(4)
            .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child("Entry text"))
            .child(div().text_size(T.text.xs).text_color(t.dim).font_family("JetBrains Mono").whitespace_normal().child(e.body || "(no text under the heading)"))),
      );
    }

    if (!r) return shell(head("Failures", ""), note(W.err ?? "Reading the failure log…"));
    if (r.file == null) return shell(head("Failures", ""), note(r.note || "no failure log on this machine"));
    const list = filterFailures(r.entries, this.query);
    const rows = list.map((e, i) => h_flex().id(`fv-ws-r${i}`).flex_none().h(34).px(16).gap(12).items_center().cursor_pointer()
      .border_b_1().border_color(t.border).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { openWasteDetail(e.id); cx.notify(); })
      .child(div().flex_none().w(118).text_size(T.text.xs).text_color(t.dim).font_family("JetBrains Mono").child(e.date ?? "undated"))
      .child(div().flex_none().w(170).text_size(T.text.sm).text_color(t.muted).truncate().child(e.project || "—"))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).truncate().child(e.title))
      .child(div().flex_none().w(96).text_size(T.text.sm).text_color(e.amount == null ? t.dim : BAD).child(e.amount == null ? "—" : wasteUsd(e.amount))));
    return shell(
      head("Failures", `${r.count} in the log · ${wasteUsd(r.total)} est. wasted · newest first${this.query ? ` · ${list.length} match` : ""}`),
      h_flex().flex_none().mx(16).my(8).px(8).h(30).items_center().rounded(T.r.ctrl).border_1().border_color(t.border).bg(t.surface)
        .child(Input.new(this.input).flex_1().h_full().text_size(T.text.sm).text_color(t.foreground)),
      h_flex().flex_none().px(16).h(24).gap(12).items_center().text_size(T.text.xs).text_color(t.dim).border_b_1().border_color(t.border)
        .child(div().flex_none().w(118).child("Date"))
        .child(div().flex_none().w(170).child("Project"))
        .child(div().flex_1().child("Title"))
        .child(div().flex_none().w(96).child("Est. cost")),
      v_flex().id("fv-ws-rows").flex_1().min_h(0).overflow_y_scroll()
        .when(Boolean(this.scroll), (el) => el.track_scroll(this.scroll))
        .children(rows.length ? rows : [note("No failure matches the search.")]),
    );
  }
}
