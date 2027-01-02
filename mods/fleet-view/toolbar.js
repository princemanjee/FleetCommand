// Window lights + brand, the view header (one slim breadcrumb row + icon actions) and the terminal tab strip.
// Also: the activity-bar modes (which panels each mode shows), animated collapse of the left sidebar and the
// right conversation panel to icon rails, and hiding the conversation column in modes without chat.
import { T } from "./tokens.js";
import { div, svg, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { theme, window, run, spaces, shared, setShared, openOverlay, closeOverlay, props, hc, layout, settings } from "herdr";
import { liveNews, rowsNews,
  crewOfProject, everyPageRead, shipCounts, crewProjects, moving, MOD, machineAddress, rememberFocus, listProjects, selectProject, projectSpace, view, openTab, centerShown, showCenter, loadProject, loadMachines, machinesNow, watchData, claimJob, repeat, liveAgent, tile, iconButton, button,
  pill, tabsBar, measure, vmStats, vmHealth, openSsh, connectVm, installKey, OK, WARN, icon, barPicture, clear, hp, toast, isLocalFleet,
  say, isEngineProject, projectKind, demo, showFirstMate, talkToFirstMate, firstMates, tourSizes, seen, shownPath,
  terminalButton, activeSpace, stateText, engineHas, leadTerminal, openSettings, selectTab, tabsShown, everyPageReady, terminalOnShow, terminalCrumbs, planSlugOf, holdStatus, livePollNow, sharedRead, liveNewest } from "./lib.js";
import { openForm } from "./form.js";
import { drawNews, numberOf } from "./drawpace.js";
import { followFirstMate } from "./activityview.js";
import { assimilationsHeader, openAssimilations } from "./assimilationsview.js";
import { bugsHeader } from "./bugsview.js";
import { projectsHeader } from "./projectsview.js";
import { decisionsHeader, mailboxHeader } from "./decisions.js";
import { secretsHeader } from "./secrets.js";
import { isLcarsFrameOn } from "./lcars.js";

/** The map's line for the header. How many work and wait is asked at this draw: the map's own word is from its last one (P30.SS1.SH1.T63). */
export const mapSub = () => {
  const said = shared("mp.mapSub");
  const c = shipCounts(crewProjects());
  // Before the map has drawn once it has said nothing yet: the same count stands here, or that it is being read.
  if (!said) return c.working || everyPageRead() ? `${c.working} working · ${c.waiting} waiting for orders` : "reading…";
  return String(said).replace(/^\d+ working · \d+ waiting/, () => `${c.working} working · ${c.waiting} waiting`);
};
// ------------------------------------------------------------ collapsing panels
export const LEFT = { id: "mp-sidebar-col", open: 268, rail: 48, key: "mp.leftCollapsed" };
export const RIGHT = { id: "mp-chat-col", open: 380, rail: 60, key: "mp.rightCollapsed" };
export const isCollapsed = (p) => Boolean(shared(p.key));
const ease = (x) => 1 - Math.pow(1 - x, 3);
// Resizes in small steps (~180 ms) so the panel slides instead of jumping.
// `start`: the panel's current width when it is not p.open (the chat can be full width).
export function togglePanel(p, cx, start) {
  endSlide(p.id); // its state is only true once its slide is over
  const collapse = !isCollapsed(p);
  const from = collapse ? start ?? p.open : p.rail, to = collapse ? p.rail : p.open;
  if (collapse) setShared(p.key, true); // switch content to the rail first
  slidePx(cx, p.id, from, to, () => { if (!collapse) setShared(p.key, false); });
}
// Task P30.SS2.SH2.T1: the slides under way, by panel: { to, done, at }. Each step is a timer of its own, and Herdr drops the
// timers still waiting when the look is changed ("a reload stranded script tasks"): the panel then stood for good at the width
// of its last step (108, 193, 241 of 268), and its state was never set. So a slide is kept here until it has reached its end,
// a newer one ends it first, and the header ends one that is overdue. On globalThis: a reload keeps it.
const SLIDES = (globalThis.__fvSlides ??= new Map());
const SLIDE_STEP_MS = 18, SLIDE_STEPS = 10, SLIDE_LATE_MS = 400;
/** Puts a panel under way at its end at once, with the state it was going to; nothing when none is under way. */
export function endSlide(id) {
  const s = SLIDES.get(id);
  if (!s) return;
  SLIDES.delete(id);
  run("layout.resize", { id, px: s.to });
  s.done?.();
}
/** Asked by each draw of the header: a slide whose last step does not come is ended by a timer of the header's own. */
export function watchSlides(cx) {
  for (const [id, s] of SLIDES) {
    const wait = Math.max(1, s.at + SLIDE_LATE_MS - Date.now());
    cx.timer.after(wait, () => { if (SLIDES.get(id) === s) endSlide(id); });
  }
}
function slidePx(cx, id, from, to, done) {
  endSlide(id);
  const mine = { to, done, at: Date.now() };
  SLIDES.set(id, mine);
  for (let i = 1; i <= SLIDE_STEPS; i++) {
    cx.timer.after(i * SLIDE_STEP_MS, () => {
      if (SLIDES.get(id) !== mine) return;
      if (i === SLIDE_STEPS) endSlide(id);
      else run("layout.resize", { id, px: Math.round(from + (to - from) * ease(i / SLIDE_STEPS)) });
    });
  }
  watchSlides(cx);
}

// ------------------------------------------------------------ modes (activity bar)
// The activity bar picks a mode; each mode decides whether the explorer (left) and the chat column (right)
// are open or folded to their strips. Task P30.SS2.SH4.T7: the chat's strip stands on every page (most pages hid the whole
// column, so nothing of the chat's own was there to click). VS Code model: the lit icon = the mode of the open view (derived from shared "mp.view", so the
// palette, dashboard links and keys all land in the right mode). Manual changes (Ctrl+Shift+B, the panel
// buttons) are remembered per mode in shared "mp.modeLayout" = { mode: { left: "open"|"rail", right: "open"|"rail"|"hidden" } }.
export const MODES = {
  dash: { left: "rail", right: "rail" },
  projects: { left: "open", right: "open", section: "projects" },
  vms: { left: "open", right: "rail", section: "vms" },
  agents: { left: "open", right: "open", section: "agents" },
  mailbox: { left: "rail", right: "rail" },
  tokens: { left: "rail", right: "rail" },
  map: { left: "rail", right: "rail" },
  assimilations: { left: "rail", right: "rail" },
  bugs: { left: "rail", right: "rail" },
  topology: { left: "rail", right: "rail" },
  "tasks-page": { left: "rail", right: "rail" },
  "projects-page": { left: "rail", right: "rail" },
  clipboard: { left: "rail", right: "rail" },
  artifacts: { left: "rail", right: "rail" },
  decisions: { left: "rail", right: "rail" },
  shipslog: { left: "rail", right: "rail" },
  settings: { left: "rail", right: "rail" },
};
// Loose agents are projects of their own (slug agent-<name>); the sidebar keeps the exact set.
export const isLooseSlug = (slug) => globalThis.__fvLoose?.has?.(slug) ?? String(slug ?? "").startsWith("agent-");
export function modeOf(v) {
  switch (v?.kind) {
    case "project": return isLooseSlug(v.slug) || v.via === "agents" ? "agents" : "projects";
    case "vm": case "machines": return "vms";
    case "secrets": return "tokens";
    case "map": return "map";
    case "assimilations": return "assimilations";
    case "bugs": return "bugs";
    case "templates": case "limits": return "agents";
    case "topology": return "topology";
    case "tasks-page": return "tasks-page";
    case "projects-page": return "projects-page";
    case "mailbox": case "clipboard": case "settings": case "artifacts": case "decisions": case "shipslog": return v.kind;
    default: return "dash";
  }
}
// The agent page (project agents and loose agents alike). via: "agents" (Agents mode) or "projects".
export function openAgentPage(slug, name, via = "projects") {
  if (isLooseSlug(slug)) { setShared("mp.view", { kind: "project", slug, tab: "agent", agent: name, via: "agents" }); return; }
  setShared("mp.project", slug);
  setShared("mp.view", { kind: "project", slug, tab: "agent", agent: name, via });
}
export const chatHidden = () => Boolean(shared("mp.chatHidden"));
export const chatState = () => (chatHidden() ? "hidden" : isCollapsed(RIGHT) ? "rail" : "open");
// Shows the chat column open / as its rail, or hides it (slides to 0, then layout.hide). Animated like togglePanel.
export function setChat(state, cx) {
  endSlide(RIGHT.id);
  const cur = chatState();
  if (cur === state) return;
  const id = RIGHT.id;
  // A chat that closes gives its full width up: opened later, it stood over the page unasked (task P30.SS2.SH4.T7).
  if (state === "rail" && cur === "open" && shared("mp.chatFull")) {
    const from = layoutPxOf(id) ?? RIGHT.open;
    setShared("mp.chatFull", false);
    togglePanel(RIGHT, cx, from);
    return;
  }
  if (state === "hidden") {
    const from = cur === "rail" ? RIGHT.rail : shared("mp.chatFull") ? layoutPxOf(id) ?? RIGHT.open : RIGHT.open;
    setShared("mp.chatHidden", true); // the chat draws an empty panel while it slides away
    if (shared("mp.chatFull")) setShared("mp.chatFull", false);
    slidePx(cx, id, from, 0, () => run("layout.hide", { id }));
    return;
  }
  const to = state === "rail" ? RIGHT.rail : RIGHT.open;
  if (cur === "hidden") {
    setShared(RIGHT.key, state === "rail");
    run("layout.resize", { id, px: 0 });
    run("layout.show", { id });
    slidePx(cx, id, 0, to, () => setShared("mp.chatHidden", false));
    return;
  }
  togglePanel(RIGHT, cx); // open <-> rail
}
// The header's First Mate button. The chat picks up "mp.fmTalk" when it draws, but a hidden chat column is not drawn
// at all (task P8.SS1.SH1.T37: on a page whose mode hides the chat, the press set mp.fmTalk and nothing appeared),
// so the button shows the column itself; the chat then puts the First Mate in its composer.
export function talkFromHeader(fm, cx) {
  const r = talkToFirstMate(fm);
  // Kept for the page, so a restart shows the chat as it was left (task P30.SS2.SH4.T7).
  if (r === "opened") { rememberLayout("right", "open"); if (chatState() === "hidden") setChat("open", cx); }
  return r;
}
/** Opens the closed chat as it was: a click on its strip. */
export function openChat(cx) {
  if (chatState() === "open") return;
  rememberLayout("right", "open");
  setChat("open", cx);
  // Task P30.SS2.SH1.T12: where the page would be squeezed between the two columns, the explorer gives way whole.
  const w = windowWidth();
  if (w > 0 && !isCollapsed(LEFT) && w - LEFT.open - RIGHT.open < MIN_CENTER) togglePanel(LEFT, cx);
}
/**
 * The chat full width, or back to its column (its button, the button on its strip, the command "chat-full"): from any page
 * and from a terminal tab, whatever state the chat is in. Task P30.SS2.SH4.T7: the command only set a flag, which a hidden or
 * closed chat never looked at, so the full chat opened through the First Mate button alone.
 */
export function toggleFullChat() {
  const state = chatState();
  if (state === "open") {
    const on = !shared("mp.chatFull");
    if (on) rememberLayout("right", "open");
    setShared("mp.chatFull", on);
    return;
  }
  rememberLayout("right", "open");
  setShared("mp.chatFull", true);
  if (state === "hidden") run("layout.show", { id: RIGHT.id });
  run("layout.resize", { id: RIGHT.id, px: RIGHT.open }); // the chat's next draw makes it full (chat.js syncFull)
  setShared(RIGHT.key, false);
  setShared("mp.chatHidden", false);
}
// The page keeps at least this much width; below it the chat, then the explorer, fold to their rails (task 154:
// at half the window's width both columns kept their full widths and the page and its header got none).
export const MIN_CENTER = 420;
// The window's width, as the status bar (which spans it) last measured it; 0 until then.
export const windowWidth = () => Number(shared("mp.winW")) || 0;
// The full-width chat covers the page, so the page asks for no room: the chat stays (a restart and a smaller window folded
// it, and its width was forgotten), and the explorer folds where the chat would be left narrower than this (task P30.SS2.SH1.T12).
const MIN_FULL = 560;
export function fitPanels(want, width, full = false) {
  if (!(width > 0)) return want;
  if (full && want.right === "open") return width - LEFT.open < MIN_FULL && want.left === "open" ? { ...want, left: "rail" } : want;
  const px = (l, r) => (l === "rail" ? LEFT.rail : LEFT.open) + (r === "hidden" ? 0 : r === "rail" ? RIGHT.rail : RIGHT.open);
  let { left, right } = want;
  if (width - px(left, right) < MIN_CENTER && right === "open") right = "rail";
  if (width - px(left, right) < MIN_CENTER && left === "open") left = "rail";
  return { ...want, left, right };
}
// Puts the explorer and the chat the way the mode wants them (defaults + remembered overrides), folded to fit the window.
export function wantedLayout(mode) { return fitPanels({ ...(MODES[mode] ?? MODES.dash), ...((shared("mp.modeLayout") ?? {})[mode] ?? {}) }, windowWidth(), Boolean(shared("mp.chatFull"))); }
// `right` overrides the chat column (a task panel opened with the move needs it open).
export function applyMode(mode, cx, right) {
  const want = wantedLayout(mode);
  endSlide(LEFT.id);
  if ((want.left === "rail") !== isCollapsed(LEFT)) togglePanel(LEFT, cx);
  setChat(right ?? want.right, cx);
}
// The shown layout, told apart by its top-level parts (fleet-view and fleet-view-lcars share every inner id).
export function layoutKey() {
  try {
    const tree = layout();
    const top = tree?.root ?? tree;
    return JSON.stringify((top?.children ?? []).map((c) => c?.id ?? null));
  } catch { return ""; }
}
// Another layout was switched to (the LCARS frame on or off): its panels start at its own sizes, whatever the
// shared state says, so the mode's panels are set outright, without a slide (task 154: on the map the LCARS
// frame kept an empty explorer and an empty chat column open).
export function forceMode(mode) {
  SLIDES.clear(); // a slide still under way would move them on after this
  const want = wantedLayout(mode);
  const rail = want.left === "rail";
  setShared(LEFT.key, rail);
  run("layout.resize", { id: LEFT.id, px: rail ? LEFT.rail : LEFT.open });
  if (want.right === "hidden") {
    setShared("mp.chatHidden", true);
    if (shared("mp.chatFull")) setShared("mp.chatFull", false);
    run("layout.resize", { id: RIGHT.id, px: 0 });
    run("layout.hide", { id: RIGHT.id });
  } else {
    setShared(RIGHT.key, want.right === "rail");
    setShared("mp.chatHidden", false);
    run("layout.show", { id: RIGHT.id });
    run("layout.resize", { id: RIGHT.id, px: want.right === "rail" ? RIGHT.rail : RIGHT.open });
    globalThis.__fvChatRefull = true; // a full-width chat takes its width again at its next draw (chat.js syncFull)
  }
}
// A manual change of a panel: remembered for the mode of the open view.
export function rememberLayout(part, state) {
  const mode = modeOf(view());
  const all = shared("mp.modeLayout") ?? {};
  setShared("mp.modeLayout", { ...all, [mode]: { ...(all[mode] ?? {}), [part]: state } });
}
export function userToggleLeft(cx) {
  endSlide(LEFT.id);
  rememberLayout("left", isCollapsed(LEFT) ? "open" : "rail");
  togglePanel(LEFT, cx);
}

/** What "Expand sidebar" and "Collapse sidebar" do: the list goes where the button says, never back (task P30.SS2.SH1.T11). */
function userFoldLeft(rail, cx) {
  endSlide(LEFT.id);
  if (isCollapsed(LEFT) !== rail) userToggleLeft(cx);
}

// Red / yellow / green. On macOS the system draws them, so we only keep the space.
export function windowDots(t, hover, prefix) {
  const w = window();
  if (!w.buttons) return div().flex_none().w(56);
  const dot = (id, color, glyph, cmd) => h_flex().id(`${prefix}-${id}`).size(12).rounded_full().bg(w.active ? color : t.input)
    .items_center().justify_center().cursor_pointer().text_size(T.text.micro).font_bold().text_color("#00000099")
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click(() => run(cmd))
    .child(hover ? glyph : "");
  return h_flex().flex_none().gap(8).items_center()
    .child(dot("close", "#ff5f57", "×", "window.close"))
    .child(dot("min", "#febc2e", "−", "window.minimize"))
    .child(dot("max", "#28c840", w.maximized ? "↙" : "↗", "window.maximize"));
}

export class Lights {
  init() { this.hover = false; }
  render(cx) {
    const t = theme();
    if (isCollapsed(LEFT)) {
      return h_flex().id("mp-lights").size_full().items_center().justify_center().on_size_change(measure("lights"))
        .child(h_flex().id("mp-logo-rail").size(32).rounded(T.r.panel).items_center().justify_center().cursor_pointer().hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => userFoldLeft(false, cx)).tooltip("Expand sidebar  Ctrl+Shift+B")
          .child(image(barPicture("logo.svg")).size(28)));
    }
    let zoom = 1;
    try { zoom = Number(settings()?.zoom) || 1; } catch {}
    const fit = seen("brand", brandFit({ w: tourSizes().lights?.w, dots: !isLcarsFrameOn(), zoom }));
    return h_flex().id("mp-lights").size_full().pl(T.sp.lg).pr(T.sp.sm).gap(T.sp.sm).items_center().overflow_hidden()
      .on_size_change((size, cx) => { const had = tourSizes().lights?.w; measure("lights")(size); if (had !== size.width) cx?.notify?.(); })
      .on_hover((h, cx) => { this.hover = h; cx.notify(); })
      .when(!isLcarsFrameOn(), (el) => el.child(windowDots(t, this.hover, "mp-l")))
      .child(h_flex().flex_1().min_w(0).gap(T.sp.sm).items_center().overflow_hidden()
        .child(image(barPicture("logo.svg")).flex_none().size(24))
        .child(div().flex_1().min_w(0).truncate().text_size(fit.size).font_semibold().text_color(t.foreground).child(BRAND)))
      .when(fit.tour, (el) => el.child(h_flex().id("mp-tutorial").flex_none().h(20).px(T.sp.sm).rounded(T.r.chip).items_center().cursor_pointer().border_1().border_color(t.border)
        .text_size(T.text.xs).text_color(t.dim).hover((s) => s.text_color(t.foreground).border_color(t.accent))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => modOf("tour", () => import("./tour.js")).then((m) => m.startTour())).tooltip("Take a short guided tour (demo data)")
        .child("Tour")))
      .child(iconButton(t, "mp-collapse-left", "sidebar", (_e, cx) => userFoldLeft(true, cx), "Collapse sidebar  Ctrl+Shift+B"));
  }
}

