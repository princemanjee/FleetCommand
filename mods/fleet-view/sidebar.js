// Sidebar, IDE style: a 48 px activity bar (always visible, also when the explorer is collapsed) and an
// explorer next to it showing the section of the current mode: Projects (→ Overview / Agents → agent / Tasks /
// Machines / Activity), Machines (→ Overview / Editor / Access) or Agents (every agent, grouped under
// project headers, loose ones in a "Loose agents" group last). Type-to-filter on top; a footer warning only when a
// usage limit is low or a login is needed (the limits themselves are in the status bar).
// The activity bar switches modes (toolbar.js MODES): each mode shows or hides the explorer and the chat
// column; clicking the lit icon again toggles the explorer (VS Code).
// Patterns: VS Code activity bar + explorer (selected icon = accent bar on the left edge; Ctrl+Shift+E),
// Zed / JetBrains project panel (dense 24 px rows, indent guides, speed search), Linear sidebar (counts dim,
// status = dot), WAI-ARIA APG tree view keyboard: ↑↓ move, → opens a closed node / goes to the first child,
// ← closes an open node / goes to the parent, Home/End, * expands siblings, type-ahead on letters.
import { selectedFleet, setSelectedFleet, filterByFleet, showsFleet, fleetFilterNote, fleetChoicesNow, ALL as ALL_FLEETS } from "./fleetsel.js";
import { T } from "./tokens.js";
import { openTaskCount, openPlanetCount } from "./counts.js";
import { View, div, image } from "gpui-kit";
import { drawNews, pageWords } from "./drawpace.js";
import { wordsBegin, wordsEnd, wordsGone } from "./words.js";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, shared, setShared, run, settings, keys, agents, terminals } from "herdr";
import * as herdrApp from "herdr"; // `window` from the namespace: an app without it means "seen"
import { liveNews, projectsNews, rowsNews,
  demo, primeFleetctl, fleetctlAlive, MAX_ALIVE, everyPageRead, everyPageReady, listsKnown, planSlugOf, terminalOnShow, rowShowsTerminal, seen, listAllProjects, listProjects, loadProject, loadMachines, machinesNow, watchData, view, selectProject, openVm, openProjectSpace, showCenter, groupSpacedocksByFleet, unreachableFleets, unreachableText,
  statusRev, crewNow, crewOfProject, crewLive, crewProjects, stateText, wordText, seenText, groupText, awayLine, liveUsable, liveProjectsReady, liveProjectsNow, sinceText, shortSince, offText, offShort, showAgentTerminal, machineShort, liveAgent, loginProvider, vmStats, vmHealth, tile, iconEl, pct, clear, OK, WARN, BAD, INFO, colorFor, tourSizes,
  measure, scrollY, hp, claimJob, repeat, setSharedIf, loadLocks, lockOf, lockTip, openDashboard, openPalette, isWaiting, pumpFocus, leadOf, listedAgents, agentsOf, needsYouNow, mateFirst, isWatcher, isWatcherProject,
  keepLists, keptLists, agentMachine, machineChip, agentTags, tagChips, shortAgentName, engineHas, fleetctlProblem, fleetctlProblemText, spacedockListErrors, windowHidden, refreshPaused, storePaused, barPicture, spacedockData, liveDownNote, centerShown, liveHasProjects, planHolds, planNumber, sharedRead } from "./lib.js";
import { projectCopies, inFlightCount, copyNote, sidebarProjectRight } from "./copies.js";
import { projectKey } from "./planmodel.js";
import { limitWindows, limitFigure } from "./limitstext.js";
import { openForm } from "./form.js";
import { openTemplates } from "./templatesview.js";
import { openLimits } from "./limitsview.js";
import { isFirstMate, shownTags } from "./activityview.js";
import { wordRank } from "./crew.js";
import { loadMailbox, publishCount } from "./mailbox.js";
import { loadDecisions } from "./decisions.js";
import { LEFT, isCollapsed, MODES, modeOf, applyMode, forceMode, layoutKey, userToggleLeft, setChat, chatState, wantedLayout, openAgentPage, strayPanels } from "./toolbar.js";

// Task P30.SS1.SH1.T120: the limits are read again this long after the last read ended: a little over the minute `fleetctl
// limits` keeps a reading for, so each turn gets a new one. The command reads once for every window on the machine.
export const LIMITS_EVERY = 61 * 1000;
/** In a window without the focus: seldom, for each read starts programs. The first turn with the focus back reads. */
export const LIMITS_AWAY = 10 * 60 * 1000;
/** A read waits this long for a moment when nothing else runs; then a free place beside one other program will do. */
export const LIMITS_PATIENCE = 30 * 1000;
const LR = (globalThis.__fvLimitsRead ??= { at: 0, busyAt: 0, since: 0, asked: false });
/**
 * The window cannot be seen at all (minimised, covered). `active` is only the keyboard's focus. A hidden proof window that
 * pictures the limits sets "mp.devSeen" in its own shared values.
 */
const unseen = () => { try { return shared("mp.devSeen") !== true && herdrApp.window?.()?.visible === false; } catch { return false; } };
/**
 * One turn of the limits read; true when a read may start now. It takes a place only when no other fleetctl program runs or
 * waits: an urgent program (an answer being kept) starts at once beside the running ones, and would be the third.
 */
function limitsPlace(now) {
  LR.since ||= now;
  const { alive, waiting } = fleetctlAlive();
  return alive + waiting === 0 || (now - LR.since > LIMITS_PATIENCE && alive < MAX_ALIVE && waiting === 0);
}
export function limitsTurn(cx) {
  // Demo data and a layout that is not FleetView's show no figure of this machine; an unseen window shows none at all.
  if (!engineHas("limits") || demo() || storePaused() || unseen()) return;
  const now = Date.now();
  if (LR.busyAt && now - LR.busyAt < 90000) return; // one at a time; a read a reload cut off never ends
  if (!LR.asked && LR.at && now - LR.at < (windowHidden() ? LIMITS_AWAY : LIMITS_EVERY)) return;
  LR.busyAt = now;
  cx.spawn(async (cx) => {
    try {
      // The read must go to the recorded fleetctl: one that fails has no figure until the next turn.
      await primeFleetctl();
      if (!limitsPlace(Date.now())) return; // the next turn asks again
      LR.asked = false;
      LR.since = 0;
      const r = await hp(["limits"], { json: true }, 60000);
      LR.at = Date.now();
      try { if (r.ok) setSharedIf("mp.limits", { ...JSON.parse(r.out), checked: Date.now() }, ["checked"]); } catch {}
      cx.notify();
    } finally { LR.busyAt = 0; }
  });
}
function until(ms) {
  if (!ms) return "";
  const m = Math.max(0, Math.round((ms - Date.now()) / 60000));
  return m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}
// Claude Code and Codex usage (shared "mp.limits", filled by the sidebar): one entry per provider.
// Task P30.SS2.SH4.T5: each window is named and is how much is left (limitstext.js); one that ended since it was read is
// in `ended`, never a window with 100% left. `at`: when the reading was taken.
export function limitRows(now = Date.now()) {
  const L = shared("mp.limits");
  const row = (key, name, color, glyph) => {
    const e = L?.[key], w = limitWindows(key, e, L?.checked, now);
    return { key, name, color, glyph, err: e && !e.ok ? e.err : !L ? "Checking…" : null, signedOut: Boolean(e && !e.ok && e.signed_out), at: w.at, undated: w.undated, ended: w.ended, wins: w.wins.map((x) => [x.label, { pct: x.pct, reset: x.reset }]) };
  };
  return [row("claude", "Claude", "#c98a6c", "zap"), row("codex", "Codex", "#6aa58f", "terminal")];
}
// The limits are always shown (task P30.SS2.SH4.T5, message 17: the owner asked what the figures mean, not to remove
// them). `fleetctl limits` reads them again (task P30.SS1.SH1.T120); a figure that could not be renewed says its age,
// and one whose window ended says "limit: not read" (limitstext.js limitFigure).
/** The status bar's words for one row: what the figure is of, and when it was read (limitstext.js limitFigure). */
export const limitText = (r, now = Date.now()) => limitFigure({ ...r, wins: r.wins.map(([label, v]) => ({ label, ...v })) }, { now, canRead: engineHas("limits") });
export const limitTip = (r) => r.err ?? r.wins.map(([l, v]) => `${l}: ${Math.round(v.pct)}% left${v.reset ? ` · resets in ${until(v.reset)}` : ""}`).join("\n");
export const limitColor = (p, t) => (p < 15 ? BAD : p < 35 ? WARN : t.foreground);
export const refreshLimits = () => setShared("mp.limitsAsk", Date.now());

// Keyboard state lives outside the instance (focus handles and row closures can't be carried over by
// Herdr's in-place reload, which keeps instance fields): one entry per copy, rebuilt lazily.
const KBS = new WeakMap();
const K = (o) => { let s = KBS.get(o); if (!s) KBS.set(o, (s = {})); return s; };

export const RAIL = 48;   // activity bar width
// A machine by the name the Machines table gives it (task P30.SS1.SH1.T93: the side list said "windows").
export const machineName = (m) => m.label ?? m.name;
// The failed lists to name: none from a list read before fleetctl first answered, which stood for a moment at each start (T93).
export const listErrorsShown = (counted, errors) => (counted ? errors : []);
const CELL = 40;          // activity bar cell height
const ROW = 24;           // tree row height
const ROW_TAGGED = 40;    // an agent's row: its name, with its machine, harness and model under it
const INDENT = 12;        // per tree level
// A row's status text shrinks this many times harder than its name, so it gives way first (P9.SS2.SH3.T3).
export const STATUS_SHRINK = 1000;
const SECTIONS = [["projects", "Spacedocks"], ["vms", "Machines"], ["agents", "Agents"]];

