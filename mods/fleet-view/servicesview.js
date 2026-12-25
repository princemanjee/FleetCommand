// Machines > Services and each machine's Services tab (task P27.SS1.SH1.T3; mock-up 2, the owner's D1 and D2).
// Every value comes from `fleetctl services list --json` (the page reads no file); Move runs
// `fleetctl services move <name> --to <machine>`. A locked row has no picker and no Move: it shows a lock and the
// rule that ties it (ADR 0012, rule pack section 7).
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared } from "herdr";
import { hp, button, pill, card, iconEl, toast, demo, showCenter, isLocalFleet, fleetLabel, OK, WARN, BAD } from "./lib.js";
import { ALL, targetFleets, fleetChoicesNow, loadFleetChoices } from "./fleetsel.js";
import { cardHead } from "./ide.js";
import { keepResult, keptName, readKeptResult } from "./keptresult.js";

const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);

// ------------------------------------------------------------ model (pure; tested without a window)

/** The services `fleetctl services list --json` printed, as the page's rows, in fleetctl's order. */
export function serviceRows(json) {
  return arr(json?.services).filter((s) => s && typeof s.name === "string").map((s) => ({
    name: s.name,
    what: String(s.what ?? ""),
    host: typeof s.host === "string" ? s.host : null,
    mayRunOn: arr(s.may_run_on).map(String),
    locked: typeof s.locked === "string" && s.locked ? s.locked : null,
    movable: s.movable === true && !(typeof s.locked === "string" && s.locked),
    state: ["up", "down", "planned", "unknown"].includes(s.state) ? s.state : "unknown",
    saw: String(s.saw ?? ""),
    keeper: typeof s.keeper === "string" ? s.keeper : null,
  }));
}

// No list was ever made on that fleet home: that machine keeps none, which is no failed read (task P30.SS1.SH1.T13).
const NO_LIST = /services\.json: copy examples/;
/**
 * Task P30.SS1.SH1.T27: the machines' answers ([{ fleet, ok, json, err }], this machine first) as one list. The list is kept
 * on one machine (the Mac), so the PC's page said there were none. Each row names the fleet whose list holds it (`fleet`); a
 * service two lists name is the first one's. `err`: what could not be read, or that no machine keeps a list.
 */
export function mergeServices(got) {
  const rows = [], seen = new Set(), failed = [], none = [];
  for (const g of arr(got)) {
    if (!g.ok || !g.json) { (NO_LIST.test(String(g.err ?? "")) ? none : failed).push(g); continue; }
    for (const r of serviceRows(g.json)) if (!seen.has(r.name)) { seen.add(r.name); rows.push({ ...r, fleet: g.fleet }); }
  }
  const err = failed.length ? failed.map((g) => `${fleetLabel(g.fleet)}: ${g.err || "fleetctl services list gave no answer."}`).join("; ")
    : !rows.length && none.length ? String(none[0].err) : "";
  return { rows, err };
}

/** What one machine hosts: its own services and the per-machine ones (host `every`). */
export function hostedOn(rows, machine) {
  return rows.filter((r) => r.host === machine || r.host === "every");
}

/** Where a row may be moved: the hosts it may run on other than its current one. Never for a locked row. */
export function moveTargets(row) {
  if (!row.movable || row.locked) return [];
  return row.mayRunOn.filter((h) => h !== row.host && h !== "every");
}

export const STATE_LABEL = { up: "up", down: "DOWN", planned: "planned", unknown: "not checked" };
const stateColor = (t, s) => (s === "up" ? OK : s === "down" ? BAD : s === "planned" ? WARN : t.dim);

// ------------------------------------------------------------ data

const SV = (globalThis.__fvServices ??= { at: 0, loading: 0, rows: [], err: "", pick: {}, moving: {}, thisHost: null });
const FRESH = 15000;

export function servicesRefresh(cx, force = false) {
  if (SV.loading && Date.now() - SV.loading < 30000) return;
  if (!force && SV.at && Date.now() - SV.at < FRESH) return;
  SV.loading = Date.now();
  cx.spawn(async (cx) => {
    const read = async (fleet) => {
      const r = await hp(["services", "list"], isLocalFleet(fleet) ? { json: true } : { fleet, json: true }, 30000).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
      return { fleet, ok: Boolean(r.ok && r.json), json: r.json ?? null, err: r.err ?? "" };
    };
    // Task P30.SS1.SH1.T19: a new window draws the last list this machine read at once. On a machine that asks another for it the
    // page said "Reading services…" for seconds.
    if (!SV.at && !SV.rows.length) {
      const kept = await readKeptResult(keptName("services", "all"));
      if (arr(kept?.rows).length && !SV.at) { SV.rows = kept.rows; SV.at = 1; cx.notify(); }
    }
    const own = await read("local");
    if (own.ok) { const m = mergeServices([own]); SV.rows = m.rows; SV.err = ""; SV.at = Date.now(); cx.notify(); } // at once; the others follow
    // A machine reached through another (the Linux containers) keeps no list of its own.
    const choices = await loadFleetChoices().catch(() => fleetChoicesNow());
    const far = targetFleets(ALL, choices).filter((f) => !isLocalFleet(f) && !arr(choices).some((c) => c?.value === f && (c.via || c.hosted)));
    const m = mergeServices([own, ...(await Promise.all(far.map(read)))]);
    // A machine that did not answer this time keeps what it said last.
    if (m.rows.length || !m.err || !SV.rows.length) SV.rows = m.err ? [...m.rows, ...SV.rows.filter((r) => !m.rows.some((x) => x.name === r.name))] : m.rows;
    SV.err = m.err;
    SV.at = Date.now(); SV.loading = 0; cx.notify();
    if (m.rows.length && !m.err) await keepResult(keptName("services", "all"), { rows: m.rows });
  });
}