// ------------------------------------------------------------ header
// IDE-style, one slim row (no tab strip: the explorer is the navigation): breadcrumb
// (Projects › E-commerce › Tasks) + status + icon actions. Keyboard (F6 zone "header"): ←/→ previous / next
// sub-view of the project or machine (the explorer's children), Home/End, 1–6, Enter/↓ into the view,
// "." the entity's actions (palette), Esc back to the view.
export const PROJECT_TABS = [["overview", "Overview"], ["agents", "Agents"], ["tasks", "Tasks"], ["epics", "Epics"], ["machines", "Machines"], ["activity", "Activity"], ["plan", "Plan"], ["board", "Board"], ["prs", "Pull requests"], ["intake", "Grilling & Spec"]];
export const VM_TABS = [["overview", "Overview"], ["services", "Services"], ["editor", "Editor"], ["access", "Access"], ["settings", "Settings"]];
// Opens a sub-view of the current project / machine (the machine Editor starts the editor).
export function pickTab(k) {
  // Task P30.SS2.SH4.T12: the First Mate's plan is FleetCommand's, on its own page.
  const at = view(), planOf = PLAN_TABS.has(k) && at.kind === "project" && !isLooseSlug(at.slug) ? planSlugOf(at.slug) : at.slug;
  if (planOf && planOf !== at.slug) { selectProject(planOf, k); showCenter("mp-view"); return; }
  const v = view();
  if (v.kind === "project" && v.tab === "agent") setShared("mp.view", { kind: "project", slug: v.slug, tab: k, ...(v.via ? { via: v.via } : {}) });
  else openTab(k);
  if (v.kind === "vm" && k === "editor") modOf("editor", () => import("./editor.js")).then((m) => m.openEditor(v.name));
  else showCenter("mp-view");
}
const PLAN_TABS = new Set(["plan", "board", "intake"]);
export function tabsOf(v) {
  if (v.kind === "vm") return VM_TABS;
  if (v.kind !== "project" || isLooseSlug(v.slug) || v.via === "agents") return [];
  return !v.slug || planSlugOf(v.slug) ? PROJECT_TABS : PROJECT_TABS.filter(([k]) => !PLAN_TABS.has(k)); // a Herdr space has no plan
}
// Ctrl+Tab / Ctrl+Shift+Tab (and ←/→ on the focused tab bar): next / previous tab, wrapping.
export function stepTab(d) {
  const v = view();
  const list = tabsOf(v);
  if (!list.length) return false;
  const cur = { agent: "agents", resources: "machines" }[v.tab] ?? v.tab ?? "overview";
  const i = Math.max(0, list.findIndex(([k]) => k === cur));
  pickTab(list[(i + d + list.length) % list.length][0]);
  return true;
}