// Activity bar: one mode per icon (toolbar.js MODES). Keys: keys.json commands.
export const ACTIVITY = [
  { id: "tasks-page", icon: "check-square", div: "div-operations", label: "Tasks", cmd: "tasks-page" },
  { id: "dash", icon: "activity", div: "div-medical", tint: "blue", label: "Dashboard", cmd: "dashboard" },
  { id: "projects-page", icon: "rocket", label: "Projects", cmd: "projects-page" },
  { id: "projects", icon: "layers", label: "Spacedocks", cmd: "focus-sidebar" },
  { id: "vms", icon: "server", div: "div-engineering", tint: "yellow", label: "Machines", cmd: "explorer-machines" },
  { id: "agents", icon: "bot", div: "div-command", tint: "gold", label: "Agents", cmd: "explorer-agents" },
  { id: "mailbox", icon: "inbox", div: "div-communications", tint: "green", label: "Mailbox", cmd: "mailbox" },
  { id: "clipboard", icon: "paperclip", div: "div-science", tint: "blue", label: "Clipboard", cmd: "clipboard", g: "G C" },
  { id: "artifacts", icon: "file-text", label: "Artifacts", cmd: "artifacts" },
  { id: "decisions", icon: "alert", label: "Decisions", cmd: "decisions" },
  { id: "shipslog", icon: "messages", img: "ships-log.png", label: "Ship's Log", cmd: "shipslog" },
  { id: "tokens", icon: "key", div: "div-security", tint: "red", label: "Tokens & Access", cmd: "tokens" },
  { id: "assimilations", icon: "box", img: "assimilations.png", label: "Assimilations", cmd: "assimilations" },
  { id: "bugs", icon: "alert", img: "bugs.png", label: "Bugs", cmd: "bugs" },
  { id: "map", icon: "map", img: "map-emblem.png", label: "Agent map", cmd: "map" },
  { id: "topology", icon: "network", label: "Fleet topology", cmd: "topology" },
  { id: "settings", icon: "settings", label: "Settings", cmd: "settings", bottom: true },
];
// Owner 2026-11-27: some rail icons keep their own colour, lit or not; one shade for a dark bar, one for a light bar.
export const RAIL_TINTS = {
  blue: { dark: "#60a5fa", light: "#2563eb" },
  gold: { dark: "#f0b429", light: "#b7791f" },
  red: { dark: "#f87171", light: "#dc2626" },
  green: { dark: "#4ade80", light: "#16a34a" },
  yellow: { dark: "#facc15", light: "#a68a00" },
};
// A bar colour is light when its luminance is over half ("#rrggbb" or "#rrggbbaa"; anything else counts as dark).
export const lightBar = (c) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(c ?? ""));
  if (!m) return false;
  const [r, g, b] = m.slice(1).map((h) => parseInt(h, 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 127.5;
};
export const railTint = (a, bar) => (a.tint ? RAIL_TINTS[a.tint]?.[lightBar(bar) ? "light" : "dark"] ?? null : null);
const keyLabel = (k) => String(k ?? "").split("-").map((p) => ({ ctrl: "Ctrl", shift: "Shift", alt: "Alt", "`": "`" }[p] ?? (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)))).join("+");
// The Decisions cell's badge (task P10.SS1.SH1.T110): the decisions waiting, the number the page header and
// rows show, whenever any wait; an answer that has not reached origin turns the cell red and is named in the
// tooltip and the page's banner. It showed "!" in place of the number then, so the badge said nothing of the
// two decisions the page listed. "!" is left for an unsent answer with nothing waiting.
export const decBadgeText = (dec) => (Number(dec?.n) > 0 ? String(Math.min(99, Number(dec.n))) : dec?.unsynced ? "!" : "");
// The app's key list is copied into the script each time it is asked for: read for each icon of the activity bar it took 19 of
// the 21 ms of a draw (task P30.SS1.SH1.T62). One reading serves the whole turn, as lib.js turnIndex does for the agents.
let KEYS = null;
function turnKeys() {
  if (KEYS) return KEYS;
  KEYS = new Map();
  Promise.resolve().then(() => { KEYS = null; });
  for (const b of keys()) if (["layout:fleet-view", "layout:fleet-view-lcars", "global"].includes(b.section) && !KEYS.has(b.action)) KEYS.set(b.action, b.keys);
  return KEYS;
}
export function keyOf(cmd) {
  try { return turnKeys().get(`fleet-view.${cmd}`) ?? null; } catch { return null; }
}
const sectionOf = (mode) => MODES[mode]?.section ?? "projects";
const modeOfSection = (sec) => ({ projects: "projects", vms: "vms", agents: "agents", loose: "agents" }[sec] ?? "projects");

// Every agent of every project (loose agents too), the First Mate first and the others by name: [{ p, a }].
export const allAgents = (projects) => listedAgents(projects)
  .sort((x, y) => mateFirst(x.a, y.a) || x.a.name.localeCompare(y.a.name) || String(x.p.name).localeCompare(String(y.p.name)));

// The Agents explorer's groups: one per project with agents, then "Loose agents". One project checked out on two
// machines (FleetCommand on the Mac and on the PC) is one group, its agents in allAgents' order (the First Mate
// first), each with its machine's badge (P1.SS2.SH1.T12: it showed as two FleetCommand groups in one colour).
// Task P30.SS2.SH4.T5: a copy is its project's by its remote too, whatever its folder is called. A test container holds
// DeskCam in a folder named "repo", so its one agent stood in a group "repo" beside DeskCam's; it is in DeskCam's group
// now, named as this computer's copy names the project. A group is listed only while it has an agent (an ended one
// is not in `all`).
export function agentGroups(projects, all) {
  const groups = [];
  const real = projects.filter((x) => !x.loose);
  const remoteOf = (p) => { const k = projectKey(p); return k.startsWith("remote:") ? k : null; };
  const low = (p) => String(p.name).toLowerCase();
  // The copy that names a remote's project: this computer's, else one named as the repository is, else the first.
  const namer = (r) => {
    const same = real.filter((p) => remoteOf(p) === r);
    return same.find((p) => (!p.fleet || p.fleet === "local") && p.local !== false) ?? same.find((p) => low(p) === r.slice(r.lastIndexOf("/") + 1)) ?? same[0];
  };
  for (const p of real) {
    const ag = all.filter((x) => x.p === p);
    if (!ag.length) continue;
    const r = remoteOf(p);
    const g = groups.find((x) => x.names.has(low(p)) || (r && x.remotes.has(r)));
    if (g) { g.ag.push(...ag); g.names.add(low(p)); if (r) g.remotes.add(r); continue; }
    const head = r ? namer(r) ?? p : p;
    groups.push({ id: head.slug, name: head.name, p: head, ag, names: new Set([low(p), low(head)]), remotes: new Set(r ? [r] : []) });
  }
  for (const g of groups) g.ag.sort((x, y) => all.indexOf(x) - all.indexOf(y));
  const loose = all.filter((x) => x.p.loose);
  if (loose.length) groups.push({ id: "*loose", name: "Loose agents", p: null, ag: loose });
  return groups;
}

export const herdrAgents = (projects, crewList = projects) => {
  let live = [];
  try { live = agents() ?? []; } catch { return []; }
  let watcherAddrs = new Set();
  try { watcherAddrs = new Set((terminals() ?? []).filter(isWatcher).map((t) => String(t.address))); } catch {}
  const claimed = new Set();
  for (const p of projects) for (const a of p.agents ?? []) { try { const l = liveAgent(p, a.name); if (l?.address) claimed.add(l.address); } catch {} }
  const running = crewNow(crewList).running;
  for (const r of running) claimed.add(r.address);
  // There is one First Mate (ticket D2): listed with the fleet's agents, the window's own entry of one on that machine is not
  // listed again under its space. Its sub-agents, which sit in that space, stay.
  const mates = new Set(running.filter((r) => isFirstMate(r.a)).map((r) => r.machine ?? ""));
  const again = (a) => isFirstMate({ name: herdrLabel(a) }) && mates.has(String(a.address).includes("/") ? String(a.address).split("/")[0] : "");
  return live.filter((a) => !claimed.has(a.address) && !again(a) && !isWatcher(a) && !watcherAddrs.has(String(a.address)));
};
const herdrLabel = (a) => a.tab_name || a.title || a.program?.name || a.address;

// The last view of each mode (shared "mp.modeView"): clicking the mode's icon goes back there.
const modeViews = () => (globalThis.__fvModeView ??= { ...(shared("mp.modeView") ?? {}) });
// Switches to a mode: back to its last view if it still exists, else its first item (Projects: the first
// project's Overview, Machines: the first machine, Agents: the first agent's page).
export async function openMode(mode) {
  const go = (v) => { setShared("mp.view", v); showCenter("mp-view"); };
  const last = modeViews()[mode];
  if (mode === "dash") return go({ kind: "dashboard" });
  // Decisions opens afresh each time, every spacedock shown (bug B46: a spacedock chip picked earlier stayed on).
  if (mode === "decisions") return go({ kind: mode, at: Date.now() });
  if (mode === "mailbox" || mode === "clipboard" || mode === "artifacts" || mode === "shipslog") return go({ kind: mode });
  if (mode === "tokens") return go({ kind: "secrets" });
  if (mode === "map") return go({ kind: "map" });
  if (mode === "assimilations") return go({ kind: "assimilations" });
  if (mode === "bugs") return go({ kind: "bugs" });
  if (mode === "topology") return go({ kind: "topology" });
  if (mode === "tasks-page") return go({ kind: "tasks-page" });
  if (mode === "projects-page") return go({ kind: "projects-page" });
  if (mode === "settings") return run("app.settings", {});
  const projects = await listAllProjects();
  globalThis.__fvLoose = new Set(projects.filter((p) => p.loose && !isWatcherProject(p)).map((p) => p.slug));
  if (mode === "projects") {
    const list = projects.filter((p) => !p.loose);
    if (last?.kind === "project" && list.some((p) => p.slug === last.slug)) { setShared("mp.project", last.slug); return go(last); }
    if (!list.length) return openForm("project-new");
    setShared("mp.project", list[0].slug);
    return go({ kind: "project", slug: list[0].slug, tab: "overview" });
  }
  if (mode === "vms") {
    const ms = await loadMachines();
    const cur = view();
    if (last?.kind === "machines" && ms.length) return go(last);
    if (last?.kind === "vm" && ms.some((m) => m.name === last.name)) return go({ ...last, tab: last.tab === "editor" ? "overview" : last.tab ?? "overview" });
    if (!ms.length) return engineHas("vm", "add") ? openForm("vm-add", {}) : go({ kind: "machines" });
    return go({ kind: "vm", name: cur.kind === "vm" ? cur.name : ms[0].name, tab: "overview" });
  }
  if (mode === "agents") {
    const all = allAgents(projects);
    const ok = (v) => v?.kind === "project" && all.some(({ p, a }) => p.slug === v.slug && (p.loose || a.name === v.agent));
    if (ok(last)) return go(last);
    // No agent known yet: the Agents section still opens (its page is Templates, its explorer has "New loose agent");
    // the dialog opens only from its own button (task P10.SS1.SH1.T232). A reveal alone changed nothing on screen.
    if (!all.length) return openTemplates();
    const first = all.find(({ p, a }) => liveAgent(p, a.name)) ?? all[0]; // one that runs, not the first ended one by name
    openAgentPage(first.p.slug, first.a.name, "agents");
    showCenter("mp-view");
  }
}

// Focuses the explorer on a section (switching to its mode when another one is shown).
export function revealSection(sec) {
  setShared("mp.focus", { to: "sidebar", reveal: sec, at: Date.now() });
}

// Group and filter spacedocks for the sidebar tree: this fleet first, then each other fleet.
export function buildSpacedockGroups(projects, q = "") {
  const query = String(q ?? "").trim().toLowerCase();
  const hit = (s) => !query || String(s ?? "").toLowerCase().includes(query);
  const out = [];
  for (const g of groupSpacedocksByFleet(projects)) {
    const fleetHit = Boolean(query) && (hit(g.label) || hit(g.fleet));
    const spacedocks = [];
    for (const p of g.spacedocks) {
      const agentHit = query ? (p.agents ?? []).filter((a) => !isWatcher(a) && hit(a.name)) : [];
      if (query && !fleetHit && !hit(p.name) && !hit(p.path) && !hit(p.portable) && !agentHit.length) continue;
      spacedocks.push({ p, agentHit });
    }
    if (spacedocks.length) out.push({ ...g, items: spacedocks });
  }
  return out;
}

// A nought or a "nothing" is said only of what was read (the rule of mailbox.js, task P30.SS2.SH3.T5).
/** Whether section `sec`'s list is read whole, and whether its last read failed. */
export function sideState(side, sec) {
  if (sec === "vms") return { read: Boolean(side.machinesRead) && sharedRead(), failed: Boolean(side.machinesFailed) };
  return { read: Boolean(side.listsRead && side.listsCounted) && everyPageRead(), failed: Boolean(side.listsFailed) || spacedockListErrors().length > 0 };
}
export const sideHead = (group, { read, failed }) => (group.count || (read && !failed) ? group.note || String(group.count) : failed ? "not known" : "reading…");
export const sideNothing = (q, { read, failed }) => (read && !failed ? `Nothing matches "${q}"` : failed ? "Not known: the last read did not work." : "Reading…");
export const sideFound = (n, { read, failed }) => (n || (read && !failed) ? `${n}` : "–");

