// LCARS frame for fleet-view (plan task 110, decision D11).
// Adapted from jkuepker/herdr-layouts (lcars/mods/lcars/main.js, MIT License, Copyright (c) 2026 Josef Kuepker).
// Draws the LCARS outer frame around fleet-view's tactical bridge panels when the frame setting is enabled
// (layouts/fleet-view-lcars.json): "lcars-top", "lcars-side", "lcars-tabs", "lcars-bottom" and the
// "lcars-machines" new-space picker popup. Links open through lib.js's portable openPath() helper.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  spaces, agents, machines, run, props, setAgentOrder, window,
  openOverlay, closeOverlay, home, readTextFile, shared, setShared, checking,
} from "herdr";
import { ensureHistory, ensureSpend, moneyLine } from "./spendview.js";
import { loadNote, noteRoom, noteState, giveRoomBack, NOTE_ROOM_TIP } from "./updatenote.js";
import { seen, awayLine, groupText, seenText, wordText, fleetSize, machineCount, moving, MOD, needsYouNow, everyPageRead, sharedReady, liveListed, liveListReady, icon, hostOs, openPath, openSettings, showCenter, isCurrentBuild, repeat, listAllProjects, shipCounts, loadMachines, selectTab,tabsShown, crewNow, crewProjects, crewLive, sinceText, offText, machineShort, shortAgentName, showAgentTerminal, isWatcher } from "./lib.js";

export const LAYOUT_STANDARD = "fleet-view";
export const LAYOUT_LCARS = "fleet-view-lcars";
export const FRAME_SETTING_KEY = "mp.lcarsFrame";

const C = {
  black: "#000000", orange: "#ff9900", peach: "#ff9966", gold: "#ffcc66", tan: "#ffcc99", lilac: "#cc99cc",
  violet: "#9999ff", blue: "#99ccff", sky: "#5599ff", red: "#ff5544", gray: "#666688",
};
const SPACE_COLORS = [C.tan, C.lilac, C.peach, C.blue, C.violet];
const STATUS = { working: C.blue, blocked: C.red, done: C.gold, idle: C.violet };
const SIDE = 210; // sidebar width, matching the elbows
const ARM = 20;   // horizontal arm thickness
const GAP = 4;    // black separation between LCARS blocks
const FONT = "Antonio";

const up = (s) => String(s ?? "").toUpperCase();
const two = (n) => String(n).padStart(2, "0");
// The status line's counts. NEED YOU is lib.js needsYouNow (questions, approvals and open decisions), the number the
// Dashboard's Needs you tile and the activity bar's badge show; it counted blocked and waiting agents, so at
// 18:04 on 29 Nov it read 01 beside the Dashboard's 13 (P10.SS1.SH1.T9, bug B7). Null until it is read: the agents stood
// in for it, and with one asking and two waiting for orders the line said 03 where nothing waited on the owner (P30.SS2.SH4.T6).
export function statusCounts(F, crew, mailN) {
  const byAgent = (s) => F ? ({ working: F.working, done: F.review })[s] ?? 0 : (crew ?? []).filter((a) => a.status === s).length;
  return { working: byAgent("working"), blocked: Number.isFinite(mailN) ? mailN : null, done: byAgent("done") };
}

/**
 * The bottom bar's machine count: the loaded list's, as the status bar counts it (task P30.SS1.SH1.T93: without a list of
 * its own, this window read 01 beside 11 online). Until it is loaded, the fleet's size, else this window's `away` and this one.
 */
export const machinesShown = (kept, size, away) => machineCount(kept ?? null).list.length || (size ?? away + 1);

/** Map a platform string ("win32"|"windows"|"darwin"|"macos"|"linux") to hostOs() form. */
export function normalizeOs(platform) {
  const p = String(platform ?? "").toLowerCase();
  if (p === "windows" || p === "win32") return "windows";
  if (p === "macos" || p === "darwin") return "macos";
  if (p === "linux") return "linux";
  return hostOs();
}

/** Portable link opener: delegates to lib.js's openPath() (Windows, macOS and Linux) with no shell. */
export function openUrl(url, platform) {
  const os = normalizeOs(platform ?? window()?.platform);
  return openPath(url, os).catch(() => {});
}

/** Layout name for the given LCARS frame setting value. */
export function lcarsLayoutName(enabled) {
  return enabled ? LAYOUT_LCARS : LAYOUT_STANDARD;
}

