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
import { overlayOpened, overlaySeen, overlayClosed, staleRenew, staleWaiting } from "./lib.js";
import { startDevBridge } from "./devbridge.js";
import { EditorBar } from "./editor.js";
import { Splash } from "./splash.js";
import { Tour } from "./tour.js";
import { startNotifier } from "./notifier.js";
import { Palette } from "./palette.js";
import { startAttention } from "./attention.js";
import { startMaintenance } from "./maintenance.js";
import { applyWindowTitle } from "./windowtitle.js";
import { startLiveStore } from "./livestart.js";
import { HvToast, isToastProps } from "./toast.js"; // the layout's notifications (root "toast": "fleet-view")
import { TermPeek } from "./termpeek.js";
import { TermShell } from "./termshell.js";
import { WasteDialog } from "./waste.js";
import { LcarsTop, LcarsSide, LcarsTabs, LcarsBottom, LcarsMachines } from "./lcars.js";

const ROLES = {
  toast: HvToast, pmenu: ProjectMenu, lights: Lights, header: Header, tabs: Tabs, "vmterm-empty": VmTermEmpty,
  "editor-bar": EditorBar, splash: Splash, tour: Tour, sidebar: Sidebar, view: Workspace, chat: Chat, status: Status,
  form: Form, palette: Palette, termpeek: TermPeek, termshell: TermShell, waste: WasteDialog,
  "lcars-top": LcarsTop, "lcars-side": LcarsSide, "lcars-tabs": LcarsTabs, "lcars-bottom": LcarsBottom, "lcars-machines": LcarsMachines,
};

// Overlay roles: they take the keyboard; their close() gives it back to the zone that had it (lib.js focus manager).
const OVERLAY_ROLES = new Set(["form", "palette", "pmenu", "tour", "termpeek", "termshell", "waste"]);

export default class MacProjects extends View {
  init(p, cx) {
    const pr = p ?? props() ?? {};
    // A notification overlay has toast props and no role (it used to fall to "view").
    const role = pr.role ?? (isToastProps(pr) ? "toast" : "view");
    if (OVERLAY_ROLES.has(role)) { this.overlayId = pr.overlay ?? `${role}:${Date.now()}`; this.role = role; overlayOpened(this.overlayId); }
    const Role = ROLES[role];
    this.part = Role ? new Role() : null;
    if (role === "status") { if (typeof herdr.setWindowTitle === "function") applyWindowTitle(herdr.setWindowTitle); startDevBridge(cx); startNotifier(cx); startAttention(cx); startMaintenance(cx); startLiveStore(cx); }
    this.part?.init?.(cx);
    // Task P10.SS1.SH1.T230: the watch of cut draws starts here, outside any draw: a timer a cut draw started is
    // dropped with it, so a copy whose first draw was cut (a new layout's status bar) had no watch and kept the banner.
    this.cutWatch = watchCutDraws(this, cx);
  }

  // One final call when the overlay goes, whatever closed it (submit, Enter, Esc, Cancel, outside click,
  // overlay.close): the keyboard goes back to the main window's zone.
  async close(cx) {
    if (this.overlayId) { try { overlayClosed(this.overlayId, this.role); } catch {} }
    // The part stops its own work (task P22.SS2.SH1.T3: a peek closed by Esc or overlay.close kept its bridge
    // socket and reconnect loop running, and the one before it its hc read timer).
    try { this.part?.gone?.(cx); } catch {}
    try { this.cutWatch?.cancel?.(); } catch {}
  }

  render(cx) {
    // Task P10.SS1.SH1.T230: the window cuts off a script job that runs too long ("interrupted"): the sidebar's draw
    // was cut on every try once the live store's values landed (sidebar.js herdrAgents, fixed). The view then shows
    // "This view could not be re-rendered; showing the last version that worked" over its old picture (an empty
    // sidebar), and Herdr does not draw that view again by itself. A draw that begins while the last one never
    // finished, or that is still open REDRAW_CUT_MS later, was cut: the view's watch (started by init) asks it to
    // draw again (cutTick).
    if (this.drawing) cutSeen(this);
    this.drawing = true;
    this.drawAt = Date.now();
    if (this.overlayId) overlaySeen(this.overlayId);
    // This copy is of an old build (it was hidden when the mod was upgraded): it asks to be rebuilt. Task
    // P10.SS1.SH1.T230: only while that can still happen (staleWaiting); a rebuild that never came left every pane on
    // "Updating…" for good (P30 audit row 1), so after that the old build draws its page and keeps asking.
    if (!this.overlayId && staleRenew(cx) && staleWaiting()) { drawDone(this); return div().child("Updating…"); }
    const out = this.part ? this.part.render(cx) : div().child("fleet-view: unknown role");
    drawDone(this);
    return out;
  }
}

/** How long a draw may stay open before it counts as cut (ms); the watch looks this often. */
export const REDRAW_CUT_MS = 3000;
/** How many times a cut view is asked to draw again before the watch gives up on it. */
export const REDRAW_TRIES = 20;
const CUTS = (globalThis.__fvCuts ??= { n: 0, asks: 0, drawn: 0 });
/** A draw of this view never finished: it is asked to draw again (watchCutDraws) until one does. */
export function cutSeen(view, now = Date.now()) {
  view.drawing = false;
  view.cutAt = now;
  view.cutTries = 0;
  CUTS.n++;
}
/** The view finished a draw: a cut before it is over. */
export function drawDone(view, now = Date.now()) {
  view.drawing = false;
  view.doneAt = now;
  if (view.cutAt) { view.cutAt = 0; CUTS.drawn++; }
}
/**
 * One look of the watch: a draw still open REDRAW_CUT_MS after it began was cut; a view with a cut and no finished
 * draw since is asked to draw again (at most REDRAW_TRIES times). Returns whether it asked.
 */
export function cutTick(view, now = Date.now()) {
  if (view.drawing && now - (view.drawAt ?? 0) >= REDRAW_CUT_MS) cutSeen(view, now);
  if (!view.cutAt || (view.cutTries ?? 0) >= REDRAW_TRIES) return false;
  view.cutTries = (view.cutTries ?? 0) + 1;
  CUTS.asks++;
  return true;
}
/** Starts the watch of one view (once, from its first draw). Returns the timer. */
export function watchCutDraws(view, cx) {
  try {
    return cx.timer.every(REDRAW_CUT_MS, (c) => {
      if (cutTick(view)) {
        c.notify();
      }
    }) ?? true;
  } catch {
    return true;
  }
}
/** Test hook: the cut counters. */
export const cutsNow = () => ({ ...CUTS });
export const cutsReset = () => Object.assign(CUTS, { n: 0, asks: 0, drawn: 0 });