const KH = new WeakMap();
const KHs = (o) => { let s = KH.get(o); if (!s) KH.set(o, (s = {})); return s; };
// Header block height (layouts/fleet-view.json "mp-header"): the breadcrumb row alone.
export const HEADER_SINGLE = 40;
export const HEADER_DOUBLE = 76;
// How long after a change of its height the header is drawn once more.
const HEADER_REDRAW_MS = 1000;
// Below this width (app units) the controls go on a second row of the header.
export const HEADER_NARROW = 820;
// Names that were cut while room stood beside them (task P30.SS2.SH4.T5, review point 6).
//
// The brand: "Starfleet Command" read "Starfleet…" in the standard look, where the window's three dots share its row
// and the Tour chip took the room it needed. The name comes first: the chip is shown only where the whole name still
// fits beside it (the tour stays in the palette, "Start tutorial"), and the name goes one size down before it is cut.
// Widths are in layout units (a measured width divided by the zoom); a letter of the mono face is 0.6 of its size.
export const BRAND = "Starfleet Command";
const BRAND_BEFORE_DOTS = 98, BRAND_BEFORE = 40, BRAND_AFTER_TOUR = 83, BRAND_AFTER = 37, BRAND_SPARE = 3;
export function brandFit({ w, dots, zoom = 1 }) {
  const units = Number(w) > 0 ? Number(w) / (Number(zoom) || 1) : null;
  if (units == null) return { tour: true, size: T.text.base }; // not measured yet: as it was
  const before = dots ? BRAND_BEFORE_DOTS : BRAND_BEFORE;
  const need = (size) => BRAND.length * 0.6 * size + BRAND_SPARE;
  if (need(T.text.base) <= units - before - BRAND_AFTER_TOUR) return { tour: true, size: T.text.base };
  if (need(T.text.base) <= units - before - BRAND_AFTER) return { tour: false, size: T.text.base };
  return { tour: false, size: T.text.sm };
}
// The breadcrumb: "Spacedocks › FleetCommand › Plan" read "Spa… › FleetComm… › Epi…" in a header under this width,
// every crumb giving way a little. Under it the first crumb (the section, which the activity bar also marks) is left
// out, so the name and the tab are whole. A terminal's trail is short and keeps its "Terminals".
export const CRUMBS_NARROW = 1000;
/** The Machines page's title: no "0 machines" before they are read (task P30.SS2.SH3.T5). */
export const machinesTitle = (n, read) => (n || read ? `${n} machine${n === 1 ? "" : "s"}` : "Machines not read yet");
export const crumbsShown = (items, w) => (items.length >= 3 && Number.isFinite(w) && w > 0 && w < CRUMBS_NARROW ? items.slice(1) : items);
export const headerTwoRows = (w) => Number.isFinite(w) && w > 0 && w < HEADER_NARROW;
// Task P30.SS2.SH4.T8: the full chat leaves the page a few pixels, and its button slides it there and back. The header chose
// its rows by such a width, and nothing drew it again once the page was wide: it stood in two rows for seconds. So a width
// counts once it has stood this long, never while the chat covers the page, and a new one draws the header again.
const HEADER_SETTLE_MS = 250;
const pageCovered = () => Boolean(shared("mp.chatFull")) && chatState() === "open";
function layoutPxOf(id) {
  try {
    const walk = function walk(n) { if (!n || typeof n !== "object") return null; if (n.id === id) return n; for (const c of n.children ?? []) { const f = walk(c); if (f) return f; } return walk(n.root); };
    const px = Number(walk(layout())?.size?.px);
    return Number.isFinite(px) ? px : null;
  } catch { return null; }
}
// A column shown at a size the remembered state does not ask for: a collapsed explorer still at its open width,
// or a hidden chat still on screen. Both draw an empty panel (task 162: after a live upgrade the layout came back
// at its file's sizes while the remembered state said "rail" and "hidden"). Pure, so a test can set the figures.
export function strayFrom({ leftCollapsed, chatHidden: hidden, leftPx, rightPx }) {
  return (Boolean(leftCollapsed) && Number.isFinite(leftPx) && leftPx > LEFT.rail + 40)
    || (Boolean(hidden) && Number.isFinite(rightPx) && rightPx > 0);
}
export const strayPanels = () => strayFrom({ leftCollapsed: isCollapsed(LEFT), chatHidden: chatHidden(), leftPx: layoutPxOf(LEFT.id), rightPx: layoutPxOf(RIGHT.id) });
// Opens the project "…" menu (header button; dev bridge: shared "mp.devMenu").
export const openProjectMenu = (p) => (rememberFocus("pmenu"), openOverlay({ mod: MOD, props: { role: "pmenu", project: p.slug, name: p.name, desc: p.desc ?? "" }, kind: "popup", width: 230, height: 190 }));

