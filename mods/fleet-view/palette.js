// Command palette (overlay role "palette", Ctrl+K / F1): jump to anything — projects, tasks, agents,
// machines, secrets, views — or run an action. Linear/Superhuman/Raycast pattern: one input, fuzzy match,
// ↑/↓ + Enter, Esc closes, recent first, and every action shows its shortcut so you learn it.
// Drill-in (Raycast "Show actions", Linear Cmd+K on an item): → or Tab on a row with actions opens its
// action list (actions.js) in place, with a breadcrumb; ← / Backspace on an empty input or Esc goes back.
// Danger actions ask for a second Enter. Props: { drill: ref } opens straight on an entity's actions
// (→ in list views), { mode: "keys" } opens the keyboard shortcuts sheet.
// Actions are also mod commands ("fleet-view.<cmd>" in keys.json, handled in notifier.js), so any of
// them can get a key; the palette reads keys() and shows whatever is bound.
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { theme, props, closeOverlay, shared, setShared, keys, run, window as win } from "herdr";
import {
  listAllProjects, listProjects, loadProject, loadMachines, loadSecrets, liveAgent, selectProject, openVm, openSecrets, openSettings, openClipboard, openMailbox, openDecisions, openDashboard,
  showCenter, currentSlug, demo, rememberFocus, iconEl, waitRing, colorFor, tile, startAgent, TASK_EN, WARN, BAD, clear,
  isEngineProject, toast, stopAgentTerminal, stopTreeFor, saidStopped, fmRefresh,
  askFirstmateStart, engineHas, cachedSpacedock, isWatcher, isWatcherProject,
  agentsText, planSlugOf, setDemo, shortAgentName, crewNow,
} from "./lib.js";
import { applyBridgeColour } from "./secrets.js";
import { openForm } from "./form.js";
import { jumpNextWaiting, openWaiting } from "./attention.js";
import { actionsFor, refLabel } from "./actions.js";
import { SHORTCUTS, runNav } from "./shortcuts.js";
import { isLcarsFrameOn, setLcarsFrame, toggleLcarsFrame } from "./lcars.js";

const ROW_H = 30;
const HEAD_H = 24;
const SHOWN = 10;
const LIST_H = SHOWN * ROW_H;
export const PALETTE_H = 8 + 36 + 6 + LIST_H + 4 + 26;