function move(row, to, cx) {
  if (demo()) { toast("Not moved", "Demo mode: nothing was changed.", "info"); return; }
  SV.moving[row.name] = to;
  cx.notify();
  cx.spawn(async (cx) => {
    const r = await hp(["services", "move", row.name], row.fleet && !isLocalFleet(row.fleet) ? { fleet: row.fleet, to } : { to }, 180000).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
    delete SV.moving[row.name];
    delete SV.pick[row.name];
    if (r.ok) toast(`${row.name} moved`, `${row.name} now runs on ${to}.`, "success");
    else toast(`Could not move ${row.name}`, r.err || "fleetctl gave no reason.", "error");
    SV.at = 0;
    servicesRefresh(cx, true);
  });
}

// ------------------------------------------------------------ pieces

const COL = { state: 92, host: 150, can: 170, action: 250 };

function lockLine(t, id, row) {
  return h_flex().id(`${id}-rule`).gap(T.sp.sm).items_center().min_w(0)
    .child(iconEl("lock", WARN, 12))
    .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(WARN).child(row.locked));
}

function actionCell(t, row, cx) {
  const id = `mp-sv-a-${row.name}`;
  if (row.locked) return h_flex().id(`${id}-locked`).w(COL.action).flex_none().gap(T.sp.sm).items_center().child(iconEl("lock", WARN, 12))
    .child(div().text_size(T.text.xs).text_color(WARN).child("locked: cannot move"));
  const targets = moveTargets(row);
  if (!targets.length) return div().w(COL.action).flex_none().text_size(T.text.xs).text_color(t.dim).child(row.host === "every" ? "runs on every machine" : "one machine only");
  const moving = SV.moving[row.name];
  const pick = SV.pick[row.name] ?? targets[0];
  return h_flex().w(COL.action).flex_none().gap(T.sp.sm).items_center()
    .children(targets.map((h) => h_flex().id(`${id}-p-${h}`).h(T.h.btnSm).px(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
      .border_1().border_color(pick === h ? t.accent : t.border).bg(pick === h ? t.selected : t.raised)
      .text_size(T.text.sm).text_color(pick === h ? t.foreground : t.muted)
      .on_click((_e, cx2) => { SV.pick[row.name] = h; cx2.notify(); }).child(h)))
    .child(moving
      ? div().text_size(T.text.xs).text_color(t.muted).child(`moving to ${moving}…`)
      : button(t, `${id}-move`, "Move", (_e, cx2) => move(row, pick, cx2 ?? cx), { small: true, primary: true }));
}

function hostCell(t, row, cx) {
  const host = row.host ?? "(unset)";
  const el = h_flex().id(`mp-sv-h-${row.name}`).w(COL.host).flex_none().min_w(0).gap(T.sp.sm).items_center();
  if (row.locked) {
    return el.cursor_pointer().tooltip(row.locked)
      .on_click(() => toast(`${row.name} is locked to ${host}`, row.locked, "info"))
      .child(iconEl("lock", WARN, 12)).child(div().truncate().text_size(T.text.sm).child(host));
  }
  return el.child(div().truncate().text_size(T.text.sm).child(host));
}

function tableRow(t, row, cx) {
  return v_flex().id(`mp-sv-r-${row.name}`).w_full().py(T.sp.sm).px(T.sp.md).rounded(T.r.ctrl).hover((s) => s.bg(t.hover))
    .child(h_flex().w_full().gap(T.sp.lg).items_center().min_h(T.h.row)
      .child(h_flex().w(COL.state).flex_none().child(pill(t, STATE_LABEL[row.state], stateColor(t, row.state))))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(T.text.sm).font_medium().child(row.name))
        .child(div().truncate().text_size(T.text.xs).text_color(t.dim).child(row.saw ? `${row.what} · ${row.saw}` : row.what))
        .when(Boolean(row.locked), (e) => e.child(lockLine(t, `mp-sv-r-${row.name}`, row))))
      .child(hostCell(t, row, cx))
      .child(div().w(COL.can).flex_none().truncate().text_size(T.text.xs).text_color(t.muted).child(row.mayRunOn.join(", ") || "—"))
      .child(actionCell(t, row, cx)));
}