export class Header {
  init(cx) {
    this.project = null;
    this.machines = [];
    this.hover = false;
    try { KHs(this).fh = cx.focus_handle(); } catch {}
    this.focusAt = shared("mp.focus")?.at;
    watchData(cx, (cx) => cx.spawn(async (cx) => {
      await everyPageReady(cx); // a read before the copy is in named this machine alone (task P30.SS1.SH1.T19)
      const v = view();
      this.project = v.kind === "project" ? await loadProject(v.slug) : liveNewest(this.project);
      this.machines = await loadMachines();
      this.machinesRead = true;
      drawNews(this, cx, liveNews(v, numberOf(this.project), this.project?.status, rowsNews(this.machines)));
    }), 4000, "header");
  }

  key(e, cx) {
    const k = e.key, m = e.modifiers ?? {};
    if (m.control || m.alt || m.platform || !KHs(this).fh?.is_focused()) return;
    const v = view();
    const list = tabsOf(v);
    const toView = () => setShared("mp.focus", { to: "view", at: Date.now() });
    if (k === "left" || k === "h") stepTab(-1);
    else if (k === "right" || k === "l") stepTab(1);
    else if (k === "home" && list.length) pickTab(list[0][0]);
    else if (k === "end" && list.length) pickTab(list[list.length - 1][0]);
    else if (/^[1-9]$/.test(k) && list[Number(k) - 1]) pickTab(list[Number(k) - 1][0]);
    else if (k === "enter" || k === "down" || k === "escape" || k === "j") toView();
    else if (k === "." || k === "menu" || (k === "f10" && m.shift)) { const ref = this.ref(v); if (ref) modOf("actions", () => import("./actions.js")).then((a) => a.openActions(ref)); }
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // Resizes the header block to `px` when the view switches between tabbed and untabbed (and after a
  // layout reset): the running layout is re-checked at most every 2 s, the resize runs outside render.
  fit(cx, px) {
    watchSlides(cx);
    // Taken: the next change to this height (another look puts the file's back) has its own draw. Before the 2 s rule
    // below, which the draw a second after the change falls under.
    if (this.redrawPx === px && layoutPxOf("mp-header") === px) this.redrawPx = null;
    if (this.fitPx === px && Date.now() - (this.fitChk ?? 0) < 2000) return;
    this.fitPx = px;
    this.fitChk = Date.now();
    // The layout may not report the block's height; then the last height asked for (the layout file's 40 at first)
    // stands for it, so going to two rows and back still resizes it.
    const cur = layoutPxOf("mp-header") ?? this.sentPx ?? HEADER_SINGLE;
    if (Math.abs(cur - px) < 1) return;
    this.sentPx = px;
    cx.timer.after(1, () => run("layout.resize", { id: "mp-header", px }));
    // The window took the new height after 0.8 s and drew the header no more, so two rows stood in the height of one
    // (task P30.SS2.SH3.T5). One draw more, once for each change: a height that is never taken asks for no second.
    if (this.redrawPx === px) return;
    this.redrawPx = px;
    cx.timer.after(HEADER_REDRAW_MS, (cx) => cx.notify());
  }

  // The window told the header's size: kept once it has settled (HEADER_SETTLE_MS).
  sized(size, cx) {
    this.lastSize = size;
    cx.timer.after(HEADER_SETTLE_MS, (cx) => {
      if (this.lastSize !== size || pageCovered() || tourSizes().header?.w === size.width) return;
      measure("header")(size);
      cx.notify();
    });
  }

  ref(v) {
    if (v.kind === "project" && this.project?.slug === v.slug) {
      if (this.project.loose) return { kind: "loose", slug: v.slug, label: this.project.agents?.[0]?.name ?? this.project.name };
      if (v.tab === "agent" && v.agent) return { kind: "agent", slug: v.slug, name: v.agent };
      return { kind: "project", slug: v.slug, label: this.project.name };
    }
    if (v.kind === "vm") return { kind: "machine", name: v.name };
    return null;
  }

  render(cx) {
    const t = theme();
    const v = view();
    if (v.kind === "project" && v.slug !== this.project?.slug && this.wanted !== v.slug) {
      this.wanted = v.slug;
      cx.spawn(async (cx) => { this.project = await loadProject(v.slug); cx.notify(); });
    }
    // Focus requests (F6 zone "header"); the handle is made lazily after an in-place reload.
    if (!KHs(this).fh && !KHs(this).asked) { KHs(this).asked = true; cx.timer.after(1, (cx) => { try { KHs(this).fh = cx.focus_handle(); } catch {} cx.notify(); }); }
    const fr = shared("mp.focus");
    if (KHs(this).fh && fr && fr.at !== this.focusAt) {
      this.focusAt = fr.at;
      if (fr.to === "header" && Date.now() - fr.at < 3000) { globalThis.__fvZone = "header"; cx.timer.after(1, (cx) => { KHs(this).fh.focus(); cx.notify(); cx.timer.after(60, (cx) => cx.notify()); }); }
    }
    if (KHs(this).fh) (globalThis.__fvFH ??= {}).header = KHs(this).fh;
    this.kbOn = Boolean(KHs(this).fh?.is_focused?.());
    // One slim row (40 px) where everything fits; two rows when the header is narrow (a small screen, or the chat
    // panel open), so the controls and the First Mate button drop below the breadcrumb instead of off the edge.
    this.two = headerTwoRows(tourSizes().header?.w);
    this.fit(cx, this.two ? HEADER_DOUBLE : HEADER_SINGLE);
    const termTip = () => {
      const sp = activeSpace();
      // The terminal a press would show, never one that has ended.
      let lead = null;
      try { if (sp) { const { term } = leadTerminal(sp); lead = term ? (term.tabName ?? term.address) : null; } } catch {}
      return sp ? `${lead ? `${lead}'s terminal` : "Lead agent's terminal"} (${sp.name}); again: back to the page  Ctrl+\`` : "Terminals  Ctrl+`";
    };
    const seg = h_flex().flex_none().p(T.sp.xxs).gap(T.sp.xxs).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
      .children([["mp-view", "Workspace", "layout"], ["mp-terms", "Terminals", "terminal"]].map(([child, label, ic]) => {
        const on = centerShown() === child || (child === "mp-view" && centerShown() === "mp-vmterm");
        return h_flex().id(`mp-seg-${child}`).size(22).rounded(T.r.chip).items_center().justify_center().cursor_pointer()
          .bg(on ? t.surface : clear).text_color(on ? t.foreground : t.dim).hover((s) => s.text_color(t.foreground))
          .tooltip(child === "mp-terms" ? termTip() : `${label}  Ctrl+\``)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          // Task 163: the terminal button means the lead agent's terminal of the space on screen, from every page.
          .on_click(() => { if (child === "mp-terms") { followFirstMate(); terminalButton(v.kind === "project" && this.project?.slug === v.slug ? this.project : null, v); } else showCenter(child); })
          .child(svg(icon(ic)).size(13));
      }));
    // `whole`: a terminal's trail, which keeps its "Terminals" at any width (it is what says a terminal is on show).
    const crumbs = (all, lead, status, whole = false) => seen("header", (whole ? all : crumbsShown(all, tourSizes().header?.w)).map((x) => String(Array.isArray(x) ? x[0] : x))) && h_flex().min_w(0).gap(T.sp.sm).items_center().text_size(T.text.sm)
      .children(all.flatMap((x, at) => {
        // A narrow header leaves the section crumb out (crumbsShown); the ids and the lead keep their places.
        const items = all;
        if (at === 0 && !whole && crumbsShown(all, tourSizes().header?.w).length < all.length) return [];
        const i = at;
        const last = i === items.length - 1;
        const [label, onClick] = Array.isArray(x) ? x : [x, null];
        // Narrow window (plan task 159): every crumb may shrink to a few letters and truncate instead of keeping
        // its width and drawing over the next crumb, the subtitle and the actions. The first crumb (the section,
        // also shown by the activity bar) gives way first, so the name and the tab stay readable longest.
        // The last one, where the owner is, gives up nothing while another can (task P30.SS2.SH1.T11).
        const el = h_flex().id(`mp-crumb-${i}`).when(last && i > 0, (e) => e.flex_none()).when(!last || i === 0, (e) => e.flex_shrink(i === 0 && items.length > 1 ? 6 : 1)).min_w(last ? 32 : 24).max_w(260).overflow_hidden().gap(T.sp.sm).items_center()
          .when(i === 1 && Boolean(lead), (e) => e.child(lead))
          .child(div().truncate().text_color(last ? t.foreground : t.muted).when(last, (d) => d.font_medium()).child(label))
          .when(Boolean(onClick), (e) => e.cursor_pointer().hover((s) => s.text_color(t.foreground)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => onClick()));
        const first = i === 0 || (i === 1 && !whole && crumbsShown(all, tourSizes().header?.w).length < all.length);
        return first ? [el] : [svg(icon("chevron-right")).flex_none().size(12).text_color(t.dim), el];
      }))
      .when(Boolean(status), (el) => el.child(div().w(T.sp.xs)).child(status));
    const reveal = (sec) => () => setShared("mp.focus", { to: "sidebar", reveal: sec, at: Date.now() });
    const act = (id, ic, tip, onClick, opts) => iconButton(t, id, ic, onClick, tip, { size: 26, ...(opts ?? {}) });
    const tabLabel = (list) => list.find(([k]) => k === (v.tab ?? "overview"))?.[1] ?? ({ resources: "Machines", settings: "Settings", metrics: "Metrics" }[v.tab] ?? String(v.tab ?? "Overview"));
    const agentPill = (p, a, la) => pill(t, stateText(p, a, la), la?.status === "working" ? OK : la?.status === "blocked" ? WARN : "#9aa3ad");

    // Task P30.SS2.SH4.T5: a terminal on show is what the header names, never the page under it.
    const term = terminalOnShow();
    if (term) return this.frame(t, crumbs(terminalCrumbs(term), undefined, undefined, true), null, seg, "Ctrl+`: back");
    if (v.kind === "project") {
      const p = this.project;
      if (!p) return this.frame(t, crumbs([["Spacedocks", reveal("projects")]]), null, seg, null);
      // Agent page (loose agents, or an agent opened from Agents / a project's Agents): its actions are on the page.
      if (p.loose || (v.tab === "agent" && v.agent)) {
        const a = p.loose ? p.agents[0] ?? { name: p.name } : p.agents.find((x) => x.name === v.agent) ?? { name: v.agent };
        const la = liveAgent(p, a.name);
        const lead = tile(a.name, { size: 16, glyph: "bot", color: "#5f7f76", radius: 8 });
        const items = p.loose || v.via === "agents" ? [["Agents", reveal("agents")], a.name]
          : [["Spacedocks", reveal("projects")], [p.name, () => pickTab("overview")], ["Agents", () => pickTab("agents")], a.name];
        return this.frame(t, crumbs(items, p.loose || v.via === "agents" ? lead : tile(p.name, { kind: "project", size: 16, color: p.color, radius: 4 }), agentPill(p, a, la)),
          h_flex().gap(T.sp.xs).items_center().child(act("mp-h-amore", "more", "Agent actions  (.)", () => { const ref = this.ref(v); if (ref) modOf("actions", () => import("./actions.js")).then((m) => m.openActions(ref)); })),
          seg, null);
      }
      const working = crewOfProject(p).working.length; // on every machine that holds it, as its Agents tab lists them (P30.SS1.SH1.T63)
      const paused = p.status === "paused";
      const status = paused ? pill(t, "Paused", "#9aa3ad") : pill(t, `${working} working`, working ? OK : "#9aa3ad");
      const fleetOpts = isLocalFleet(p.fleet) ? {} : { fleet: p.fleet };
      if (!isEngineProject(p)) {
        const fm = projectKind(p).startsWith("fm-");
        const sp = projectSpace(p);
        const other = h_flex().gap(T.sp.xs).items_center()
          .child(act("mp-h-msg", "send", fm ? "Message a worker (typed into its terminal)" : "Message an agent (typed into its terminal)", () => modOf("actions", () => import("./actions.js")).then((m) => m.chatWith(p.slug))))
          .when(Boolean(sp), (el) => el.child(act("mp-h-terms", "terminal", `Show its terminals (${sp?.name ?? ""})`, () => { run("space.select", { id: sp.id }); showCenter("mp-terms"); })))
          .when(fm, (el) => el.child(act("mp-h-dec", "check-circle", "Decisions: what firstmate asks you", () => { setShared("mp.view", { kind: "decisions", slug: p.slug }); showCenter("mp-view"); })))
          .child(act("mp-h-more", "more", `Project actions  (${fm ? "tasks and workers are firstmate's" : "a plain Herdr space"})`, () => modOf("actions", () => import("./actions.js")).then((m) => m.openActions({ kind: "project", slug: p.slug, label: p.name }))));
        return this.frame(t, crumbs([["Projects", reveal("projects")], [p.name, () => pickTab("overview")], tabLabel(PROJECT_TABS)], tile(p.name, { kind: "project", size: 16, color: p.color, radius: 4 }),
          working ? pill(t, `${working} working`, OK) : pill(t, fm ? "firstmate" : "Herdr space", "#9aa3ad")), other, seg, p.desc || null);
      }
      const actions = h_flex().gap(T.sp.xs).items_center()
        .child(act("mp-h-pause", paused ? "play" : "pause", paused ? "Resume spacedock" : "Pause spacedock", (_e, cx) => {
          cx.spawn(async (cx) => {
            if (demo()) { toast(paused ? "Resumed" : "Paused", "Demo mode: nothing was changed.", "info"); return; }
            const r = await hp(["project", "set"], { ...fleetOpts, p: p.name, status: paused ? "active" : "paused" });
            if (!r.ok) { toast("Could not update spacedock", r.err, "error"); return; }
            // The header says so at once: the window's copy is renewed later (task P30.SS2.SH4.T15).
            holdStatus(p.slug, paused ? "active" : "paused"); livePollNow();
            this.project = await loadProject(p.slug); cx.notify();
            const s = await say(p.slug, "all", paused ? "Project resumed. Continue your tasks." : "Project paused by the human. Finish your current step and wait for the project to resume.");
            toast(paused ? `Resumed ${p.name}` : `Paused ${p.name}`, s.ok ? "" : `The agents were not told: ${s.err}`, s.ok ? "success" : "info");
          });
        }))
        .child(act("mp-h-intake", "file-text", "Grilling & Spec", () => pickTab("intake")))
        .child(act("mp-h-task", "check-square", "New task  (palette: New task)", () => openForm("task-add", { project: p.slug, fleet: p.fleet })))
        .child(act("mp-h-agent", "bot", "Add agent  (palette: New agent)", () => openForm("agent-new", { project: p.slug, fleet: p.fleet }), { color: t.accent }))
        .child(act("mp-h-more", "more", "Spacedock actions  (. on the header)", () => openProjectMenu(p)));
      // Design previews only (dev bridge): shared "mp.devMenu" = { at } opens the "…" menu once.
      const dm = shared("mp.devMenu");
      if (dm && dm.at !== this.devMenuAt && Date.now() - dm.at < 10000) { this.devMenuAt = dm.at; cx.timer.after(1, () => openProjectMenu(p)); }
      // The folder as every screen shows it (lib.js shownPath: the portable form, "~/…"), not this machine's own path
      // (task P30.SS2.SH4.T5, review point 7: the header alone showed the home folder's name).
      const parts = [p.fleetLabel, p.desc || shownPath(p) || null].filter(Boolean);
      return this.frame(t, crumbs([["Spacedocks", reveal("projects")], [p.name, () => pickTab("overview")], tabLabel(PROJECT_TABS)], tile(p.name, { kind: "project", size: 16, color: p.color, radius: 4 }), status),
        actions, seg, parts.length ? parts : null);
    }
    if (v.kind === "vm") {
      const m = machinesNow(this.machines).find((x) => x.name === v.name);
      const st = vmStats()[v.name];
      const [label, color] = vmHealth(st, m);
      const sub = m ? `${st?.os || m.os || "Unknown OS"} · ${machineAddress(m)}${m.here ? " · this machine" : ""}` : "";
      const sure = this.confirmRemove === `vm:${v.name}`;
      const actions = m ? h_flex().gap(T.sp.xs).items_center()
        .child(act("mp-h-vssh", "terminal", "Open editor + terminal  (Alt+2)", () => pickTab("editor")))
        .when(engineHas("vm", "set"), (el) => el.child(act("mp-h-vedit", "pencil", "Edit machine", () => openForm("vm-edit", { machine: m.name, host: m.host, user: m.user, port: String(m.port ?? 22), desc: m.desc ?? "" }))))
        .when(!m.here && engineHas("vm", "rm"), (el) => el.child(sure
          ? button(t, "mp-h-vrm-sure", "Delete?", (_e, cx) => {
            this.confirmRemove = null;
            cx.spawn(async () => {
              if (demo()) { toast(`Deleted ${m.name}`, "Demo mode: nothing was changed.", "info"); return; }
              const r = await hp(["vm", "rm", m.name]);
              if (!r.ok) { toast("Could not delete machine", r.err, "error"); return; }
              const rest = (await listProjects()).filter((x) => !x.loose);
              selectProject(rest[0]?.slug ?? null, "overview", { keepSpace: true });
              toast(`Deleted ${m.name}`, "The server itself is untouched.", "success");
            });
          }, { small: true, danger: true, iconName: "x" })
          : act("mp-h-vrm", "x", "Delete machine (asks again)", (_e, cx) => { this.confirmRemove = `vm:${v.name}`; cx.notify(); cx.timer.after(3000, (cx) => { this.confirmRemove = null; cx.notify(); }); }))) : null;
      return this.frame(t, crumbs([["Machines", reveal("vms")], [v.name, () => pickTab("overview")], tabLabel(VM_TABS)], tile(v.name, { kind: "vm", size: 16, radius: 4 }), pill(t, label, color)),
        actions, seg, sub);
    }
    if (v.kind === "login") {
      const claude = v.provider === "claude";
      return this.frame(t, crumbs(["Log in", claude ? "Claude Code" : "Codex"]), null, null, "Finish signing in in the browser window that opens. Usage limits refresh afterwards.");
    }
    if (v.kind === "dashboard") {
      // No counts here: the Dashboard's own filters show them.
      return this.frame(t, crumbs(["Dashboard"]), act("mp-h-dnew", "plus", "New project", () => openForm("project-new")), seg, null);
    }
    if (v.kind === "mailbox") {
      const n = shared("mp.mailboxN"); // undefined: not read yet
      // Bug B46: the decisions it names are the Decisions page's own count (decisions.js decisionsWaiting).
      return this.frame(t, crumbs(["Mailbox"]), null, seg, mailboxHeader(n));
    }
    if (v.kind === "decisions") {
      // Bug B46: the number the page's rows and the badge come from (decisions.js decisionsWaiting).
      return this.frame(t, crumbs(["Decisions"]), null, seg, decisionsHeader());
    }
    if (v.kind === "shipslog") {
      const n = shared("mp.shipslogN") ?? 0;
      return this.frame(t, crumbs(["Ship's Log"]), null, seg, n ? `${n} waiting on you` : "Agents talking, by rank");
    }
    if (v.kind === "artifacts") return this.frame(t, crumbs(["Artifacts"]), null, seg, "Plans to review and convert");
    if (v.kind === "clipboard") {
      return this.frame(t, crumbs(["Clipboard"]), act("mp-h-clip", "plus", "Add snippet", () => openForm("snippet", {})), seg, null);
    }
    if (v.kind === "machines") return this.frame(t, crumbs([["Machines", reveal("vms")], "All machines"]), (engineHas("vm", "add") ? act("mp-h-vadd", "plus", "Add machine", () => openForm("vm-add", {})) : null), seg, machinesTitle(machinesNow(this.machines).length, this.machinesRead && sharedRead()));
    if (v.kind === "services") return this.frame(t, crumbs([["Machines", reveal("vms")], "Services"]), null, seg, "Which machine hosts which service");
    if (v.kind === "settings") return this.frame(t, crumbs(["Settings"]), null, seg, null);
    if (v.kind === "limits") return this.frame(t, crumbs([["Agents", reveal("agents")], "Limits"]), null, seg, "How many agents run at once, and for how long a limit is lifted");
    if (v.kind === "templates") return this.frame(t, crumbs([["Agents", reveal("agents")], "Templates"]), null, seg, "How each kind of agent is built");
    if (v.kind === "topology") return this.frame(t, crumbs(["Topology"]), null, seg, null);
    if (v.kind === "tasks-page") return this.frame(t, crumbs(["Tasks"]), null, seg, null);
    if (v.kind === "projects-page") return this.frame(t, crumbs(["Projects"]), null, seg, projectsHeader());
    if (v.kind === "bugs") return this.frame(t, crumbs(["Bugs"]), act("mp-h-bug", "plus", "Report a bug", () => openForm("bug-report", {})), seg, bugsHeader().sub);
    if (v.kind === "map") return this.frame(t, crumbs(["Map"]), null, seg, mapSub());
    if (v.kind === "assimilations") {
      const h = assimilationsHeader();
      const newBtn = act("mp-h-anew", "plus", "New Assimilation", () => openForm("assimilation", {}));
      return v.id ? this.frame(t, crumbs([["Assimilations", () => openAssimilations()], h.title ?? "Assimilation"]), newBtn, seg, h.sub)
        : this.frame(t, crumbs(["Assimilations"]), newBtn, seg, h.sub);
    }
    if (v.kind === "spend") return this.frame(t, crumbs(["Spend"]), null, seg, "StarFleet Command usage");
    return this.frame(t, crumbs(["Tokens & Access"]), act("mp-h-secret", "plus", "Add secret", () => openForm("secret-add", {})), seg, secretsHeader());
  }

  // The subtitle: one text, cut with "…" where it does not fit, or a list of parts. A part of a list that does not fit
  // beside the ones before it goes to a second line, which is not shown: it is left out whole, and is on hover.
  subLine(t, sub) {
    const parts = Array.isArray(sub) ? sub : null;
    const path = view().kind === "project" ? shownPath(this.project) : "";
    const all = parts ? parts.join(" · ") : sub;
    const tip = !parts ? path || all : path && !all.includes(path) ? `${all}\n${path}` : all;
    const el = (parts ? h_flex() : div()).id("mp-header-sub").flex_1().min_w(0).text_size(T.text.xs).text_color(t.dim).tooltip(tip);
    if (!parts) return el.truncate().child(sub);
    return el.flex_wrap().gap_x(T.sp.xs).h(T.lh.sm).line_height(`${T.lh.sm}px`).overflow_hidden()
      .children(parts.map((p, i) => div().max_w_full().truncate().child(i ? `· ${p}` : p)));
  }

  // One row: breadcrumb (+ status), the meta inline after it, actions and the Workspace / Terminals switch.
  frame(t, crumbs, actions, seg, sub) {
    const collapsed = isCollapsed(LEFT);
    const nav = tabsOf(view()).length > 0;
    return h_flex().id("mp-header").size_full().px(T.sp.xl).gap(T.sp.lg).items_center().bg(t.canvas).text_color(t.foreground)
      .border_b_1().border_color(t.border)
      .when(Boolean(KHs(this).fh), (el) => el.track_focus(KHs(this).fh)).key_context("HvHeader").on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => this.sized(size, cx))
      .on_hover((h, cx) => { if (this.hover !== h) { this.hover = h; cx.notify(); } })
      .when(collapsed && window().buttons, (el) => el.child(windowDots(t, this.hover, "mp-h")))
      .when(this.two, (el) => el.flex_wrap().content_center().gap_y(T.sp.xs))
      // Beside the window buttons the title takes what is left of their line: at full width it wrapped to a line of
      // its own under them ("Dashboard" at 900 wide, task P30.SS2.SH3.T5).
      .child(h_flex().when(this.two && !(collapsed && window().buttons), (e) => e.w_full()).when(!this.two || Boolean(collapsed && window().buttons), (e) => e.flex_1()).min_w(0).gap(T.sp.md).items_center().child(div().flex_shrink_1().min_w(0).max_w_full().overflow_hidden().child(crumbs))
        // The subtitle (fleet and folder) gives way long before the breadcrumb does (task 154: at full width with
        // the chat open, the folder path kept its room while the spacedock's name shrank to one letter).
        // Review point 6 of task P30.SS2.SH4.T5: it still took a few pixels from every crumb ("Spacedoc…" with room
        // beside it), since a shrink is shared. It now starts at no width and takes only the room left over.
        .when(Boolean(sub), (el) => el.child(this.subLine(t, sub))))
      .child(h_flex().flex_none().gap(T.sp.lg).items_center().when(this.two, (e) => e.w_full().justify_end())
        .when(this.kbOn && !this.two, (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(nav ? "← → view · ↵ open · . actions" : "↵ view · . actions")))
        .when(Boolean(actions), (el) => el.child(actions))
        .when(Boolean(seg), (el) => el.child(div().flex_none().w(1).h(16).bg(t.border)).child(seg))
        // The main First Mate terminal button, always shown: opens only the First Mate's terminal; with none running it
        // says so and offers Start First Mate. (The terminal button next to it never falls back to the First Mate.)
        .child(h_flex().id("mp-h-fm-terminal").flex_none().size(26).rounded(T.r.ctrl).items_center().justify_center().cursor_pointer()
          .bg(t.raised).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
          .tooltip("First Mate's terminal (starts it when none runs)")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => showFirstMate())
          // Its icon is the neon Vulcan salute (128px PNG, crisp at high DPI); every other button keeps its svg icon.
          .child(image(barPicture("first-mate-terminal.png")).size(22)))
        // Every First Mate is one click away on every page: this machine's, and one button per other machine's.
        .children((() => { const l = firstMates(); return l.length ? l : [null]; })().map((fm, i) => h_flex().id(`mp-h-first-mate${i ? `-${i}` : ""}`).flex_none().h(26).px(T.sp.md).gap(T.sp.xs).rounded(T.r.ctrl).items_center().cursor_pointer()
          .bg(t.raised).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
          .tooltip(fm?.none ? `No First Mate runs on ${fm.machine}` : fm?.remote ? `Talk to the First Mate on ${fm.machine} (right-click: show its terminal)` : `Talk to the First Mate running on this machine${fm?.address ? ` (${fm.address})` : ""} (right-click: show its terminal)`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => talkFromHeader(fm, cx))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); showFirstMate(fm); })
          .child(svg(icon("bot")).size(13).text_color(t.foreground))
          .child(div().text_size(T.text.sm).font_medium().child(fm?.label ?? "First Mate")))));
  }
}