// ------------------------------------------------------------ actions (also mod commands)
const goView = (fn) => () => { fn(); showCenter("mp-view"); };
// What "Stop agent" does, for the palette's action and for a check's "agent-stop:" command: the agent's program
// and everything it started end (ticket W5, stopTree in lib.js), and the outcome is said.
function pressStop(p, name, live) {
  const said = (err) => { if (err) toast(`Could not stop ${name}`, err, "error"); else { saidStopped(p, name); fmRefresh(); } };
  if (isEngineProject(p)) return modOf("supervisor", () => import("./supervisor.js")).then((m) => { m.markManualStop(p.slug, name); return stopTreeFor(p, name, live.address); }).then(said);
  return stopAgentTerminal(p, name, live).then(said);
}
const firstProject = async () => {
  const cur = currentSlug();
  if (cur && isEngineProject(cur) && !(await loadProject(cur).catch(() => null))?.loose) return cur;
  return (await listProjects()).find((p) => !p.loose)?.slug ?? null;
};
export const ACTIONS = [
  { cmd: "waiting", title: "Jump to next waiting agent", icon: "bell", words: "attention blocked question approval inbox", go: () => jumpNextWaiting() },
  { cmd: "new-project", title: "New project", icon: "plus", words: "create", go: () => openForm("project-new") },
  { cmd: "new-agent", title: "New agent", icon: "bot", words: "create add", go: async () => { const s = await firstProject(); if (s) openForm("agent-new", { project: s }); else openForm("loose-agent", {}); } },
  { cmd: "new-task", title: "New task", icon: "check-square", words: "create add todo issue", go: async () => { const s = await firstProject(); if (s) openForm("task-add", { project: s }); else openForm("project-new"); } },
  // The Dashboard's ask box, with the cursor in it (task P29.SS1.SH1.T1).
  { cmd: "ask", title: "Ask for work", icon: "plus", words: "ask request goal fix change intake want", go: goView(() => { openDashboard(); setShared("mp.askFocus", Date.now()); }) },
  { cmd: "new-assimilation", title: "New Assimilation", icon: "box", words: "create borg rea species scan understand outcome", go: () => openForm("assimilation", {}) },
  ...(engineHas("vm", "add") ? [{ cmd: "add-machine", title: "Add machine", icon: "server", words: "vm ssh host", go: () => openForm("vm-add", {}) }] : []),
  { cmd: "add-secret", title: "Add secret", icon: "key", words: "token password credential", go: () => openForm("secret-add", {}) },
  { cmd: "chat-full", title: "Toggle chat full width", icon: "maximize", words: "conversation expand", go: () => modOf("toolbar", () => import("./toolbar.js")).then((m) => m.toggleFullChat()) },
  { cmd: "focus-sidebar", title: "Explorer: Projects", icon: "layers", words: "focus sidebar tree navigate", go: () => runNav("focus-sidebar") },
  { cmd: "explorer-machines", title: "Explorer: Machines", icon: "server", words: "focus sidebar tree vm hosts", go: () => runNav("explorer-machines") },
  { cmd: "explorer-agents", title: "Explorer: Agents", icon: "bot", words: "focus sidebar tree loose", go: () => runNav("explorer-agents") },
  { cmd: "toggle-sidebar", title: "Show / hide explorer", icon: "sidebar", words: "sidebar collapse panel", go: () => runNav("toggle-sidebar") },
  { cmd: "toggle-terminals", title: "Workspace ↔ Terminals", icon: "terminal", words: "terminal shell center", go: () => runNav("toggle-terminals") },
  { cmd: "term-api-toggle", title: "Live terminals: turn the herdr API path off / on", icon: "terminal", words: "bridge fallback hc degraded live terminal peek", go: () => modOf("termbridge", () => import("./termbridge.js")).then((m) => { const off = !m.apiOff(); m.setApiOff(off); toast(off ? "Live terminals: herdr API path off" : "Live terminals: herdr API path on", off ? "The next live terminal opens through the hc fallback." : "Live terminals find their bridge through the herdr API first.", "info"); }) },
  { cmd: "zone-next", title: "Focus next zone", icon: "compass", words: "f6 focus part region", go: () => runNav("zone-next") },
  // The header's First Mate button, by name (the column opens at once: a command has no view to animate in).
  { cmd: "first-mate", title: "Talk to the First Mate", icon: "bot", words: "first mate fm talk ask supervisor", go: () => modOf("toolbar", () => import("./toolbar.js")).then((m) => m.talkFromHeader(null, { timer: { after: (_ms, f) => f() } })) },
  // The header's First Mate terminal button, without the pointer (task P30.SS2.SH4.T5: a check shows a terminal over a page).
  { cmd: "first-mate-terminal", title: "Show the First Mate's terminal", icon: "terminal", words: "first mate fm terminal show supervisor", go: () => modOf("lib", () => import("./lib.js")).then((m) => m.showFirstMate()) },
  { cmd: "focus-chat", title: "Focus chat composer", icon: "messages", words: "chat message type", go: () => runNav("focus-chat") },
  { cmd: "shortcuts", title: "Keyboard shortcuts", icon: "list", words: "keys hotkeys help ? cheat sheet", inline: "keys", go: () => openPaletteWith({ mode: "keys" }) },
  { cmd: "tour", title: "Start tutorial", icon: "compass", words: "tour help onboarding", go: () => modOf("tour", () => import("./tour.js")).then((m) => m.startTour()) },
  { cmd: "demo", title: () => (demo() ? "Turn demo off" : "Turn demo on"), icon: "flask", words: "demo sample data preview", go: () => setDemo(!demo()) },
  { cmd: "colors-none", title: "Bridge colours: None (default)", icon: "layout", words: "theme color colour appearance default reset", go: () => applyBridgeColour("none") },
  { cmd: "colors-nightdrive", title: "Bridge colours: Nightdrive", icon: "layout", words: "theme color colour appearance synthwave purple", go: () => applyBridgeColour("nightdrive") },
  { cmd: "colors-lcars", title: "Bridge colours: LCARS", icon: "layout", words: "theme color colour appearance starfleet amber orange", go: () => applyBridgeColour("lcars") },
  { cmd: "lcars-frame", title: () => (isLcarsFrameOn() ? "Turn LCARS frame off" : "Turn LCARS frame on"), icon: "layout", words: "lcars frame starfleet bridge layout", go: () => toggleLcarsFrame() },
];
export const VIEWS = [
  { cmd: "tasks-page", title: "Tasks", icon: "check-square", words: "tasks agents states waiting working ready accepted done slice", go: goView(() => setShared("mp.view", { kind: "tasks-page" })) },
  { cmd: "dashboard", title: "Dashboard", icon: "activity", go: goView(openDashboard) },
  // P4.SS1.SH1.T16: every project with its progress, what is next and what it waits on.
  { cmd: "projects-page", title: "Projects", icon: "rocket", words: "projects progress status where are we next waiting working idle all spacedocks", go: goView(() => setShared("mp.view", { kind: "projects-page" })) },
  // P8.SS1.SH1.T68: every failure in the owner's failure log, with its Est. cost (the Dashboard's Dollars wasted tile).
  { cmd: "failures", title: "Failures and dollars wasted", icon: "activity", words: "failure log waste wasted cost errors mistakes", go: () => modOf("waste", () => import("./waste.js")).then((m) => m.openWasteList()) },
  { cmd: "spend", title: "Spend and usage", icon: "activity", words: "cost money shield tokens claude codex", go: goView(() => setShared("mp.view", { kind: "spend" })) },
  { cmd: "mailbox", title: "Mailbox", icon: "inbox", words: "inbox questions", go: goView(openMailbox) },
  { cmd: "tokens", title: "Tokens & Access", icon: "key", words: "secrets credentials passwords keys", go: goView(openSecrets) },
  { cmd: "topology", title: "Fleet topology", icon: "network", words: "fleets sectors spacedocks ships captains commanders fighters lieutenants", go: goView(() => setShared("mp.view", { kind: "topology" })) },
  { cmd: "assimilations", title: "Assimilations", icon: "box", words: "borg rea reverse engineer species scan findings grilling spec tickets build cube", go: goView(() => setShared("mp.view", { kind: "assimilations" })) },
  { cmd: "assim-fixture-on", title: "Assimilations: sample data on", icon: "box", words: "borg sample fixture demo", go: goView(() => { setShared("mp.assimFixture", true); setShared("mp.view", { kind: "assimilations", at: Date.now() }); }) },
  { cmd: "assim-fixture-off", title: "Assimilations: sample data off", icon: "box", words: "borg sample fixture demo real", go: goView(() => { setShared("mp.assimFixture", false); setShared("mp.view", { kind: "assimilations", at: Date.now() }); }) },
  { cmd: "templates", title: "Agents: Templates", icon: "layers", words: "agent templates settings model effort skills tools builder recipe", go: goView(() => modOf("templatesview", () => import("./templatesview.js")).then((m) => m.openTemplates())) },
  { cmd: "limits", title: "Agents: Limits", icon: "cpu", words: "agent limits caps overrides main computer how many at once director", go: goView(() => modOf("limitsview", () => import("./limitsview.js")).then((m) => m.openLimits())) },
  { cmd: "bugs", title: "Bugs", icon: "alert", words: "bug report defect broken fix issue problem", go: goView(() => setShared("mp.view", { kind: "bugs" })) },
  { cmd: "report-bug", title: "Report a bug", icon: "plus", words: "bug new defect broken fix issue problem", go: () => openForm("bug-report", {}) },
  { cmd: "map", title: "Agent map", icon: "map", words: "ghosts village agents where", go: goView(() => setShared("mp.view", { kind: "map" })) },
  { cmd: "clipboard", title: "Clipboard", icon: "paperclip", words: "notes snippets", go: goView(openClipboard) },
  { cmd: "artifacts", title: "Artifacts", icon: "file-text", words: "plans reports epics features sprints tasks convert", go: goView(() => setShared("mp.view", { kind: "artifacts" })) },
  { cmd: "shipslog", title: "Ship's Log", icon: "messages", words: "log chat conversation agents talk captain commander first mate admiral reply read monitor", go: goView(() => setShared("mp.view", { kind: "shipslog" })) },
  { cmd: "decisions", title: "Decisions", icon: "alert", words: "decide choose answer options recommendation admiral waiting owner approve", go: goView(openDecisions) },
  { cmd: "plan-map", title: "Artifacts map", icon: "layers", words: "plan map planets stations ships attack worked on where progress", go: goView(() => setShared("mp.view", { kind: "artifacts", tab: "map", at: Date.now() })) },
  { cmd: "plan-tree", title: "Plan breakdown", icon: "layers", words: "epics features sprints tasks work items tree hierarchy", go: goView(() => setShared("mp.view", { kind: "artifacts", tab: "tree", at: Date.now() })) },
  { cmd: "settings", title: "Settings", icon: "settings", words: "preferences", key: "ctrl-,", go: () => run("app.settings", {}) },
  { cmd: "bridge-settings", title: "Bridge settings", icon: "settings", words: "preferences appearance colors colours theme nightdrive lcars", go: goView(openSettings) },
];
// The pages `go:<name>` opens by name alone: every page the workspace draws but a spacedock's and a machine's.
const PAGES = new Set(["machines", "services", "secrets", "settings", "clipboard", "artifacts", "decisions", "shipslog", "mailbox", "spend", "dashboard", "projects-page", "map", "assimilations", "bugs", "templates", "limits", "topology", "tasks-page"]);
// A name nobody has is answered in words: the page before never just stays, saying nothing (task P30.SS2.SH4.T3).
const noSuch = (what, name) => toast(`No such ${what}`, `"${name}". Ctrl+K lists them.`, "warning");
// Runs a palette action / view by its command name (Ctrl+K etc. arrive here via notifier.js).
export function runCommand(c) {
  if (c === "palette") return openPaletteToggle();
  const cm = /^colors[:=](.+)$/.exec(String(c));
  if (cm) { applyBridgeColour(cm[1].trim()); return; }
  if (c === "lcars-frame-on") { setLcarsFrame(true); return; }
  // "failure:<id>" opens one failure's detail (fleetctl waste show <id>).
  const fm = /^failure:(.+)$/.exec(String(c));
  if (fm) { modOf("waste", () => import("./waste.js")).then((m) => m.openWasteDetail(fm[1].trim())); return; }
  // Leaves the tutorial without the pointer or Esc (task 154: a scripted or keyboard-less session had no way out).
  // What each part last drew, for a proof of the real window to read (lib.js seen; task P30.SS2.SH4.T5).
  if (c === "probe") { modOf("lib", () => import("./lib.js")).then((m) => setShared("mp.devSeen", { ...m.seenParts(), at: Date.now() })); return; }
  if (c === "tour-end") { modOf("tour", () => import("./tour.js")).then((m) => m.tourGo("end")); return; }
  if (c === "lcars-frame-off") { setLcarsFrame(false); return; }
  // "words:<tag>": a check's own window says the words each part drew (words.js; task P30.SS2.SH1.T1). Nothing elsewhere.
  const wm = /^words:(.+)$/.exec(String(c));
  // With them the app's own list of pages (the views below, a spacedock's tabs, a machine's tabs): the check holds its
  // rows against this list, so a page added here and not checked there is said.
  if (wm) {
    Promise.all([modOf("words", () => import("./words.js")), modOf("toolbar", () => import("./toolbar.js"))])
      .then(([m, tb]) => m.sayWords(wm[1], { pages: { views: VIEWS.map((v) => ({ cmd: v.cmd, title: v.title })), project: tb.PROJECT_TABS, vm: tb.VM_TABS } }))
      .catch(() => {});
    return;
  }
  // "go-agent:<spacedock>|<agent>" opens one agent's page, so a check can open another machine's (task P30.SS1.SH1.T13).
  const ga = /^go-agent:(.+)\|(.+)$/.exec(String(c));
  if (ga) {
    const slug = cachedSpacedock(ga[1])?.slug ?? ga[1];
    setShared("mp.project", slug);
    setShared("mp.view", { kind: "project", slug, tab: "agent", agent: ga[2] });
    showCenter("mp-view");
    return;
  }
  // "go:<kind>[@<tab>]" opens a view, "go:project:<slug>[@<tab>]" a spacedock's tab and "go:vm:<name>[@<tab>]" a
  // machine's page, without switching terminal spaces.
  const gm = /^go:(?:project:(.+?)|vm:(.+?)|([a-z]+(?:-[a-z]+)*))(?:@([a-z]+))?$/.exec(String(c));
  if (gm) {
    const kind = gm[1] ? "project" : gm[2] ? "vm" : gm[3];
    if (gm[3] && !PAGES.has(kind)) { noSuch("page", kind); return; }
    // A spacedock named without its fleet ("accept3" for "local:accept3") is the spacedock of that name, not a
    // blank page under a slug nothing has.
    if (kind === "project") gm[1] = cachedSpacedock(gm[1])?.slug ?? gm[1];
    // The First Mate's plan is FleetCommand's (task P30.SS2.SH4.T12).
    if (kind === "project" && (gm[4] === "plan" || gm[4] === "board")) gm[1] = planSlugOf(gm[1]) ?? gm[1];
    // A machine's Editor tab is the editor itself, opened as its sidebar link opens it (task 166: the page showed
    // the Overview under an "Editor" crumb).
    if (kind === "vm" && gm[4] === "editor") { modOf("editor", () => import("./editor.js")).then((m) => m.openEditor(gm[2])).catch(() => {}); return; }
    setShared("mp.view", kind === "project" ? { kind, slug: gm[1], tab: gm[4] ?? "overview" } : kind === "vm" ? { kind, name: gm[2], tab: gm[4] ?? "overview" } : { kind, ...(gm[4] ? { tab: gm[4] } : {}), at: Date.now() });
    if (kind === "project") setShared("mp.project", gm[1]);
    showCenter("mp-view");
    return;
  }
  // "page:top", "page:middle" and "page:bottom" scroll the current page to its top, middle or bottom
  if (c === "page:top" || c === "page:middle" || c === "page:bottom") {
    setShared("mp.pageScroll", { dir: c, n: Date.now() });
    showCenter("mp-view");
    return;
  }
  // "plan-select:<task id>" selects that task on the spacedock Plan tab in view, as its row click does (task P10.SS1.SH1.T230;
  // plan-open and plan-pick are the Artifacts' plans page, a different screen).
  // "plan-comments:<task id>" selects it on its Comments, "plan-comment-details:<task id>" also opens the raw text of an
  // error there (task P21.SS2.SH1.T2). No command writes or sends a comment: only the owner's typing and his press do.
  const ps = /^plan-(select|comments|comment-details)[:=]([^|]+)$/.exec(String(c));
  if (ps) {
    setShared("mp.planCmd", { id: ps[2].trim(), at: Date.now(), ...(ps[1] === "select" ? {} : { tab: "comments" }), ...(ps[1] === "comment-details" ? { details: true } : {}) });
    // The view is set again (a new stamp) so the page redraws, and its Plan tab reads the command.
    const view = shared("mp.view");
    if (view) { setShared("mp.view", { ...view, at: Date.now() }); showCenter("mp-view"); }
    return;
  }
  // "secret-show:<name>", "secret-copy:<name>", "secret-hide:<name>", "secret-edit:<name>" press that secret's button on
  // Tokens & Access without the pointer, so a check can drive the real window (task P10.SS1.SH1.T66).
  const sm = /^secret-(show|copy|hide|edit)[:=](.+)$/.exec(String(c));
  if (sm) { setShared("mp.view", { kind: "secrets" }); showCenter("mp-view"); setShared("mp.secretCmd", { op: sm[1], name: sm[2].trim(), at: Date.now() }); return; }
  // "secret-request-enter:<name>" opens the form that answers the open secret request for <name>, as the card's
  // "Enter a value…" button does, so a check can drive the real window (task P18.SS5.SH1.T1).
  const sr = /^secret-request-enter[:=](.+)$/.exec(String(c));
  if (sr) {
    setShared("mp.view", { kind: "secrets" }); showCenter("mp-view");
    modOf("secretrequests", () => import("./secretrequests.js")).then(async (m) => { const r = (await m.loadSecretRequests()).find((x) => x.name === sr[1].trim()); if (r) openForm("secret-answer", { request: r }); else toast("No open request", sr[1].trim(), "warning"); });
    return;
  }
  // "map-zoom:<percent>" sets the agent map's zoom (60-260 %, the wheel's and the +/- buttons' range); the page is not changed.
  // "click-agents" presses the Agents icon in the sidebar, and "click-new-loose-agent" the explorer's "New loose agent"
  // button, so a check can drive the real window (task P10.SS1.SH1.T232). Agents opens the list, never the dialog.
  if (c === "click-agents") { modOf("sidebar", () => import("./sidebar.js")).then((m) => m.openMode("agents")); return; }
  if (c === "click-new-loose-agent") { openForm("loose-agent", {}); return; }
  // "agent-stop:<spacedock>/<agent>" stops that agent as "Stop agent" does, without the pointer, so a check can
  // drive the real window (task P30.SS2.SH5.T5).
  const st = /^agent-stop[:=]([^/]+)\/(.+)$/.exec(String(c));
  if (st) {
    const slug = cachedSpacedock(st[1].trim())?.slug ?? st[1].trim();
    const name = st[2].trim();
    loadProject(slug).then((full) => {
      const live = full ? liveAgent(full, name) : null;
      if (!live) { toast(`${name} is not running`, "Nothing was stopped.", "info"); return null; }
      return pressStop(full, name, live);
    }).catch((e) => toast(`Could not stop ${name}`, String(e?.message ?? e), "error"));
    return;
  }
  const mz = /^map-zoom:(\d+(?:\.\d+)?)$/.exec(String(c));
  if (mz) { setShared("mp.mapZoomReq", { zoom: Number(mz[1]) / 100, at: Date.now() }); return; }
  // "access-flip:<spacedock>/<agent>/<machine>[/sudo]" opens that agent's page and flips its Access (or Sudo) switch for
  // that machine once, as a click does, so a check can drive the real window (task P4.SS1.SH1.T6).
  const af = /^access-flip[:=]([^/]+)\/([^/]+)\/([^/]+?)(?:\/(on|sudo))?$/.exec(String(c));
  if (af) {
    const slug = cachedSpacedock(af[1].trim())?.slug ?? af[1].trim();
    const agent = af[2].trim();
    setShared("mp.project", slug);
    setShared("mp.view", { kind: "project", slug, tab: "agent", agent, via: "projects" });
    showCenter("mp-view");
    setShared("mp.accessCmd", { slug, agent, machine: af[3].trim(), kind: af[4] ?? "on", at: Date.now() });
    return;
  }
  // "mailbox-open:<words>" opens the Mailbox item whose text holds the words in full, as a click on its row does,
  // so a check can drive the real window (task P10.SS1.SH1.T78). It acts at once and leaves nothing to replay.
  const mo = /^mailbox-open[:=]([\s\S]+)$/.exec(String(c));
  if (mo) {
    modOf("mailbox", () => import("./mailbox.js")).then((m) => { if (!m.openMailboxItem(mo[1])) toast("Not in the Mailbox", mo[1].trim(), "warning"); openMailbox(); showCenter("mp-view"); });
    return;
  }
  // "plan-open:<id>" opens the plans page at that item, its branch open down to it; "plan-pick:<id>" also shows its
  // detail, as a click on its row does, so a check can drive the real window (task P10.SS1.SH1.T84).
  const pg = /^plan-(open|pick)[:=](.+)$/.exec(String(c));
  if (pg) {
    modOf("artifacts", () => import("./artifacts.js")).then(async (m) => {
      if (!(await m.planGo(pg[2], pg[1] === "pick"))) toast("Not in any plan", pg[2].trim(), "warning");
      setShared("mp.view", { kind: "artifacts", at: Date.now() });
      showCenter("mp-view");
    });
    return;
  }
  // "task:<spacedock>|<task id>" opens a Task's panel on its overview (task P29.SS2.SH1.T1).
  const tk = /^task[:=]([^|]+)\|([^|]+)$/.exec(String(c));
  if (tk) {
    const slug = cachedSpacedock(tk[1].trim())?.slug ?? tk[1].trim();
    selectProject(slug, "tasks");
    modOf("taskpanel", () => import("./taskpanel.js")).then((m) => m.openTaskPanel(slug, tk[2].trim(), "overview")).catch(() => {});
    showCenter("mp-view");
    return;
  }
  // "changes:<spacedock>|<task id>|<op>|<arg>" drives a Task's Changes tab (open, files, diff, pick, load, dir, file), so a
  // check can show the real window (task P22.SS1.SH1.T2).
  const ch = /^changes[:=]([^|]+)\|([^|]+)\|([a-z]+)(?:\|(.*))?$/.exec(String(c));
  if (ch) {
    const slug = cachedSpacedock(ch[1].trim())?.slug ?? ch[1].trim();
    selectProject(slug, "tasks");
    modOf("taskpanel", () => import("./taskpanel.js")).then((tpm) => { tpm.openTaskPanel(slug, ch[2].trim(), "changes"); return modOf("review", () => import("./review.js")); })
      .then((m) => m.devChanges(slug, ch[2].trim(), ch[3], ch[4] ?? "")).catch(() => {});
    showCenter("mp-view");
    return;
  }
  // "task-start:<spacedock>|<task id>" opens the Task's Terminal tab and presses its Start agent button, so a check can
  // show the real window without the pointer (task P30.SS2.SH5.T4).
  // A third part, "|build", presses Start as build; "|use" presses the refusal's Use button.
  const ts = /^task-start[:=]([^|]+)\|([^|]+)(?:\|(build|use))?$/.exec(String(c));
  if (ts) {
    const slug = cachedSpacedock(ts[1].trim())?.slug ?? ts[1].trim();
    const id = ts[2].trim();
    selectProject(slug, "tasks");
    modOf("taskpanel", () => import("./taskpanel.js")).then(async (m) => {
      m.openTaskPanel(slug, id, "terminal");
      const full = await loadProject(slug);
      const x = full?.tasks?.find((y) => String(y.id) === id);
      if (x && ts[3] === "use") (await modOf("lib", () => import("./lib.js"))).useFitTemplate(full, x.id);
      else if (x) m.startTaskAgent(full, x, ts[3]);
    }).catch(() => {});
    showCenter("mp-view");
    return;
  }
  // "services:all" shows Machines > Services; "services:<machine>" a machine's Services tab, so a check can show
  // the real window without the pointer (task P27.SS1.SH1.T3).
  const sv = /^services[:=](.+)$/.exec(String(c));
  if (sv) {
    const who = sv[1].trim();
    if (who === "all") setShared("mp.view", { kind: "services" });
    else openVm(who, "services");
    showCenter("mp-view");
    return;
  }
  // "machine-term:<machine>" opens that machine's Editor tab with its Terminal shown, as the Terminal button does, so
  // a check can type into the real window's machine terminal (task P10.SS1.SH1.T213).
  const mt = /^machine-term[:=](.+)$/.exec(String(c));
  if (mt) {
    const who = mt[1].trim();
    openVm(who, "editor");
    modOf("editor", () => import("./editor.js")).then((m) => m.showTerminal(who)).catch(() => {});
    return;
  }
  // "limits:<op>|<arg>" shows Agents > Limits and drives it (cap <key>=<n>, override <target>|<n|none>|<minutes>|<why>, end <n>);
  // "machine-limits:<machine>|<field>=<value>,..." shows that machine's Settings tab and saves (task P27.SS2.SH1.T4).
  const lp = /^limits[:=]([a-z]*)(?:\|(.*))?$/.exec(String(c));
  if (lp) {
    modOf("limitsview", () => import("./limitsview.js")).then((m) => { m.openLimits(); return m.devLimits(lp[1], lp[2] ?? ""); }).catch(() => {});
    showCenter("mp-view");
    return;
  }
  const ml = /^machine-limits[:=]([^|]+)(?:\|(.*))?$/.exec(String(c));
  if (ml) {
    setShared("mp.view", { kind: "vm", name: ml[1].trim(), tab: "settings" });
    showCenter("mp-view");
    if (ml[2]) modOf("limitsview", () => import("./limitsview.js")).then((m) => m.devLimits("machine", `${ml[1].trim()}|${ml[2]}`)).catch(() => {});
    return;
  }
  // "templates:<spacedock>|<op>|<arg>" shows Agents > Templates for that project and drives it (pick <slug>, set <field>=<value>, save),
  // so a check can show the real window (task P27.SS3.SH1.T3).
  const tp = /^templates[:=]([^|]*)\|?([a-z]*)(?:\|(.*))?$/.exec(String(c));
  if (tp) {
    const slug = tp[1].trim() ? cachedSpacedock(tp[1].trim())?.slug ?? tp[1].trim() : null;
    if (slug) selectProject(slug, "overview");
    modOf("templatesview", () => import("./templatesview.js")).then((m) => { m.openTemplates(slug); return m.devTemplates(slug, tp[2], tp[3] ?? ""); }).catch(() => {});
    showCenter("mp-view");
    return;
  }
  // "peek-type:<keys>" types into the open peek through its own key handler, as keys pressed in it do: text as it
  // is, {enter}, {ctrl-c}, {esc}, {backspace}, {tab}, {paste:<text>} (task P10.SS1.SH1.T213, for the proof window).
  const pt = /^peek-type[:=]([\s\S]*)$/.exec(String(c));
  if (pt) {
    modOf("termpeek", () => import("./termpeek.js")).then((m) => m.queueType(pt[1])).catch(() => {});
    return;
  }
  // "peek:<address>" opens the terminal peek for that address, as clicking a remote agent does (task P10.SS1.SH1.T72);
  // it types since task P10.SS1.SH1.T213.
  const pk = /^peek[:=](.+)$/.exec(String(c));
  if (pk) {
    const addr = pk[1].trim();
    modOf("termpeek", () => import("./termpeek.js")).then((m) => m.openTermPeek(addr, null));
    return;
  }
  // "shell:<task>" opens the Task panel's live shell for that Task, as its "Open live shell" button does
  // (task P22.SS2.SH1.T3, for the proof window).
  const shl = /^shell[:=](.+)$/.exec(String(c));
  if (shl) {
    const task = shl[1].trim();
    modOf("termshell", () => import("./termshell.js")).then((m) => m.openTermShell(task, `Shell · #${task}`));
    return;
  }
  // "term-api:off" stops live terminals from using the herdr API path, so the next one opens through the hc
  // fallback; "term-api:on" puts the default back (task P22.SS2.SH1.T3).
  const ta = /^term-api[:=](on|off)$/.exec(String(c).trim());
  if (ta) {
    modOf("termbridge", () => import("./termbridge.js")).then((m) => {
      m.setApiOff(ta[1] === "off");
      toast(ta[1] === "off" ? "Live terminals: herdr API path off" : "Live terminals: herdr API path on",
        ta[1] === "off" ? "The next live terminal opens through the hc fallback." : "Live terminals find their bridge through the herdr API first.", "info");
    });
    return;
  }
  // "chat-pick:<agent>" shows only that agent's conversation in the chat column, as clicking its name there does
  // ("chat-pick:all" shows everyone again), so a check can drive the real window (task P4.SS1.SH1.T15).
  const cp = /^chat-pick[:=](.+)$/.exec(String(c));
  if (cp) { const n = cp[1].trim(); setShared("mp.chatPick", { name: n === "all" ? null : n, at: Date.now() }); return; }
  // "chat-say:<text>": the text is sent in the team chat as the composer sends it (to the team, or to the one
  // @agent it names), so a check can time the owner's own lines without typing into the window (task P4.SS1.SH1.T2).
  const cy = /^chat-say[:=]([\s\S]+)$/.exec(String(c));
  if (cy) { setShared("mp.chatSay", { text: cy[1], at: Date.now() }); return; }
  // "chat-attach:<path>[|<path>...]", "chat-paste" and "chat-send:<text>" attach files, paste the clipboard's picture,
  // and send the words with what is attached, as the paperclip, Ctrl+V and Enter do in the chat's composer, so a check
  // can prove attachments in the real window without the pointer (task P4.SS1.SH1.T21).
  const ca = /^chat-(attach|paste|send|type)(?:[:=]([\s\S]*))?$/.exec(String(c));
  if (ca) { setShared("mp.chatFiles", { op: ca[1], arg: ca[2] ?? "", at: Date.now() }); return; }
  // "first-mate-say:<text>": the First Mate conversation opens (as the header button opens it) and the text is sent
  // from it with the screen on show, so a check can prove what arrives without typing into the window (P1.SS2.SH1.T6).
  const fs = /^first-mate-say[:=]([\s\S]+)$/.exec(String(c));
  if (fs) {
    modOf("toolbar", () => import("./toolbar.js")).then((m) => {
      if (m.talkFromHeader(null, { timer: { after: (_ms, f) => f() } }) === "opened") setShared("mp.fmSay", { text: fs[1], at: Date.now() });
    }).catch(() => {});
    return;
  }
  // "assim:<key>[@<tab>]": one Assimilation's page (key fleet:project:id, as the list makes it) on that tab
  // (species:<name>, grilling, spec, tickets), so a check can show a page without the pointer (P8.SS1.SH1.T65).
  const am = /^assim[:=](.+?)(?:@(.+))?$/.exec(String(c));
  if (am) { setShared("mp.view", { kind: "assimilations", id: am[1], ...(am[2] ? { tab: am[2] } : {}), at: Date.now() }); showCenter("mp-view"); return; }
  // "decide:<id>": the Decisions page and the dialog of that open decision or blocked plan task, as its Decide
  // button opens it, so a check can show the dialog without the pointer (P8.SS1.SH1.T52).
  const dm = /^decide[:=](.+)$/.exec(String(c));
  if (dm) {
    setShared("mp.view", { kind: "decisions", at: Date.now() });
    showCenter("mp-view");
    modOf("decisions", () => import("./decisions.js")).then(async (m) => {
      const d = await m.decisionById(dm[1].trim());
      if (d) openForm("decision", { decision: d });
    }).catch(() => {});
    return;
  }
  // "form-submit": the open dialog's submit button (Record decision, Save...) is pressed, as a click presses it
  // (task P8.SS1.SH1.T81: the Decide proof in the real window, where the pointer cannot be driven).
  if (c === "form-submit") { setShared("mp.formCmd", { op: "submit", at: Date.now() }); return; }
  // "dash-act:<project>": the Dashboard with its Activity board showing that project alone, as a click on it
  // shows it; "dash-act:" (no name) shows all projects (P8.SS1.SH1.T69).
  const da = /^dash-act[:=](.*)$/.exec(String(c));
  if (da) { setShared("mp.dashAct", da[1].trim() || null); setShared("mp.view", { kind: "dashboard", at: Date.now() }); showCenter("mp-view"); return; }
  // "artifacts-plan": Artifacts on its first tab, "Plan". The page otherwise opens on the tab it was left on, and the
  // window check's page then showed the map (task P30.SS2.SH1.T14).
  if (c === "artifacts-plan") { setShared("mp.view", { kind: "artifacts", tab: "plan", at: Date.now() }); showCenter("mp-view"); return; }
  const pm = /^plan-map[:=](.+)$/.exec(String(c));
  if (pm) { setShared("mp.view", { kind: "artifacts", tab: "map", plan: pm[1].trim(), at: Date.now() }); showCenter("mp-view"); return; }
  const a = [...ACTIONS, ...VIEWS].find((x) => x.cmd === c);
  if (a) { a.go(); return; }
  if (!runNav(c)) {
    const page = /^go:(.*)$/.exec(String(c));
    if (page) noSuch("page", page[1]); else noSuch("command", c);
  }
}