function headRow(t) {
  const h = (label, w) => (w ? div().w(w).flex_none() : div().flex_1().min_w(0)).text_size(T.text.xs).text_color(t.dim).child(label);
  return h_flex().h(T.h.rowDense).px(T.sp.md).gap(T.sp.lg).items_center().border_b_1().border_color(t.border)
    .child(h("State", COL.state)).child(h("Service")).child(h("Host", COL.host)).child(h("Can run on", COL.can)).child(h("Action", COL.action));
}

function summary(rows) {
  const n = (s) => rows.filter((r) => r.state === s).length;
  return `${rows.length} services · ${n("up")} up${n("down") ? ` · ${n("down")} down` : ""}${n("planned") ? ` · ${n("planned")} planned` : ""}${n("unknown") ? ` · ${n("unknown")} not checked` : ""}`;
}

/** Where the list is kept, when that is not this machine: " · listed on <machine>". */
function keptOn(rows) {
  const far = [...new Set(rows.map((r) => r.fleet).filter((f) => f && !isLocalFleet(f)))];
  return far.length ? ` · listed on ${far.map((f) => fleetLabel(f)).join(", ")}` : "";
}

function loadingOrError(t, id, rows) {
  // No list was ever made on this fleet home: a true empty state, not a failed read (task P30.SS1.SH1.T13).
  if (NO_LIST.test(SV.err) && !rows.length) return div().id(id).px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(t.muted).whitespace_normal()
    .child("No services are listed yet. They are listed in services.json in the fleet home; examples/services.json in the FleetCommand repo shows how.");
  if (SV.err && !rows.length) return div().id(id).px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(BAD).whitespace_normal().child(`Could not read the services: ${SV.err}`);
  if (!SV.at) return div().id(id).px(T.pad.card).py(T.pad.card).text_size(T.text.sm).text_color(t.dim).child("Reading services…");
  return null;
}

// ------------------------------------------------------------ Machines > Services

export function servicesOverview(ws, t, cx) {
  servicesRefresh(cx);
  const rows = SV.rows;
  const header = h_flex().w_full().gap(T.sp.lg).items_baseline()
    .child(div().flex_none().text_size(T.text.xl).font_semibold().child("Services"))
    .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.muted).child(rows.length ? `${summary(rows)}${keptOn(rows)}` : ""))
    .child(button(t, "mp-sv-refresh", "Refresh", (_e, cx2) => servicesRefresh(cx2 ?? cx, true), { small: true, iconName: "loop" }));
  const note = loadingOrError(t, "mp-sv-note", rows);
  const table = v_flex().w_full().px(T.sp.xs).pb(T.sp.xs).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border)
    .child(headRow(t))
    .when(Boolean(note), (e) => e.child(note))
    .children(rows.map((r) => tableRow(t, r, cx)));
  return v_flex().w_full().gap(T.sp.xl).child(header).child(table);
}

// ------------------------------------------------------------ a machine's Services tab

export function machineServices(ws, t, m, cx) {
  servicesRefresh(cx);
  const mine = hostedOn(SV.rows, m.name);
  const note = loadingOrError(t, "mp-sv-m-note", SV.rows);
  const row = (r) => h_flex().id(`mp-sv-m-${r.name}`).w_full().min_h(T.h.row).px(T.sp.md).gap(T.sp.lg).items_center().rounded(T.r.ctrl).hover((s) => s.bg(t.hover))
    .child(h_flex().w(COL.state).flex_none().child(pill(t, STATE_LABEL[r.state], stateColor(t, r.state))))
    .child(v_flex().w(230).flex_none().min_w(0).child(div().truncate().text_size(T.text.sm).font_medium().child(r.name))
      .child(div().truncate().text_size(T.text.xs).text_color(t.dim).child(r.what)))
    .child(v_flex().flex_1().min_w(0).child(div().text_size(T.text.xs).text_color(t.dim).child("Keeper"))
      .child(div().truncate().text_size(T.text.xs).text_color(t.muted).child(r.keeper ?? "none")))
    .when(Boolean(r.locked), (e) => e.child(h_flex().w(260).flex_none().min_w(0).child(lockLine(t, `mp-sv-m-${r.name}`, r))));
  return v_flex().gap(16)
    .child(card(t, "mp-sv-m-card").child(cardHead(t, `Hosted on ${m.name} (${mine.length})`, null, SV.at ? `from fleetctl services list${keptOn(SV.rows)}` : ""))
      .child(v_flex().px(T.sp.sm).pb(T.sp.md)
        .when(Boolean(note), (e) => e.child(note))
        .when(!note && !mine.length, (e) => e.child(div().px(T.sp.md).py(T.sp.md).text_size(T.text.sm).text_color(t.dim).child(`${m.name} hosts no service.`)))
        .children(mine.map(row))
        .child(h_flex().px(T.sp.md).pt(T.sp.md).child(button(t, "mp-sv-m-all", "All services", () => openServices(), { small: true, ghost: true, iconName: "layout" })))));
}

export function openServices() {
  setShared("mp.view", { kind: "services" });
  showCenter("mp-view");
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./servicesview.js";
import { registerMod } from "./modreg.js";
registerMod("servicesview", SELF_MOD);
