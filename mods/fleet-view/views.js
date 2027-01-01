// fleet-view: one mod, many roles (props.role). layouts/fleet-view.json places it
// in several spots: window lights, sidebar, header, center view, terminal tabs,
// conversation panel, status bar and dialogs (background jobs: started once, by the status role).
import { View, div } from "gpui-kit";
import { props } from "herdr";
import * as herdr from "herdr"; // setWindowTitle is read from the namespace: an older Herdr without it must still load
import { Lights, Header, Tabs, VmTermEmpty, ProjectMenu } from "./toolbar.js";
import { Sidebar } from "./sidebar.js";
import { Workspace } from "./workspace.js";
import { Chat } from "./chat.js";
import { Status } from "./status.js";
import { Form } from "./form.js";
import { overlayOpened, overlaySeen, overlayClosed, staleRenew, view, viewBegins, findStill, nameHqTabs } from "./lib.js";
import { startDevBridge } from "./devbridge.js";
import { EditorBar } from "./editor.js";
import { Splash } from "./splash.js";
import { Tour } from "./tour.js";
import { startNotifier } from "./notifier.js";
import { Palette } from "./palette.js";
import { startAttention } from "./attention.js";
import { startMaintenance } from "./maintenance.js";
import { startWatcherLook } from "./watcherdown.js";
import { applyWindowTitle } from "./windowtitle.js";
import { startLiveStore } from "./livestart.js";
import { startBeacon } from "./beacon.js";
import { DRAWS, drawTook, noteLater, flushNotes, wasCut, lightLeft, pageWords, partsGone } from "./drawpace.js";
// Task P10.SS1.SH1.T234: the owner's inputs not yet delivered when the window last closed are sent again.
import { startOwnerInputs } from "./ownerkeep.js";
import { HvToast, isToastProps } from "./toast.js"; // the layout's notifications (root "toast": "fleet-view")
import { TermPeek } from "./termpeek.js";
import { TermShell } from "./termshell.js";
import { WasteDialog } from "./waste.js";
import { TicketSplit } from "./ticketsplit.js";
import { PlanetSplit } from "./planetsplit.js";
import { PaneHead } from "./panehead.js";
import { LcarsTop, LcarsSide, LcarsTabs, LcarsBottom, LcarsMachines } from "./lcars.js";
// Task P30.SS2.SH1.T1: in a check's own window the words each part draws are kept (words.js); nowhere else.
import { wordsBegin, wordsEnd, wordsGone } from "./words.js";
import { h_flex, v_flex } from "gpui-base";

const ROLES = {
  toast: HvToast, pmenu: ProjectMenu, lights: Lights, header: Header, tabs: Tabs, "vmterm-empty": VmTermEmpty,
  "editor-bar": EditorBar, splash: Splash, tour: Tour, sidebar: Sidebar, view: Workspace, chat: Chat, status: Status,
  "pane-head": PaneHead, form: Form, palette: Palette, termpeek: TermPeek, termshell: TermShell, waste: WasteDialog, ticketsplit: TicketSplit, planetsplit: PlanetSplit,
  "lcars-top": LcarsTop, "lcars-side": LcarsSide, "lcars-tabs": LcarsTabs, "lcars-bottom": LcarsBottom, "lcars-machines": LcarsMachines,
};

// Overlay roles: they take the keyboard; their close() gives it back to the zone that had it (lib.js focus manager).
const OVERLAY_ROLES = new Set(["form", "palette", "pmenu", "tour", "termpeek", "termshell", "waste", "ticketsplit", "planetsplit"]);

export default class MacProjects extends View {
  init(p, cx) {
    const pr = p ?? props() ?? {};
    // A notification overlay has toast props and no role (it used to fall to "view").
    const role = pr.role ?? (isToastProps(pr) ? "toast" : "view");
    if (OVERLAY_ROLES.has(role)) { this.overlayId = pr.overlay ?? `${role}:${Date.now()}`; this.role = role; overlayOpened(this.overlayId); }
    const Role = ROLES[role];
    this.roleName = role;
    viewBegins(role);
    if (role === "status") { try { cx.timer.every(5000, () => { sayDraws(); flushNotes({ late: true }); nameHqTabs(); }); } catch {} }
    this.part = Role ? new Role() : null;
    if (role === "status") { if (typeof herdr.setWindowTitle === "function") applyWindowTitle(herdr.setWindowTitle); cx.spawn(findStill); nameHqTabs();startDevBridge(cx); startNotifier(cx); startAttention(cx); startMaintenance(cx); startWatcherLook(cx); startLiveStore(cx); startBeacon(cx); if (!herdr.checking?.()) startOwnerInputs(); }
    this.part?.init?.(cx);
  }

  // One final call when the overlay goes, whatever closed it (submit, Enter, Esc, Cancel, outside click,
  // overlay.close): the keyboard goes back to the main window's zone.
  async close(cx) {
    if (this.overlayId) { try { overlayClosed(this.overlayId, this.role); } catch {} }
    // The part stops its own work (task P22.SS2.SH1.T3: a peek closed by Esc or overlay.close kept its bridge
    // socket and reconnect loop running, and the one before it its hc read timer).
    try { this.part?.gone?.(cx); } catch {}
    for (const parts of [this.part?.parts, this.part?.treeParts]) if (parts) partsGone(parts);
    DRAWS.open.delete(this);
    wordsGone(this);
  }