/** The rows of a short draw. */
export const ROWS_LIGHT = 45;
/** How long the worked-out list is kept while nothing says that it changed. */
export const LIST_KEEP_MS = 3000;
const LIST_NOS = new WeakMap();
let listNos = 0;
/** A number for a list, the same for as long as it is the same list. */
const listNo = (l) => { if (!l) return 0; if (!LIST_NOS.has(l)) LIST_NOS.set(l, ++listNos); return LIST_NOS.get(l); };
// The spacedocks: the panel's own read, or while that holds none the lists the open page has ("SPACEDOCKS 0" stood beside an open one).
export function spacedocksNow(own) {
  const mine = (own ?? []).filter((p) => !p.loose);
  return mine.length || !liveUsable() || !liveProjectsReady() ? mine : liveProjectsNow().filter((p) => !p.loose);
}

// The mode icons are a view of their own (task P30.SS2.SH2.T5): the side list's draw with them came too near the 50 ms
// at which a draw is stopped. They hold no text and nothing of a plan. In a check's own window their controls are those
// of the side list (drawpace.js pageWords), for which `host` has the shape of a page with one part.
const RAILS = (globalThis.__fvRails ??= { n: 0, by: new Map() });
export class Rail extends View {
  init(props) { this.no = props?.no; }
  render(cx) {
    const r = RAILS.by.get(this.no);
    if (!r) return div();
    // A stopped draw would leave the icons' place without them until something else drew it: it is drawn again.
    r.open = true;
    try { cx.timer.after(50, (cx) => { if (r.open) cx.notify(); }); } catch {}
    wordsBegin(r, div, h_flex, v_flex);
    const el = r.side.activityBar(theme(), view());
    wordsEnd(r, "?");
    const W = globalThis.__fvWords;
    if (W?.on) {
      r.part.copies[0].said = W.parts.get(r);
      r.part.copies[0].said.root = el;
      wordsGone(r);
      r.part.shown = 0;
      pageWords(r.side.parts);
    }
    r.open = false;
    return el;
  }
}

/** The working ones first, then the others in the words' one order (crew.js WORD_ORDER). */
const workingFirst = (l) => [...l].sort((x, y) => wordRank(x.word) - wordRank(y.word));

export class Sidebar {
  init(cx) {
    this.makeRail(cx);
    const kept = keptLists(); // what the window last listed, until this copy's own read is in
    this.projects = kept.projects ?? [];
    this.machines = kept.machines ?? [];
    this.listsRead = Boolean(kept.projects);
    this.detail = {}; // slug -> open task count (expanded projects only)
    this.expanded = new Set(shared("mp.expanded") ?? []);
    this.q = "";
    this.ensureState(cx);
    this.kbSel = null;
    this.actSel = null;
    K(this).kbList = [];
    this.focusAt = shared("mp.focus")?.at;
    globalThis.__fvOaSeen ??= shared("mp.openAgent")?.at ?? 0;
    repeat(cx, 1000, limitsTurn, claimJob("sidebar.limits")); // a turn only looks; limitsTurn says when it reads
    // Task P30.SS1.SH1.T13: the local copy's watchdog. On 23 Dec the PC window's fill stood still for five hours (its
    // timers had gone with their view): a fill that stalls is started again on this view's timers.
    repeat(cx, 15000, (cx) => { modOf("livestart", () => import("./livestart.js")).then((m) => m.checkLiveFill(cx)).catch(() => {}); }, claimJob("sidebar.fillwatch"));
    watchData(cx, (cx) => this.reload(cx, true), 4000, "sidebar");
  }

  /** The side list's view closed: the icons' view is let go. */
  gone() {
    if (this.rail) RAILS.by.delete(this.rail.no);
  }
  /** The view of the mode icons, made with the side list: it is in the first picture. A host without `cx.new` draws them here. */
  makeRail(cx) {
    if (typeof cx?.new !== "function") return;
    // Its part has no number: drawpace.js lets the parts of a closed view go by their numbers, which are the pages' own.
    const no = ++RAILS.n, part = { before: true, shown: -1, off: false, frame: false, copies: [{ said: null }] };
    // views.js joins the words of `parts` into the side list's and, when it closes, lets them go.
    this.parts = { places: new Map([["rail", part]]), queue: new Set(), on: false };
    RAILS.by.set(no, { side: this, part, open: false });
    // A view that could not be made leaves the icons in the list's own draw.
    try { this.rail = { no, entity: cx.new(Rail, { no }), sig: null }; } catch { this.parts = undefined; RAILS.by.delete(no); }
  }
  /**
   * The mode icons. A write of a shared value draws every view, theirs too; what else they show (the mailbox's number,
   * the keys' focus) is told to them here, after this draw.
   */
  railEl(t, v, cx) {
    const R = this.rail;
    if (!R) return this.activityBar(t, v);
    this.parts.on = true;
    const sig = JSON.stringify([modeOf(v), needsYouNow() ?? 0, shared("mp.decisions") ?? null, this.actSel, Boolean(K(this).fhA?.is_focused?.()), Boolean(K(this).fhA), t.chrome]);
    if (R.sig !== null && R.sig !== sig) cx.timer.after(1, (cx) => cx.notify(R.entity));
    R.sig = sig;
    return div().flex_none().w(RAIL).h_full().child(R.entity);
  }

  // Inputs, focus handles and the scroll handle (also for copies kept by the in-place reload).
  ensureState(cx) {
    if (!this.filter) {
      this.filter = InputState.new({ placeholder: "Filter" });
      this.filter.on("change", (_e, cx) => { this.q = this.filter.value().trim().toLowerCase(); this.pickFirstMatch(); cx.notify(); });
    }
    const k = K(this);
    try { k.fh ??= cx.focus_handle(); k.fhA ??= cx.focus_handle(); k.scroll ??= ScrollHandle.new(); } catch {}
    if (!globalThis.__fvTreeKeys) {
      // The Input eats ↓ Enter Esc before on_key_down: bindings under our wrapper context win (palette.js pattern).
      try {
        cx.bind_keys([["down", "hv_tree_into"], ["enter", "hv_tree_enter"], ["escape", "hv_tree_esc"]]
          .flatMap(([keystroke, action]) => [{ keystroke, action, context: "HvTreeFilter > Input" }]));
        globalThis.__fvTreeKeys = true;
      } catch (err) { console.warn("sidebar: filter keys", err); }
    }
  }

  // `quiet`: the view's own loop asked, so it draws only when it shows something else than before (drawpace.js drawNews).
  reload(cx, quiet = false) {
    const draw = (cx) => {
      if (!quiet) { cx.notify(); return; }
      drawNews(this, cx, liveNews(projectsNews(this.projects), rowsNews(this.machines), this.copyGroups, this.detail, this.listsCounted, this.listsRead, this.listsFailed, this.machinesRead, this.machinesFailed));
    };
    cx.spawn(async (cx) => {
      // The tour is over: the owner's own lists as they were kept (never the made-up ones), at once. The read below may
      // take its time: the made-up projects stood there for 8 seconds and more in the window (task P30.SS2.SH2.T1).
      const kept = this.madeUp && !demo() ? keptLists() : {};
      this.madeUp = demo();
      if (kept.projects) { this.projects = kept.projects; this.machines = kept.machines ?? this.machines; cx.notify(); }
      // Read before the copy was in, the lists were empty and stayed so: "SPACEDOCKS 0", "AGENTS 0" (task P30.SS1.SH1.T19).
      const read = await everyPageReady(cx);
      const made = demo(), list = await listAllProjects().catch((e) => { this.listsFailed = true; cx.notify(); throw e; });
      this.listsFailed = false;
      if (demo() !== made) return; // the tour began or ended meanwhile, and a read of its own is on its way (lib.js setDemo)
      this.projects = list;
      // Whether this list can be a count (task P30.SS2.SH4.T5, message 6): one built before fleetctl first answered
      // is empty, not 0, and the header says "reading…" until the list is read again.
      this.listsCounted = listsKnown();
      this.listsRead = read || this.listsRead;
      keepLists({ projects: this.projects }, read);
      draw(cx); // the lists now; the machines, locks and counts below take longer
      globalThis.__fvLoose = new Set(this.projects.filter((p) => p.loose && !isWatcherProject(p)).map((p) => p.slug));
      // Static, never import() here: a run-time import of decisions.js loaded every module of the mod again (?v=2)
      // in the real window, and the first copy's views said "Updating…" for good (task P30.SS1.SH1.T13).
      Promise.resolve().then(() => loadDecisions()).catch(() => {});
      this.machines = await loadMachines().catch((e) => { this.machinesFailed = true; cx.notify(); throw e; });
      this.machinesRead = true;
      this.machinesFailed = false;
      keepLists({ machines: this.machines }, read);
      // A project registered on more than one machine: name the machine on each copy, mark the one with the work.
      const dupes = projectCopies(this.projects);
      const flight = {};
      for (const c of dupes.flatMap((g) => g.copies)) {
        const sd = this.projects.find((p) => p.slug === c.slug);
        // By the summary's counts where it has them: a page may not have the rows (task P39.SS2.SH1.T3).
        flight[c.slug] = sd?.counts ? Number(sd.counts["task:doing"] ?? 0) : inFlightCount((await spacedockData(sd).catch(() => null))?.plan);
      }
      this.copyGroups = projectCopies(this.projects, flight);
      await loadLocks().catch(() => {});
      await loadMailbox().then((r) => publishCount(r.open)).catch(() => {});
      for (const p of this.projects) {
        if (p.loose || !(this.expanded ??= new Set()).has(p.slug)) continue;
        const full = await loadProject(p.slug).catch(() => null);
        // A whole plan counts itself; else the summary's own counts, for its rows may not be read here.
        const told = full && planHolds(full) !== "all" ? full.unfinished : null;
        if (full) (this.detail ??= {})[p.slug] = told ? { tasks: told.tasks, epics: told.planets } : { tasks: planNumber(full, openTaskCount(full.tasks)), epics: planNumber(full, openPlanetCount(full.tasks)) };
      }
      const v = view();
      // No project open (startup, after a tour or a delete): show the Dashboard.
      if (v.kind === "project" && !v.slug) openDashboard();
      draw(cx);
    });
  }

  /** The owner asked for the limits now: read at the next free place, whatever the last read's age. */
  loadLimits(cx) {
    LR.asked = true;
    limitsTurn(cx);
  }

  // ------------------------------------------------------------ tree model
  isOpen(key) { return new Set(shared("mp.treeOpen") ?? []).has(key); }
  toggleOpen(key) {
    const s = new Set(shared("mp.treeOpen") ?? []);
    if (s.has(key)) s.delete(key); else s.add(key);
    setShared("mp.treeOpen", [...s]);
  }
  toggleProject(slug, cx) {
    if (this.expanded.has(slug)) this.expanded.delete(slug); else this.expanded.add(slug);
    setShared("mp.expanded", [...this.expanded]);
    if (cx && this.expanded.has(slug)) this.reload(cx);
  }
  /** Its list was read before the store's projects were in: empty is then not "none" (task P30.SS1.SH1.T60). */
  listLate(sec) { return sec === "projects" && !this.projects.length && liveUsable() && liveHasProjects(); }
  addOf(sec) {
    return { projects: ["Commission spacedock", () => openForm("project-new")], vms: engineHas("vm", "add") ? ["Add machine", () => openForm("vm-add", {})] : null, agents: ["New loose agent", () => openForm("loose-agent", {})] }[sec];
  }