/** Current LCARS frame state: follows the active Herdr layout when it is a fleet-view layout. */
export function isLcarsFrameOn() {
  const active = shared("layout");
  if (active === LAYOUT_LCARS) return true;
  if (active === LAYOUT_STANDARD) return false;
  return Boolean(shared(FRAME_SETTING_KEY));
}

/** Turn the LCARS frame setting on or off and switch to the matching fleet-view layout. */
export function setLcarsFrame(enabled) {
  const on = Boolean(enabled);
  const name = lcarsLayoutName(on);
  setShared(FRAME_SETTING_KEY, on);
  run("layout.switch", { name });
  return { enabled: on, layout: name };
}

/** Toggle the LCARS frame setting. */
export function toggleLcarsFrame() {
  return setLcarsFrame(!isLcarsFrameOn());
}

export function stardate(now) {
  const d = new Date(now);
  const start = Date.UTC(d.getUTCFullYear(), 0, 1);
  return `${d.getUTCFullYear() - 1920}${(((now - start) / 864e5) * 2.7397).toFixed(1).padStart(6, "0")}`;
}

// The line is never higher than its bar: a line of 24 in a bar of 20 stood out over the top, and the bar's name lost the tops
// of its letters (task P30.SS2.SH4.T8: "ASLEEP" and "NOT WORKING").
function slab(id, color, label, h, extra) {
  const el = div().id(id).w_full().h(h).flex_none().bg(color).flex().items_end().justify_end().px(10).pb(2)
    .text_color(C.black).text_size(15).line_height(`${Math.min(24, h - 2)}px`).font_weight(700).child(up(label));
  return extra ? extra(el) : el;
}

const isChecking = () => {
  try { return typeof checking === "function" && Boolean(checking()); } catch { return false; }
};

// Optional Shepherdr status reader (kept from upstream LCARS; quiet when not running or during `herdr-app check`).
const POLL = 12000;
const SHEP_ROWS = 3;
async function shepherdr() {
  let port = 7787;
  try {
    const raw = await readTextFile(`${home()}/.shepherdr/server.json`);
    if (raw) port = JSON.parse(raw).port || port;
  } catch {}
  const url = `http://127.0.0.1:${port}`;
  const res = await fetch(`${url}/api/snapshot`);
  if (!res.ok) return null;
  const snap = await res.json();
  const places = new Map((snap.places ?? []).map((p) => [p.id, p]));
  const tasks = (snap.tasks ?? []).filter((t) => places.has(t.place) && !t.archived);
  const asks = Object.keys(snap.asks ?? {}).filter((id) => places.has(id) && snap.asks[id]);
  const count = (...st) => tasks.filter((t) => st.includes(t.status)).length;
  const rows = [
    ...asks.map((id) => ({ key: `ask-${id}`, label: `${places.get(id).home ? "home" : places.get(id).name} · ${places.get(id).machine}`, word: "ASKS YOU", color: C.red })),
    ...tasks.filter((t) => t.status === "need").map((t) => ({ key: t.id, label: `${t.id} · ${t.name}`, word: t.sub || "NEEDS YOU", color: C.red })),
    ...tasks.filter((t) => t.status === "ready").map((t) => ({ key: t.id, label: `${t.id} · ${t.name}`, word: "READY TO MERGE", color: C.gold })),
  ];
  return { url, need: asks.length + count("need"), ready: count("ready"), working: count("work", "merging"), rows };
}

const menu = (tab, target) => openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab, target } });
const newMenu = () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 });
const onRight = (open) => (_e, cx) => { cx.stop_propagation(); open(); };
const globalMenu = () => menu("global", {});

function newSpace() {
  const away = (machines() ?? []).filter((m) => m.name);
  if (!away.length) return run("space.new", {});
  openOverlay({
    mod: MOD,
    kind: "popup",
    width: 230,
    height: 60 + 44 * (away.length + 1),
    frame: "none",
    props: { role: "lcars-machines" },
  });
}

