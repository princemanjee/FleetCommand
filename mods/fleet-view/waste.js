// Dashboard "Dollars wasted" tile and its two dialogs (P8.SS1.SH1.T68).
// The tile: the sum of every Est. cost line in the owner's failure log and the failure tally, from
// `fleetctl waste --json` ({ total, count, costed, newest, entries: [...], file }). While the Dashboard is
// drawn the log's size and modified time are checked every 3 s and a change is read at once; where the app
// cannot stat the file it is read every 30 s (nextWasteRead).
// A click opens the list dialog (overlay role "waste", every failure newest first, searchable); a click on a
// failure opens the detail dialog (role "waste", props.id) with its date, project, title, what happened, cause,
// cost words, Est. cost amount and basis, and the log part it came from.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, openOverlay } from "herdr";
import { T } from "./tokens.js";
import { hp, liveSpendRead, liveJoined, liveUsable, liveWasteHeld, liveWasteNow, wantWasteList, iconEl, rememberFocus, isLocalFleet, machineShort, BAD } from "./lib.js";
import { ALL, targetFleets, loadFleetChoices } from "./fleetsel.js";
import { stat } from "./safefs.js";
import { afterDraw } from "./pagerefresh.js";

const MOD = "fleet-view";
export const WASTE_EVERY = 30000;
export const WASTE_RETRY = 5000;
export const WASTE_STAT = 3000;
export const WASTE_BACKSTOP = 300000;
// A failure log on another machine is read through that machine's fleetctl; no stat can watch it (bug B19).
export const WASTE_REMOTE_EVERY = 60000;
// A read in flight, as the time it started. A mod reload strands the read (it never settles) while W lives on
// globalThis, so a plain true flag stayed set and the tile never read the log again (P10.SS1.SH1.T9, bug B7: the
// Dashboard said $4,067.00 and 406 failures while the log held $4,124 and 416). A read older than this counts as gone.
export const WASTE_STALE = 180000;
const W = (globalThis.__fvWaste ??= { rep: null, err: null, at: 0, next: 0, fails: 0, mark: null, statAt: 0, busy: 0 });