  /**
   * The section as it is now (task P31.SS1.SH1.T5): the one of the draw before while nothing it shows has moved. What gives no sign
   * of a change (the model a session's log names, a machine's age in words) is at most LIST_KEEP_MS old: a kept list asks for one
   * more draw when that time is over. The machines' figures move with every reading, so that section is not kept.
   */
  listNow(t, v, sec, cx) {
    const key = sec === "vms" || demo() ? null : this.listKey(t, v, sec), now = Date.now(), was = K(this).kept;
    if (key !== null && was?.key === key && now - was.at < LIST_KEEP_MS) {
      if (!was.due) { was.due = true; cx.timer.after(LIST_KEEP_MS - (now - was.at) + 1, (cx) => { if (K(this).kept === was) cx.notify(); }); }
      return was.group;
    }
    const group = this.build(t, v, sec);
    K(this).kept = key === null ? null : { key, at: now, group, due: false };
    return group;
  }
  /** All that build() reads, as text. A list that was read again is another list: its rows are in it by themselves. */
  listKey(t, v, sec) {
    const stats = vmStats();
    return JSON.stringify([sec, v, this.q, [...this.expanded], this.detail, statusRev(),
      [this.projects, liveUsable() && liveProjectsReady() ? crewProjects() : null, this.copyGroups].map(listNo),
      this.listsCounted ?? listsKnown(), shared("mp.treeOpen"), shared("mp.waiting"), terminalOnShow(), [t.muted, t.dim],
      selectedFleet(), fleetChoicesNow(), fleetctlProblem(), spacedockListErrors(), unreachableFleets(), Object.keys(stats).filter((n) => !stats[n]?.ok)]);
  }