function lcarsWindowButtons() {
  const w = window?.();
  if (!w?.buttons) return null;
  const btn = (id, label, color, cmd) => h_flex().id(`lcars-win-${id}`).h(22).px(10).rounded(11).bg(w.active ? color : C.gray)
    .items_center().justify_center().cursor_pointer().text_color(C.black).text_size(11).font_weight(700)
    .hover((st) => st.opacity(0.85))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click(() => run(cmd))
    .child(label);
  return h_flex().gap(6).items_center().pl(8)
    .child(btn("min", "MIN", C.tan, "window.minimize"))
    .child(btn("max", w.maximized ? "RESTORE" : "MAX", C.gold, "window.maximize"))
    .child(btn("close", "CLOSE", C.red, "window.close"));
}

class LcarsPart {
  constructor(part) {
    this.part = part;
    this.now = Date.now();
    this.shep = undefined;
    this.polling = 0;
  }

  init(cx) {
    this.now = Date.now();
    this.shep = undefined;
    if (isChecking() || !cx?.timer) return;
    if (this.part === "top" || this.part === "bottom") {
      repeat(cx, 15000, (c) => { this.now = Date.now(); c.notify(); }, isCurrentBuild); // ends with its build (task 161)
    }
    // Money spent, seen from every space, the First Mate's HQ included (P8.SS1.SH1.T42): the Spend page's read.
    if (this.part === "bottom") cx.spawn?.(async (c) => { await loadNote().catch(() => null); c.notify(); });
    if (this.part === "bottom") { try { ensureSpend(cx, true); ensureHistory(cx, true); } catch {} repeat(cx, 30000, (c) => { try { ensureSpend(c, true); ensureHistory(c, true); } catch {} }, isCurrentBuild); }
    if (this.part === "side" || this.part === "bottom") {
      this.poll(cx);
      repeat(cx, POLL, (c) => this.poll(c), isCurrentBuild);
    }
  }

  poll(cx) {
    if (this.polling && Date.now() - this.polling < 60000) return;
    this.polling = Date.now();
    cx.spawn(async (c) => {
      // The bottom bar counts the fleet's own agents, not Herdr's panes in this window (task 161, note F11).
      if (this.part === "bottom") {
        // The machines, as the status bar loads them; a list built from the live values stays current by itself.
        try { this.machineList = await loadMachines(); c.notify(); } catch {}
        // Task P30.SS1.SH1.T13: each number is read as soon as its values are in, not at the next round 12 s later (the bar
        // said 00 WORKING meanwhile), and before the look for a Shepherdr, whose refused connection can take seconds.
        try { if (await sharedReady(c)) { ensureSpend(c, true); ensureHistory(c, true); } if (liveListed()) await liveListReady(); } catch {}
        if (everyPageRead()) try { const all = await listAllProjects(), f = shipCounts(all); const failed = this.fleetFailed; this.fleetFailed = false; if (failed || JSON.stringify(f) !== JSON.stringify(this.fleet)) { this.fleet = f; c.notify(); } } catch { this.fleetFailed = true; c.notify(); }
      }
      // Task P30.SS1.SH1.T63: the side panel names the fleet's agents. The window's terminals say who runs; what the projects
      // add (who sleeps) is read here.
      if (this.part === "side") { try { if (liveListed()) await liveListReady(); await listAllProjects(); this.crewFailed = false; } catch { this.crewFailed = true; } c.notify(); }
      let next = null;
      try { next = await shepherdr(); } catch {}
      this.polling = 0;
      if (JSON.stringify(next) !== JSON.stringify(this.shep)) { this.shep = next; c.notify(); }
    });
  }

  render() {
    if (this.part === "top") return this.top();
    if (this.part === "side") return this.side();
    if (this.part === "tabs") return this.tabs();
    if (this.part === "bottom") return this.bottom();
    if (this.part === "machines") return this.machines();
    return div().child(`lcars: unknown part ${this.part}`);
  }

  machines() {
    const close = () => closeOverlay(props()?.overlay);
    const all = [{ name: null, layout: "ready" }, ...(machines() ?? []).filter((m) => m.name)];
    const row = (m, i) => {
      const ready = m.layout === "ready";
      return slab(`lcars-new-space-${m.name ?? "local"}`, ready ? SPACE_COLORS[i % SPACE_COLORS.length] : C.gray,
        `${m.name ?? "this computer"}${ready ? "" : " · " + m.layout}`, 40, (el) => el
          .when(ready, (e) => e.cursor_pointer().hover((st) => st.opacity(0.85))
            .on_click(() => { close(); run("space.new", m.name ? { machine: m.name } : {}); })));
    };
    return v_flex().size_full().bg(C.black).font_family(FONT).rounded(14).p(6).gap(GAP)
      .child(slab("lcars-new-space-title", C.orange, "new space on", 30, (el) => el.rounded_tl(12).rounded_tr(12)))
      .children(all.map(row));
  }