// ------------------------------------------------------------ open / toggle
// The view beats a heartbeat while it is open; Esc (closed by Herdr) just stops it.
const paletteOpen = () => globalThis.__fvPal && Date.now() - (globalThis.__fvPalAlive ?? 0) < 1500;
function openWith(extra) {
  rememberFocus("palette");
  import("herdr").then((h) => { globalThis.__fvPalAlive = Date.now(); globalThis.__fvPal = h.openOverlay({ mod: "fleet-view", props: { role: "palette", ...extra }, kind: "dialog", frame: "none", width: extra?.mode === "keys" ? 860 : 560, height: PALETTE_H }); }); // the two-column shortcuts sheet needs room for its labels
}
export function openPaletteToggle() {
  if (paletteOpen()) { try { closeOverlay(globalThis.__fvPal); } catch {} globalThis.__fvPal = null; return; }
  openWith({});
}
// Opens the palette in a given state ({ drill: ref } or { mode: "keys" }), replacing an open one.
export function openPaletteWith(extra) {
  if (paletteOpen()) { try { closeOverlay(globalThis.__fvPal); } catch {} globalThis.__fvPal = null; }
  openWith(extra ?? {});
}

// ------------------------------------------------------------ keys
const mac = () => win()?.platform === "macos";
function keyFor(cmd) {
  const want = `fleet-view.${cmd}`;
  try { return keys().find((b) => (b.section === "global" || b.section === "layout:fleet-view" || b.section === "layout:fleet-view-lcars") && b.action === want)?.keys ?? null; } catch { return null; }
}
const keyParts = (k) => (k.endsWith("--") ? [...k.slice(0, -2).split("-"), "-"] : k.split("-"))
  .map((p) => ({ ctrl: mac() ? "⌃" : "Ctrl", cmd: "⌘", shift: mac() ? "⇧" : "Shift", alt: mac() ? "⌥" : "Alt", enter: "↵", up: "↑", down: "↓", left: "←", right: "→" }[p] ?? (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1))));