  // The explorer section of the mode: { sec, title, count, rows }; each row
  // { key, level, label, icon, exp (null = leaf), sel, open, toggle, parent, ref, right, sec }.
  build(t, v, sec) {
    const q = this.q;
    const hit = (s) => !q || String(s ?? "").toLowerCase().includes(q);
    const stats = vmStats();
    // Read once a draw: a shared value is copied into the script each time it is asked for.
    const waits = {};
    for (const w of shared("mp.waiting") ?? []) waits[w.slug] = (waits[w.slug] ?? 0) + 1;
    const tab = v.tab ?? "overview";
    const rows = [];
    // One list for the whole draw, the one the other places read: the crew is worked out once for each list it is asked of, and
    // twice in one draw took most of the 50 ms a draw has (task P30.SS1.SH1.T62).
    const crewList = liveUsable() && liveProjectsReady() ? crewProjects() : this.projects;
    let count = 0, note = "";
    const dotOf = (la) => (la ? (la.status === "working" ? OK : la.status === "blocked" ? WARN : la.status === "done" ? INFO : "#9aa3ad") : null);
    if (sec === "projects") {
      const sel = selectedFleet();
      const docks = spacedocksNow(this.projects);
      const list = filterByFleet(docks, sel);
      count = list.length;
      const groups = buildSpacedockGroups(list, q);
      // Bug B9: a fleet picked in the selector (saved, shared with the other panels) narrows this list. Say so on
      // top, with how many spacedocks it hides, and one click back to every fleet; never hide machines silently.
      const note = fleetFilterNote(sel, docks, fleetChoicesNow());
      if (note) {
        const showAll = () => setSelectedFleet(ALL_FLEETS);
        rows.push({ key: "fl:filter", level: 1, label: note.label, sec, group: true, filter: true, fleet: note.fleet, local: note.fleet === "local", exp: null,
          toggle: showAll, open: showAll, icon: () => iconEl("alert", WARN, 13), right: { dot: WARN, tip: note.tip } });
      }
      // fleetctl cannot be started, or could not list a fleet's spacedocks: say so and how to fix it, never an empty list.
      const fp = fleetctlProblem();
      if (fp) {
        const text = fleetctlProblemText(fp);
        const tone = fp.slow ? WARN : BAD;
        rows.push({ key: "fl:fleetctl-missing", level: 1, label: fp.slow ? "fleetctl is slow: hover for details" : "fleetctl not found: hover for the fix", sec, group: true, fleet: "local", local: true, exp: null, open: () => {},
          icon: () => iconEl("alert", tone, 13), right: { dot: tone, tip: text } });
      } else {
        for (const e of listErrorsShown(this.listsCounted ?? listsKnown(), spacedockListErrors())) {
          const text = `spacedock list failed on ${e.label}: ${e.err}`;
          rows.push({ key: `fl:${e.fleet}:listerr`, level: 1, label: text, sec, group: true, fleet: e.fleet, local: e.local, exp: null, open: () => {},
            icon: () => iconEl("alert", WARN, 13), right: { dot: WARN, tip: text } });
        }
      }
      // A sector herdr-core could not reach has no spacedocks to show: say why instead of leaving it out.
      for (const u of unreachableFleets()) {
        if (q && !hit(u.name)) continue;
        if (!showsFleet(selectedFleet(), u.name)) continue;
        const text = unreachableText(u);
        rows.push({ key: `fl:${u.name}:unreachable`, level: 1, label: text, sec, group: true, fleet: u.name, local: false, exp: null, open: () => {},
          icon: () => iconEl("server", WARN, 13), right: { dot: WARN, tip: text } });
      }
      for (const g of groups) {
        const flKey = `fl:${g.fleet}`;
        const flShut = `${flKey}:shut`;
        const flOpen = !this.isOpen(flShut) || Boolean(q);
        const selIn = g.items.some(({ p }) => v.kind === "project" && v.slug === p.slug && v.via !== "agents");
        const toggleFleet = () => this.toggleOpen(flShut);
        rows.push({
          key: flKey, level: 1, label: g.label, sec, group: true, fleet: g.fleet, local: g.local,
          exp: flOpen, sel: selIn && !flOpen, toggle: toggleFleet, open: toggleFleet,
          icon: () => iconEl(g.local ? "hard-drive" : "server", t.muted, 13),
          right: { count: g.items.length, tip: `${g.label} · ${g.items.length} spacedock${g.items.length === 1 ? "" : "s"}` },
        });
        if (!flOpen) continue;
        for (const { p, agentHit } of g.items) {
          const key = `p:${p.slug}`;
          const open = this.expanded.has(p.slug) || agentHit.length > 0;
          const here = v.kind === "project" && v.slug === p.slug && v.via !== "agents";
          const pAgents = agentsOf(p).filter((a) => !isWatcher(a));
          // The crew says who runs here and who sleeps, as every other place has it (task P30.SS1.SH1.T63).
          const mine = (r) => r.p?.slug === p.slug, crewHere = crewOfProject(p, crewList);
          const working = crewHere.working.filter(mine).length; // this copy's: the row's own dot
          // Beside "Agents" and under it: the whole project, on every machine, as the page's heading (P39.SS2.SH2.T8).
          const on = crewHere.running, off = crewHere.asleep;
          const olds = crewHere.away.filter((m) => m.old).flatMap((m) => m.rows);
          const needN = waits[p.slug] ?? 0;
          const offline = (p.machines ?? []).some((n) => stats[n] && !stats[n].ok);
          const openP = (tb) => () => { selectProject(p.slug, tb); if (p.local !== false) openProjectSpace(p); showCenter("mp-view"); };
          const copy = copyNote(p.slug, this.copyGroups);
          rows.push({
            key, parent: flKey, level: 2, label: p.name, sec, fleet: p.fleet, local: p.local, path: p.path, writable: p.writable !== false,
            icon: () => tile(p.name, { kind: "project", size: 14, color: p.color, radius: 3 }), exp: open,
            sel: here && !open, open: openP(here && tab !== "agent" ? tab : "overview"), toggle: (cx) => this.toggleProject(p.slug, cx),
            ref: { kind: "project", slug: p.slug, label: p.name, fleet: p.fleet },
            right: sidebarProjectRight(p, copy, { needN, offline, working, colors: { WARN, BAD, OK } }),
          });
          if (!open) continue;
          const d = this.detail?.[p.slug];
          const agKey = `${key}/agents`;
          const agOpen = this.isOpen(agKey) || agentHit.length > 0;
          const onAgent = here && tab === "agent";
          const child = (k, label, icon, c, extra = {}) => rows.push({
            key: `${key}/${k}`, parent: key, level: 3, label, sec, icon: () => iconEl(icon, t.muted, 13),
            exp: null, sel: here && (tab === k || (k === "machines" && tab === "resources") || (k === "agents" && onAgent && !agOpen)), open: openP(k), right: c != null ? { count: c } : null, ...extra,
          });
          child("overview", "Overview", "compass");
          child("agents", "Agents", "users", crewHere.working.length, pAgents.length || on.length || off.length || crewHere.ended.length || olds.length ? { exp: agOpen, toggle: () => this.toggleOpen(agKey) } : {});
          const offKey = `${agKey}/asleep`;
          // `q`: the copy of the project the agent belongs to, this one or another machine's.
          const agentRow = (a, level, parent, la, said, q = p) => {
            la = la === undefined ? liveAgent(q, a.name) : la;
            said ??= stateText(q, a, la, crewList);
            const lead = a.name === leadOf(q), mach = agentMachine(q, a, la);
            rows.push({
              key: `a:${p.slug}:${q.slug === p.slug ? "" : `${q.slug}:`}${a.name}`, parent, level, label: a.name, display: shortAgentName(a.name), sec, ref: { kind: "agent", slug: q.slug, name: a.name },
              icon: () => this.agentIcon(t, a.name, la, q.slug), exp: null, sel: v.kind === "project" && v.slug === q.slug && v.via !== "agents" && tab === "agent" && v.agent === a.name, addr: la?.address ?? null,
              open: () => { openAgentPage(q.slug, a.name, "projects"); showCenter("mp-view"); },
              right: { dot: dotOf(la), lead, mach, machOn: true, tags: shownTags(q.slug, a, la, true), tip: `${a.name} · ${lead ? "Team lead · " : ""}${said} · on ${mach ?? "this computer"}` },
            });
          };
          if (agOpen && q && agentHit.length) for (const a of agentHit) agentRow(a, 4, agKey);
          else if (agOpen) {
            for (const r of workingFirst(on).filter((r) => r.word !== "finished")) agentRow(r.a, 4, agKey, crewLive(r), wordText(r.word), r.p);
            for (const r of olds) agentRow(r.a, 4, agKey, null, wordText(seenText(r)), r.p);
            // The ones that sleep, and the ones that ended, closed until opened (task P30.SS1.SH1.T63). Only the first have a number.
            const done = on.filter((r) => r.word === "finished");
            const group = (key, label, icon, l, count, tip, said = offText, live = () => null) => {
              if (!l.length) return;
              const isOpen = this.isOpen(key), toggle = () => this.toggleOpen(key);
              rows.push({ key, parent: agKey, level: 4, label, sec, group: true, exp: isOpen, sel: false, toggle, open: toggle, ref: null, icon: () => iconEl(icon, t.dim, 13), right: { ...(count ? { count: l.length } : {}), tip } });
              if (isOpen) for (const r of l) agentRow(r.a, 5, key, live(r), said(r), r.p);
            };
            group(`${agKey}/finished`, "Finished", "check-square", done, true, `${done.length} finished`, (r) => wordText(r.word), crewLive);
            group(offKey, "Asleep", "clock", off, true, `${off.length} agent${off.length === 1 ? "" : "s"} of ${p.name} asleep: not counted as working`);
            const over = crewHere.ended;
            group(`${agKey}/ended`, groupText(over), "square", over, false, `Agents of ${p.name} that ended or stopped responding: in no count`);
          }
          child("tasks", "Tasks", "check-square", d?.tasks ?? null);
          child("epics", "Epics", "layers", d?.epics || null);
          child("machines", "Machines", "server", (p.machines ?? []).length || null);
          child("activity", "Activity", "activity");
          // Task P30.SS2.SH4.T12: the First Mate's plan is FleetCommand's, on its own page; another Herdr space has none, so no row.
          const planOf = planSlugOf(p);
          if (planOf) child("plan", "Plan", "map", null, planOf === p.slug ? {} : { open: () => { selectProject(planOf, "plan"); showCenter("mp-view"); } });
        }
      }
    } else if (sec === "vms") {
      const machines = machinesNow(this.machines);
      count = machines.length;
      // The fleet overview (vmview.js machinesOverview) above the machines.
      if (!q && machines.length) rows.push({ key: "m:*", level: 1, label: "All machines", sec, exp: null, sel: v.kind === "machines",
        icon: () => iconEl("layout", t.muted, 13), open: () => { setShared("mp.view", { kind: "machines" }); showCenter("mp-view"); } });
      if (!q && machines.length) rows.push({ key: "m:svc", level: 1, label: "Services", sec, exp: null, sel: v.kind === "services",
        icon: () => iconEl("server", t.muted, 13), open: () => { setShared("mp.view", { kind: "services" }); showCenter("mp-view"); } });
      for (const m of machines) {
        const st = m.unheard ? undefined : stats[m.name];
        if (q && !hit(`${machineName(m)} ${m.name} ${m.host}${m.os ?? ""} ${st?.os ?? ""}`)) continue;
        const key = `m:${m.name}`;
        const open = this.isOpen(key);
        const here = v.kind === "vm" && v.name === m.name;
        const [label, color] = vmHealth(st, m);
        const lk = lockOf(m.name);
        rows.push({ key, level: 1, label: machineName(m), sec, exp: open, sel: here && !open, ref: { kind: "machine", name: m.name },
          icon: () => div().relative().flex_none().child(tile(m.name, { kind: "vm", size: 14, radius: 3 }))
            .child(div().absolute().right(-2).bottom(-2).size(T.dot).rounded_full().bg(color).border_1().border_color(t.chrome)),
          open: () => { openVm(m.name, here ? v.tab ?? "overview" : "overview"); showCenter("mp-view"); }, toggle: () => this.toggleOpen(key),
          right: { text: st?.ok ? pct(st.cpu) : "–", lock: lk, mach: m.here ? null : m.name, machOn: true, tip: `${machineName(m)} · ${label}${st?.ok ? ` · CPU ${pct(st.cpu)} · RAM ${pct(st.ram)} · Disk ${pct(st.disk)}` : st?.err ? " · " + st.err : ""}${lk ? "\n" + lockTip(lk) : ""}` } });
        if (!open) continue;
        const child = (k, label, icon) => rows.push({ key: `${key}/${k}`, parent: key, level: 2, label, sec, exp: null, icon: () => iconEl(icon, t.muted, 13),
          sel: here && (v.tab ?? "overview") === k,
          open: () => { if (k === "editor") { openVm(m.name, "editor"); modOf("editor", () => import("./editor.js")).then((e) => e.openEditor(m.name)); } else { openVm(m.name, k); showCenter("mp-view"); } } });
        child("overview", "Overview", "activity");
        child("services", "Services", "server");
        child("editor", "Editor", "file-text");
        child("access", "Access", "key");
      }
    } else {
      // Every agent, grouped VS Code / JetBrains tree style: one header per project (its tile + full name +
      // agent count; collapsible, open by default), its agents under it; loose agents in a "Loose agents"
      // group last. No per-row project badge (they truncated); the project is the group.
      // Task P30.SS1.SH1.T63: the crew (crew.js), each agent once, on every machine; the ones asleep in a closed group.
      // From the lists the other places read, once they are built: this explorer reads its own only every ten seconds.
      const crew = crewNow(crewList), all = crew.running;
      count = all.length;
      const done = all.filter((r) => r.word === "finished"), busy = workingFirst(all.filter((r) => r.word !== "finished"));
      note = `${crew.working.length} working`;
      // Agents > Templates (task P27.SS3.SH1.T3): the recipes agents are built from, above the agents themselves.
      if (!q || hit("templates recipes models")) rows.push({ key: "agt:templates", level: 1, label: "Templates", sec, exp: null, sel: v.kind === "templates",
        icon: () => iconEl("layers", t.muted, 13), open: () => openTemplates(), right: { tip: "Every agent template and its settings" } });
      // Agents > Limits (task P27.SS2.SH1.T4): fleet caps per class and model, timed overrides, the main computer.
      if (!q || hit("limits caps overrides main computer")) rows.push({ key: "agt:limits", level: 1, label: "Limits", sec, exp: null, sel: v.kind === "limits",
        icon: () => iconEl("cpu", t.muted, 13), open: () => openLimits(), right: { tip: "How many agents run at once, and timed overrides" } });
      const groups = agentGroups([...new Set([...this.projects, ...busy.map((r) => r.p)])], busy);
      // The First Mate is pinned at the top of the tree: its group comes first, and it is first in it (allAgents).
      const hasMate = (g) => g.ag.some(({ a }) => a.firstMate);
      groups.sort((x, y) => Number(hasMate(y)) - Number(hasMate(x)));
      const agentLine = (r, key) => {
        const { p, a } = r, la = crewLive(r);
        const sel = v.kind === "project" && v.slug === p.slug && (p.loose || (v.tab === "agent" && v.agent === a.name));
        rows.push({ key: `ag:${p.slug}:${r.name}`, parent: key, level: 2, label: r.name, display: shortAgentName(r.name), sec, exp: null, sel, addr: la?.address ?? null,
          ref: p.loose ? { kind: "loose", slug: p.slug, label: a.name } : { kind: "agent", slug: p.slug, name: a.name },
          icon: () => this.agentIcon(t, a.name, la, p.slug), open: () => { if (!r.listed) return showAgentTerminal(p, a.name, la); openAgentPage(p.slug, a.name, "agents"); showCenter("mp-view"); },
          right: { dot: dotOf(la), lead: !p.loose && a.name === leadOf(p), mach: agentMachine(p, a, la), machOn: true, tags: shownTags(p.slug, a, la, true), tip: `${a.name} · ${p.loose ? "loose agent" : p.name}${a.outside ? " · launched outside FleetCommand" : ""}${!p.loose && a.name === leadOf(p) ? " · team lead" : ""} · ${wordText(r.word)} · on ${agentMachine(p, a, la) ?? "this computer"}` } });
      };
      for (const g of groups) {
        const gHit = q && hit(g.name);
        const ag = workingFirst(q && !gHit ? g.ag.filter(({ p, a }) => hit(`${a.name} ${a.role ?? ""}`)) : g.ag);
        if (!ag.length) continue;
        const key = `agp:${g.id}`;
        const shut = `${key}:shut`; // groups start open; the tree remembers the closed ones
        const open = !this.isOpen(shut) || Boolean(q);
        const working = ag.filter((r) => r.state === "working").length;
        const selIn = ag.some(({ p, a }) => v.kind === "project" && v.slug === p.slug && (p.loose || (v.tab === "agent" && v.agent === a.name)));
        const toggle = () => this.toggleOpen(shut);
        rows.push({ key, level: 1, label: g.name, sec, group: true, exp: open, sel: selIn && !open, toggle, open: toggle,
          ref: g.p ? { kind: "project", slug: g.p.slug, label: g.p.name } : null,
          icon: () => (g.p ? tile(g.p.name, { kind: "project", size: 14, color: g.p.color, radius: 3 }) : iconEl("bot", t.muted, 13)),
          right: { count: working, tip: `${g.name} · ${working} working${ag.length > working ? ` · ${ag.length - working} more` : ""}` } });
        if (!open) continue;
        for (const r of ag) agentLine(r, key);
      }
      if (done.length) {
        const found = done.filter(({ p, a }) => !q || hit(`${a.name} ${p?.name ?? ""} ${a.role ?? ""}`));
        const key = "agp:*finished", open = Boolean(q) || this.isOpen(key), toggle = () => this.toggleOpen(key);
        if (found.length) rows.push({ key, level: 1, label: "Finished", sec, group: true, exp: open, sel: false, toggle, open: toggle, ref: null, icon: () => iconEl("check-square", t.muted, 13), right: { count: found.length, tip: `${found.length} finished` } });
        if (open) for (const r of found) agentLine(r, key);
      }
      // Started by hand: `fleetctl agent ls` does not list them, so they are in no count.
      const byHand = listedAgents(this.projects).filter(({ p, a }) => a.outside && liveAgent(p, a.name) && (!q || hit(`${a.name} ${a.role ?? ""}`)));
      const extraGroup = (key, label, icon, n, tip, shut) => {
        const open = Boolean(q) || (shut ? this.isOpen(key) : !this.isOpen(`${key}:shut`)), toggle = () => this.toggleOpen(shut ? key : `${key}:shut`);
        rows.push({ key, level: 1, label, sec, group: true, exp: open, sel: false, toggle, open: toggle, ref: null, icon: () => iconEl(icon, t.muted, 13), right: { count: n, tip } });
        return open;
      };
      if (byHand.length && extraGroup("agp:*hand", "Started by hand", "terminal", byHand.length, `${byHand.length} started outside FleetCommand: in no count of agents`)) for (const { p, a } of byHand) {
        const la = liveAgent(p, a.name);
        rows.push({ key: `ag:${p.slug}:${a.name}`, parent: "agp:*hand", level: 2, label: a.name, sec, exp: null, sel: v.kind === "project" && v.slug === p.slug && (p.loose || v.agent === a.name),
          ref: p.loose ? { kind: "loose", slug: p.slug, label: a.name } : { kind: "agent", slug: p.slug, name: a.name },
          icon: () => this.agentIcon(t, a.name, la, p.slug), open: () => { openAgentPage(p.slug, a.name, "agents"); showCenter("mp-view"); },
          right: { dot: dotOf(la), mach: agentMachine(p, a, la), machOn: true, tags: shownTags(p.slug, a, la, true), tip: `${a.name} · launched outside FleetCommand · ${stateText(p, a, la, crewList)} · on ${agentMachine(p, a, la) ?? "this computer"}` } });
      }
      const found = (l) => l.filter(({ p, a }) => !q || hit(`${a.name} ${p?.name ?? ""} ${a.role ?? ""}`));
      const slept = found(crew.asleep), over = found(crew.ended), olds = crew.away.filter((m) => m.old).flatMap((m) => found(m.rows).map((r) => ({ ...r, machine: m.machine, old: true })));
      const groups2 = [["agp:*seen", "Last seen", "alert", olds, null, "No live sign for over a minute: in no count of agents", false],
        ["agp:*asleep", "Asleep", "clock", slept, slept.length, `${slept.length} asleep: in no count of working agents`, true],
        ["agp:*ended", groupText(over), "square", over, null, "Ended or stopped responding: in no count of agents", true]];
      for (const [gk, gl, gi, list, gn, tip, shut] of groups2) if (list.length && extraGroup(gk, gl, gi, gn, tip, shut)) for (const r of list) {
        const { p, a } = r, since = r.old ? wordText(seenText(r)) : offText(r);
        rows.push({ key: `ag:${p.slug}:${a.name}`, parent: gk, level: 2, label: a.name, display: shortAgentName(a.name), sec, exp: null, sel: v.kind === "project" && v.slug === p.slug && v.tab === "agent" && v.agent === a.name,
          ref: { kind: "agent", slug: p.slug, name: a.name }, icon: () => this.agentIcon(t, a.name, null, p.slug), open: () => { openAgentPage(p.slug, a.name, "agents"); showCenter("mp-view"); },
          right: { mach: r.machine, machOn: true, sub: r.old ? seenText(r).replace(/^last seen /, "") : offShort(r), tip: `${a.name} · ${p.name} · ${since} · on ${machineShort(r.machine)}` } });
      }
      for (const m of crew.away) if (!m.old && (!q || hit(m.machine ?? ""))) rows.push({ key: `agw:${m.machine}`, level: 1, label: "Not heard from", sec, group: true, exp: null, sel: false, toggle: () => {}, open: () => { if (m.machine) openVm(m.machine); showCenter("mp-view"); }, ref: null,
        icon: () => iconEl("alert", WARN, 13), right: { dot: BAD, mach: m.machine, machOn: true, sub: shortSince(m.since), tip: `${machineShort(m.machine)}: ${awayLine(m)}, so none of these agents is counted as working${m.rows.length ? `\n${m.rows.map((r) => `${r.name} · ${seenText(r)}`).join("\n")}` : ""}` } });
    }
    if (sec !== "vms") {
      const extra = herdrAgents(this.projects, crewList)
        .filter((a) => !q || hit(`${herdrLabel(a)} ${a.space_name ?? ""} ${a.program?.name ?? ""}`));
      const spaces = [...new Set(extra.map((a) => a.space_name || "Herdr"))];
      for (const s of spaces) {
        const ag = extra.filter((a) => (a.space_name || "Herdr") === s);
        const key = `agh:${s}`;
        const shut = `${key}:shut`;
        const open = !this.isOpen(shut) || Boolean(q);
        const working = ag.filter((a) => a.status === "working").length;
        const toggle = () => this.toggleOpen(shut);
        rows.push({ key, level: 1, label: `${s} · running`, sec, group: true, exp: open, sel: false, toggle, open: toggle, ref: null,
          icon: () => iconEl("terminal", t.muted, 13),
          right: { count: ag.length, tip: `${s} · ${ag.length} live Herdr agent${ag.length === 1 ? "" : "s"}${working ? ` · ${working} working` : ""}` } });
        if (!open) continue;
        for (const a of ag) {
          const name = herdrLabel(a);
          const mach = agentMachine(null, null, a);
          const tags = agentTags(null, { ...a, app: a.app ?? a.program?.name });
          rows.push({ key: `agh:${a.address}`, parent: key, level: 2, label: name, sec, exp: null, sel: Boolean(a.focused), addr: a.address ?? null, ref: null,
            icon: () => this.agentIcon(t, name, a),
            open: () => { run("agent.focus", { terminal: a.address }); showCenter("mp-terms"); },
            right: { dot: dotOf(a), mach, machOn: true, tags, tip: `${name} · ${s}${a.program?.name ? ` · ${a.program.name}` : ""} · ${a.status ?? "idle"} · on ${mach ?? "this computer"}` } });
        }
      }
    }
    // Task P30.SS2.SH4.T5: while a terminal is on show the marked row is its agent's, never the page under it
    // (Templates stayed marked over the First Mate's terminal).
    const term = terminalOnShow();
    if (term) for (const r of rows) r.sel = rowShowsTerminal(r, term);
    seen("explorer", { sec, rows: rows.map((r) => ({ key: r.key, level: r.level ?? 0, label: r.display ?? (typeof r.label === "string" ? r.label : null), sel: Boolean(r.sel) })) });
    return { sec, title: SECTIONS.find(([k]) => k === sec)?.[1] ?? "", count, note, rows };
  }

