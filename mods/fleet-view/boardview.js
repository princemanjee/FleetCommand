// Project "Board" tab (plan task 109): the tactical board. Each Planet with its Space Stations and
// Ships (the plan's own level names), readiness, gate state and velocity (Tasks done per day), and the
// Targets: locked while a Fighter holds them, done when the plan store says so. The data is the output of
// `fleetctl board --json --root <project folder>`, read again every few seconds while the tab is open.
import { T } from "./tokens.js";
import { div, list } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { settings, shared } from "herdr";
import { emptyLine } from "./ide.js";
import { card, iconEl, fleetctlFor, refreshPaused, demo, ON_SCREEN_EVERY, OK, WARN, BAD, INFO, liveDown, storeHeardAt, hms } from "./lib.js";
import { demoBoard } from "./demo.js";
import { wordsLater } from "./words.js";
import { levelNames } from "./planmodel.js";
import { keepResult, keptName, readKeptResult } from "./keptresult.js";
import { fleetBar, fleetChoicesNow, selectedFleet, setSelectedFleet } from "./fleetsel.js";

const B = (globalThis.__fvBoard ??= { by: {} });
const REFRESH_MS = ON_SCREEN_EVERY; // plan task 157: no faster than the spacedock on screen

// Load (or reload) one project's board; the tab asks every render and this runs at most once per REFRESH_MS.
// A demo spacedock's board is drawn from its own tasks: its folder is made up, so fleetctl is never run (bug B15).
export function boardState(p, cx) {
  const s = (B.by[p.slug] ??= { at: 0, busy: false, board: null, err: "" });
  if (demo()) { s.board = demoBoard(p); s.err = ""; s.at = Date.now(); return s; }
  if (s.busy || (s.at && (refreshPaused() || Date.now() - s.at < REFRESH_MS))) return s;
  s.busy = true;
  // Task P30.SS1.SH1.T13 (message 28): the last board this machine read is drawn at once; the program brings the new one.
  if (!s.board && !s.asked) {
    s.asked = true;
    readKeptResult(keptName("board", p.slug)).then((b) => { if (b?.planets && !s.board) { s.board = b; cx?.notify?.(); } });
  }
  fleetctlFor(p.fleet, ["board"], { json: true, root: p.dir ?? p.path }, 30000).then((r) => {
    s.at = Date.now(); s.busy = false;
    if (r.ok && r.json) { s.board = r.json; s.err = ""; s.okAt = s.at; void keepResult(keptName("board", p.slug), r.json); } else s.err = r.err || "fleetctl board failed";
    cx?.notify?.();
  });
  return s;
}

const gateColor = (v) => (v === "pass" ? OK : v === "fail" ? BAD : v === "not-run" ? WARN : null);
const chip = (t, text, color) => div().flex_none().px(T.sp.sm).rounded(T.r.chip).border_1().border_color(color ?? t.border)
  .text_size(T.text.xs).text_color(color ?? t.dim).child(text);
const readyChip = (t, ready) => chip(t, ready ? "ready" : "not ready", ready ? OK : null);

function targetRow(t, g, level) {
  const [word, color, icon] = g.state === "locked" ? ["locked", WARN, "lock"] : g.state === "done" ? ["done", OK, "check-circle"] : ["open", t.dim, "square"];
  return h_flex().id(`mp-board-tg-${g.id}`).min_h(T.h.rowDense).py(T.sp.xxs).pl(T.sp.xxl).gap(T.sp.md).items_center()
    .tooltip(g.state === "locked" ? `Held by ${g.holders.join(", ")}` : g.title)
    .child(iconEl(icon, color, 12))
    // Wide enough for a Target's whole id on one line: on two it lay over the rows beside it (task P30.SS2.SH3.T3).
    .child(div().flex_none().min_w(130).text_size(T.text.xs).text_color(t.dim).child(g.id))
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).child(g.title))
    .child(div().flex_none().text_size(T.text.xs).text_color(color).child(`${level.item} ${word}`));
}

function shipRow(t, s, level) {
  const gate = Object.entries(s.gate ?? {});
  const v = s.velocity;
  // The chips go onto a second line where the window is narrow (the LCARS look): the last was cut (task P30.SS2.SH3.T5).
  return h_flex().id(`mp-board-shrow-${s.id}`).min_h(T.h.row).flex_wrap().gap(T.sp.md).items_center()
    .child(iconEl("rocket", t.muted, 13))
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(s.id))
    .child(div().flex_1().min_w(160).whitespace_normal().text_size(T.text.sm).font_medium().child(s.title))
    .children(gate.map(([k, val]) => chip(t, `${k} ${val}`, gateColor(val))))
    .when(s.drift?.conflicts, (e) => e.child(chip(t, "conflicts", BAD)))
    .when(s.drift && !s.drift.conflicts && s.drift.behind > 0, (e) => e.child(chip(t, `${s.drift.behind} behind`, WARN)))
    .child(chip(t, `${v.perDay}/day · ${v.done}/${v.total} ${level.task}s`, INFO))
    .child(readyChip(t, s.ready));
}