// Dollars with cents and thousands commas, by hand: the mod's runtime ignores toLocaleString's options.
export function wasteUsd(n) {
  const v = Math.round((Number(n) || 0) * 100);
  const abs = Math.abs(v);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${v < 0 ? "-" : ""}$${whole}.${String(abs % 100).padStart(2, "0")}`;
}
const amountText = (a) => (a == null ? "no Est. cost" : wasteUsd(a));

// The log file's size and modified time, or null when the app will not stat it (outside its read roots).
async function fileMark(file) {
  try {
    const s = await stat(String(file));
    const m = s?.mtimeMs ?? (s?.mtime ? new Date(s.mtime).getTime() : null);
    return s && (s.size != null || m != null) ? `${s.size ?? ""}:${m ?? ""}` : null;
  } catch { return null; }
}

// When the next `fleetctl waste` may start (plan task 157 keeps the Dashboard's program starts low).
// After a good read: when the file changes (checked by a stat every WASTE_STAT ms, which starts no program),
// else after WASTE_BACKSTOP; every WASTE_EVERY when the file cannot be stat'ed. After a failed read: 5 s the
// first time (the window's first calls can run before it has found its own fleetctl: an older one on the PATH
// answered "not a fleetctl command" in the first screenshot), then 30 s doubling up to 5 minutes.
export function nextWasteRead(now, { ok, fails, watched, remote }) {
  if (ok && remote) return now + WASTE_REMOTE_EVERY;
  if (ok) return now + (watched ? WASTE_BACKSTOP : WASTE_EVERY);
  if (fails <= 1) return now + WASTE_RETRY;
  return now + Math.min(WASTE_BACKSTOP, WASTE_EVERY * 2 ** (fails - 2));
}

// Only fleetctl waste's own answer counts: an object with a count (an older fleetctl may answer otherwise).
const wasteOk = (r) => Boolean(r?.ok && r.json && !Array.isArray(r.json) && typeof r.json === "object" && "count" in r.json);
// Bug B19: the owner keeps one failure log, on one machine (the PC). The tile read this machine's own fleetctl
// only, so the PC showed $4,268.90 and 445 failures while the Mac showed a dash, "no failure log on this machine".
// A machine with no log of its own now asks each other fleet it can reach, in name order, and shows the first log
// found, saying whose it is. `fleet` on the report names that fleet. null when no other fleet has one.
export async function otherFleetWaste() {
  const others = targetFleets(ALL, await loadFleetChoices()).filter((f) => !isLocalFleet(f)).sort();
  for (const fleet of others) {
    // Task P26.SS4.SH1.T3: with a store joined each machine's report is a value the watcher put: no program on that machine.
    const r = liveJoined() ? liveSpendRead(fleet, "waste") : await hp(["waste"], { fleet, json: true }, 60000);
    if (wasteOk(r) && r.json.file != null) return { ...r.json, fleet };
  }
  return null;
}
async function readWaste() {
  const r = liveJoined() ? liveSpendRead("local", "waste") : await hp(["waste"], { json: true }, 30000);
  const ok = wasteOk(r);
  if (ok) { W.rep = r.json; W.err = null; W.fails = 0; }
  else { W.err = String(r.err || r.error?.message || "fleetctl waste gave no failure log report").trim(); W.fails = (W.fails ?? 0) + 1; }
  let remote = false;
  // Task P10.SS1.SH1.T93: a machine whose failure_log setting names a file it does not hold (the ROG's names the
  // PC's W:\ path) got an error from its own fleetctl and never asked the others, so its tile showed a dash while
  // the PC and the Mac showed the total. A log that is not on this machine is read from the machine that has it.
  if ((ok && W.rep.file == null) || (!ok && /failure log not found/i.test(W.err ?? ""))) {
    const other = await otherFleetWaste().catch(() => null);
    if (other) { W.rep = other; W.err = null; W.fails = 0; remote = true; }
  }
  const good = ok || remote;
  W.mark = ok && !remote && W.rep?.file ? await fileMark(W.rep.file) : null;
  W.at = Date.now();
  // No failure log on this machine or any other: nothing to watch, so only the backstop read.
  W.next = nextWasteRead(W.at, { ok: good, fails: W.fails, remote, watched: W.mark != null || (good && W.rep.file == null) });
}

// Read when the next read is due, or when a stat shows the log changed (and nothing is running).
export function ensureWaste(cx, now = Date.now()) {
  if (W.busy && now - Number(W.busy) < WASTE_STALE) return;
  if (now >= (W.next ?? 0)) {
    W.busy = Date.now();
    cx.spawn(async (cx) => {
      try { await readWaste(); } catch (e) { W.err = String(e?.message ?? e); W.fails = (W.fails ?? 0) + 1; W.at = Date.now(); W.next = nextWasteRead(W.at, { ok: false, fails: W.fails }); }
      finally { W.busy = 0; cx.notify(); }
    });
    return;
  }
  if (W.mark == null || !W.rep?.file || now - (W.statAt ?? 0) < WASTE_STAT) return;
  W.statAt = now;
  W.busy = Date.now();
  cx.spawn(async (cx) => {
    try {
      const m = await fileMark(W.rep.file);
      if (m !== W.mark) { W.next = 0; cx.notify(); } // changed (or no longer readable): read it now
    } finally { W.busy = 0; }
  });
}

// { value, sub, tone: "bad" | "dim" | "wait" } for the tile.
// With `cx` (a draw) a newer report of the copy is worked out after the draw, which shows the last one meanwhile.
let working = 0;
function heldReport(cx) {
  const { rep, fresh } = liveWasteHeld();
  if (!fresh && Date.now() - working > 10000) {
    working = Date.now();
    afterDraw(cx, async (cx) => {
      try { liveWasteNow(); } finally { working = 0; }
      cx.notify();
    });
  }
  return rep;
}
export function wasteTile(st = W, cx = null) {
  // Task P30.SS1.SH1.T13 (review 1): with the copy in use the report is the copy's, at each draw (one read path): a read
  // made before the PC's report was in said "no failure log on this machine" for hours.
  if (st === W && liveJoined() && liveUsable()) {
    const rep = cx ? heldReport(cx) : liveWasteNow();
    if (rep) st = { rep };
    else return { value: "…", sub: "reading the failure log", tone: "wait" };
  }
  const r = st.rep;
  if (r && r.file == null) return { value: "—", sub: r.note || "no failure log on this machine", tone: "dim" };
  if (r) {
    const n = Number(r.count) || 0;
    const nw = r.newest;
    const last = nw ? ` · newest ${nw.date ?? "undated"} ${amountText(nw.amount)}` : "";
    // A log read from another machine says whose it is (bug B19).
    // Every machine says whose log it is, the one that holds it too (task P10.SS1.SH1.T93: the same tile everywhere).
    const from = ` · log on ${machineShort(r.fleet && !isLocalFleet(r.fleet) ? r.fleet : null)}`;
    // Task P30.SS1.SH1.T13 (review 2): the log's own running total line, never the sum of its entries; a report with none
    // (the log has no such line, or an older fleetctl wrote the report) shows none rather than the sum.
    if (typeof r.logTotal !== "number")
      return { value: "—", sub: `${r.logTotal === null ? "no running total line in the failure log" : "the log's running total is not in this report (older fleetctl)"}${from}`, tone: "dim" };
    return { value: wasteUsd(r.logTotal), sub: `${n} failure${n === 1 ? "" : "s"}${last}${from}`, tone: n ? "bad" : "dim" };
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
    wantWasteList(true); // the list is read now, not with the Dashboard (task P30.SS1.SH1.T13)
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
    const r = liveJoined() && liveUsable() ? liveWasteNow() ?? W.rep : W.rep; // the copy's, as the tile (task P30.SS1.SH1.T13)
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
      if (!e) return shell(head("Failure", this.id), note(r && !r.partial ? `No failure ${this.id} in the log any more.` : W.err ?? "Reading the failure log…"));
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
    if (r.partial) return shell(head("Failures", `${r.count} in the log`), note("Reading the list…"));
    const list = filterFailures(r.entries, this.query);
    const rows = list.map((e, i) => h_flex().id(`fv-ws-r${i}`).flex_none().h(34).px(16).gap(12).items_center().cursor_pointer()
      .border_b_1().border_color(t.border).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { openWasteDetail(e.id); cx.notify(); })
      .child(div().flex_none().w(118).text_size(T.text.xs).text_color(t.dim).font_family("JetBrains Mono").child(e.date ?? "undated"))
      .child(div().flex_none().w(170).text_size(T.text.sm).text_color(t.muted).truncate().child(e.project || "—"))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).truncate().child(e.title))
      .child(div().flex_none().w(96).text_size(T.text.sm).text_color(e.amount == null ? t.dim : BAD).child(e.amount == null ? "—" : wasteUsd(e.amount))));
    return shell(
      head("Failures", `${r.count} in the log · ${typeof r.logTotal === "number" ? `${wasteUsd(r.logTotal)} est. wasted (the log's running total)` : "no running total"} · newest first${this.query ? ` · ${list.length} match` : ""}`),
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

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./waste.js";
import { registerMod } from "./modreg.js";
registerMod("waste", SELF_MOD);