  render(cx) {
    if (this.overlayId) overlaySeen(this.overlayId);
    // This copy is of an old build (it was hidden when the mod was upgraded): it asks to be rebuilt.
    wordsBegin(this, div, h_flex, v_flex);
    if (!this.overlayId && staleRenew(cx)) { const el = div().child("Updating…"); wordsEnd(this, this.roleName); return el; }
    if (!this.part) return div().child("fleet-view: unknown role");
    const d = drawBegins(this, cx);
    const left = lightLeft(this);
    this.part.shortDraw = left > 0;
    for (const parts of [this.part.parts, this.part.treeParts]) if (parts) parts.on = false;
    const el = this.part.render(cx);
    wordsEnd(this, this.drawing || this.roleName);
    // A page in parts (the Dashboard, a plan's tree): its words are those of its panels too.
    for (const parts of [this.part.parts, this.part.treeParts]) if (parts?.on) { parts.view = this; pageWords(parts); }
    drawEnds(this, d);
    // Drawn short: all of it comes when that time is over.
    if (left > 0 && !this.fullAt) {
      try { cx.timer.after(left + 50, (c) => { this.fullAt = 0; (c ?? cx).notify(); }); this.fullAt = 1; } catch {}
    }
    return el;
  }
}

// Task P30.SS1.SH1.T13 (message 30): a draw the runtime cuts off runs no catch and is in no log; the view then says "could not
// be re-rendered". So each draw is noted when it begins and when it ends: one that began and never ended was cut off. A proof
// run reads the counts from the window's kept values (mp.drawCuts), and the longest draw of each view with them.
// `open`: the views whose last draw did not end, so what they show is older than what they were asked to show. `never`: the
// pages left for another one with no draw of them ever finished, so nobody saw them.
/** "<view>" or, for the two that draw by page, "<view> <page>[/<tab>]". */
function drawName(role) {
  if (role !== "view" && role !== "sidebar") return role;
  try { const p = view(); return `${role} ${p?.kind ?? "?"}${p?.tab ? `/${p.tab}` : ""}`; } catch { return role; }
}
// Task P30.SS1.SH1.T64: the runtime counts a draw's time by the clock, so with every processor busy even the header's 1 ms is
// cut off, and the view stayed on "could not be re-rendered" over the page before it until something else changed. A view
// whose last draw was cut off is drawn again at once, then after REDRAW_MS and twice as long after each further cut.
export const REDRAW_MS = 50;
const REDRAW_MAX_MS = 1000;
function lookAfter(v, cx) {
  const now = Date.now();
  if (v.lookAt && now < v.lookAt + 1000) return; // one timer at a time; one that was lost is not waited for
  const ms = v.cutRow ? Math.min(REDRAW_MAX_MS, REDRAW_MS * 2 ** (v.cutRow - 1)) : 1;
  try {
    cx.timer.after(ms, (c) => {
      v.lookAt = 0;
      if (!v.drawing) return;
      v.cutRow = Math.min(10, (v.cutRow ?? 0) + 1);
      (c ?? cx).notify();
    });
    v.lookAt = now + ms;
  } catch {}
}
function drawBegins(v, cx) {
  lookAfter(v, cx);
  const name = drawName(v.roleName ?? "?");
  if (v.drawing) {
    wasCut(v);
    DRAWS.cut[v.drawing] = (DRAWS.cut[v.drawing] ?? 0) + 1;
    if (v.drawing !== name && v.shown !== v.drawing) DRAWS.never[v.drawing] = (DRAWS.never[v.drawing] ?? 0) + 1;
  }
  v.drawing = name;
  DRAWS.open.set(v, Date.now());
  return Date.now();
}
function drawEnds(v, from) {
  const name = v.drawing || "?", ms = Date.now() - from;
  v.drawing = false;
  v.shown = name;
  v.cutRow = 0;
  DRAWS.open.delete(v);
  drawTook(ms);
  if (ms > (DRAWS.slow[name] ?? 0)) DRAWS.slow[name] = ms;
}
/** Says the counts in the window's kept values, when they moved. */
export function sayDraws() {
  const left = [...DRAWS.open].filter(([v]) => v.drawing).map(([v]) => v.drawing);
  // A write draws every view: a longest draw that grew by a few ms is no news.
  const slow = Object.entries(DRAWS.slow).map(([k, ms]) => [k, Math.floor(ms / 10)]);
  const parts = Object.entries(DRAWS.parts).map(([k, p]) => [k, Math.floor(p.ms / 10), p.cut]);
  const text = JSON.stringify([DRAWS.cut, slow, left, DRAWS.never, parts]);
  if (text === DRAWS.said) return;
  DRAWS.said = text;
  noteLater("mp.drawCuts", { cut: { ...DRAWS.cut }, slowestMs: { ...DRAWS.slow }, left, never: { ...DRAWS.never }, parts: { ...DRAWS.parts } });
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./views.js";
import { registerMod } from "./modreg.js";
registerMod("views", SELF_MOD);