// Fuzzy: your letters in order; word starts and runs rank higher (same scoring as Herdr's palette).
function fuzzy(q, text) {
  const t = text.toLowerCase();
  let score = 0, at = 0, runN = 0;
  const hits = [];
  for (const ch of q) {
    const i = t.indexOf(ch, at);
    if (i < 0) return null;
    const start = i === 0 || /[\s:.\-_/#]/.test(t[i - 1]);
    runN = i === at && hits.length ? runN + 1 : 0;
    score += 1 + (start ? 6 : 0) + runN * 3 - Math.min(i - at, 6) * 0.3;
    hits.push(i);
    at = i + 1;
  }
  return { score: score - text.length * 0.02, hits };
}

function loadRecent() { try { return JSON.parse(globalThis.localStorage?.getItem("hvPalRecent") ?? "null") ?? shared("mp.palRecent") ?? []; } catch { return shared("mp.palRecent") ?? []; } }
function saveRecent(list) { setShared("mp.palRecent", list); try { globalThis.localStorage?.setItem("hvPalRecent", JSON.stringify(list)); } catch {} }

const ORDER = ["Recent", "Waiting", "Actions", "Views", "Projects", "Agents", "Machines", "Tasks", "Secrets"];
// Input wrapper contexts: D = the highlighted row has actions (→ / Tab drill), B = back is possible (← / ⌫).
const CTX = ["HvPalD", "HvPalB", "HvPalDB"];
const drillable = (e) => Boolean(e && (e.ref || e.children || e.inline));

export class Palette {
  init(cx) {
    this.p = props() ?? {};
    this.query = "";
    this.at = 0;
    this.scroll = 0;
    this.items = [];
    this.read = "reading";
    this.stack = [];      // drill frames: { title, entries, keys?, at, query }
    this.confirm = null;  // id of a danger entry waiting for its second Enter
    this.recent = loadRecent();
    // Opened straight on a sheet / an entity's actions: say what typing does there.
    this.input = InputState.new({ placeholder: this.p.mode === "keys" ? "Filter shortcuts…" : this.p.drill ? "Filter actions…" : "Jump to or do anything…" });
    this.input.on("change", (_e, cx) => { const v = this.input.value(); if (v !== this.query) { this.query = v; this.at = 0; this.scroll = 0; this.confirm = null; cx.notify(); } });
    this.input.on("submit", (_e, cx) => this.go(this.rows()[this.at]?.e, cx));
    this.input.focus();
    cx.timer.after(250, () => this.input.focus());
    globalThis.__fvPal = this.p.overlay ?? globalThis.__fvPal;
    globalThis.__fvPalAlive = Date.now();
    // Heartbeat while this overlay is the open palette; stops itself once it is closed or replaced.
    const beat = cx.timer.every(500, () => {
      if (this.closed || (this.p.overlay && globalThis.__fvPal !== this.p.overlay)) { try { beat.cancel(); } catch {} return; }
      globalThis.__fvPalAlive = Date.now();
    });
    // The Input's own bindings eat ↑ ↓ Enter → ← Tab Backspace before on_key_down (see chat.js @-popup):
    // bindings for our own contexts, installed once and later than the Input's, win. → / ← / Tab / ⌫ are
    // bound only under the wrapper contexts (CTX), which the input row declares only when they apply,
    // so the caret keys keep working in plain typing.
    if (!globalThis.__fvPalKeys2) {
      try {
        const base = [["up", "hv_pal_up"], ["down", "hv_pal_down"], ["pageup", "hv_pal_pgup"], ["pagedown", "hv_pal_pgdn"], ["enter", "hv_pal_go"], ["escape", "hv_pal_close"]];
        const list = [];
        for (const [keystroke, action] of base) {
          list.push({ keystroke, action, context: "HvPalette > Input" }, { keystroke, action, context: "HvPalette" });
          for (const c of CTX) list.push({ keystroke, action, context: `${c} > Input` });
        }
        for (const c of ["HvPalD", "HvPalDB"]) for (const k of ["right", "tab"]) list.push({ keystroke: k, action: "hv_pal_drill", context: `${c} > Input` });
        for (const c of ["HvPalB", "HvPalDB"]) for (const k of ["left", "backspace"]) list.push({ keystroke: k, action: "hv_pal_back", context: `${c} > Input` });
        list.push({ keystroke: "right", action: "hv_pal_drill", context: "HvPalette" }, { keystroke: "left", action: "hv_pal_back", context: "HvPalette" });
        cx.bind_keys(list);
        globalThis.__fvPalKeys2 = true;
      } catch (err) { console.warn("palette: key bindings", err); }
    }
    cx.spawn(async (cx) => {
      if (this.p.mode === "keys") this.pushKeys();
      else if (this.p.drill) await this.drill({ ref: this.p.drill, title: refLabel(this.p.drill) }, cx);
      cx.notify();
      try { this.items = await this.load(); this.read = "read"; } catch { this.read = "failed"; }
      cx.notify();
    });
  }

  // "Nothing matches" only of what was looked through (task P30.SS2.SH3.T5). An entity's actions are their own list.
  noRows(f) {
    if (f && !this.query) return "Loading…";
    if (!f && this.read === "failed") return "Not everything could be read, so what matches is not known.";
    if (!f && this.read === "reading") return "Loading…";
    return `Nothing matches "${this.query}".`;
  }

  close() { this.closed = true; globalThis.__fvPal = null; globalThis.__fvPalAlive = 0; try { closeOverlay(this.p.overlay); } catch {} }

  // A project's agents, each under the side list's name (task P31.SS1.SH1.T4). That list names a running agent by its
  // terminal ("cmd-docs-1"), where the project's own lists may name it by its Task: one line for the two, found by both.
  agentEntries(p, full, agents, on, crew) {
    const rows = [...crew.running, ...crew.asleep, ...crew.ended, ...crew.away.flatMap((m) => m.rows)].filter((r) => r.p?.slug === p.slug);
    const row = new Map();
    for (const r of rows) for (const n of [r.name, ...(r.rows ?? [r.a]).map((x) => x?.name)]) if (n && !row.has(n)) row.set(n, r);
    // The agent the side list opens comes first, so its line is the one kept.
    const opens = (a) => Number(row.get(a.name)?.a?.name === a.name);
    const out = [], listed = new Set();
    for (const a of [...agents].sort((x, y) => opens(y) - opens(x))) {
      const r = row.get(a.name), name = r?.name ?? r?.a?.name ?? a.name, shown = shortAgentName(name);
      if (listed.has(name)) continue;
      listed.add(name);
      this.shown?.set(`${p.slug}:${a.name}`, shown);
      const live = liveAgent(p, a.name);
      out.push({ id: `a:${p.slug}:${a.name}`, group: "Agents", title: shown, sub: on(p.loose ? "loose agent" : p.name), words: [name, a.name, r?.task || a.task, a.role].filter(Boolean).join(" "), agent: { name: a.name, slug: p.slug, live },
        ref: p.loose ? { kind: "loose", slug: p.slug, label: a.name } : { kind: "agent", slug: p.slug, name: a.name },
        go: () => { selectProject(p.slug, p.loose ? "overview" : "agents"); if (!p.loose) setShared("mp.openAgent", { slug: p.slug, name: a.name, at: Date.now() }); showCenter("mp-view"); } });
      const own = isEngineProject(p);
      if (!p.loose && full && (own || live || full.fm)) out.push(live
        ? { id: `stop:${p.slug}:${a.name}`, group: "Actions", title: `Stop agent ${shown}`, sub: on(p.name), icon: "square", words: `kill ${name}`, go: () => pressStop(full, a.name, live) }
        : !own ? { id: `start:${p.slug}:${a.name}`, group: "Actions", title: `Ask firstmate to start ${shown}`, sub: `${on(p.name)} · a start request firstmate reads`, icon: "play", words: `run launch start request ${name}`, go: () => askFirstmateStart(full, a, "chose Start in the command palette") }
        : { id: `start:${p.slug}:${a.name}`, group: "Actions", title: `Start agent ${shown}`, sub: on(p.name), icon: "play", words: `run launch ${name}`, go: () => startAgent(full, a) });
    }
    return out;
  }

  // Everything you can jump to: views, projects, their agents and open tasks, machines, secrets.
  // Each entity carries a ref: → shows its actions (actions.js).
  async load() {
    const out = [];
    const projects = await listAllProjects();
    // Who runs in which terminal, as the side list has it.
    const crew = crewNow(projects);
    this.shown = new Map();
    for (const raw of projects) {
      if (isWatcherProject(raw)) continue;
      const p = { ...raw, agents: (raw.agents ?? []).filter((a) => !isWatcher(a)) };
      // A project on another machine names it: FleetCommand on the Mac and on the PC were two rows alike (P1.SS2.SH1.T11).
      const on = (text) => [text, p.local === false ? p.fleetLabel || p.fleetName || p.fleet : null].filter(Boolean).join(" · ");
      if (!p.loose) out.push({ id: `p:${p.slug}`, group: "Projects", title: p.name, sub: on(agentsText(p)), tile: { name: p.name, color: p.color }, ref: { kind: "project", slug: p.slug, label: p.name },
        go: () => { selectProject(p.slug, "overview"); showCenter("mp-view"); } });
      const full = await loadProject(p.slug);
      out.push(...this.agentEntries(p, full, (full?.agents ?? p.agents ?? []).filter((x) => !isWatcher(x)), on, crew));
      for (const x of full?.tasks ?? []) {
        if (x.status === "done") continue;
        out.push({ id: `t:${p.slug}:${x.id}`, group: "Tasks", title: `#${x.id} ${x.title}`, sub: `${on(p.name)} · ${TASK_EN[x.status] ?? x.status}`, icon: "check-square", words: x.agent ?? "",
          ref: { kind: "task", slug: p.slug, id: x.id },
          go: () => { selectProject(p.slug, "tasks"); modOf("taskpanel", () => import("./taskpanel.js")).then((m) => m.openTaskPanel(p.slug, x.id)); showCenter("mp-view"); } });
      }
    }
    for (const m of await loadMachines()) out.push({ id: `m:${m.name}`, group: "Machines", title: m.name, sub: `${m.user ?? ""}@${m.host ?? ""}`, tile: { name: m.name, kind: "vm" }, ref: { kind: "machine", name: m.name },
      go: () => { openVm(m.name); showCenter("mp-view"); } });
    for (const s of await loadSecrets().catch(() => [])) out.push({ id: `s:${s.name}`, group: "Secrets", title: s.name, sub: s.projects?.length ? `${s.projects.length} project${s.projects.length === 1 ? "" : "s"}` : "not shared",
      icon: "key", words: `${s.kind ?? ""} ${s.host ?? ""} secret token`, ref: { kind: "secret", name: s.name }, go: () => { openSecrets(); showCenter("mp-view"); } });
    return out;
  }

  // Static entries + waiting agents, recomputed each render (labels and keys stay live).
  entries() {
    const base = [
      ...(shared("mp.waiting") ?? []).map((w) => ({ id: `w:${w.k}`, group: "Waiting", title: this.shown?.get(`${w.slug}:${w.name}`) ?? shortAgentName(w.name), words: w.name, sub: `${w.project} · ${w.why === "blocked" ? "waiting for input" : w.why === "approval" ? "needs approval" : "asks you"}`, agent: { name: w.name, live: { status: "blocked" } }, go: () => openWaiting(w), noRecent: true })),
      ...ACTIONS.map((a) => ({ id: `c:${a.cmd}`, group: "Actions", title: typeof a.title === "function" ? a.title() : a.title, icon: a.icon, words: a.words, key: keyFor(a.cmd), go: a.go, inline: a.inline })),
      ...VIEWS.map((a) => ({ id: `v:${a.cmd}`, group: "Views", title: a.title, icon: a.icon, words: a.words, key: a.key ?? keyFor(a.cmd), go: a.go })),
    ];
    return [...base, ...this.items];
  }

  frame() { return this.stack[this.stack.length - 1] ?? null; }

  rows() {
    const f = this.frame();
    if (f?.keys) return [];
    const all = f ? f.entries : this.entries();
    const q = this.query.trim().toLowerCase().replace(/\s+/g, "");
    if (f) {
      if (!q) return all.map((e) => ({ e }));
      return all.map((e) => { const m = fuzzy(q, e.title) ?? (fuzzy(q, `${e.title} ${e.sub ?? ""}`) && { score: 0, hits: [] }); return m && { e, score: m.score, hits: m.hits }; })
        .filter(Boolean).sort((a, b) => b.score - a.score);
    }
    if (!q) {
      const recent = this.recent.map((id) => all.find((e) => e.id === id)).filter(Boolean).slice(0, 5);
      const rest = all.filter((e) => !recent.includes(e) && !(e.group === "Actions" && /^(start|stop):/.test(e.id)));
      return [...recent.map((e) => ({ e, head: "Recent" })), ...ORDER.slice(1).flatMap((g) => rest.filter((e) => e.group === g).map((e) => ({ e, head: g })))];
    }
    const rank = (e) => { const i = this.recent.indexOf(e.id); return i < 0 ? 99 : i; };
    return all
      .map((e) => {
        const title = fuzzy(q, e.title);
        const more = fuzzy(q, `${e.group} ${e.title} ${e.sub ?? ""} ${e.words ?? ""}`);
        const best = title ?? (more && { score: more.score - 4, hits: [] });
        return best && { e, score: best.score + (rank(e) < 99 ? 4 - rank(e) * 0.2 : 0), hits: best.hits };
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score || rank(a.e) - rank(b.e))
      .slice(0, 60);
  }

  // ------------------------------------------------------------ drill-in
  push(fr) {
    this.stack.push({ ...fr, at: this.at, query: this.query });
    this.query = ""; this.input.set_value("");
    this.at = 0; this.scroll = 0; this.confirm = null;
  }
  pushKeys() { this.push({ title: "Keyboard shortcuts", keys: true, entries: [] }); }
  async drill(e, cx) {
    if (!drillable(e) || this.drilling) return;
    if (e.inline === "keys") { this.pushKeys(); cx?.notify(); return; }
    this.drilling = true;
    try {
      const fr = e.children ? await e.children() : await actionsFor(e.ref);
      const entries = (fr?.items ?? []).map((it) => ({ id: `x:${it.id}`, group: fr.title, title: it.title, sub: it.sub, icon: it.icon, tile: it.tile, go: it.go,
        children: it.children, danger: it.danger, on: it.on, noRecent: true }));
      if (!entries.length) entries.push({ id: "x:none", title: "No actions", sub: "", icon: "x", go: null, noRecent: true });
      this.push({ title: e.agent ? e.title : fr?.title || e.title, entries, parent: e });
    } finally { this.drilling = false; }
    cx?.notify();
  }
  back(cx) {
    const f = this.stack.pop();
    if (!f) return;
    this.query = f.query ?? ""; this.input.set_value(this.query);
    this.at = f.at ?? 0; this.confirm = null;
    cx.notify();
  }
  // Esc: one level back; opened on a row's actions (→ in a list) or on the shortcuts sheet, Esc at that level closes.
  escape(cx) { if (this.stack.length > ((this.p.drill || this.p.mode) ? 1 : 0)) this.back(cx); else this.close(); }

  go(e, cx) {
    if (!e || Date.now() - (this.wentAt ?? 0) < 250) return;
    if (this.frame()?.keys) return;
    // An entry that only has sub-options (Risk level ▸): Enter opens them.
    if (!e.go && (e.children || e.inline)) { cx?.spawn(async (cx) => this.drill(e, cx)); return; }
    // Enter on "Keyboard shortcuts": reopen as the wide sheet (→ still drills in place).
    if (e.inline === "keys") { openPaletteWith({ mode: "keys" }); return; }
    if (!e.go) return;
    if (e.danger && this.confirm !== e.id) { this.confirm = e.id; cx?.notify(); return; }
    this.wentAt = Date.now();
    if (!e.noRecent) { this.recent = [e.id, ...this.recent.filter((r) => r !== e.id)].slice(0, 20); saveRecent(this.recent); }
    this.close();
    try { const r = e.go(); if (r?.catch) r.catch((err) => console.warn("palette:", err)); } catch (err) { console.warn("palette:", err); }
  }

  move(d, cx) {
    const n = this.rows().length;
    this.at = Math.max(0, Math.min(n - 1, this.at + d));
    this.confirm = null;
    cx.notify();
  }

  titleEl(t, text, hits, on, color) {
    if (!hits?.length) return div().truncate().text_color(color ?? (on ? t.foreground : t.muted)).child(text);
    const parts = [];
    let cur = "", lit = false;
    [...text].forEach((ch, i) => { const h = hits.includes(i); if (h !== lit && cur) { parts.push([cur, lit]); cur = ""; } lit = h; cur += ch; });
    if (cur) parts.push([cur, lit]);
    return h_flex().min_w(0).overflow_hidden().children(parts.map(([s, h]) => div().flex_none().text_color(h ? t.accent : on ? t.foreground : t.muted).when(h, (d) => d.font_semibold()).child(s.replace(/ /g, " "))));
  }

  lead(t, e) {
    if (e.agent) {
      const waiting = e.agent.live?.status === "blocked" || (shared("mp.waiting") ?? []).some((w) => w.name === e.agent.name && (e.agent.slug == null || w.slug == null || w.slug === e.agent.slug));
      return h_flex().relative().flex_none().size(18).rounded_full().items_center().justify_center().bg(e.agent.live ? colorFor(`agent:${e.agent.name}`) : "#3a3f47")
        .map(waitRing(18, waiting)).child(iconEl("bot", "#ffffff", 10));
    }
    if (e.tile) return tile(e.tile.name, { kind: e.tile.kind ?? "project", size: 18, color: e.tile.color, radius: 5 });
    return h_flex().flex_none().size(18).items_center().justify_center().child(iconEl(e.icon ?? "chevron-right", e.danger ? BAD : t.dim, 13));
  }

  // The keyboard shortcuts sheet: two compact columns (filtered by the input).
  keysBody(t) {
    const q = this.query.trim().toLowerCase();
    const groups = SHORTCUTS.map(([g, list]) => [g, list.filter(([k, label]) => !q || `${g} ${k} ${label}`.toLowerCase().includes(q))]).filter(([, l]) => l.length);
    const block = ([g, list]) => v_flex().gap(2).pb(8)
      .child(div().h(20).text_size(T.text.xs).font_medium().text_color(t.dim).child(g))
      .children(list.map(([k, label], i) => h_flex().id(`hv-pal-k-${g}-${i}`).h(22).gap(8).items_center().tooltip(`${k}  ${label}`)
        .child(div().w(104).flex_none().truncate().text_size(T.text.xs).font_medium().text_color(t.foreground).child(k))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(label))));
    // Balance the columns by line count.
    const size = (x) => x[1].length + 1;
    const total = groups.reduce((s, x) => s + size(x), 0);
    const left = [], right = [];
    let n = 0;
    for (const g of groups) { (n < total / 2 ? left : right).push(g); n += size(g); }
    return h_flex().id("hv-pal-keys").flex_none().h(LIST_H).px(12).gap(16).items_start().overflow_y_scrollbar()
      .child(v_flex().flex_1().min_w(0).children(left.map(block)))
      .child(v_flex().flex_1().min_w(0).children(right.map(block)))
      .when(!groups.length, (el) => el.child(div().text_size(T.text.sm).text_color(t.dim).child(`Nothing matches "${this.query}".`)));
  }

  render(cx) {
    const t = theme();
    const f = this.frame();
    const rows = this.rows();
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const grouped = !f && !this.query.trim();
    // Fixed-height model (as Herdr's palette): each row/heading at a known y; scroll keeps the selection in view.
    const tops = [];
    let y = 0;
    rows.forEach((r, i) => {
      const head = grouped && (i === 0 || r.head !== rows[i - 1].head);
      tops.push({ head, title: y, row: y + (head ? HEAD_H : 0) });
      y += (head ? HEAD_H : 0) + ROW_H;
    });
    this.maxScroll = Math.max(0, y - LIST_H);
    const sel = tops[this.at];
    if (sel) {
      const from = sel.head ? sel.title : sel.row;
      if (from < this.scroll) this.scroll = from;
      if (sel.row + ROW_H > this.scroll + LIST_H) this.scroll = sel.row + ROW_H - LIST_H;
    }
    this.scroll = Math.max(0, Math.min(this.scroll, this.maxScroll));
    const place = (el, a, b) => el.absolute().left(0).right(0).top(a - this.scroll).h(b - a);
    const visible = (a, b) => b > this.scroll && a < this.scroll + LIST_H;
    const chip = (p) => h_flex().flex_none().px(4).h(18).items_center().rounded(T.r.chip).border_1().border_color(t.border).bg(t.raised ?? t.background).text_size(T.text.xs).text_color(t.dim).child(p);
    const list = [];
    rows.forEach((r, i) => {
      const { head, title, row } = tops[i];
      if (head && visible(title, row)) list.push(place(h_flex(), title, row).px(12).pb(4).items_end().text_size(T.text.xs).font_medium().text_color(t.dim).child(r.head));
      if (!visible(row, row + ROW_H)) return;
      const on = i === this.at;
      const e = r.e;
      const sure = this.confirm === e.id;
      const canDrill = drillable(e);
      list.push(place(h_flex(), row, row + ROW_H).id(`hvpl-${i}`).mx(4).px(8).gap(8).items_center().rounded(T.r.ctrl).cursor_pointer()
        .bg(on ? (sure ? `${BAD}22` : t.selected) : clear).hover((s) => s.bg(on ? (sure ? `${BAD}22` : t.selected) : t.hover))
        .on_click((_e, cx) => { if (this.at !== i && e.danger) { this.at = i; } this.go(e, cx); })
        .child(this.lead(t, e))
        .child(h_flex().flex_1().min_w(0).gap(8).items_center().text_size(T.text.base)
          .child(div().flex_shrink(1).min_w(0).child(sure
            ? div().truncate().text_color(BAD).font_medium().child(`Press Enter again: ${e.title.toLowerCase()}`)
            : this.titleEl(t, e.title, r.hits, on, e.danger && on ? BAD : null)))
          .when(Boolean(e.sub) && !sure, (el) => el.child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(e.sub))))
        .when(Boolean(e.on), (el) => el.child(iconEl("check", t.accent, 13)))
        .when(!grouped && !f, (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(e.group)))
        .when(Boolean(e.key) && !(on && canDrill), (el) => el.child(h_flex().flex_none().gap(2).children(keyParts(e.key).map(chip))))
        // Raycast-style hint: this row has more (→ actions / → options).
        // A click on it drills in, as → does (task P8.SS1.SH1.T10: clicking "→ actions" opened the item instead).
        .when(canDrill && on, (el) => el.child(h_flex().id(`hvpl-drill-${i}`).flex_none().gap(4).items_center().px(4).rounded(T.r.ctrl)
          .text_size(T.text.xs).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); cx.spawn(async (cx) => this.drill(e, cx)); })
          .child(chip("→")).child(div().child(e.ref ? "actions" : e.inline ? "open" : "options"))))
        .when(canDrill && !on && !e.ref, (el) => el.child(iconEl("chevron-right", t.dim, 12))));
    });
    const waitKey = keyFor("waiting");
    const nWait = (shared("mp.waiting") ?? []).length;
    const cur = rows[this.at]?.e;
    const back = this.stack.length > 0 && !this.query;
    const ctx = drillable(cur) && !f?.keys ? (back ? "HvPalDB" : "HvPalD") : back ? "HvPalB" : null;
    // Breadcrumb: "web-frontend-01 ›" per drill level (Raycast/Linear: the item you act on stays visible).
    const crumbs = this.stack.map((s) => s.title);
    const inputRow = h_flex().flex_none().h(36).px(10).gap(8).items_center().rounded(T.r.panel).bg(t.background).border_1().border_color(t.accent)
      .when(Boolean(ctx), (el) => el.key_context(ctx))
      .child(iconEl(f ? "chevron-left" : "search", t.dim, 14))
      .children(crumbs.map((c, i) => h_flex().id(`hv-pal-crumb-${i}`).flex_none().max_w(170).h(22).px(6).gap(4).items_center().rounded(T.r.chip).bg(t.raised ?? t.hover).cursor_pointer()
        .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { while (this.stack.length > i + 2) this.stack.pop(); if (this.stack.length > i + 1) this.back(cx); })
        .child(div().min_w(0).truncate().text_size(T.text.xs).font_medium().text_color(t.foreground).child(c)).child(div().text_size(T.text.xs).text_color(t.dim).child("›"))))
      .child(Input.new(this.input).flex_1().h_full().text_size(T.text.base).text_color(t.foreground))
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(f ? "Esc back" : "Esc"));
    const footer = h_flex().flex_none().h(24).px(6).gap(12).items_center().border_t_1().border_color(t.border).text_size(T.text.xs).text_color(t.dim)
      .child(div().child("↑↓ move"))
      .child(div().child(f?.keys ? "type to filter" : "↵ open"))
      .when(!f?.keys, (el) => el.child(div().child("→ actions")))
      .when(this.stack.length > 0, (el) => el.child(div().child("← back")))
      .child(div().child("esc close"))
      .child(div().flex_1())
      .when(!f && nWait > 0, (el) => el.child(h_flex().gap(4).items_center()
        .child(div().size(T.dot).rounded_full().bg(WARN))
        .child(div().text_color(WARN).child(`${nWait} waiting`))
        .when(Boolean(waitKey), (el) => el.child(div().child(`· ${keyParts(waitKey).join(" ")} to jump`)))))
      .when(!f && !nWait, (el) => el.child(div().child("Ctrl / shortcuts")));
    return v_flex().id("hv-palette").key_context("HvPalette").size_full().p(8).gap(6).bg(t.popover ?? t.surface).rounded(T.r.dialog + 2).border_1().border_color(t.border)
      .on_action("hv_pal_up", (_e, cx) => this.move(-1, cx))
      .on_action("hv_pal_down", (_e, cx) => this.move(1, cx))
      .on_action("hv_pal_pgup", (_e, cx) => this.move(-SHOWN, cx))
      .on_action("hv_pal_pgdn", (_e, cx) => this.move(SHOWN, cx))
      .on_action("hv_pal_go", (_e, cx) => this.go(this.rows()[this.at]?.e, cx))
      .on_action("hv_pal_drill", (_e, cx) => { const e = this.rows()[this.at]?.e; cx.spawn(async (cx) => this.drill(e, cx)); })
      .on_action("hv_pal_back", (_e, cx) => { if (!this.query) this.back(cx); })
      .on_action("hv_pal_close", (_e, cx) => this.escape(cx))
      .on_key_down((e, cx) => {
        const k = e.key;
        if (k === "escape") { this.escape(cx); cx.stop_propagation(); return; }
        if (k === "down") this.move(1, cx); else if (k === "up") this.move(-1, cx); else return;
        cx.stop_propagation();
      })
      .child(inputRow)
      .child(f?.keys
        ? this.keysBody(t)
        : rows.length
          ? div().id("hv-palette-rows").relative().flex_none().h(LIST_H).overflow_hidden()
            .on_scroll_wheel((e, cx) => {
              this.scroll = Math.max(0, Math.min(this.scroll - e.delta.y, this.maxScroll));
              while (this.at < rows.length - 1 && (tops[this.at].head ? tops[this.at].title : tops[this.at].row) < this.scroll) this.at++;
              while (this.at > 0 && tops[this.at].row + ROW_H > this.scroll + LIST_H) this.at--;
              cx.notify();
            })
            .children(list)
          : div().flex_none().h(LIST_H).px(12).py(8).text_size(T.text.sm).text_color(t.dim).child(this.noRows(f)))
      // Footer: the keys of the palette itself, and one tip (Superhuman: teach the shortcut).
      .child(footer);
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./palette.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("palette", SELF_MOD);