  top() {
    const space = (spaces() ?? []).find((s) => s.active);
    const winBtns = lcarsWindowButtons();
    const elbow = div().w(SIDE).h_full().flex_none().bg(C.orange).rounded_tl(44)
      .flex().items_end().justify_end().px(10).pb(4).text_color(C.black).text_size(13).font_weight(700)
      .child(up(space?.machine ?? "this computer"));
    const arm = h_flex().w_full().h(ARM).flex_none().gap(GAP)
      .child(div().w(160).h_full().bg(C.orange))
      .child(div().w(70).h_full().bg(C.lilac))
      .child(div().flex_1().h_full().bg(C.tan))
      .child(div().w(46).h_full().bg(C.blue).rounded_tr(10).rounded_br(10));
    const title = div().w_full().flex_1().bg(C.orange).child(
      h_flex().size_full().bg(C.black).rounded_tl(26).items_center().justify_end().gap(14).pr(8)
        .child(div().text_color(C.gold).text_size(13).font_weight(700).child(`STARDATE ${stardate(this.now)}`))
        .child(div().text_color(C.orange).text_size(30).font_weight(700).child(up(space?.name ?? "FLEETCOMMAND")))
        .when(Boolean(winBtns), (el) => el.child(winBtns)));
    return h_flex().id("lcars-top").size_full().bg(C.black).font_family(FONT).on_mouse_down("right", onRight(globalMenu))
      .child(elbow)
      .child(v_flex().flex_1().h_full().child(arm).child(title));
  }