// ------------------------------------------------------------ terminal tab strip
export class Tabs {
  render() {
    const t = theme();
    const sp = spaces().find((s) => s.active);
    const tabs = tabsShown(sp);
    const item = (c) => h_flex().id(`mp-tab-${c.id}`).flex_none().h(28).px(12).gap(6).rounded(T.r.panel).items_center().cursor_pointer()
      .text_size(T.text.sm).bg(c.active ? t.surface : clear).text_color(c.active ? t.foreground : t.muted)
      .when(c.active, (el) => el.border_1().border_color(t.border))
      .hover((s) => s.bg(c.active ? t.surface : t.hover))
      .on_click(() => selectTab(c))
      .when(Boolean(c.status), (el) => el.child(div().size(T.dot).rounded_full().bg(c.status === "working" ? OK : c.status === "blocked" ? WARN : t.dim)))
      .child(c.name)
      .when(c.active, (el) => el.child(h_flex().id(`mp-tab-x-${c.id}`).size(16).rounded(T.r.chip).items_center().justify_center()
        .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
        .child(svg(icon("x")).size(11))));
    return h_flex().id("mp-tabs").size_full().px(4).gap(6).items_center()
      .child(div().flex_none().pr(4).text_size(T.text.xs).font_semibold().text_color(t.dim).child(sp?.name ?? ""))
      .child(h_flex().id("mp-tabs-scroll").flex_1().min_w(0).gap(4).items_center().overflow_x_scroll().children(tabs.map(item)))
      .child(iconButton(t, "mp-tab-new", "plus", () => run("terminal.open", { place: "tab" }), "New terminal"))
      .child(iconButton(t, "mp-tab-back", "layout", () => showCenter("mp-view"), "Back to workspace"));
  }
}