  agentIcon(t, name, live, slug = null) {
    return h_flex().relative().flex_none().size(14).rounded_full().items_center().justify_center().bg(live ? colorFor(`agent:${name}`) : "#3a3f47")
      .when(isWaiting(name, live, slug), (el) => el.border_1().border_color(WARN))
      .child(iconEl("bot", "#ffffff", 9));
  }

  // ------------------------------------------------------------ rendering
  label(t, text, color) {
    const q = this.q, s = String(text);
    const i = q ? s.toLowerCase().indexOf(q) : -1;
    // Sized from the name itself (flex_auto, not flex_1's zero basis), so a row's status text
    // gives way before the name is cut (P9.SS2.SH3.T3).
    const base = div().flex_auto().min_w(0).truncate().text_size(T.text.sm).text_color(color);
    if (i < 0) return base.child(s);
    return base.child(h_flex().min_w(0).child(div().flex_none().child(s.slice(0, i)))
      .child(div().flex_none().text_color(t.accent).font_semibold().child(s.slice(i, i + q.length)))
      .child(div().min_w(0).truncate().child(s.slice(i + q.length))));
  }

  row(t, n) {
    const focus = this.kbOn && this.kbSel === n.key;
    const indent = T.sp.md + (n.level - 1) * INDENT;
    const r = n.right;
    const fg = n.sel ? t.foreground : t.muted;
    let el = h_flex().id(`mp-tr-${n.key}`).relative().flex_none().h(r?.tags || r?.sub ? ROW_TAGGED : ROW).pl(indent).pr(T.sp.md).gap(T.sp.sm).items_center().cursor_pointer()
      .border_1().border_color(focus ? t.accent : clear)
      .bg(n.sel ? t.selected : clear).hover((s) => s.bg(n.sel ? t.selected : t.hover))
      .on_mouse_down("left", (_e, cx) => { this.kbSel = n.key; globalThis.__fvZone = "sidebar"; try { K(this).fh?.focus(); } catch {} cx.notify(); })
      .on_click((_e, cx) => { if (n.group) n.toggle(cx); else { n.open(); if (n.exp === false) n.toggle(cx); } cx.notify(); });
    // Indent guides (one per ancestor level, VS Code "tree.renderIndentGuides").
    for (let i = 1; i < n.level; i++) el = el.child(div().absolute().top(0).bottom(0).left(T.sp.md + (i - 1) * INDENT + 5).w(1).bg(t.border));
    // Flat lists (Agents) need no chevron column.
    if (n.exp != null || n.level > 1 || n.sec !== "agents") el = el.child(h_flex().id(`mp-tr-chev-${n.key}`).flex_none().size(12).items_center().justify_center().text_color(t.dim)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (n.exp != null) { n.toggle(cx); cx.notify(); } })
      .when(n.exp != null, (c) => c.child(iconEl(n.exp ? "chevron-down" : "chevron-right", null, 12))));
    return el.when(Boolean(n.icon), (e) => e.child(n.icon()))
      .child(r?.tags
        ? v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().min_w(0).child(this.label(t, n.display ?? n.label, fg)))
          .child(h_flex().min_w(0).gap(3).items_center().overflow_hidden()
            .child(machineChip(t, r.mach))
            .child(tagChips(t, r.tags, { compact: true })))
        : r?.sub ? v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().min_w(0).child(this.label(t, n.display ?? n.label, fg)))
          .child(h_flex().min_w(0).gap(T.sp.xs).items_center().child(machineChip(t, r.mach))
            .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(r.sub)))
        : this.label(t, n.display ?? n.label, fg))
      .when(Boolean(r?.lock), (e) => e.child(iconEl("lock", WARN, 11)))
      // Team lead (answers team messages, gets epics): a quiet "lead" after the name.
      .when(Boolean(r?.lead), (e) => e.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child("lead")))
      .when(Boolean(r?.machOn) && !r.tags && !r.sub, (e) => e.child(machineChip(t, r.mach)))
      .when(r?.count != null && r?.count !== 0, (e) => e.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(String(r.count))))
      // Status text shrinks first and ends in "…" (the row's tooltip has it whole); the name keeps its width.
      .when(r?.text != null, (e) => e.child(div().flex_shrink(STATUS_SHRINK).min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(r.text)))
      // Project badge (Agents section): the project's colour dot + its name, quiet.
      .when(Boolean(r?.tag), (e) => e.child(h_flex().flex_none().max_w(64).h(16).px(T.sp.xs).gap(T.sp.xs).items_center().rounded(T.r.chip).bg(t.raised)
        .when(Boolean(r.tagColor), (x) => x.child(div().flex_none().size(T.dot).rounded(2).bg(r.tagColor)))
        .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(r.tag))))
      .when(Boolean(r?.badge), (e) => e.child(h_flex().flex_none().h(14).min_w(14).px(T.sp.xs).rounded(T.r.chip).bg("#d4a35a26").items_center().justify_center()
        .text_size(T.text.micro).font_semibold().text_color(WARN).child(String(Math.min(99, r.badge)))))
      .when(Boolean(r?.tag) || Boolean(r?.dot), (e) => e.child(div().flex_none().size(T.dot).rounded_full().bg(r?.dot ?? clear)))
      .when(Boolean(r?.tip), (e) => e.tooltip(r.tip));
  }

  // Activity bar: icon cells with an accent bar on the left edge of the mode's icon; tooltip names the key.
  activityBar(t, v) {
    const lit = modeOf(v);
    const aFocus = Boolean(K(this).fhA?.is_focused?.());
    const mailN = needsYouNow() ?? 0;
    const dec = shared("mp.decisions") ?? {};
    // An answer that never reached origin (task P4.SS1.SH1.T9) is red whatever else waits.
    const decColor = dec.unsynced || dec.level === "red" ? BAD : dec.level === "yellow" ? WARN : null;
    const cell = (a) => {
      const active = a.id === lit, kb = aFocus && this.actSel === a.id;
      const key = keyOf(a.cmd);
      const alert = a.id === "decisions" ? decColor : null;
      const lost = a.id === "decisions" && dec.unsynced ? `\nWarning: ${dec.unsynced} answer${dec.unsynced === 1 ? "" : "s"} not on origin` : "";
      const tip = `${a.label}${key ? `  ${keyLabel(key)}` : a.g ? `  ${a.g}` : ""}${active && MODES[a.id]?.section ? "\nAgain: show / hide the explorer" : ""}${alert && dec.n > 0 ? `\n${dec.level === "red" ? "Red alert" : "Yellow alert"}: ${dec.n} waiting on you${dec.level === "red" ? ", work is stopped" : dec.idle ? ", no work is stopped" : ", work continues"}` : ""}${lost}`;
      return h_flex().id(`mp-act-${a.id}`).relative().flex_none().w(RAIL).h(CELL).items_center().justify_center().cursor_pointer().tooltip(tip)
        .on_mouse_down("left", (_e, cx) => { this.actSel = a.id; globalThis.__fvZone = "activity"; cx.stop_propagation(); })
        .on_click((_e, cx) => this.activate(a, cx, active))
        .child(div().absolute().left(0).top(T.sp.md).bottom(T.sp.md).w(2).rounded_full().bg(active ? t.accent : clear))
        .child(h_flex().size(a.img || a.div ? 38 : 32).rounded(T.r.ctrl).items_center().justify_center().border_1().border_color(kb ? t.accent : clear)
          .bg(alert ? `${alert}33` : active ? t.hover : clear).hover((s) => s.bg(alert ? `${alert}55` : t.hover))
          // A colour picture keeps its own colours; a tinted icon its tint; the other division and plain icons the bar's colour.
          .child(a.img ? image(barPicture(a.img)).size(32) : iconEl(a.div ?? a.icon, alert ?? railTint(a, t.chrome) ?? (active ? t.foreground : t.dim), a.div ? 30 : 18)))
        .when(Boolean(alert) && (dec.n > 0 || Boolean(dec.unsynced)), (el) => el.child(h_flex().absolute().right(T.sp.sm).top(T.sp.xs).h(14).min_w(14).px(T.sp.xs).rounded(T.r.panel).bg(alert)
          .items_center().justify_center().text_size(T.text.micro).font_semibold().text_color("#ffffff").child(decBadgeText(dec))))
        .when(a.id === "mailbox" && mailN > 0, (el) => el.child(h_flex().absolute().right(T.sp.sm).top(T.sp.xs).h(14).min_w(14).px(T.sp.xs).rounded(T.r.panel).bg(WARN)
          .items_center().justify_center().text_size(T.text.micro).font_semibold().text_color("#ffffff").child(String(Math.min(99, mailN)))));
    };
    return v_flex().id("mp-activity").flex_none().w(RAIL).h_full().pt(T.sp.xs).pb(T.sp.xs).bg(t.chrome).border_r_1().border_color(t.border)
      .when(Boolean(K(this).fhA), (el) => el.track_focus(K(this).fhA)).key_context("HvActivity").on_key_down((e, cx) => this.actKey(e, cx))
      .on_size_change(measure("side.rail"))
      .children(ACTIVITY.filter((a) => !a.bottom).map(cell))
      .child(div().flex_1())
      .children(ACTIVITY.filter((a) => a.bottom).map(cell));
  }

  // Mode switch. The lit mode's icon again: show / hide the explorer (remembered for the mode).
  // `lit`: whether the icon was drawn as this mode's: only then the press means "Again", which folds the list (task P30.SS2.SH1.T11).
  activate(a, cx, lit = true) {
    if (a.id === "settings") { run("app.settings", {}); return; }
    if (lit && modeOf(view()) === a.id && MODES[a.id]?.section) { userToggleLeft(cx); return; }
    openMode(a.id);
  }

  actKey(e, cx) {
    const k = e.key, m = e.modifiers ?? {};
    if (m.control || m.alt || m.platform || !K(this).fhA?.is_focused()) return;
    const ids = ACTIVITY.map((a) => a.id);
    let i = Math.max(0, ids.indexOf(this.actSel));
    if (k === "down" || k === "j") i = Math.min(ids.length - 1, i + 1);
    else if (k === "up" || k === "k") i = Math.max(0, i - 1);
    else if (k === "home") i = 0;
    else if (k === "end") i = ids.length - 1;
    else if (k === "enter" || k === "space") {
      const a = ACTIVITY[i];
      if (a.id === "settings") run("app.settings", {});
      else openMode(a.id).then(() => { if (k === "enter") setShared("mp.focus", { to: MODES[a.id]?.section ? "sidebar" : "view", at: Date.now() }); });
    }
    else if (k === "right" || k === "l" || k === "tab") setShared("mp.focus", { to: "sidebar", at: Date.now() });
    else if (k === "escape") setShared("mp.focus", { to: "view", at: Date.now() });
    else return;
    this.actSel = ids[i];
    cx.stop_propagation();
    cx.notify();
  }

  // ------------------------------------------------------------ tree keyboard (WAI-ARIA APG tree view)
  pickFirstMatch() {
    if (!this.q) return;
    const n = (K(this).kbList ?? []).find((x) => x.label.toLowerCase().includes(this.q));
    if (n) this.kbSel = n.key;
  }
  kbKey(e, cx) {
    const k = e.key, m = e.modifiers ?? {};
    if (m.control || m.alt || m.platform || !K(this).fh?.is_focused()) return;
    const list = K(this).kbList ?? [];
    let i = list.findIndex((x) => x.key === this.kbSel);
    const cur = list[i];
    const toView = () => { globalThis.__fvSideFocus = false; setShared("mp.focus", { to: "view", at: Date.now() }); };
    const pick = (n) => { if (n) this.kbSel = n.key; };
    if (k === "down") pick(list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)]);
    else if (k === "up") pick(list[i < 0 ? 0 : Math.max(0, i - 1)]);
    else if (k === "home") pick(list[0]);
    else if (k === "end") pick(list[list.length - 1]);
    else if (k === "pagedown") pick(list[Math.min(list.length - 1, Math.max(0, i) + 10)]);
    else if (k === "pageup") pick(list[Math.max(0, i - 10)]);
    else if (k === "enter") { if (!cur) pick(list[0]); else if (cur.group) cur.toggle(cx); else { cur.open(); toView(); } }
    else if (k === "space") cur?.open();
    else if (k === "right") {
      if (!cur) pick(list[0]);
      else if (cur.exp === false) cur.toggle(cx);
      else if (cur.exp === true) pick(list[i + 1]?.level > cur.level ? list[i + 1] : null);
      else if (cur.ref) modOf("actions", () => import("./actions.js")).then((a) => a.openActions(cur.ref));
    }
    else if (k === "left") {
      if (cur?.exp === true) cur.toggle(cx);
      else if (cur?.parent) pick(list.find((x) => x.key === cur.parent));
      else setShared("mp.focus", { to: "activity", at: Date.now() });
    }
    else if (k === "*") { for (const x of list) if (cur && x.level === cur.level && x.parent === cur.parent && x.exp === false) x.toggle(cx); }
    else if (k === "." || k === "menu" || (k === "f10" && m.shift)) { if (cur?.ref) modOf("actions", () => import("./actions.js")).then((a) => a.openActions(cur.ref)); }
    else if (k === "+" || (k === "=" && m.shift) || k === "insert") this.addOf(this.sec ?? "projects")?.[1]();
    else if (k === "/") { cx.spawn(async () => this.filter.focus()); }
    else if (k === "?") { modOf("palette", () => import("./palette.js")).then((p) => p.openPaletteWith({ mode: "keys" })); }
    else if (k === "escape") { if (this.q) { this.filter.set_value(""); this.q = ""; } else toView(); }
    else if (k === "backspace" && this.q) { this.filter.set_value(this.q.slice(0, -1)); this.q = this.q.slice(0, -1); }
    else if (k.length === 1 && /[\p{L}\p{N}_\-]/u.test(k)) {
      // Type-ahead: letters typed quickly form a prefix; focus moves to the next node starting with it.
      const now = Date.now();
      this.ta = now - (this.taAt ?? 0) < 700 ? (this.ta ?? "") + k.toLowerCase() : k.toLowerCase();
      this.taAt = now;
      const order = [...list.slice(i + (this.ta.length > 1 ? 0 : 1)), ...list.slice(0, i + 1)];
      pick(order.find((x) => x.label.toLowerCase().startsWith(this.ta)));
    }
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // Focus requests (shared "mp.focus"): "activity", "sidebar" (explorer; reveal: a section — switches to its
  // mode when another one is shown), "find" / "filter".
  takeFocus(cx, v) {
    const fr = shared("mp.focus");
    if (!fr || fr.at === this.focusAt) return;
    this.focusAt = fr.at;
    if (Date.now() - fr.at > 3000) return;
    if (fr.to === "activity") {
      globalThis.__fvZone = "activity";
      if (!this.actSel) this.actSel = modeOf(v);
      cx.timer.after(1, (cx) => { K(this).fhA?.focus(); cx.notify(); cx.timer.after(60, (cx) => cx.notify()); });
    } else if (fr.to === "sidebar" || fr.to === "filter" || (fr.to === "find" && !(v.kind === "project" && v.tab === "tasks"))) {
      globalThis.__fvSideFocus = true;
      globalThis.__fvZone = "sidebar";
      const want = fr.reveal ? modeOfSection(fr.reveal) : null;
      const switching = want && sectionOf(modeOf(v)) !== sectionOf(want);
      if (switching) openMode(want);
      const later = isCollapsed(LEFT) || switching;
      if (isCollapsed(LEFT) && !switching) userToggleLeft(cx);
      const list = K(this).kbList ?? [];
      if (!switching && (!this.kbSel || !list.some((x) => x.key === this.kbSel) || fr.reveal)) this.kbSel = list.find((x) => x.sel)?.key ?? list[0]?.key ?? null;
      if (switching) this.kbSel = null; // the selected row of the new section is picked once it is built
      const typing = fr.to !== "sidebar";
      cx.timer.after(later ? 300 : 1, (cx) => {
        if (!this.kbSel) this.kbSel = (K(this).kbList ?? []).find((x) => x.sel)?.key ?? K(this).kbList?.[0]?.key ?? null;
        if (typing) this.filter.focus(); else K(this).fh?.focus();
        cx.notify(); cx.timer.after(60, (cx) => cx.notify());
      });
    } else if (fr.to !== "sidebar") globalThis.__fvSideFocus = false;
  }

  // Mode bookkeeping (this copy is always shown, so it does it for the others): applies the mode's panels
  // when the view moves to another mode, remembers each mode's last view, opens the hidden chat column
  // while a task panel or a chat request needs it, and turns old "open agent" jumps into the agent page.
  syncMode(cx, v) {
    const G = globalThis;
    const mode = modeOf(v);
    const M = modeViews();
    if (JSON.stringify(M[mode] ?? null) !== JSON.stringify(v)) { M[mode] = v; cx.timer.after(1, () => setShared("mp.modeView", { ...M })); }
    const fresh = (x) => Boolean(x?.at) && Date.now() - x.at < 4000;
    const tp = shared("mp.taskPanel");
    const tpAt = tp?.at ?? null;
    // A task panel opened together with the move to another mode (e.g. Decisions → "Open task"): the mode's
    // panels and the task panel's need for the chat column are one change, so two slides do not fight.
    const tpNew = tpAt !== this.tpAt && fresh(tp);
    let modeMoved = false;
    const lk = layoutKey();
    if (G.__fvModeLayout === undefined) G.__fvModeLayout = lk;
    if (G.__fvModeLayout !== lk) {
      // Another layout is shown: its panels are at that layout's own sizes, so the mode is set outright.
      G.__fvModeLayout = lk;
      G.__fvModeNow = mode;
      G.__fvFit = JSON.stringify(wantedLayout(mode));
      cx.timer.after(1, (cx) => { forceMode(mode); cx.notify(); });
    } else if (G.__fvModeNow !== mode) {
      modeMoved = true;
      G.__fvModeLayout = lk;
      G.__fvModeNow = mode;
      G.__fvChatAuto = tpNew && wantedLayout(mode).right !== "open";
      G.__fvFit = JSON.stringify(wantedLayout(mode));
      cx.timer.after(1, (cx) => { applyMode(mode, cx, tpNew ? "open" : undefined); cx.notify(); });
    } else if (G.__fvFit !== JSON.stringify(wantedLayout(mode))) {
      // The window got narrower or wider: the panels fold to their rails or open again (toolbar.js fitPanels).
      G.__fvFit = JSON.stringify(wantedLayout(mode));
      cx.timer.after(1, (cx) => { applyMode(mode, cx); cx.notify(); });
    }
    // The panels the layout shows disagree with the remembered state for more than a moment (a slide takes 0.2 s):
    // set them outright, as for another layout (task 162).
    if (!modeMoved && strayPanels()) {
      if (!G.__fvStray) G.__fvStray = Date.now();
      else if (Date.now() - G.__fvStray > 1500) { G.__fvStray = 0; cx.timer.after(1, (cx) => { forceMode(mode); cx.notify(); }); }
    } else G.__fvStray = 0;
    if (tpAt !== this.tpAt) {
      this.tpAt = tpAt;
      if (modeMoved) { /* applyMode above opens the chat for it */ }
      // A closed chat opens itself for a task (chat.js); a hidden one is shown here. Either goes back when the task closes.
      else if (fresh(tp) && chatState() !== "open") { G.__fvChatAuto = true; if (chatState() === "hidden") cx.timer.after(1, (cx) => setChat("open", cx)); }
      else if (!tp && G.__fvChatAuto) { G.__fvChatAuto = false; const to = wantedLayout(mode).right; if (to !== "open") cx.timer.after(1, (cx) => setChat(to, cx)); }
    }
    const cg = shared("mp.chatGo"), fz = shared("mp.focus");
    const ask = (fresh(cg) && cg.at !== this.cgAt) || (fz?.to === "chat" && fresh(fz) && fz.at !== this.fzAt);
    this.cgAt = cg?.at; this.fzAt = fz?.at;
    if (ask && chatState() === "hidden") { G.__fvChatAuto = true; cx.timer.after(1, (cx) => setChat("open", cx)); }
    const oa = shared("mp.openAgent");
    if (oa?.name && oa.slug && oa.at !== G.__fvOaSeen && Date.now() - oa.at < 10000) {
      G.__fvOaSeen = oa.at;
      cx.timer.after(1, () => openAgentPage(oa.slug, oa.name, mode === "agents" ? "agents" : "projects"));
    }
  }

  // The usage limits live in the status bar; the sidebar footer only warns: a provider that needs a
  // login (with a Log In action) or one whose main window is under 15 %. Nothing to warn about: no footer.
  limitsLine(t) {
    const warn = limitRows().map((r) => {
      const main = r.wins[0]?.[1];
      const signedOut = r.signedOut;
      return signedOut ? { r, signedOut, text: `${r.name}: login needed` }
        : main && main.pct < 15 ? { r, main, text: `${r.name}: ${Math.round(main.pct)}% left${main.reset ? ` · resets in ${until(main.reset)}` : ""}` } : null;
    }).filter(Boolean);
    // Task P30.SS1.SH1.T10: while the live store is down the explorer keeps its last agents and says so here.
    // The page in the centre says it already (workspace.js); this line is for when a terminal stands there.
    const down = centerShown() === "mp-view" ? null : liveDownNote();
    if (!warn.length && !down) return null;
    return v_flex().id("mp-limits").flex_none().py(T.sp.xs).border_t_1().border_color(t.border)
      .on_size_change(measure("side.limits"))
      .when(Boolean(down), (e) => e.child(h_flex().id("mp-side-live-asof").min_h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center()
        .tooltip(down.text)
        .child(down.kind === "reading" ? iconEl("clock", t.dim, 12) : iconEl("alert", down.kind === "last" ? WARN : BAD, 12))
        .child(div().flex_1().min_w(0).text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(down.text))))
      .children(warn.map(({ r, signedOut, text }) => h_flex().id(`mp-lim-${r.key}`).h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center()
        .tooltip(`${r.name}\n${limitTip(r)}`)
        .child(iconEl("alert", signedOut ? WARN : BAD, 12))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(signedOut ? t.muted : BAD).child(text))
        .child(h_flex().id(`mp-lim-go-${r.key}`).flex_none().h(20).px(T.sp.sm).rounded(T.r.chip).items_center().cursor_pointer()
          .border_1().border_color(t.border).text_size(T.text.xs).font_medium().text_color(signedOut ? WARN : t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => (signedOut ? loginProvider(r.key) : this.loadLimits(cx)))
          .child(signedOut ? "Log In" : "Refresh"))));
  }

  render(cx) {
    const t = theme();
    const v = view();
    // Hot reload keeps old instances without re-running init: make the state lazily (not in render).
    if ((!K(this).fh || !K(this).fhA || !this.filter) && !K(this).asked) { K(this).asked = true; cx.timer.after(1, (cx) => { this.ensureState(cx); K(this).asked = false; cx.notify(); }); }
    this.expanded ??= new Set(); this.projects ??= []; this.machines ??= [];
    this.syncMode(cx, v);
    pumpFocus(cx); // gives the keyboard back after an overlay closed (lib.js focus manager)
    const tl = shared("mp.toggleLeft"); // Ctrl+Shift+B (shortcuts.js)
    if (tl && tl !== this.toggleLeftAt) { const fresh = this.toggleLeftAt !== undefined || Date.now() - tl < 1500; this.toggleLeftAt = tl; if (fresh && Date.now() - tl < 1500 && !globalThis.__fvToggling) { globalThis.__fvToggling = true; userToggleLeft(cx); cx.timer.after(400, () => { globalThis.__fvToggling = false; }); } }
    const fl = shared("mp.limitsAsk");
    if (fl && fl !== this.limitsAsk) { this.limitsAsk = fl; this.loadLimits(cx); }
    const se = JSON.stringify(shared("mp.expanded") ?? []);
    if (se !== this.lastExp) { const was = this.lastExp; this.lastExp = se; this.expanded = new Set(JSON.parse(se)); if (was !== undefined) this.reload(cx); }
    if (K(this).fh) this.takeFocus(cx, v);
    const reg = (globalThis.__fvFH ??= {});
    if (K(this).fh) reg.sidebar = K(this).fh;
    if (K(this).fhA) reg.activity = K(this).fhA;
    this.kbOn = Boolean(K(this).fh?.is_focused?.());
    if (Date.now() - (shared("mp.focus")?.at ?? 0) > 1500) globalThis.__fvSideFocus = this.kbOn; // Ctrl+Shift+E toggles back
    const rail = this.railEl(t, v, cx);
    if (isCollapsed(LEFT)) return h_flex().id("mp-sidebar").size_full().bg(t.chrome).on_size_change(measure("side")).child(rail);

    const sec = sectionOf(modeOf(v));
    this.sec = sec;
    const group = this.listNow(t, v, sec, cx);
    const flat = group.rows;
    K(this).kbList = flat;
    if (this.kbSel && !flat.some((x) => x.key === this.kbSel)) this.kbSel = flat.find((x) => x.sel)?.key ?? flat[0]?.key ?? null;
    // Keep the keyboard row on screen (rows are direct children of the scroll column).
    const at = flat.findIndex((x) => x.key === this.kbSel);
    if (this.kbOn && at >= 0 && at !== this.lastAt) { this.lastAt = at; try { K(this).scroll?.scroll_to_item(at); } catch {} }
    // Tutorial geometry (tour.js): the shown section's height in window px (zoomed), from the row count.
    let zm = 1;
    try { zm = Number(settings()?.zoom) || 1; } catch {}
    for (const [k] of SECTIONS) tourSizes()[`side.${k === "agents" ? "loose" : k}`] = { w: (tourSizes()["side.explorer"]?.w ?? 220), h: k === sec ? flat.length * ROW * zm : 0 };
    tourSizes()["side.dashboard"] = { w: 0, h: 0 };

    const add = this.addOf(sec);
    const head = v_flex().flex_none().on_size_change(measure("side.search"))
      .child(h_flex().h(32).pl(T.sp.lg).pr(T.sp.sm).gap(T.sp.sm).items_center()
        .child(div().flex_none().text_size(T.text.xs).font_semibold().text_color(t.muted).child(group.title.toUpperCase()))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(seen("explorerCount", this.listLate(sec) ? "reading…" : sideHead(group, sideState(this, sec)))))
        .when(Boolean(add), (el) => el.child(h_flex().id(`mp-tr-add-${sec}`).flex_none().size(20).rounded(T.r.chip).items_center().justify_center().cursor_pointer()
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(`${add[0]} (+)`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); add[1](); }).child(iconEl("plus", null, 13))))
        .child(h_flex().id("mp-search-k").flex_none().whitespace_nowrap().h(18).px(T.sp.xs).gap(T.sp.xxs).items_center().rounded(T.r.chip).cursor_pointer()
          .border_1().border_color(t.border).text_size(T.text.xs).text_color(t.dim).hover((s) => s.text_color(t.foreground).border_color(t.accent))
          .tooltip("Command palette (Ctrl+K)").on_click((_e, cx) => { cx.stop_propagation(); openPalette(); })
          .child("Ctrl K")))
      .child(h_flex().id("mp-search").key_context("HvTreeFilter").flex_none().mx(T.sp.md).mb(T.sp.sm).h(24).px(T.sp.sm).gap(T.sp.sm).items_center().rounded(T.r.ctrl)
        .bg(t.background).border_1().border_color(this.q ? t.accent : t.border)
        .on_action("hv_tree_into", (_e, cx) => { this.pickFirstMatch(); K(this).fh?.focus(); cx.notify(); })
        .on_action("hv_tree_enter", (_e, cx) => { this.pickFirstMatch(); const n = flat.find((x) => x.key === this.kbSel); if (n && this.q) { n.open(); setShared("mp.focus", { to: "view", at: Date.now() }); } else K(this).fh?.focus(); cx.notify(); })
        .on_action("hv_tree_esc", (_e, cx) => { this.filter.set_value(""); this.q = ""; K(this).fh?.focus(); cx.notify(); })
        .child(iconEl("search", t.dim, 12))
        .child(this.filter ? Input.new(this.filter).flex_1().h(22).text_size(T.text.sm).text_color(t.foreground) : div().flex_1())
        .when(Boolean(this.q), (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(sideFound(flat.length, sideState(this, sec))))));

    // A short draw (drawpace.js, task P30.SS1.SH1.T64) has the rows that fill a tall window, and the chosen one.
    const rows = this.shortDraw ? flat.slice(0, Math.max(ROWS_LIGHT, at + 5)) : flat;
    const body = v_flex().pb(T.sp.md).children(rows.map((n) => this.row(t, n)))
      .when(flat.length === 0 && Boolean(this.q), (el) => el.child(div().px(T.sp.lg).py(T.sp.md).text_size(T.text.sm).text_color(t.dim).child(sideNothing(this.q, sideState(this, sec)))))
      .when(flat.length === 0 && !this.q && Boolean(add) && !this.listLate(sec), (el) => el.child(h_flex().id("mp-tr-empty").h(ROW).px(T.sp.lg).gap(T.sp.sm).items_center().cursor_pointer()
        .text_size(T.text.sm).text_color(t.accent).hover((s) => s.opacity(0.8)).on_click(() => add[1]()).child(iconEl("plus", t.accent, 12)).child(add[0])));
    const explorer = v_flex().id("mp-explorer").flex_1().min_w(0).h_full().bg(t.chrome)
      .when(Boolean(K(this).fh), (el) => el.track_focus(K(this).fh)).key_context("HvSide").on_key_down((e, cx) => this.kbKey(e, cx))
      .on_size_change(measure("side.explorer"))
      .child(head)
      .child(scrollY("mp-side-scroll", K(this).scroll ? body.track_scroll(K(this).scroll) : body))
      .child(((warn) => v_flex().id("mp-side-bottom").flex_none().on_size_change(measure("side.bottom")).when(Boolean(warn), (el) => el.child(warn)))(this.limitsLine(t)));
    return h_flex().id("mp-sidebar").size_full().bg(t.chrome).text_color(t.foreground)
      .on_size_change(measure("side"))
      .child(rail)
      .child(explorer);
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./sidebar.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("sidebar", SELF_MOD);