  side() {
    const list = spaces() ?? [];
    const here = agents() ?? [];
    try { setAgentOrder(here.map((a) => a.address)); } catch {}
    // Task P30.SS1.SH1.T63: every agent of the fleet, on every machine, each once (crew.js), not only the ones open in this
    // window: it named one agent while eight worked.
    const all = crewNow(crewProjects());
    const other = all.running.filter((r) => r.state !== "working");
    // An agent started by hand in this window is not in `fleetctl agent ls`: named last, in no count.
    const known = new Set(all.running.map((r) => String(r.address)));
    const own = here.filter((a) => !known.has(String(a.address)) && !isWatcher(a) && a.tab_name !== "fleet-watcher");
    const space = (s, i) => {
      const color = s.active ? C.orange : s.status === "blocked" ? C.red : SPACE_COLORS[i % SPACE_COLORS.length];
      return h_flex().id(`lcars-space-${s.id}`).w_full().h(40).flex_none().bg(color).items_end().justify_between().px(10).pb(2)
        .text_color(C.black).font_weight(700).cursor_pointer()
        .hover((st) => st.opacity(0.85))
        .when(s.status === "blocked" && !s.active, (el) => el.when(moving(), (e) => e.loop("opacity", { from: 0.55, to: 1, period: 900 })))
        .on_click(() => run("space.select", { id: s.id }))
        .on_mouse_down("right", onRight(() => menu("space", { id: s.id })))
        .child(div().text_size(12).child(`${two(s.index)}${s.machine ? "-" + up(s.machine) : ""}`))
        .child(div().text_size(15).truncate().child(up(s.name)));
    };
    // One agent: its name, and under it what it does, its machine and its Task.
    const line = (id, color, pulse, name, focused, sub, on) => h_flex().id(id).w_full().h(36).flex_none().gap(6).items_center()
      .when(Boolean(on), (el) => el.cursor_pointer().hover((st) => st.opacity(0.85)).on_click(on))
      .child(div().w(14).h_full().bg(color).rounded_l(15)
        .when(pulse, (el) => el.when(moving(), (e) => e.loop("opacity", { from: 0.4, to: 1, period: 700 }))))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(13).font_weight(700).text_color(focused ? C.orange : C.tan).truncate().child(up(name)))
        .child(div().text_size(11).text_color(color).truncate().child(sub)));
    const seat = (r) => up(machineShort(r.machine));
    const member = (r) => {
      const w = here.find((a) => String(a.address) === String(r.address));
      const open = () => { if (w) { run("agent.focus", { terminal: w.address }); showCenter("mp-terms"); } else showAgentTerminal(r.p, r.a.name, crewLive(r)); };
      const el = line(`lcars-agent-${r.address || r.key}`, STATUS[r.state] ?? C.gray, r.state === "blocked", shortAgentName(r.name), Boolean(w?.focused),
        [up(wordText(r.word)), seat(r), up(r.task)].filter(Boolean).join(" · "), open);
      return w ? el.on_mouse_down("right", onRight(() => menu("pane", { pane: w.pane, terminal: w.address }))) : el;
    };
    const ownMember = (a) => line(`lcars-agent-${a.address}`, C.gray, false, `${a.program?.name ?? a.app ?? "agent"} · ${a.tab_name}`, Boolean(a.focused), `STARTED BY HAND · ${up(a.space_name)}`,
      () => { run("agent.focus", { terminal: a.address }); showCenter("mp-terms"); }).on_mouse_down("right", onRight(() => menu("pane", { pane: a.pane, terminal: a.address })));
    // Before the agents are known the panel says so, never 00.
    const read = all.running.length > 0 || (everyPageRead() && !this.crewFailed);
    const open = Boolean(shared("mp.lcarsAsleep")), openEnded = Boolean(shared("mp.lcarsEnded"));
    const offLine = (r) => line(`lcars-off-${r.key}`, C.gray, false, shortAgentName(r.a.name), false, up([offText(r), machineShort(r.machine)].join(" · ")), null);
    const list2 = v_flex().id("lcars-crew").w_full().flex_1().min_h(0).gap(2).pr(4).overflow_y_scrollbar()
      .children(all.working.map(member))
      .when(other.length > 0, (el) => el.child(slab("lcars-standby-label", C.gray, `not working ${two(other.length)}`, 20)).children(other.map(member)))
      // One whose last live sign is old keeps its line, with what it was last seen doing and how long ago.
      .children(all.away.filter((m) => m.old).flatMap((m) => m.rows.map((r) => line(`lcars-seen-${r.key}`, C.gray, false, shortAgentName(r.name), false, up([seenText(r), machineShort(m.machine), r.task].filter(Boolean).join(" · ")), null))))
      .children(all.away.filter((m) => !m.old).map((m) => line(`lcars-away-${m.machine}`, C.red, false, `${machineShort(m.machine)}${m.rows.length ? ` · ${m.rows.length} not counted` : ""}`, false, up(awayLine(m)), null)))
      .when(all.asleep.length > 0, (el) => el
        .child(slab("lcars-asleep-label", C.gray, `${open ? "−" : "+"} asleep ${two(all.asleep.length)}`, 20, (e) => e.cursor_pointer().hover((st) => st.bg(C.violet)).on_click(() => setShared("mp.lcarsAsleep", !open))))
        .when(open, (e) => e.children(all.asleep.map(offLine))))
      // The ones that ended or stopped responding are in no count, so this group has no number.
      .when(all.ended.length > 0, (el) => el
        .child(slab("lcars-ended-label", C.gray, `${openEnded ? "−" : "+"} ${groupText(all.ended).toLowerCase()}`, 20, (e) => e.cursor_pointer().hover((st) => st.bg(C.violet)).on_click(() => setShared("mp.lcarsEnded", !openEnded))))
        .when(openEnded, (e) => e.children(all.ended.map(offLine))))
      .when(own.length > 0, (el) => el.child(slab("lcars-own-label", C.gray, `in this window ${two(own.length)}`, 20)).children(own.map(ownMember)));
    return v_flex().id("lcars-side").size_full().bg(C.black).font_family(FONT).gap(GAP).on_mouse_down("right", onRight(globalMenu))
      .child(div().w_full().h(18).flex_none().bg(C.orange))
      .child(slab("lcars-spaces-label", C.peach, `spaces ${two(list.length)}`, 26))
      .children(list.map(space))
      .child(slab("lcars-space-new", C.gray, "+ new space", 30, (el) => el.cursor_pointer()
        .hover((st) => st.bg(C.violet)).on_click(() => newSpace()).on_mouse_down("right", onRight(newSpace))))
      .child(slab("lcars-crew-label", C.lilac, `crew ${read ? two(all.working.length) : "–"} working`, 26))
      .child(list2)
      .children(this.shepherdr())
      .child(div().w_full().flex_none().h(18).bg(C.gray));
  }

  shepherdr() {
    const s = this.shep;
    if (s === undefined) return [];
    if (s === null) return [];
    const open = () => openUrl(s.url);
    const press = (el) => el.cursor_pointer().hover((st) => st.opacity(0.85)).on_click(open);
    const count = (id, n, word, color) => v_flex().id(id).flex_1().h(46).bg(n ? color : C.gray).justify_end()
      .px(8).pb(2).text_color(C.black).font_weight(700)
      .when(id === "lcars-shepherdr-need" && n > 0, (el) => el.when(moving(), (e) => e.loop("opacity", { from: 0.55, to: 1, period: 900 })))
      .child(div().text_size(20).child(two(n)))
      .child(div().text_size(10).child(word));
    const row = (r) => h_flex().id(`lcars-shepherdr-${r.key}`).w_full().h(36).flex_none().gap(6).items_center()
      .cursor_pointer().hover((st) => st.opacity(0.85)).on_click(open)
      .child(div().w(14).h_full().bg(r.color).rounded_l(15)
        .when(r.color === C.red, (el) => el.when(moving(), (e) => e.loop("opacity", { from: 0.4, to: 1, period: 700 }))))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12).font_weight(700).text_color(C.tan).truncate().child(up(r.label)))
        .child(div().text_size(10).text_color(r.color).truncate().child(up(r.word))));
    const more = s.rows.length - SHEP_ROWS;
    return [
      slab("lcars-shepherdr-label", s.need ? C.red : C.gold, "shepherdr", 26, (el) => press(el)
        .when(s.need > 0, (el) => el.when(moving(), (e) => e.loop("opacity", { from: 0.55, to: 1, period: 900 })))),
      h_flex().id("lcars-shepherdr-counts").w_full().flex_none().gap(GAP)
        .child(count("lcars-shepherdr-need", s.need, "NEED YOU", C.red))
        .child(count("lcars-shepherdr-ready", s.ready, "READY", C.gold))
        .child(count("lcars-shepherdr-working", s.working, "WORKING", C.blue)),
      v_flex().id("lcars-shepherdr-rows").w_full().flex_none().gap(2).pr(4).children(s.rows.slice(0, SHEP_ROWS).map(row))
        .when(more > 0, (el) => el.child(div().id("lcars-shepherdr-more").pl(20).text_size(10).font_weight(700)
          .text_color(C.gray).cursor_pointer().on_click(open).child(`+ ${two(more)} MORE`))),
    ];
  }

  tabs() {
    const space = (spaces() ?? []).find((s) => s.active);
    const pill = (t) => {
      const color = t.active ? C.orange : STATUS[t.status] ?? C.tan;
      return h_flex().id(`lcars-tab-${t.id}`).h_full().flex_none().px(16).rounded(15).bg(color).items_center()
        .text_color(C.black).text_size(14).font_weight(700).cursor_pointer()
        .hover((st) => st.opacity(0.85))
        .when(t.status === "blocked" && !t.active, (el) => el.when(moving(), (e) => e.loop("opacity", { from: 0.5, to: 1, period: 800 })))
        .on_click(() => selectTab(t))
        .on_mouse_down("right", onRight(() => menu("tab", { id: t.id, space: space.id })))
        .child(`${two(t.index)} ${up(t.name)}`);
    };
    return h_flex().id("lcars-tab-bar").size_full().bg(C.black).font_family(FONT).gap(GAP + 2).items_center().overflow_x_scrollbar()
      .on_mouse_down("right", onRight(globalMenu))
      .children(tabsShown(space).filter((t) => !t.settled).map(pill))
      .child(h_flex().id("lcars-tab-new").h_full().flex_none().px(14).rounded(15).bg(C.gray).items_center()
        .text_color(C.black).text_size(22).font_weight(700).cursor_pointer().hover((st) => st.bg(C.violet))
        .on_click(() => newMenu()).on_mouse_down("right", onRight(newMenu)).child("+"));
  }

  bottom() {
    const crew = agents() ?? [];
    const F = this.fleet;
    // Who works is read at this draw from the window's terminals, as the side panel names them; the rest at the poll.
    const now = crewNow(crewProjects());
    const N = { ...statusCounts(F ? shipCounts(crewProjects()) : F, crew, needsYouNow()), working: now.working.length };
    const count = (s) => N[s] ?? 0;
    // A count not read yet is a dash, never 00.
    const read = everyPageRead() && !this.fleetFailed && (Boolean(F) || !liveListed());
    const shown = (s) => ((s === "blocked" ? N.blocked !== null : read || (s === "working" && now.running.length > 0)) ? two(count(s)) : "–");
    const away = (machines() ?? []).filter((m) => m.name).length;
    const clock = new Date(this.now).toTimeString().slice(0, 5);
    const elbow = div().id("lcars-menu").w(SIDE).h_full().flex_none().bg(C.gray).rounded_bl(40)
      .flex().items_start().justify_end().px(10).pt(4).text_color(C.black).text_size(13).font_weight(700)
      .cursor_pointer().hover((st) => st.bg(C.violet)).on_click(() => menu("global", {}))
      .child(h_flex().gap(10).items_center()
        .child(div().id("lcars-settings").cursor_pointer().hover((st) => st.opacity(0.6))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_mouse_down("right", (_e, cx) => cx.stop_propagation())
          .on_click(() => { openSettings(); showCenter("mp-view"); })
          .child(svg(icon("settings")).size(16).text_color(C.black)))
        .child("MENU"));
    const status = div().w_full().flex_1().bg(C.gray).child(
      h_flex().size_full().bg(C.black).rounded_bl(22).items_center().gap(18).pl(18).pr(8).text_size(12).font_weight(700)
        .child(div().text_color(C.blue).child(`${shown("working")} WORKING`))
        .child(div().text_color(count("blocked") ? C.red : C.gray).child(`${shown("blocked")} NEED YOU`))
        .child(div().text_color(C.gold).child(`${shown("done")} FINISHED`))
        .child(div().text_color(C.lilac).child(`${two(machinesShown(this.machineList, fleetSize(), away))} MACHINES`))
        .child(div().id("lcars-money").text_size(16).text_color(C.gold).cursor_pointer().hover((st) => st.opacity(0.7))
          .on_click(() => { setShared("mp.view", { kind: "spend" }); showCenter("mp-view"); }).child(moneyLine()))
        .when(!!this.shep, (el) => el.child(div().id("lcars-shepherdr-status").cursor_pointer().on_click(() => openUrl(this.shep.url))
          .text_color(this.shep.need ? C.red : this.shep.ready ? C.gold : C.gray)
          .child(`${two(this.shep.need + this.shep.ready)} SHEPHERDR`)))
        .child(div().flex_1())
        .child(div().id("lcars-palette").text_color(C.tan).cursor_pointer().on_click(() => run("app.palette"))
          .child(`${window()?.platform === "macos" ? "⌘" : "CTRL"} SHIFT P · ${clock}`))
        // In this look Herdr's "Updated to" note sits over this strip's right end, not the status bar: the strip
        // leaves it room (updatenote.js; task P30.SS2.SH4.T5, review point 1).
        .when(seen("lcarsNoteRoom", noteRoom(noteState())) > 0, (el) => el.child(div().id("lcars-note-room").flex_none().w(noteRoom(noteState())).h_full().tooltip(NOTE_ROOM_TIP)
          .on_click((_e, cx) => { giveRoomBack(); cx.notify(); }))));
    const arm = h_flex().w_full().h(16).flex_none().gap(GAP)
      .child(div().w(120).h_full().bg(C.gray))
      .child(div().flex_1().h_full().bg(C.sky))
      .child(div().w(90).h_full().bg(C.peach))
      .child(div().w(46).h_full().bg(C.orange).rounded_tr(8).rounded_br(8));
    return h_flex().id("lcars-bottom").size_full().bg(C.black).font_family(FONT).on_mouse_down("right", onRight(globalMenu))
      .child(elbow)
      .child(v_flex().flex_1().h_full().child(status).child(arm));
  }
}

export class LcarsTop extends LcarsPart { constructor() { super("top"); } }
export class LcarsSide extends LcarsPart { constructor() { super("side"); } }
export class LcarsTabs extends LcarsPart { constructor() { super("tabs"); } }
export class LcarsBottom extends LcarsPart { constructor() { super("bottom"); } }
export class LcarsMachines extends LcarsPart { constructor() { super("machines"); } }

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./lcars.js";
import { registerMod } from "./modreg.js";
registerMod("lcars", SELF_MOD);