// Shown in the machine terminal block while connecting (or when ssh could not start).
export class VmTermEmpty {
  render() {
    const t = theme();
    const st = shared("mp.vmterm") ?? {};
    const err = st.state === "error";
    const ed = () => modOf("editor", () => import("./editor.js"));
    // An app editor picked in Settings opened as its own window (task P8.SS1.SH1.T32).
    if (st.state === "gui") {
      return v_flex().id("mp-vmterm-empty").size_full().items_center().justify_center().gap(12).bg(t.background).rounded(T.r.panel)
        .child(h_flex().size(36).rounded(T.r.panel).bg(t.raised).items_center().justify_center().child(svg(icon("layout")).size(17).text_color(t.accent)))
        .child(div().text_size(T.text.base).text_color(t.foreground).child(`${st.plain ?? "The editor"} opened in its own window`))
        .child(div().max_w(520).text_size(T.text.xs).text_color(t.muted).text_center().whitespace_normal().child(`Edit ${st.vm ?? "the machine"}'s files there. The terminal button above opens the machine's shell here.`))
        .child(h_flex().gap(8)
          .child(button(t, "mp-ed-again", "Open Again", () => ed().then((m) => m.openEditor(st.vm, { again: true })), { small: true, primary: true, iconName: "layout" }))
          .child(button(t, "mp-ed-change", "Change Editor", () => openSettings(), { small: true, iconName: "settings" })));
    }
    return v_flex().id("mp-vmterm-empty").size_full().items_center().justify_center().gap(12).bg(t.background).rounded(T.r.panel)
      .child(h_flex().size(36).rounded(T.r.panel).bg(t.raised).items_center().justify_center()
        .child(svg(icon(err ? "alert" : st.editor ? "layout" : "terminal")).size(17).text_color(err ? "#d57c74" : t.accent).when(!err, (el) => el.when(moving(), (e) => e.loop("opacity", { from: 0.4, to: 1, period: 1200 })))))
      .child(div().text_size(T.text.base).text_color(t.foreground).child(err ? (st.install ? "Neovim is needed for the editor" : st.retry === "key" ? `Could not install the SSH key on ${st.vm}` : st.editor ? `Could not open the editor on ${st.vm}` : `Could not connect to ${st.vm}`) : st.label ?? `Connecting to ${st.vm ?? "machine"}…`))
      .when(err, (el) => el.child(div().max_w(520).text_size(T.text.xs).text_color(t.muted).text_center().whitespace_normal().child(st.err ?? ""))
        // A Herdr-connected machine (or this computer) is not reachable by the SSH editor: retry and key install cannot help.
        .when(!st.noRetry, (el) => el.child(h_flex().gap(8)
          .when(Boolean(st.install), (el) => el.child(button(t, "mp-ed-install", "Install Neovim", () => modOf("editor", () => import("./editor.js")).then((m) => m.installNvim(st.vm)), { small: true, primary: true, iconName: "plus" })))
          .when(Boolean(st.pick), (el) => el.child(button(t, "mp-ed-change", "Change Editor", () => openSettings(), { small: true, iconName: "settings" })))
          .when(!st.install, (el) => el.child(button(t, "mp-vmterm-retry", "Try Again", () => (st.retry === "key" ? installKey(st.vm) : st.editor ? modOf("editor", () => import("./editor.js")).then((m) => m.openEditor(st.vm)) : connectVm(st.vm)), { small: true, primary: true, iconName: "loader" })))
          .when(st.retry !== "key" && !st.install && !st.pick, (el) => el.child(button(t, "mp-vmterm-key", "Install SSH Key", () => installKey(st.vm), { small: true, iconName: "key" }))))));
  }
}