const planetRow = (t, pl) => h_flex().h(T.h.row).gap(T.sp.md).items_center()
  .child(iconEl("globe", t.muted, 14))
  .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(pl.id))
  .child(div().flex_1().min_w(0).truncate().text_size(T.text.base).font_semibold().child(pl.title))
  .child(readyChip(t, pl.ready));

const stationRow = (t, ss) => h_flex().h(T.h.row).gap(T.sp.md).items_center()
  .child(iconEl("hexagon", t.muted, 13))
  .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(ss.id))
  .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).font_semibold().child(ss.title))
  .child(readyChip(t, ss.ready));

// Task P32.SS1.SH2.T56: every Planet, Station, Ship and Target was built at each draw, thousands of elements on the real
// plan. The board is one lazy list of rows now, and only those on screen are built. `gap`: above the row, inside its card.
function boardRows(planets) {
  const rows = [];
  for (const pl of planets) {
    rows.push({ key: `pl-${pl.id}`, kind: "planet", x: pl, indent: 0, gap: 0, first: true });
    for (const ss of pl.stations) {
      rows.push({ key: `ss-${ss.id}`, kind: "station", x: ss, indent: T.sp.md, gap: T.sp.sm });
      for (const sh of ss.ships) {
        rows.push({ key: `sh-${sh.id}`, kind: "ship", x: sh, indent: T.sp.md + T.sp.lg, gap: T.sp.xs });
        for (const g of sh.targets) rows.push({ key: `tg-${g.id}`, kind: "target", x: g, indent: T.sp.md + T.sp.lg, gap: T.sp.xs });
      }
    }
    rows[rows.length - 1].last = true;
  }
  return rows;
}

// One row, drawing its part of its Planet's card. No handler may be put on anything here (the app refuses it in a list).
function boardRow(t, r, level, top) {
  const row = r.kind === "planet" ? planetRow(t, r.x) : r.kind === "station" ? stationRow(t, r.x)
    : r.kind === "ship" ? shipRow(t, r.x, level) : targetRow(t, r.x, level);
  return div().id(`mp-board-row-${r.key}`).w_full().pt(r.first && !top ? T.sp.md : 0)
    .child(v_flex().w_full().px(T.pad.card).bg(t.surface).border_l_1().border_r_1().border_color(t.border)
      .when(Boolean(r.first), (e) => e.border_t_1().rounded_t(T.r.panel).pt(T.pad.card))
      .when(Boolean(r.last), (e) => e.border_b_1().rounded_b(T.r.panel).pb(T.pad.card))
      .child(v_flex().w_full().pt(r.gap).pl(r.indent).child(row)));
}

// The page's own space above and below what it shows (workspace.js pageArea).
const PAGE_ENDS = 16 + 24;

// A lazy list draws nothing without a height of its own. It gets what the page's part on screen leaves below the head
// (`headH`, measured), so the list ends above the window's bottom bar and the page around it has nothing to scroll. The
// window's height less a fixed number was too much in the LCARS look, whose own bars are higher.
function boardList(ws, t, planets, level, headH) {
  const all = boardRows(planets);
  const from = checkFrom(all.length);
  const rows = from ? all.slice(from) : all;
  const id = from ? `mp-board-list-${from}` : "mp-board-list"; // a new id: the list keeps its place by it
  const row = wordsLater(); // the check reads the rows' words too, which the list draws after this draw
  const band = ws.pageBand?.();
  const page = band ? band.bottom - band.top : (ws.height ?? 700);
  return v_flex().relative().w_full().h(Math.max(120, page - PAGE_ENDS - headH - T.sp.md))
    .child(list(id, rows.length, (i) => rows[i].key, (i) => row(rows[i].key, () => boardRow(t, rows[i], level, i === 0))).size_full())
    .child(div().absolute().top(0).bottom(0).right(0).w(6).child(Scrollbar.vertical(id).mode("scrolling").size_full()));
}

// Task P39.SS2.SH2.T8: `window check` reads a long page by page:middle and page:bottom, and a `list` takes no scroll
// handle, so the rows below the window's edge were never read. In the check's own window the list starts further down for
// those two; a person scrolls it by hand, and for them nothing changes.
function checkFrom(count) {
  if (!globalThis.__fvWords?.on) return 0;
  const dir = shared("mp.pageScroll")?.dir;
  return Math.floor((count * (dir === "page:middle" ? 1 : dir === "page:bottom" ? 2 : 0)) / 3);
}