// "…" next to the project title: Rename, Regenerate AGENTS.md, Delete (asks twice).
export class ProjectMenu {
  init() { this.p = props() ?? {}; this.confirm = false; }
  render() {
    const t = theme();
    const p = this.p;
    const close = () => closeOverlay(p.overlay);
    const item = (id, ic, label, onClick, danger) => h_flex().id(id).h(32).mx(6).px(12).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
      .text_size(T.text.sm).text_color(danger ? "#d57c74" : t.foreground).hover((s) => s.bg(t.hover))
      .on_click((e, cx) => onClick(e, cx))
      .child(svg(icon(ic)).size(14).text_color(danger ? "#d57c74" : t.muted)).child(label);
    return v_flex().id("mp-pmenu").size_full().py(6).gap(2).bg(t.popover).text_color(t.foreground)
      .child(item("mp-pm-rename", "settings", "Rename & description", () => { close(); openForm("project-edit", { project: p.project, name: p.name, desc: p.desc }); }))
      .child(item("mp-pm-creds", "key", "Project access", () => { close(); openForm("project-secrets", { project: p.project }); }))
      .when(engineHas("project", "docs"), (el) => el.child(item("mp-pm-docs", "loader", "Regenerate AGENTS.md", (_e, cx) => cx.spawn(async () => {
        const r = await hp(["project", "docs"], { p: p.project });
        toast(r.ok ? "AGENTS.md regenerated" : "Could not regenerate", r.ok ? "" : r.err, r.ok ? "success" : "error");
        close();
      }))))
      .child(div().h(1).mx(12).my(4).bg(t.border))
      .child(item("mp-pm-delete", "x", this.confirm ? "Click again to delete" : "Delete project", (_e, cx) => {
        if (!this.confirm) { this.confirm = true; cx.notify(); return; }
        cx.spawn(async () => {
          const r = await hp(["project", "rm"], { p: p.project, confirm: p.project });
          if (!r.ok) { toast("Could not delete project", r.err, "error"); close(); return; }
          const sp = projectSpace({ name: p.name });
          if (sp) run("space.close", { id: sp.id, confirmed: true });
          const rest = (await listProjects()).filter((x) => x.slug !== p.project && !x.loose);
          selectProject(rest[0]?.slug ?? null, "overview", { keepSpace: true });
          toast(`Deleted ${p.name}`, "Removed from the fleet.", "success");
          close();
        });
      }, true));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./toolbar.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("toolbar", SELF_MOD);