const asOf = (at) => (at ? `as of ${hms(at).slice(0, 5)}` : "as of earlier");

// With the store away no machine is asked, so none is known to be unreachable: the fleets are named and can be chosen,
// with the time of what is shown (task P30.SS2.SH4.T18: each was marked "unreachable", in red).
function heldBar(t, cx, at) {
  const sel = selectedFleet();
  return h_flex().id("mp-board-fleet-bar").gap(T.sp.xxs).items_center().flex_wrap()
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child("Fleet"))
    .children(fleetChoicesNow().map((c) => h_flex().id(`mp-board-fleet-${c.value}`).h(22).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer()
      .bg(sel === c.value ? t.surface : "#00000000")
      .on_click((_e, cx2) => { setSelectedFleet(c.value); cx2.notify(); })
      .child(div().text_size(T.text.sm).font_medium().text_color(sel === c.value ? t.foreground : t.muted).child(c.label))))
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(asOf(at)));
}

export function boardTab(ws, t, p) {
  const s = boardState(p, ws.rcx);
  const b = s.board;
  const names = levelNames(b?.labels);
  const level = {
    planet: names.epic, station: names.feature, ship: names.sprint, task: names.task, item: names.item,
  };
  const bar = liveDown() ? heldBar(t, ws.rcx, s.okAt ?? storeHeardAt()) : fleetBar(t, ws.rcx, "mp-board-fleet");
  // Why there is no board is read whole, on as many lines as it takes: an empty line's one was cut (task P30.SS2.SH4.T18).
  if (!b) return v_flex().gap(T.sp.md).child(div().text_size(T.text.lg).font_semibold().child("Board")).child(bar)
    .child(s.err ? div().id("mp-board-empty").w_full().min_w(0).px(T.sp.md).text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(`No board: ${s.err}`)
      : emptyLine(t, "mp-board-empty", "Loading the board…"));
  const c = b.counts;
  // A nought, or "none", is said only of a board just read (the rule of mailbox.js): until then, and after a read that failed, a dash.
  const read = s.at > 0 && !s.err;
  const known = (n) => (read || !/^0(\/|$)/.test(n) ? n : "–");
  const summary = [
    [`${level.station}s ready`, `${c.readyStations}/${c.stations}`, "mp-board-n-ss"],
    [`${level.item}s done`, `${c.doneTargets}/${c.targets}`, "mp-board-n-done"],
    [`${level.item}s locked`, String(c.lockedTargets), "mp-board-n-locked"],
    [`${level.ship}s ready`, `${c.readyShips}/${c.ships}`, "mp-board-n-sh"],
  ];
  const measured = (size, cx) => {
    const h = Math.round(size.height / (settings().zoom || 1));
    if (h !== s.headH) { s.headH = h; cx.notify(); }
  };
  const head = v_flex().gap(T.sp.md).on_size_change(measured)
    .child(h_flex().gap(T.sp.md).items_center()
      .child(div().text_size(T.text.lg).font_semibold().child("Board"))
      .child(div().text_size(T.text.sm).text_color(t.dim).child(`${known(`${c.readyPlanets}/${c.planets}`)} ${level.planet}s ready`)))
    .child(bar)
    .when(Boolean(s.err), (e) => e.child(div().id("mp-board-old").w_full().min_w(0).text_size(T.text.sm).text_color(WARN).whitespace_normal()
      .child(`The board could not be read again: ${s.err.replace(/\.$/, "")}. This is the last one read${s.okAt ? `, ${asOf(s.okAt)}` : ""}.`)))
    // In two pairs, so that a narrow window has two rows of two, not three and one.
    .child(h_flex().id("mp-board-sums").flex_wrap().gap(T.sp.md).children([summary.slice(0, 2), summary.slice(2)].map((pair) => h_flex().flex_1().min_w(312).gap(T.sp.md)
      .children(pair.map(([label, n, id]) => card(t, id).flex_1().min_w(150).p(T.pad.card)
        .child(div().text_size(T.text.xl).font_semibold().child(known(n)))
        .child(div().text_size(T.text.xs).text_color(t.dim).child(label)))))));
  return v_flex().gap(T.sp.md).child(head)
    .when(b.planets.length === 0, (e) => e.child(emptyLine(t, "mp-board-none", read ? `No ${level.planet} in the plan yet.` : `Whether there is any ${level.planet} in the plan is not known${s.err ? "" : " until it is read"}.`)))
    .when(b.planets.length > 0, (e) => e.child(boardList(ws, t, b.planets, level, s.headH ?? 200)));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./boardview.js";
import { registerMod } from "./modreg.js";
registerMod("boardview", SELF_MOD);
