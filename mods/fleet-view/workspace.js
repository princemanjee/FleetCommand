// Center of the app: project workspace (Overview, Agents, Tasks, Epics, Machines, Activity, Settings),
// the machine view, Tokens & Access and global Settings. shared("mp.view") decides which.
import { cardHead as cardHeader, emptyLine, skeleton, relTime, relShort, kbd, section } from "./ide.js";
import { T } from "./tokens.js";
import { firstMateBanner, watcherBanner } from "./watcherdown.js";
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { theme, run, hc, shared, setShared, settings } from "herdr";
import { DEMO_USAGE } from "./demo.js";
import { moneyStrip } from "./spendview.js";
import { liveNews, projectsNews, rowsNews, pause,
  view, centerShown, restoreCenter, openTab, openVm, showCenter, loadProject, loadEvents, loadMachines, loadSecrets, loadSecretUses, listAllProjects, listProjects, windowHidden, refreshPaused, storePaused, watchData, claimJob, repeat,
  demo, fmtTok, usageTotal, loadUsageByEngine, agentUsageFrom, liveAgent, currentTask, nextTask, startAgent, projectSpace, selectProject, openSsh, hp, toast, vmStats, vmHealth, icon,
  agentAvatar, tile, grid, gridCols, iconEl, iconButton, button, meter, pill, card, empty, tabsBar,
  stateText, TASK_EN, TASK_COLOR, PRIO, OK, WARN, BAD, INFO, statusColor, colorFor, fmtTime, fmtDate, ago, pct, clear,
  splitRow, sideCol, openMailbox, measure, scrollY, popFocus, restoreFocus, leadOf,
  isEngineProject, projectKind, engineRefusal, setLocalAttach, stopAgentTerminal, stopTreeSaid, agentStopping, saidStopped, stoppingButton, showAgentTerminal, hcAddress, fmRefresh,
  askFirstmateStart, reqTime,
  agentMachine, machineChip, tagChips, engineHas, fleetctlBanner, liveDownBanner, isLocalFleet, canonicalProjectView, sameView, shownPath,
  keepLists, keptLists,
  liveUsable, liveNewest, cachedSpacedock, planDone, planHolds, planNumber, planOld, planPartText, planStopped, livePageWait, livePageRead, livePageReady, pageWaitWhy, liveRetry, WAIT_SAID_MS, liveKnown, liveMachineRows, machinesNow, firstMateTerminal,listAllProjectsLive, livePaged, crewOfProject, planSlugOf, isFirstMateSpace, everyPageRead, chatUnread, } from "./lib.js";
import { readState, stateText as readText } from "./readstate.js";
import { spark, buckets } from "./charts.js";
import { openForm, accessEditor, accessArgs, switchEl, RISKS, riskOf, riskSeg } from "./form.js";
import { vmView, machinesOverview, msInput, degradedReason } from "./vmview.js";
import { servicesOverview } from "./servicesview.js";
import { loadSecretRequests } from "./secretrequests.js";
import { secretsView, settingsView, runSecretCommand, takeSecretCommand } from "./secrets.js";
import { hideAll as hideShownSecrets } from "./secretreveal.js";
import { clipboardView, loadClips, changeClips, rememberCx } from "./clipboard.js";
import { artifactsView, loadArtifacts, planTree } from "./artifacts.js";
import { decisionsView, loadDecisions, decisionsReread, decisionsWaiting, waitingRows } from "./decisions.js";
import { machKey } from "./crew.js";
import { shipslogView, loadShipsLog, shipslogInput, shipslogRepair, shipslogDraw } from "./shipslog.js";
import { assimilationsView, loadAssimilations, loadAssimilation, loadGrilling, assimRead, assimDraw, primeOwn as primeAssimilations } from "./assimilationsview.js";
import { bugsView, loadBugs, bugsDraw } from "./bugsview.js";
import { templatesView } from "./templatesview.js";
import { limitsView } from "./limitsview.js";
import { mailboxView, mailboxRead, readLocalState } from "./mailbox.js";
import { boardColumnsOf, boardFacts, byCompleted, byPick, QUICK_TASKS, TASK_COLS, dayTasks, waitsIn } from "./counts.js";
import { taskTally, sameLines, readyLines, compareTasks, idQuery, matchesId, isPlanet, answeredLater, isMarkedDone, waitsOnYou } from "./counts.js";
import { oneLine } from "./answershape.js";
import { spendView, spendRead } from "./spendview.js";
import { dashboardView, dashKey } from "./dashboard.js";
import { projectsView, planGateLine } from "./projectsview.js";
import { projectIntake } from "./projectintake.js";
import { projectPrivacyLine } from "./projectprivacyline.js";
import { mapView, mapKey, mapRead } from "./mapview.js";
import { topologyView, topologyRead } from "./topologyview.js";
import { tasksView, ticketKeys, ticketMenu, ticketSeeSplit } from "./tasksview.js";
import { startActivity, actCurrent, actItems, actUsage, actHasData, actTokens, activityError } from "./activity.js";
import { usageCard as actUsageCard, KIND, isFirstMate, namesOfAgent, shownTags, firstMatePage } from "./activityview.js";
import { mateKnown, NOT_KNOWN } from "./agentview.js";
import { markManualStop, resetRestarts, supervisorStatusOf } from "./supervisor.js";
import { openTaskPanel, taskPanelOpen, closeTaskPanel, isEpic, epicKids, epicPlanLabel } from "./taskpanel.js";
import { openActions } from "./actions.js";
import { agentsTab, agentsSummary, agentFacts, agentMachineAccess, saveAgentAccess, flipAccess, takeAccessCommand } from "./agentsview.js";
import { openAgentPage, tabsOf } from "./toolbar.js";
import { planTab, planLastView, openInPlan, planHeld, planMissing, planInParts, planByParts, partsOfPlan } from "./planview.js";
import { landTick } from "./landpress.js";
import { readDrafts, planSaved, labelsFor } from "./planeditview.js";
import { planCtx, inMyOrder } from "./planedit.js";
import { levelNames, plural } from "./planmodel.js";
import { readyActivity, activitySection, activityView, pinnedStale, projectRuns, runList, openProjectActivity, whyNotRead } from "./projectactivity.js";
import { drawNews, noteLater, numberOf } from "./drawpace.js";
import { startDailyReport } from "./dailyreport.js";
import { prsView, prsLoaded, loadPrs } from "./prs.js";
import { boardTab } from "./boardview.js";
import { straySummary } from "./copies.js";
import { VirtualListScrollHandle, Popover } from "gpui-base";

/** When this window's script began. */
const OPENED_AT = (globalThis.__fvOpenedAt ??= Date.now());
const COLS = TASK_COLS;
const COL_SHOW = 6;   // board: cards per column before "+N more"
// Greedy word wrap to `cpl` characters per line; more than two lines: the second ends with "…".
function clamp2(text, cpl) {
  const s = String(text ?? ""); cpl = Math.max(8, cpl | 0);
  if (s.length <= cpl) return s;
  const lines = [""];
  for (const w of s.split(/\s+/)) {
    const cur = lines[lines.length - 1];
    if (!cur) lines[lines.length - 1] = w;
    else if (cur.length + 1 + w.length <= cpl) lines[lines.length - 1] = `${cur} ${w}`;
    else lines.push(w);
  }
  if (lines.length <= 2 && lines.every((l) => l.length <= cpl)) return s;
  let second = lines.slice(1).join(" ");
  if (lines[0].length > cpl) { second = lines[0].slice(cpl) + " " + second; lines[0] = lines[0].slice(0, cpl); }
  return `${lines[0]} ${second.slice(0, cpl - 1).trimEnd()}…`;
}

// Keyboard state lives outside the instance (focus handles and row closures can't be carried over by
// Herdr's in-place reload, which keeps instance fields): one entry per copy, rebuilt lazily.
const KBS = new WeakMap();
// What an agent's page says of its agent (task P30.SS2.SH2.T1): "Stopped", "Ended" and "No task in progress" only once the crew and its
// project's plan were read; a page opened before said them of an agent at work.
const READING_AGENT = "Reading what this agent does…";
const agentsRead = () => demo() || everyPageRead();
const agentWord = (p, a, live) => (live || agentsRead() ? stateText(p, a, live) : "Reading…");
/**
 * Whether a round over this computer's session logs ended (activity.js), whatever it found. A change of look clears the
 * round's error and the next round comes a minute later, so a round that began and is not running counts too.
 */
const logsRead = () => { const x = globalThis.__fvActivity; return Boolean(x?.polls || x?.err || (x?.startAt && !x.busy)); };
/** Why the session logs are not known, or "" once a round worked. */
export const logsWhy = () => (activityError() ? whyNotRead(activityError()) : logsRead() && !globalThis.__fvActivity.polls ? "the last try failed, it is tried again" : "");
/** For an agent at work with no Task found: its own record may name one the plan here does not hold yet. */
const agentNoTask = (p, a) => readText(readState({ done: agentsRead() && planHolds(p) !== null, n: a?.task != null ? 1 : 0 }), { what: "its Task", none: "No task in progress." }) ?? `Task ${a.task}: not in the plan read here.`;
const K = (o) => { let s = KBS.get(o); if (!s) KBS.set(o, (s = {})); return s; };
// Task P30.SS1.SH1.T93: what the Overview says under "Needs you". `waits` holds the `prompts` among the decisions.
export function needsSub(waits, prompts, needs) {
  const say = (n, word) => (n > 0 ? `${n} ${word}${n === 1 ? "" : "s"}` : "");
  return [say(waits - prompts, "decision"), say(prompts, "permission prompt")].filter(Boolean).join(" · ") || (needs ? "open mailbox" : null);
}
// A machine whose figures were not read is written as a fault only when it is not Online, Reachable or being checked (T93).
export const machineFault = (st, label) => Boolean(st && !st.ok && !["Online", "Reachable", "Checking"].includes(label));
// The First Mate's space with no page to show, once its read ended: it stood as an empty loading page (T93).
export const firstMateNote = (slug, loaded) => (loaded && isFirstMateSpace(slug)
  ? "No agent of the First Mate's space is listed in this window. The chat is the First Mate's conversation." : null);

// Views with their own search field (Ctrl+F / "/" focus it; elsewhere the sidebar search).
export const hasViewSearch = (v) => v.kind === "project" && v.tab === "tasks";

// What is said of a machine under its name on a project's Machines page: whole, wrapped (task P30.SS2.SH3.T3).
export const machineSub = (t, sub, fault) => div().text_size(T.text.xs).line_height(`${T.lh.xs}px`).text_color(fault ? BAD : t.muted).whitespace_normal().child(sub);

const TURNS = new Map();
/** Runs `work` once the one before it of the same name is over, however that ended. */
export function afterLast(name, work) {
  const run = (TURNS.get(name) ?? Promise.resolve()).then(work);
  TURNS.set(name, run.catch(() => {}));
  return run;
}
const autoRestartOn = (p, a) => (p.loose ? a.autorestart === true : a.autorestart !== false);
/** The switch turns what is set now, not what was drawn: a fast double press counted as one (task P30.SS2.SH1.T11). */
export const autoRestartSwitch = (t, p, a, save) => switchEl(t, "mp-ag-auto-sw", autoRestartOn(p, a), (cx) => {
  if (!isEngineProject(p)) { toast("Auto-restart: not available here", engineRefusal(p, p.name), "info"); return; }
  a.autorestart = !autoRestartOn(p, a);
  save(cx, a.autorestart);
  cx.notify();
});

const NEWS_KNOWN = ["project", "dashboard", "tasks-page", "map", "projects-page", "machines", "vm"];
// The pages whose own module reads for them: after the view's read each says whether it draws (task P32.SS1.SH2.T41).
const OWN_READS = { decisions: (cx) => decisionsReread(cx), mailbox: (cx) => mailboxRead(cx), topology: (cx) => topologyRead(cx), spend: (cx) => spendRead(cx), shipslog: (cx) => shipslogDraw(cx), bugs: (cx) => bugsDraw(cx), assimilations: (cx) => assimDraw(cx) };
export class Workspace {
  init(cx) {
    this.taskSearchState(); // input state must be created outside render
    try { msInput(this); } catch {} // the Machines search field, same reason
    try { shipslogInput(this); } catch {} // the Ship's Log reply field and scroll handle, same reason
    this.project = null;
    this.events = [];
    this.machines = [];
    this.secrets = [];
    this.uses = [];
    this.requests = [];
    this.projects = [];
    this.taskMode = "kanban";
    this.taskFilter = null;
    this.activityType = "all";
    this.limit = 200;
    this.confirm = null;
    this.vmSel = null;
    this.width = 1000;
    this.usage = {};
    // Keyboard: one focus handle for the whole center view (made here: cx.focus_handle() throws in render).
    // Lists register their rows while rendering (navMark); j/k ↑/↓ move, Enter opens, → shows the row's actions.
    K(this).fh = cx.focus_handle();
    this.navClear();
    K(this).navSel = {};
    this.focusAt = shared("mp.focus")?.at;
    // Task 163: a layout that was just built shows its file's page; the terminal that was on screen stays on screen.
    restoreCenter();
    watchData(cx, (cx) => this.reload(cx, true), 4000, "view", () => centerShown() === "mp-view");
    startActivity(cx, () => this.projects); // session-log timeline + tokens per day (activity.js)
    repeat(cx, 5 * 60 * 1000, (cx) => { if (!storePaused()) this.loadUsage(cx, true); }, claimJob("view.usage")); // plan task 159: an unfocused window still reads, every 5 min
    // Project Activity (full view): the list's scroll handle and the pinned day header (re-render when the
    // top row moved into another day); the daily Mailbox report (dailyreport.js, once per day).
    this.agentPickState();
    try { this.paScroll = VirtualListScrollHandle.new(); } catch {}
    // The Plan page's open Task follows its landing (task P30.SS2.SH5.T14).
    repeat(cx, 3000, (cx) => { const v = view(); if (v.kind === "project" && v.tab === "plan") landTick("plan", cx, (cx) => cx.notify()); }, claimJob("view.land"));
    repeat(cx, 250, (cx) => { const v = view(); if (v.kind === "project" && v.tab === "activity" && pinnedStale()) cx.notify(); }, claimJob("view.pinned"));
    repeat(cx, 500, (cx) => { const v = view(); if (v.kind === "project" && v.tab === "prs" && v.slug && this.project?.slug === v.slug && !prsLoaded(v.slug)) { loadPrs(cx, this.project); cx.notify(); } }, claimJob("view.prs"));
    // The Map in Artifacts (T101) and the plan's rows (P30.SS2.SH2.T3) are drawn near the part on screen; one who scrolled on gets
    // the next.
    try { this.pageScroll = ScrollHandle.new(); } catch {}
    this.bandFollowed = true; // a view kept over a reload of this file has no such look, and draws all (planeditview.js drawnPart)
    repeat(cx, 100, (cx) => {
      if (this.bandDrawn == null) return;
      const b = this.pageBand();
      if (b && Math.abs(b.top - this.bandDrawn) > (this.bandStep ?? 200)) cx.notify();
    }, claimJob("view.band"));
    startDailyReport(cx);
  }
  /**
   * The part of the page's scroll on screen, { top, bottom } in the page's own pixels; null when that is not known. The handle
   * gives the page's pixels already: at a zoom of 1.2, 8864 down and 1019 high was the end of a page of 9883 (28 Dec).
   */
  pageBand() {
    try {
      // Not laid out yet (the page's first draw): the window's height, which is never less than the page's part of it.
      const high = this.pageScroll.viewport_size().height || (this.height ?? 0) / Math.min(1, settings().zoom || 1), top = this.pageScroll.offset().y;
      return high > 0 ? { top, bottom: top + high } : null;
    } catch { return null; } // no handle, or one that was released
  }
  // The page's own scroll. Followed on every page, for all of them share it: one that was followed on some pages only stood in two
  // places, and a page opened where the reader had left another one.
  pageArea(body) {
    // The ends a scroll command reveals. Each is the page's padding at that end, so that revealing it shows the very end
    // (as padding of the area it stayed out of sight); the one-sided margin takes the gap back.
    const topSentinel = div().h(16).flex_none().mb(-16).id("mp-page-scroll-top");
    const bottomSentinel = div().h(24).flex_none().mt(-16).id("mp-page-scroll-bottom");

    // Build the area with sentinels: top sentinel, page body, bottom sentinel
    let area = v_flex().relative().px(24).gap(16)
      .child(topSentinel)
      .child(body)
      .child(bottomSentinel);
    
    // Handle scroll commands if they exist and are different from the last one done
    const scrollCmd = shared("mp.pageScroll");
    // n is the command's time: a new workspace (after a look switch) has done none, and an old one is not run again.
    if (scrollCmd && this.pageScroll && scrollCmd.n !== this.pageScrollDone && Date.now() - scrollCmd.n < 5000) {
      try {
        if (scrollCmd.dir === "page:top") {
          // Scroll to top: scroll_to_item(0)
          this.pageScroll.scroll_to_item(0);
          this.pageScrollDone = scrollCmd.n;
        } else if (scrollCmd.dir === "page:bottom") {
          // Scroll to bottom: scroll_to_item(2) - index 0 is top sentinel, index 1 is body, index 2 is bottom sentinel
          this.pageScroll.scroll_to_item(2);
          this.pageScrollDone = scrollCmd.n;
        } else if (scrollCmd.dir === "page:middle") {
          // Scroll to the middle: a mark as high as the part on screen lies there for this one draw, as item 3. The body
          // itself is higher than the window, and scroll_to_item shows the top of such an item.
          const all = this.pageScroll.content_size().height, seen = this.pageScroll.viewport_size().height;
          this.pageScrollDone = scrollCmd.n;
          if (seen > 0 && all > seen) {
            area = area.child(div().id("mp-page-scroll-middle").absolute().left(0).w(1).top(Math.round((all - seen) / 2)).h(seen));
            this.pageScroll.scroll_to_item(3);
          }
        }
      } catch (e) {
        // Scroll handle might be invalid or released, or scroll_to_item might fail - silently ignore
      }
    }
    
    return scrollY("mp-view-scroll", this.pageBand() ? area.track_scroll(this.pageScroll) : area);
  }
  // Rows of a keyboard list that draws its own highlight (virtual lists allow no handlers per row).
  navPush(item) { (K(this).nav ??= []).push(item); }
  // No rows yet, and no list-level keys or Esc, for the view about to be drawn (agents table, activity, an open plan item).
  navClear(fh = K(this).fh) { K(this).fh = fh; K(this).nav = []; this.navKeys = null; this.navEsc = null; }
  navSelKey() { return (K(this).navSel ?? {})[this.navView]; }
  navSelSet(key) { (K(this).navSel ??= {})[this.navView] = key; }
  // Tasks: the agent dropdown's search field (when the project has more than 6 agents).
  agentPickState() {
    if (!this.agentPick) {
      this.agentPick = InputState.new({ placeholder: "Filter agents" });
      this.agentPick.on("change", (_e, cx) => { this.agentPickQ = this.agentPick.value().trim().toLowerCase(); cx.notify(); });
    }
    return this.agentPick;
  }

  // Task P30.SS1.SH1.T33: while the page waits for its values, one timer looks whether the answer changed and only then
  // draws. Each draw used to ask for the next one 100 ms later, for ever with the store down: 1 to 2 cores in a window
  // drawn in software. A timer that a mod reload dropped is not waited for: after a second of silence a draw starts another.
  /** A page that has waited so long: why, and a press that starts the window's read again (task P30.SS1.SH1.T64). */
  latePage(t) {
    return emptyLine(t, "mp-page-late", `Still reading this page. ${pageWaitWhy()}`, ["Try again", () => { this.waitFrom = Date.now(); liveRetry(); }]);
  }
  /** Whether this page has waited so long that it says why. */
  waitedLong() { return Date.now() - (this.waitFrom ?? Date.now()) >= WAIT_SAID_MS; }
  watchWait(cx, said) {
    this.waitSaid = said;
    this.waitLongSaid = this.waitedLong();
    if (Date.now() - (this.waitLook ?? 0) < 1000) return;
    const self = this;
    const look = function look(cx) {
      if (livePageWait() !== self.waitSaid || self.waitedLong() !== self.waitLongSaid) { self.waitLook = 0; try { cx.notify(); } catch {} return; }
      self.waitLook = Date.now();
      cx.timer.after(100, look);
    };
    this.waitLook = Date.now();
    cx.timer.after(100, look);
  }

  // `quiet`: the view's own loop asked, so it draws only when it shows something else than before (drawpace.js drawNews).
  // A page whose data is its own module's (Decisions, Bugs, ...) is held against what it last drew by that module (OWN_READS,
  // task P32.SS1.SH2.T41); where nothing tells (no live store), and on any other page, it draws after each read.
  reload(cx, quiet = false) {
    const draw = (cx, v) => {
      if (!quiet) { cx.notify(); return; }
      if (OWN_READS[v.kind] && liveNews() !== null) { OWN_READS[v.kind](cx); return; }
      if (v.kind === "map" && liveNews() !== null) mapRead(cx);
      drawNews(this, cx, NEWS_KNOWN.includes(v.kind) ? liveNews(v, this.loadedKey, projectsNews(this.projects), rowsNews(this.machines, v.kind === "machines" || v.kind === "vm"), numberOf(this.project), numberOf(this.events), this.eventsOf, [...(this.doneIds ?? [])]) : null);
    };
    // B31: the Ship's Log field or scroll handle released (its view closed, a reload) is made again here, outside
    // render, on the view's own tick; the screen leaves it out of the draw until then.
    if (view().kind === "shipslog") cx.spawn(async (cx) => { await null; try { if (shipslogRepair(this)) cx.notify(); } catch {} });
    return cx.spawn(async (cx) => {
      const v = view();
      // Bug B17: a load that finishes after the view moved to another page (a slow spacedock opened, then at
      // once a fast one) is dropped, or it put its page in place of the one on screen while render, already
      // wanting the new page, started no new load and the page stayed on its skeleton.
      let key = this.key(v);
      const gone = () => this.key(view()) !== key;
      // Task P26.SS4.SH1.T1: Decisions and the Dashboard draw from the live values (memory) when the store is joined: no
      // fleetctl program starts, so the click never waits on another machine. Every other page still reads today's way.
      // Task P26.SS4.SH1.T2: so do Tasks, the Map and Spacedocks (the Projects page).
      // Task P10.SS1.SH1.T222: wait for join.json and live/last.json to be read first, so a store that is down is never
      // answered by today's local programs.
      if (v.kind === "decisions" || v.kind === "dashboard" || v.kind === "tasks-page" || v.kind === "map" || v.kind === "projects-page" || v.kind === "project") await liveKnown(cx);
      if (v.kind === "assimilations") cx.spawn((cx) => primeAssimilations(cx));
      // Task P30.SS1.SH1.T19: nor is the copy read before it is in and its projects are built: this load found them empty.
      await livePageRead(cx);
      if (gone()) return;
      // Assimilations needs neither the machines nor the projects: it is drawn before their programs answer, says itself
      // that it reads, and its draw starts the read (task P30.SS2.SH2.T1).
      if (v.kind === "assimilations") {
        if (liveUsable()) await loadAssimilations(); // memory only
        const fresh = this.loadedKey !== key;
        this.loadedKey = key;
        if (fresh) cx.notify(); // later reads draw below, where something changed
      }
      const fromMemory =(v.kind === "decisions" || v.kind === "dashboard" || v.kind === "tasks-page" || v.kind === "map" || v.kind === "projects-page" || v.kind === "vm" || (v.kind === "project" && livePaged())) && liveUsable();
      if (fromMemory) {
        this.machines = liveMachineRows();
        this.projects = listAllProjectsLive();
      } else {
        // Machines is drawn from the copy first; what only this machine's programs know follows.
        if ((v.kind === "machines" || v.kind === "vm") && liveUsable()) {
          this.machines = liveMachineRows();
          this.projects = listAllProjectsLive();
          const first = this.loadedKey !== key;
          this.loadedKey = key;
          if (first) cx.notify(); else draw(cx, v);
        }
        this.machines = await loadMachines();
        this.projects = await listAllProjects();
      }
      if (v.kind === "project") {
        const p = await loadProject(v.slug);
        if (gone()) return;
        // A spacedock named by its plain name (a "go:project:<name>" command, a link) is loaded under its full
        // key ("local:<name>"); the view takes that key, or the page waited for ever on a name that never matched.
        const named = canonicalProjectView(v, p);
        if (named && sameView(view(), v)) { setShared("mp.project", named.slug); setShared("mp.view", named); key = this.key(named); }
        if (p?.slug !== this.project?.slug) { this.taskFilter = null; this.vmSel = null; this.events = []; this.eventsOf = null; }
        // Made anew by a switch of the look: the lines the page before it had, until its own read ends (task P30.SS1.SH1.T64).
        const had = keptLists().lines;
        if (p && this.eventsOf == null && had?.slug === p.slug) { this.events = had.events; this.eventsOf = p.slug; }
        // What its Tasks tab draws from the plan, ahead of the draw (task P30.SS1.SH1.T101).
        if (Array.isArray(p?.tasks)) {
          boardFacts(p.tasks);
          await pause(1);
          boardColumnsOf(p.tasks, COLS);
          await pause(1);
          if (gone()) return;
        }
        this.project = p;
        // Task P30.SS1.SH1.T13 (message 28): the project is drawn now; its messages follow. The page stayed a grey
        // placeholder until every read of it had ended.
        if (p) { const first = this.loadedKey !== key; this.loadedKey = key; if (first) cx.notify(); else draw(cx, v); }
        const [events, marks] = await Promise.all([loadEvents(p?.slug ?? v.slug), readLocalState({ prime: false }).catch(() => null)]);
        if (gone()) return;
        // The same lines again keep their list, and with it all that was worked out from it (task P30.SS1.SH1.T98).
        if (!sameLines(this.events, events)) {
          const rest = () => pause(1);
          await rest();
          readyLines(events);
          await readyActivity(p, events, rest);
          if (gone()) return;
          this.events = events;
        }
        if (marks && Array.isArray(marks.done)) this.doneIds = new Set(marks.done);
        this.eventsOf = p?.slug ?? null;
        if (p) keepLists({ lines: { slug: p.slug, events: this.events } });
        this.loadUsage(cx, false);
      }
      if (v.kind === "secrets") {
        // Drawn at once: the page says itself that its list is still being read (task P30.SS2.SH4.T6).
        this.loadedKey = key;
        cx.notify();
        this.secrets = await loadSecrets();
        this.uses = await loadSecretUses();
        this.requests = await loadSecretRequests();
      }
      if (v.kind === "clipboard") this.clips = (await loadClips()).items;
      if (v.kind === "artifacts") await loadArtifacts();
      if (v.kind === "decisions") await loadDecisions();
      if (v.kind === "shipslog") await loadShipsLog();
      if (v.kind === "assimilations") {
        await assimRead();
        if (v.id) await loadAssimilation(v.id);
      }
      if (v.kind === "decisions") await loadGrilling().catch(() => {});
      if (v.kind === "bugs") await loadBugs();
      if (gone()) return;
      const first = this.loadedKey !== key;
      this.loadedKey = key;
      if (first) cx.notify(); else draw(cx, v);
    });
  }
  // Tokens per agent (hp usage reads Claude Code / Codex session logs). Refreshed every 5 min.
  loadUsage(cx, force) {
    const slug = this.project?.slug;
    if (!slug || demo()) return;
    if (!isEngineProject(slug)) return;
    if (!force && this.usage[slug]) return;
    if (actHasData(slug)) return; // activity.js reads the same logs incrementally
    const project = this.project;
    this.usage[slug] ??= {};
    cx.spawn(async (cx) => {
      const u = await loadUsageByEngine(project);
      if (u) { this.usage[slug] = u; cx.notify(); }
    });
  }
  agentUsage(p, name) {
    if (demo()) return DEMO_USAGE[name] ?? null;
    const act = actUsage(p.slug, name);
    if (act) return act;
    return agentUsageFrom(this.usage[p.slug], p.agents, name);
  }

  key(v) { return v.kind === "project" ? `p:${v.slug}` : v.kind === "vm" ? `v:${v.name}` : v.kind; }

  // `turn`: calls of one name go one after another, so the last press is the one that stands.
  act(cx, positional, options, ok, turn = null) {
    // Demo mode changes only the demo data on screen; the real fleet is never written to (bug B12).
    if (demo()) { toast(ok ?? "Changed on screen", "Demo mode: nothing was sent.", "success"); cx.notify(); return; }
    cx.spawn(async (cx) => {
      const r = await (turn ? afterLast(turn, () => hp(positional, options)) : hp(positional, options));
      if (!r.ok) toast(r.refused ? "Not available for this project" : ok ? `Failed: ${ok}` : "That did not work", r.err || "The engine gave no reason.", r.refused ? "info" : "error");
      else if (ok) toast(ok, "", "success");
      this.reload(cx);
    });
  }
  confirmButton(t, id, label, onConfirm, opts = {}) {
    if (this.confirm === id) return button(t, `${id}-sure`, "Are you sure?", (e, cx) => { this.confirm = null; onConfirm(e, cx); }, { ...opts, danger: true });
    return button(t, id, label, (_e, cx) => {
      // A second click that came after "Are you sure?" ran out arms it again and says so, never silently
      // (task P8.SS1.SH1.T10: a slower second click on Delete Project did nothing and said nothing).
      if (this.confirmGone?.id === id && Date.now() - this.confirmGone.at < 15000) toast(`Click ${label} again to confirm`, "The confirmation ran out after 3 seconds.", "info");
      this.confirmGone = null;
      this.confirm = id; cx.notify();
      cx.timer.after(3000, (cx) => { if (this.confirm === id) { this.confirm = null; this.confirmGone = { id, at: Date.now() }; cx.notify(); } });
    }, opts);
  }
  clipChange(cx, fn) {
    cx.spawn(async (cx) => {
      if (!(await changeClips(fn))) toast("Could not save", "The clipboard file changed; try again.", "error");
      this.clips = (await loadClips()).items;
      cx.notify();
    });
  }
  metaRow(t, label, value, color) {
    return h_flex().gap(8).py(4).child(div().w(110).flex_none().text_size(T.text.sm).text_color(t.muted).child(label))
      .child(div().flex_1().min_w(0).text_size(T.text.sm).text_color(color ?? t.foreground).truncate().child(value));
  }

  render(cx) {
    rememberCx(cx);
    this.rcx = cx; // the Board tab (boardview.js) asks for a redraw when its data arrives
    const t = theme();
    const v = view();
    if (this.key(v) !== this.loadedKey && this.wanted !== this.key(v)) { this.wanted = this.key(v); this.reload(cx); }
    const ca = shared("mp.clipsAt");
    if (ca && ca !== this.clipsAt) { this.clipsAt = ca; if (v.kind === "clipboard") this.reload(cx); }
    const sa = shared("mp.secretsAt");
    if (sa && sa !== this.secretsAt) { this.secretsAt = sa; if (v.kind === "secrets") this.reload(cx); }
    const sc = takeSecretCommand(); // a scripted Show / Copy / Edit on Tokens & Access (palette.js secret-show:<name>)
    if (sc) runSecretCommand(sc, this.secrets, cx);
    const dm = shared("mp.devTaskMode"); // design previews only
    if (dm && dm.at !== this.dmAt) { this.dmAt = dm.at; this.taskMode = dm.mode; }
    // Agent pages are views ({ kind: "project", slug, tab: "agent", agent }); old "mp.openAgent" jumps are
    // turned into them by the sidebar (sidebar.js syncMode).
    const tabKey = `${v.kind}:${v.slug ?? v.name ?? ""}:${v.tab ?? ""}:${v.agent ?? ""}`;
    // Hot reload keeps old instances without re-running init: make the keyboard state lazily.
    K(this).navSel ??= {};
    if (!K(this).fh && !K(this).fhAsked) { K(this).fhAsked = true; cx.spawn(async (cx) => { try { K(this).fh = cx.focus_handle(); } catch {} cx.notify(); }); }
    const fr = shared("mp.focus");
    if (K(this).fh && fr && fr.at !== this.focusAt) {
      this.focusAt = fr.at;
      if (fr.to === "view" && Date.now() - fr.at < 3000) { globalThis.__fvZone = "view"; this.autoPick = true; cx.timer.after(1, (cx) => { try { K(this).fh.focus(); } catch {} cx.notify(); }); }
      else if (fr.to === "find" && hasViewSearch(v)) cx.timer.after(1, () => { try { this.taskSearchState().focus(); } catch {} });
    }
    this.navClear();
    this.navView = `${tabKey}:${this.taskMode}`;
    if (v.kind !== "secrets") hideShownSecrets(); // a shown secret value hides when the page changes (task P10.SS1.SH1.T66)
    this.side = null; this.sideW = 0; // an open plan item's panel (takeSide), set by the page as it is drawn
    this.bandDrawn = null; // set by a page that draws only what is near the part on screen (pageBand)
    let body;
    const wait = livePageWait();
    // When this window first drew a page with its values, for the proof (dev/t19-first-page-window.ts).
    if (!wait && !globalThis.__fvFirstDraw) {
      globalThis.__fvFirstDraw = { page: tabKey, ms: Date.now() - OPENED_AT };
      cx.timer.after(1, () => { noteLater("mp.firstDraw", globalThis.__fvFirstDraw); });
    }
    // For the proof of a look switched (dev/p30-t64-slow-store-window.ts, step 5): what this page last waited for.
    if (this.waitNoted !== wait) { this.waitNoted = wait; const w = { wait, at: Date.now() }; cx.timer.after(1, () => { noteLater("mp.pageWait", w); }); }
    if (wait) {
      if (this.waited !== tabKey) this.waitFrom = Date.now();
      this.waited = tabKey;
      this.watchWait(cx, wait);
    } else if (this.waited) {
      const same = this.waited === tabKey;
      this.waited = null;
      if (same) this.reload(cx); // what the page read before its data was here was empty
    }
    // Task P30.SS1.SH1.T64: the Plan tab's last rows, as fast as the chat's last lines.
    const last = wait && v.kind === "project" && v.tab === "plan" ? planLastView(t, v.slug) : null;
    if (last) body = last;
    else if (wait && this.waitedLong()) body = this.latePage(t);
    else if (wait) body = wait === "down"
      ? emptyLine(t, "mp-page-down", "The live store cannot be reached, and this page has not been read on this machine yet.")
      : v_flex().gap(T.sp.md).child(div().id("mp-page-reading").text_size(T.text.sm).text_color(t.dim).child("Reading this page…")).child(skeleton(t, 6));
    else if (v.kind === "vm") body = vmView(this, t, v, cx);
    else if (v.kind === "machines") body = machinesOverview(this, t, cx);
    else if (v.kind === "services") body = servicesOverview(this, t, cx);
    else if (v.kind === "secrets") body = secretsView(this, t);
    else if (v.kind === "settings") body = settingsView(this, t);
    else if (v.kind === "clipboard") body = clipboardView(this, t, openForm);
    else if (v.kind === "artifacts") body = artifactsView(this, t, cx);
    else if (v.kind === "decisions") body = decisionsView(this, t, cx, openForm);
    else if (v.kind === "shipslog") body = shipslogView(this, t, cx);
    else if (v.kind === "mailbox") body = mailboxView(this, t, cx);
    else if (v.kind === "spend") body = spendView(this, t, cx);
    else if (v.kind === "dashboard") body = dashboardView(this, t, cx);
    else if (v.kind === "projects-page") body = projectsView(this, t, cx);
    else if (v.kind === "map") body = mapView(this, t, cx);
    else if (v.kind === "assimilations") body = assimilationsView(this, t, cx);
    else if (v.kind === "bugs") body = bugsView(this, t, cx, openForm);
    else if (v.kind === "templates") body = templatesView(this, t, cx);
    else if (v.kind === "limits") body = limitsView(this, t, cx);
    else if (v.kind === "topology") body = topologyView(this, t, cx);
    else if (v.kind === "tasks-page") body = tasksView(this, t, cx);
    else body = this.projectView(t, v, cx);
    // Focus requests run from a timer task: FocusHandle.focus() throws during render, and a cx.spawn body
    // runs synchronously up to its first await (so a spawn from render is still "during render").
    // Keyboard landed here (F6, Enter in the explorer): highlight the first row so ↑↓ start somewhere visible.
    if (K(this).fh) (globalThis.__fvFH ??= {}).view = K(this).fh;
    if (this.autoPick) { this.autoPick = false; const nav = K(this).nav ?? []; if (nav.length && !nav.some((x) => x.key === K(this).navSel[this.navView]) && v.kind !== "dashboard") { K(this).navSel[this.navView] = nav[0].key; cx.notify(); } }
    return v_flex().id("mp-view").size_full().bg(t.canvas).text_color(t.foreground)
      .when(Boolean(K(this).fh), (el) => el.track_focus(K(this).fh))
      .key_context("HvView")
      .on_mouse_down("left", (_e, cx) => { globalThis.__fvZone = "view"; if (!K(this).fh) { try { K(this).fh = cx.focus_handle(); } catch { return; } } K(this).fh.focus(); })
      .on_key_down((e, cx) => this.onKey(e, cx))
      .on_size_change((size, cx) => {
        measure("center")(size);
        const dh = Math.abs(size.height - (this.height ?? 0)) > 8;
        if (dh) this.height = size.height;
        if (Math.abs(size.width - this.width) > 8) { this.width = size.width; cx.notify(); } else if (dh && view().tab === "activity") cx.notify();
      })
      // The agent map fills the center edge to edge (no page scroll, no gutter).
      .when(Boolean(fleetctlBanner(t)), (el) => el.child(div().flex_none().px(24).pt(12).child(fleetctlBanner(t))))
      // The live store is down: every page says "as of <time>" over its last values (task P26.SS5.SH1.T1, D4).
      .when(Boolean(liveDownBanner(t)), (el) => el.child(div().flex_none().px(24).pt(12).child(liveDownBanner(t))))
      // This machine's watcher is not running, or was not until just now (task P30.SS1.SH1.T38).
      .when(Boolean(watcherBanner(t)), (el) => el.child(div().flex_none().px(24).pt(12).child(watcherBanner(t))))
      // The First Mate's program was lost: it is being started again, is back, or could not be (task P30.SS1.SH1.T95).
      .when(Boolean(firstMateBanner(t)), (el) => el.child(div().flex_none().px(24).pt(12).child(firstMateBanner(t))))
      // The Ship's Log fills the center too, with a gutter: its columns scroll on their own and its reply field
      // stays in sight (inside the page scroll it sat below every line and the tree was cut off; task P8.SS1.SH1.T36).
      .child(v.kind === "map" ? body
        : v.kind === "shipslog" ? v_flex().flex_1().min_h(0).px(24).pt(16).pb(24).child(body)
        : this.side ? this.withSide(t, body)
        : this.pageArea(body));
  }
  // The page with an item's panel beside it (takeSide).
  withSide(t, body) {
    const panel = v_flex().id("mp-view-side").flex_none().w(this.sideW).h_full().min_h(0).bg(t.surface).border_l_1().border_color(t.border)
      .child(scrollY("mp-view-side-scroll", v_flex().p(T.pad.cardRoomy).pb(T.pad.page).child(this.side)));
    if (this.sideW >= Math.floor(this.layoutW())) return h_flex().flex_1().min_h(0).child(panel);
    return h_flex().flex_1().min_h(0).items_start()
      .child(v_flex().flex_1().min_w(0).h_full().min_h(0).child(this.pageArea(body)))
      .child(panel);
  }

  // ------------------------------------------------------------ keyboard
  // A row of a keyboard list: { key, open, ref?, col? } (col: board column). Marks the selected one.
  // `move(way, cx)`: Shift+Up, Shift+Down and Shift+Home put the row elsewhere; `down`: what else a press on it does (P30.SS1.SH1.T62).
  navMark(el, item, card = false) {
    this.navPush(item);
    return this.navShow(el, item, card);
  }
  // The same for a row in a view of its own (planeditview.js rowBlocks): the page's own draw has told the keyboard of it.
  navShow(el, item, card = false) {
    K(this).navSel ??= {};
    // The theme is asked of the host each time, ten times the cost of a builder's call: only for the one row that shows it
    // (task P30.SS1.SH1.T101).
    if (K(this).navSel[this.navView] === item.key) { const t = theme(); el = card ? el.bg(t.hover).border_color(t.input) : el.bg(t.hover); }
    return el.on_mouse_down("left", (e) => { K(this).navSel[this.navView] = item.key; item.down?.(e); });
  }
  onKey(e, cx) {
    const k = e.key, m = e.modifiers ?? {};
    if (m.control || m.alt || m.platform) return;
    const stop = () => { cx.stop_propagation(); cx.notify(); };
    // Agent map: Tab / arrows cycle ghosts, Enter opens the card, Esc closes it, c / t / o act (mapview.js).
    if (view().kind === "map" && (k === "escape" || K(this).fh?.is_focused()) && mapKey(e, cx)) { stop(); return; }
    if (k === "escape") {
      if (shared("mp.taskPanel")) { closeTaskPanel(); stop(); return; }
      if (this.navEsc) { this.navEsc(); stop(); return; } // e.g. clear the agents table selection
      if (view().kind === "dashboard") { dashKey(e, cx); return; }
      // Nothing to close: up a level, to the explorer row of this view (IDE: Esc leaves the editor area).
      if (K(this).fh?.is_focused()) { setShared("mp.focus", { to: "sidebar", at: Date.now() }); stop(); }
      return;
    }
    if (!K(this).fh?.is_focused()) return; // typing in a search or reply field
    // Linear-style "G then a letter" (1.2 s).
    if (this.gAt && Date.now() - this.gAt < 1200) {
      this.gAt = 0;
      const go = { d: "dashboard", m: "mailbox", t: "tokens", s: "settings", c: "clipboard", p: "focus-sidebar", v: "explorer-machines", a: "explorer-agents" }[k];
      if (go) { modOf("palette", () => import("./palette.js")).then((p) => p.runCommand(go)); stop(); }
      return;
    }
    if (k === "g" && !m.shift) { this.gAt = Date.now(); stop(); return; }
    if (k === "c" && !m.shift && !K(this).nav?.find((x) => x.key === K(this).navSel[this.navView])?.keys?.c) { setShared("mp.focus", { to: "chat", at: Date.now() }); stop(); return; }
    if (k === "?" || (k === "/" && m.shift)) { modOf("palette", () => import("./palette.js")).then((p) => p.openPaletteWith({ mode: "keys" })); stop(); return; }
    if (k === "/") { if (hasViewSearch(view())) this.taskSearchState().focus(); else setShared("mp.focus", { to: "find", at: Date.now() }); stop(); return; }
    if (view().kind === "dashboard") { dashKey(e, cx); return; }
    const list = K(this).nav;
    // List-level keys (sort 1-8 / select all in the agents table, filters 1-6 in the activity view).
    if (this.navKeys?.[k] && !list.find((x) => x.key === K(this).navSel[this.navView])?.keys?.[k]) { this.navKeys[k](cx); stop(); return; }
    if (!list.length) return;
    let i = list.findIndex((x) => x.key === K(this).navSel[this.navView]);
    const cur = list[i];
    // Row keys first (Space selects a row in the agents table instead of opening its actions).
    if (cur?.keys?.[k] && !["j", "k", "up", "down", "home", "end", "enter"].includes(k)) { cur.keys[k](cx); stop(); return; }
    if (m.shift && cur?.move && (k === "up" || k === "down" || k === "home")) { cur.move(k === "home" ? "top" : k, cx); stop(); return; }
    const pick = (x) => { if (x) K(this).navSel[this.navView] = x.key; };
    const board = list.some((x) => x.col != null);
    if (k === "j" || k === "down") pick(list[i < 0 ? 0 : Math.min(list.length - 1, i + 1)]);
    else if (k === "k" || k === "up") pick(list[i < 0 ? 0 : Math.max(0, i - 1)]);
    else if (k === "home") pick(list[0]);
    else if (k === "end") pick(list[list.length - 1]);
    else if (k === "enter") { if (cur) cur.open(); else pick(list[0]); }
    else if (board && (k === "left" || k === "right" || k === "h" || k === "l") && !m.shift) {
      // Board: the same row in the next non-empty column.
      const d = k === "left" || k === "h" ? -1 : 1;
      if (!cur) { pick(list[0]); stop(); return; }
      const cols = [...new Set(list.map((x) => x.col))].sort((a, b) => a - b);
      const ci = cols.indexOf(cur.col) + d;
      if (ci < 0 || ci >= cols.length) return;
      const here = list.filter((x) => x.col === cur.col), there = list.filter((x) => x.col === cols[ci]);
      pick(there[Math.min(here.indexOf(cur), there.length - 1)]);
    }
    else if (k === "right" || k === "l" || k === "." || k === "space") { if (cur?.ref) openActions(cur.ref); else if (!cur) pick(list[0]); }
    else if (cur?.keys?.[k]) cur.keys[k](cx);
    else return;
    stop();
  }

  projectView(t, v, cx) {
    let p = this.project = liveNewest(this.project);
    // Task P30.SS1.SH1.T60: this view reads its project again every 30 s only while the window has not the keyboard, and stood
    // grey for that long with the plan in memory. These two draw from the project alone; the rest wait for the view's own read.
    if (p?.slug !== v.slug && (v.tab === "plan" || v.tab === "epics") && !demo() && liveUsable()) {
      const known = cachedSpacedock(v.slug);
      if (known) { p = liveNewest(known); v = { ...v, slug: p.slug }; }
    }
    if (!p || p.slug !== v.slug) {
      const note = firstMateNote(v.slug, this.loadedKey === this.key(v));
      if (note) return emptyLine(t, "mp-fm-space-none", note, null);
      if (v.slug) return v_flex().gap(16).child(div().h(56).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border)).child(skeleton(t, 6));
      return emptyLine(t, "mp-new-proj", "No spacedock yet.", ["Commission spacedock", () => openForm("project-new")]);
    }
    // Loose agents are projects of their own: their page (and its full Activity).
    if (p.loose) return v.tab === "activity" ? activityView(this, t, p) : this.agentPage(t, p, p.agents[0]?.name ?? p.name, cx);
    if (v.tab === "agent" && v.agent) return this.agentPage(t, p, v.agent, cx);
    // Task P30.SS1.SH1.T60: these two count every Task there is, the finished ones too, so they wait for the whole plan. With the
    // store away Tasks shows the open ones its summary names, and "…" for how many are finished.
    if (v.tab === "tasks" || v.tab === "epics") {
      const has = planHolds(p);
      if (!(v.tab === "epics" && planByParts(p)) && (has === null || (has === "open" && (v.tab === "epics" || !planStopped())))) return emptyLine(t, "mp-plan-part", planPartText(p.planItems?.length ?? 0), null);
    }
    // Task P30.SS2.SH4.T12: a Herdr space has no plan of its own; a view kept from before still opens here.
    if ((v.tab === "plan" || v.tab === "board") && !demo() && !isEngineProject(p)) {
      const of = planSlugOf(p);
      return of ? emptyLine(t, "mp-plan-none", "The First Mate works from FleetCommand's plan.", ["Open FleetCommand's plan", () => { selectProject(of, v.tab); showCenter("mp-view"); }])
        : emptyLine(t, "mp-plan-none", isFirstMateSpace(p) ? "The First Mate works from FleetCommand's plan. FleetCommand is not in the list of projects read so far." : `${p.name} is a Herdr space and has no plan.`, null);
    }
    switch (v.tab ?? "overview") {
      case "agents": return agentsTab(this, t, p);
      // Runs of every agent (Overview's "Open full activity", the explorer, the palette, a daily report).
      case "activity": return activityView(this, t, p);
      case "prs": return prsView(t, p, cx);
      case "tasks": return this.tasksTab(t, p, cx);
      case "epics": return this.epicsPage(t, p, cx);
      case "plan": return planTab(this, t, p, cx);
      case "board": return boardTab(this, t, p);
      case "resources": // old name (code sources + machines); sources have no UI any more
      case "machines": return this.machinesCard(t, p, true);
      case "settings": return this.settingsTab(t, p);
      case "intake": return projectIntake(this, t, p, cx) ?? this.overviewTab(t, p);
      default: return this.overviewTab(t, p);
    }
  }

  // A project's Epics page as a tree: every item opens in the same panel as on its Plan tab, and is edited there (P30.SS1.SH1.T62).
  // The plan is the one the Plan tab holds; a project kept by firstmate, or one with no plan yet, has its own list (epicsTab).
  epicsPage(t, p, cx) {
    if (p.tree?.length) return this.epicsTree(t, p, cx);
    if (demo() || !isEngineProject(p) || !planCtx(p)) return this.epicsTab(t, p);
    const parts = planInParts(p);
    if (parts && !livePageReady()) return emptyLine(t, "mp-plan-part", planPartText(0), null);
    const s = planHeld(this, p, cx);
    if (!s.model) return planMissing(this, t, p, s);
    // The model is built after the draw: until it holds the whole read its counts are a part's (task P30.SS1.SH1.T60).
    if (!parts && !planByParts(p) && planHolds(p, s.rows) !== "all") return emptyLine(t, "mp-plan-part", planPartText(p.planItems?.length ?? 0), null);
    return s.model.levelCount.epic ? this.epicsTree(t, p, cx, s.model.items, s.labels, partsOfPlan(p, s, cx)) : this.epicsTab(t, p);
  }
  epicsTree(t, p, cx, items = p.tree, labels = p.labels, parts = null) {
    const ctx = planCtx(p);
    readDrafts(cx);
    // The page keeps its name; a plan that calls its epics something else says so once.
    const epic = levelNames(labels).epic;
    return planTree(t, items, `p:${p.slug}`, labels, { host: this, ctx, cx, ...(parts ? { partial: parts, note: parts.note || undefined } : {}),
      extra: isEngineProject(p) ? button(t, "mp-epics-add", `New ${epic}`, () => openForm("task-add", { project: p.slug, asEpic: true }), { small: true, primary: true, iconName: "plus" }) : null, note: epic === "Epic" ? "" : `${plural(epic, 2)} are this project's epics.`, why: ctx ? "" : "This project's plan is kept by firstmate, so it cannot be changed here.",
      refresh: (cx) => { planSaved(ctx, cx); this.reload?.(cx); } });
  }

  // ------------------------------------------------------------ KPIs
  // One stat strip (Vercel / Linear project header): cells split by 1px dividers inside a single
  // bordered panel — label 11px dim, value 20px tabular, an optional colored note. No icon tiles.
  kpi(t, id, iconName, color, value, label, sub) {
    // "1 permission prompt" is longer than a narrow cell: it wraps, and is never cut (task P30.SS1.SH1.T93).
    const wraps = String(sub ?? "").includes("permission");
    return v_flex().id(id).flex_1().min_w(0).min_h(56).px(T.pad.card).justify_center().gap(T.sp.xxs)
      .child(div().text_size(T.text.xs).text_color(t.muted).truncate().child(label))
      .child(h_flex().gap(T.sp.md).items_baseline()
        .child(div().flex_none().text_size(T.text.xl).font_semibold().line_height(`${T.lh.base}px`).text_color(value ? t.foreground : t.dim).child(String(value)))
        .when(Boolean(sub), (el) => el.child(div().min_w(0).text_size(T.text.xs).text_color(color)
          .when(wraps, (e) => e.flex_1().line_height(`${T.lh.xs}px`)).when(!wraps, (e) => e.truncate()).child(sub))));
  }
  /** What needs you in this project: its open Mailbox items and its open decisions. The tile and "Today" both say this one number. */
  needsYou(p) { return ((shared("mp.mailboxBySlug") ?? {})[p.slug] ?? 0) + (shared("mp.decisions")?.by?.[p.slug] ?? 0); }
  kpis(t, p) {
    const crew = crewOfProject(p); // its agents as its Agents tab lists them (task P30.SS1.SH1.T63)
    // Tasks only, as "Open tasks" counts: a Planet (epic) is counted on its own (plan task 156: a blocked
    // Planet and its blocked Task showed "Blocked 2" for one blocked Task).
    // While its rows hold a part of the plan a number is "…" (lib.js planHolds, task P30.SS1.SH1.T60).
    let { open, done, doing, blocked, review } = taskTally(p.tasks);
    [open, doing, blocked, review] = [open, doing, blocked, review].map((x) => planNumber(p, x));
    done = planDone(p, done);
    const waits = shared("mp.decisions")?.by?.[p.slug] ?? 0; // its open decisions, as the Decisions page counts them
    const needs = this.needsYou(p);
    const prompts = waits ? Math.min(waits, decisionsWaiting().groups.find((g) => g.ps.some((x) => x.slug === p.slug))?.prompts ?? 0) : 0;
    const cells = [
      this.kpi(t, "mp-k-agents", "bot", OK, crew.running.length, "Agents", crew.running.length ? `${crew.working.length} working` : null),
      this.kpi(t, "mp-k-tasks", "list", INFO, open, "Open tasks", open === "…" ? (planStopped() ? "not all here" : "reading") : planOld(p) ? planOld(p) : review ? `${review} in review` : null),
      this.kpi(t, "mp-k-doing", "loader", WARN, doing, "In progress"),
      this.kpi(t, "mp-k-blocked", "alert", BAD, blocked, "Blocked", blocked && blocked !== "…" ? "needs a look" : null),
      this.kpi(t, "mp-k-done", "check-circle", OK, done, "Completed"),
      // "Needs you": open Mailbox items for this project; click → Mailbox.
      this.kpi(t, "mp-k-needs", "inbox", WARN, needs, "Needs you", needsSub(waits, prompts, needs))
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => { if (waits && waits === needs) setShared("mp.view", { kind: "decisions", slug: p.slug, at: Date.now() }); else openMailbox(); showCenter("mp-view"); }),
    ];
    // Six cells in one row; two rows of three when narrow. Dividers, not boxes.
    const per = this.contentW() >= 720 ? 6 : 3;
    const rows = [];
    for (let i = 0; i < cells.length; i += per) rows.push(cells.slice(i, i + per));
    return v_flex().id("mp-kpis").w_full().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
      .children(rows.map((r, ri) => h_flex().id(`mp-kpis-r${ri}`).w_full().when(ri > 0, (e) => e.border_t_1().border_color(t.border))
        .children(r.map((c, ci) => (ci > 0 ? c.border_l_1().border_color(t.border) : c)))));
  }

  // Width available to content inside the scroll area (padding and scrollbar removed).
  // on_size_change reports the view in window pixels (scaled by the app zoom); layout is in app units.
  /**
   * Room for an item's own panel beside the page (task P30.SS1.SH1.T62): it scrolls by itself, so it is in sight whatever row was
   * clicked. A page asks for it before it lays itself out (contentW is then what is left) and hands the panel in as
   * `this.side`. In a narrow window the panel takes the whole width until it is closed.
   */
  takeSide() {
    const w = Math.floor(this.layoutW());
    this.sideW = w >= 900 ? Math.min(520, Math.max(380, Math.floor(w * 0.36))) : w;
  }
  layoutW() { let zm = 1; try { zm = Number(settings()?.zoom) || 1; } catch {} return (this.width ?? 1000) / zm; }
  contentW() { return Math.max(320, Math.floor(this.layoutW()) - (this.sideW ?? 0) - 40 - 1); }

  // ------------------------------------------------------------ agents
  // The Agents tab (sortable table + bulk actions) and Overview's summary live in agentsview.js.

  // ------------------------------------------------------------ overview
  // Duplicate clones of this spacedock on its machine (P1.SS2.SH1.T9): names the registered copy
  // and every stray clone, and never offers automatic deletion (removing one needs the owner's word).
  straysCard(t, p) {
    const s = straySummary(p);
    if (!s) return null;
    const row = (id, tag, color, path) => h_flex().id(id).min_h(T.h.rowDense).px(12).gap(8).items_center()
      .child(pill(t, tag, color))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.foreground).tooltip(path).child(path));
    return card(t, "mp-strays").border_color(WARN)
      .child(cardHeader(t, `Duplicate clones on ${s.machine}`, pill(t, s.badge, WARN)))
      .child(v_flex().pb(10).gap(4)
        .child(row("mp-strays-reg", "registered", OK, s.registered))
        .children(s.strays.map((path, i) => row(`mp-strays-${i}`, "stray", WARN, path)))
        .child(div().px(12).pt(4).text_size(T.text.xs).text_color(t.muted).whitespace_normal()
          .child(`${s.notice} Upgrades refuse to run from a stray clone.`)));
  }
  overviewTab(t, p) {
    const strays = this.straysCard(t, p);
    return v_flex().gap(16)
      // P8.SS1.SH1.T42: money spent in dollars, today and this week (the Spend page's read), on every Overview.
      .when(Boolean(this.rcx) && !demo(), (e) => e.child(moneyStrip(t, "mp-ov-money", this.rcx).items_stretch()))
      .when(Boolean(strays), (e) => e.child(strays))
      // Task P30.SS1.SH1.T40: a project with no approved spec or no breakdown says so on its own page.
      .when(Boolean(p.planGate?.line), (e) => e.child(card(t, "mp-ov-plan").px(T.pad.card).py(T.sp.lg)
        .when(Boolean(p.planGate.held), (c) => c.border_color(WARN)).child(planGateLine(t, "mp-ov-plan-line", p.planGate))))
      .child(this.kpis(t, p))
      .child(this.todayCard(t, p))
      .child(agentsSummary(this, t, p))
      .child(activitySection(this, t, p));
  }

  // "Today" (last 24 h): one short list, a colored dot per kind, newest first within each kind.
  todayCard(t, p) {
    const stats = vmStats();
    const DAY = 24 * 60 * 60 * 1000;
    const MAX = this.shortDraw ? 4 : this.todayAll ? 50 : 6;
    const recent = (ts) => Boolean(ts) && Date.now() - new Date(ts) < DAY;
    const open = (x) => () => openTaskPanel(p.slug, x.id);
    // An agent that asks in its terminal and a machine that is off are no Mailbox item and no decision: each is counted by its own name.
    const KIND = { asks: ["Asks a question", WARN], needs: ["Needs you", WARN], offline: ["Offline", BAD], blocked: ["Blocked", BAD], started: ["Started", INFO], done: ["Done", OK] };
    const items = [];
    for (const a of p.agents) { const live = liveAgent(p, a.name); if (live?.status === "blocked") items.push({ kind: "asks", text: `${a.name} is waiting for you`, time: "now", go: () => { if (showAgentTerminal(p, a.name, live) && !live.remote) showCenter("mp-terms"); } }); }
    // What still waits on you: an answered ask or message is not "needs you" (the Mailbox's rule, counts.js).
    const ev = this.events;
    const answerer = leadOf(p) ?? "first-mate";
    const doneShared = shared("mp.mailboxDone");
    const doneAll = Array.isArray(doneShared) && doneShared.length ? new Set([...(this.doneIds ?? []), ...doneShared]) : this.doneIds;
    // Kept while the messages and what is marked done are the same, a minute at most (task P30.SS1.SH1.T64: every message was
    // looked at again at each draw).
    const end = (e) => `${e?.id ?? ""} ${e?.ts ?? ""} ${e?.type ?? ""}`;
    const key = `${p.slug}|${answerer}|${ev.length}|${end(ev[0])}|${end(ev.at(-1))}|${doneAll ? [...doneAll].join(",") : ""}|${Math.floor(Date.now() / 60000)}`;
    if (this.todayWaits?.key !== key) {
      this.todayWaits = { key, list: ev.filter((e, i) => e.to === "ty" && e.from !== "ty" && recent(e.ts) && waitsOnYou(e) && !answeredLater(ev, i, { answerer }) && !isMarkedDone(e, doneAll, [p.slug, p.name])) };
    }
    const waiting = this.todayWaits.list;
    for (const e of waiting.slice(-5).reverse()) items.push({ kind: "needs", text: `${e.from}: ${oneLine(e.text)}`, time: fmtTime(e.ts), go: e.task ? () => openTaskPanel(p.slug, Number(e.task) || e.task) : null });
    if (shared("mp.decisions")?.by?.[p.slug]) for (const r of waitingRows().filter((r) => r.p?.slug === p.slug || r.project === p.name))
      items.push({ kind: "needs", text: r.title, time: r.ts ? fmtTime(r.ts) : "", go: () => { setShared("mp.view", { kind: "decisions", slug: p.slug, at: Date.now() }); showCenter("mp-view"); } });
    for (const n of p.machines) { const st = stats[n]; if (st && !st.ok) items.push({ kind: "offline", text: `${n} is offline`, time: "", go: () => openVm(n) }); }
    // Tasks only, as the tiles above count them: a blocked Planet is not a second blocked Task (task 162).
    const day = dayTasks(p.tasks), from = Date.now() - DAY;
    for (const x of day.blocked) items.push({ kind: "blocked", text: `${x.title}${x.blocked_reason ? " — " + x.blocked_reason : ""}`, time: "", go: open(x) });
    for (const { x, at } of day.begun) if (at > from) items.push({ kind: "started", text: x.title, time: fmtTime(x.started), go: open(x) });
    for (const { x, at } of day.done) if (at > from) items.push({ kind: "done", text: x.title, time: fmtTime(x.completed), go: open(x) });
    const counts = Object.keys(KIND).map((k) => [k, k === "needs" ? this.needsYou(p) : items.filter((x) => x.kind === k).length]).filter(([, n]) => n);
    const legend = h_flex().gap(12).items_center().children(counts.map(([k, n]) => h_flex().gap(6).items_center()
      .child(div().size(T.dot).rounded_full().bg(KIND[k][1]))
      .child(div().text_size(T.text.xs).text_color(t.muted).child(`${["blocked", "started", "done"].includes(k) ? planNumber(p, n) : n} ${KIND[k][0].toLowerCase()}`))));
    return card(t, "mp-today")
      .child(cardHeader(t, "Today", counts.length ? legend : null))
      .when(items.length === 0, (el) => el.child(div().pb(T.sp.sm).child(emptyLine(t, "mp-today-empty", planHolds(p) === null ? planPartText(p.planItems?.length ?? 0) : "Nothing yet today.", ["New task", () => openForm("task-add", { project: p.slug })]))))
      .child(v_flex().px(8).pb(8)
        .children(items.slice(0, MAX).map((it, i) => h_flex().id(`mp-today-${i}`).h(32).px(8).gap(8).items_center().rounded(T.r.panel)
          .when(Boolean(it.go), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { it.go(); cx.notify(); }))
          .child(div().flex_none().size(T.dot).rounded_full().bg(KIND[it.kind][1]))
          .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).child(it.text))
          .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(it.time))))
        .when(items.length > MAX, (el) => el.child(h_flex().id("mp-today-more").h(28).px(8).items_center().rounded(T.r.panel).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.todayAll = !this.todayAll; cx.notify(); })
          .child(div().text_size(T.text.xs).text_color(t.accent).child(`+${items.length - MAX} more`))))
        .when(Boolean(this.todayAll) && items.length > 6, (el) => el.child(h_flex().id("mp-today-less").h(28).px(8).items_center().rounded(T.r.panel).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { this.todayAll = false; cx.notify(); }).child(div().text_size(T.text.xs).text_color(t.accent).child("Show less")))));
  }

  // ------------------------------------------------------------ machines
  // One row per machine (status, CPU/RAM/disk, who can use it). Used on Overview and in the
  // Machines tab, so both read the same and never end in a half-empty tile row.
  machineRow(t, p, n, full) {
    const stats = vmStats();
    const m = machinesNow(this.machines).find((x) => x.name === n);
    const st = stats[n]; const [label, color] = vmHealth(st, m);
    const W = this.layoutW();
    const cw = this.contentW();
    const compact = cw < 680;
    const nameW = W > 1100 ? 220 : compact ? 132 : 170;
    const showSpark = full && W > 1180, showWho = full && W > 1000;
    // The project's agents that run on it, as its Agents tile and `fleetctl agent ls` count them: not every agent that may use it.
    const on = m?.here ? "" : machKey(n);
    const who = crewOfProject(p).running.filter((r) => machKey(r.machine) === on).map((r) => r.name);
    const stat = (lbl, v) => h_flex().flex_1().min_w(0).gap(compact ? 4 : 8).items_center()
      .child(div().flex_none().w(compact ? 28 : 30).text_size(T.text.xs).text_color(t.dim).child(lbl))
      .child(div().flex_1().min_w(compact ? 14 : 24).child(meter(t, v, null, 5)))
      .child(div().flex_none().w(compact ? 32 : 36).text_size(T.text.xs).text_color(t.muted).text_right().child(pct(v)));
    const rm = `mp-pm-rm-${n}`;
    // The machine a spacedock lives on: this machine for this fleet's spacedocks, the Sector for another fleet's.
    const lives = !p.herdr && !p.fm && (isLocalFleet(p.fleet) ? Boolean(m?.here) : p.fleet === n);
    const attached = p.herdr || p.machines.includes(n);
    const fault = machineFault(st, label);
    const sub = fault ? label : [m?.here ? "this machine · you are here" : "", lives ? `${p.name} lives here` : "", st?.os || m?.os || m?.host || ""].filter(Boolean).join(" · ");
    return h_flex().id(`mp-vm-row-${n}`).min_h(T.h.rowTall).py(T.sp.xs).px(12).gap(compact ? 8 : 12).items_center().border_t_1().border_color(t.border).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => openVm(n))
      .child(div().relative().flex_none().child(tile(n, { kind: "vm", size: 22, radius: 6 }))
        .child(div().absolute().right(-2).bottom(-2).size(8).rounded_full().bg(color).border_2().border_color(t.surface)))
      .child(v_flex().w(nameW).flex_none().min_w(0)
        .child(h_flex().gap(T.sp.xs).items_center().min_w(0)
          .child(div().min_w(0).whitespace_normal().text_size(T.text.sm).font_medium().child(n))
          .child(machineChip(t, m?.here ? null : n)))
        .child(machineSub(t, sub, fault)))
      .child(h_flex().flex_1().min_w(0).gap(compact ? 8 : 16).overflow_hidden().child(stat("CPU", st?.cpu)).child(stat("RAM", st?.ram)).child(stat("Disk", st?.disk)))
      .when(showSpark, (el) => el.child(spark(`pm-${n}`, (st?.cpuHistory ?? []).slice(-30), t.accent, 80, 26)))
      .when(showWho, (el) => el.child(h_flex().id(`mp-pm-who-${n}`).w(96).flex_none().gap(6).items_center()
        .tooltip(who.length ? who.join(", ") : "No agent of this project runs here")
        .child(iconEl("users", t.dim, 13)).child(div().text_size(T.text.xs).text_color(t.muted).child(`${who.length} agent${who.length === 1 ? "" : "s"}`))))
      .when(full, (el) => el.child(h_flex().flex_none().gap(4)
        .child(iconButton(t, `mp-pm-ssh-${n}`, "terminal", () => openSsh(n, p), "Open editor", { filled: true }))
        .when(attached && (p.herdr || engineHas("project", "detach")), (el) => el.child(p.herdr && (p.base ?? p.machines).includes(n)
          ? iconButton(t, rm, "unlink", () => toast(`${n} is where ${p.name} runs`, "It is not attached from here, so it cannot be detached.", "info"), `${n} is where it runs; nothing to detach`, { filled: true, color: t.dim })
          : this.confirm === rm
          ? iconButton(t, `${rm}-sure`, "unlink", (_e, cx) => {
            this.confirm = null;
            if (!p.herdr) return this.act(cx, ["project", "detach", n], { p: p.slug }, `Detached ${n}`);
            cx.spawn(async (cx) => { try { await setLocalAttach(p.slug, n, false); toast(`Detached ${n}`, "", "success"); } catch (e) { toast(`Could not detach ${n}`, String(e?.message ?? e), "error"); } this.reload(cx); });
          }, "Click again to detach", { filled: true, color: BAD })
          : iconButton(t, rm, "unlink", (_e, cx) => { this.confirm = rm; cx.notify(); cx.timer.after(3000, (cx) => { if (this.confirm === rm) { this.confirm = null; cx.notify(); } }); }, "Detach from project (the machine stays)", { filled: true })))));
  }

  // A spacedock's machines: the ones attached to it, or, with none attached, every machine in the fleet with the one
  // it lives on first (nothing to add by hand).
  machineNames(p) {
    if (p.machines.length || p.herdr || p.fm) return p.machines;
    const all = this.machines ?? [];
    const home = isLocalFleet(p.fleet) ? all.find((m) => m.here)?.name : p.fleet;
    return [home, ...all.map((m) => m.name).filter((n) => n !== home)].filter(Boolean);
  }
  machinesCard(t, p, full) {
    const names = this.machineNames(p);
    return card(t, full ? "mp-pm" : "mp-ov-vms").overflow_hidden()
      .child(cardHeader(t, `Machines (${names.length})`, full
        ? h_flex().gap(8)
          .when(p.herdr || engineHas("project", "attach"), (el) => el.child(button(t, "mp-pm-attach", "Attach Existing", () => openForm("vm-attach", { project: p.slug, attached: p.machines }), { small: true, ghost: true, iconName: "unlink" })))
          .when(engineHas("vm", "add"), (el) => el.child(button(t, "mp-pm-new", "New Machine", () => openForm("vm-add", { project: p.slug }), { small: true, ghost: true, iconName: "plus" })))
        : null))
      .when(names.length === 0, (el) => el.child(emptyLine(t, "mp-pm-empty", "No machines attached.", (p.herdr || engineHas("project", "attach")) ? ["Attach one", () => openForm("vm-attach", { project: p.slug, attached: p.machines })] : null)))
      .children(names.map((n) => this.machineRow(t, p, n, full)));
  }

  // ------------------------------------------------------------ agent page
  // One page for project agents and loose agents. Header (avatar, name, status, engine · role, project badge
  // or "loose", actions), one property strip (risk, auto-restart, model, machines, tokens, last active), then
  // full-width sections on one left edge: Now (task, action, queue), Machine access, Recent activity (runs).
  agentPage(t, p, name, cx) {
    let a = p.agents.find((x) => x.name === name);
    if (!a && !agentsRead()) return emptyLine(t, "mp-ag-reading", READING_AGENT);
    if (!a) return emptyLine(t, "mp-ag-gone", `${name} is not in ${p.name} any more.`, ["Open Agents", () => setShared("mp.view", { kind: "project", slug: p.slug, tab: "agents" })]);
    // The First Mate's own terminal, opened under its tab's name: the First Mate's page (task P30.SS2.SH3.T3).
    const own = firstMatePage(this.projects ?? [], p, a, liveAgent(p, name)?.address, firstMateTerminal());
    if (own && own.p.slug !== p.slug) return this.agentPage(t, own.p, own.a.name, cx);
    if (own) {
      const row = a;
      a = own.a;
      name = a.name;
      p = { ...p, agents: p.agents.includes(a) ? p.agents : p.agents.map((x) => (x === row ? own.a : x)) };
    }
    const f = agentFacts(this, p, a);
    const live = f.live;
    const mate = isFirstMate(a) ? mateKnown(this.projects ?? [], p, a, live) : null;
    // The spacedock its session logs are filed under: the First Mate's may be another than the page's.
    const logs = mate?.p ?? p;
    if (mate) {
      const { now, last, lastT } = logs === p ? f : agentFacts(this, logs, a, live);
      Object.assign(f, { model: mate.model, now, last, lastT });
    }
    const W = this.contentW();
    const ref = p.loose ? { kind: "loose", slug: p.slug, label: name } : { kind: "agent", slug: p.slug, name };
    // Editable access state (kept while the page is open; saved on every change). Loose agents: every machine
    // is listed; switching one on attaches it to the agent's own project.
    const accessKey = `${p.slug}/${name}/${p.machines.join(",")}/${(a.machines ?? []).join(",")}/${machinesNow(this.machines).map((m) => m.name).join(",")}/${live?.machine ?? ""}`;
    if (this.accessFor !== accessKey) {
      this.accessFor = accessKey;
      this.agentAccess = agentMachineAccess(p, a, live, machinesNow(this.machines));
    }
    // A scripted switch flip (palette access-flip:<spacedock>/<agent>/<machine>[/sudo]) runs once, as a click does.
    // cx comes from projectView (render); without it the flip waits for a render that has one.
    const ac = cx ? takeAccessCommand(p.slug, name) : null;
    const saveAccess = (cx) => {
      if (!isEngineProject(p)) { toast("Machine access: not available here", engineRefusal(p, p.name), "info"); return; }
      if (demo()) { toast("Machine access changed on screen", "Demo mode: nothing was sent.", "success"); return; }
      if (!p.loose) {
        const args = { p: p.slug, ...accessArgs(this.agentAccess) };
        cx.spawn(async (cx) => {
          const r = await saveAgentAccess(name, args);
          if (!r.ok) toast(r.refused ? "Not available for this project" : "Could not update access", r.err || "The engine gave no reason.", r.refused ? "info" : "error");
          this.reload(cx);
        });
        return;
      }
      const acc = this.agentAccess;
      const on = Object.keys(acc).filter((m) => acc[m].on);
      cx.spawn(async (cx) => {
        if (engineHas("project", "attach")) for (const m of on.filter((m) => !p.machines.includes(m))) await hp(["project", "attach", m], { p: p.slug });
        if (engineHas("project", "detach")) for (const m of p.machines.filter((m) => !on.includes(m))) await hp(["project", "detach", m], { p: p.slug });
        const r = await hp(["agent", "set", name], { p: p.slug, machines: on.join(","), sudo: on.filter((m) => acc[m].sudo).join(",") });
        if (!r.ok) toast("Could not update access", r.err, "error");
        this.reload(cx);
      });
    };
    if (ac) {
      if (flipAccess(this.agentAccess, ac.machine, ac.kind)) saveAccess(cx);
      else toast(`No ${ac.machine} on ${name}'s Machine access`, `It lists: ${Object.keys(this.agentAccess ?? {}).join(", ") || "none"}.`, "info");
    }

    // ---- header
    const badge = p.loose
      ? h_flex().flex_none().h(18).px(T.sp.sm).items_center().rounded(T.r.chip).bg(t.raised).text_size(T.text.xs).text_color(t.muted).child("loose")
      : h_flex().id("mp-ag-proj").flex_none().h(18).px(T.sp.sm).gap(T.sp.xs).items_center().rounded(T.r.chip).bg(t.raised).cursor_pointer()
        .hover((s) => s.bg(t.hover)).tooltip(`Open ${p.name}`).on_click(() => { selectProject(p.slug, "overview"); showCenter("mp-view"); })
        .child(div().size(T.dot).rounded(2).bg(p.color ?? colorFor(`project:${p.name}`))).child(div().text_size(T.text.xs).text_color(t.muted).child(p.name));
    if (!isEngineProject(p)) {
      const fm = projectKind(p).startsWith("fm-");
      const otherActs = h_flex().flex_none().gap(T.sp.sm).items_center()
        .child(live && agentStopping(p, name) ? stoppingButton(t) : live
          ? this.confirmButton(t, "mp-ag-stop", "Stop", (_e, cx) => cx.spawn(async (cx) => {
            const err = await stopAgentTerminal(p, name, live);
            if (err) toast(`Could not stop ${name}`, err, "error"); else { saidStopped(p, name, fm ? "firstmate sees it as finished." : ""); fmRefresh(); }
            this.reload(cx);
          }), { small: true, iconName: "square" }).tooltip(`Ends its terminal${live.remote ? ` ${hcAddress(p, name, live)}` : ""}`)
          : fm ? button(t, "mp-ag-start", a.startReq?.state === "pending" ? `Start requested ${reqTime(a.startReq)}` : "Ask firstmate to start",
            (_e, cx) => cx.spawn(async (cx) => { await askFirstmateStart(p, a, "pressed Start on the agent page"); this.reload(cx); }), { small: true, ghost: true, iconName: "play" })
            .tooltip(a.startReq?.state === "pending" ? "The request is with firstmate; it has not answered yet" : a.startReq?.state === "refused" ? `firstmate refused: ${a.startReq.reason}` : "Writes a start request firstmate reads; firstmate starts it")
          : button(t, "mp-ag-start", "Start", () => toast(`${name} has ended`, `Open the Herdr space ${p.name} and start an agent in a new tab.`, "info"), { small: true, ghost: true, iconName: "play" })
            .tooltip("Start it in its Herdr space"))
        .when(Boolean(live), (el) => el.child(button(t, "mp-ag-term", "Terminal", () => { if (showAgentTerminal(p, name, live) && !live.remote) showCenter("mp-terms"); }, { small: true, ghost: true, iconName: "terminal" })))
        .when(Boolean(live), (el) => el.child(button(t, "mp-ag-chat", "Message", () => setShared("mp.chatGo", { name, text: `@${name} `, at: Date.now() }), { small: true, ghost: true, iconName: "messages" }).tooltip("Typed into its terminal")))
        .child(iconButton(t, "mp-ag-more", "more", () => openActions(ref), "More  (.)", { size: T.h.btnSm }));
      this._otherActs = otherActs;
    } else this._otherActs = null;
    const actions = this._otherActs ?? h_flex().flex_none().gap(T.sp.sm).items_center()
      .child(live && agentStopping(p, name) ? stoppingButton(t) : live
        ? this.confirmButton(t, "mp-ag-stop", "Stop", () => { markManualStop(p.slug, name); stopTreeSaid(live.address, name, p); }, { small: true, iconName: "square" })
        : button(t, "mp-ag-start", "Start", () => { resetRestarts(p.slug, name); startAgent(p, a); }, { small: true, primary: true, iconName: "play" }))
      .when(engineHas("task", "assign"), (el) => el.child(button(t, "mp-ag-task", "Assign Task", () => openForm("task-add", { project: p.slug, for: name }), { small: true, ghost: true, iconName: "plus" })))
      .child(button(t, "mp-ag-chat", "Chat", () => setShared("mp.chatGo", { name, text: "", at: Date.now() }), { small: true, ghost: true, iconName: "messages" }))
      .child(iconButton(t, "mp-ag-access", "key", () => openForm("project-secrets", { project: p.slug }), "Project access (tokens it may use)", { size: T.h.btnSm }))
      .child(iconButton(t, "mp-ag-more", "more", () => openActions(ref), "More: jump to terminal, remove…  (.)", { size: T.h.btnSm }));
    const head = (W < 700 ? v_flex().gap(T.sp.md).items_start() : h_flex().gap(T.sp.lg).items_center()).on_size_change(measure("agent.head"))
      .child(h_flex().flex_1().min_w(0).gap(T.sp.lg).items_center()
        .child(agentAvatar(t, name, live, 36))
        .child(v_flex().flex_1().min_w(0).gap(T.sp.xxs)
          .child(h_flex().gap(T.sp.md).items_center()
            .child(div().min_w(0).truncate().text_size(T.text.lg).font_semibold().child(name))
            .child(pill(t, agentWord(p, a, live), live ? statusColor(t, live.status) : t.dim))
            // Team lead: answers team messages and plans epics (… → Set as lead on another agent).
            .when(!p.loose && leadOf(p) === name, (el) => el.child(h_flex().id("mp-ag-lead").flex_none().h(T.h.chip).px(T.sp.sm).items_center().rounded(T.r.chip).bg(t.raised)
              .tooltip("Team lead: answers the team's messages and plans epics").child(div().text_size(T.text.xs).text_color(t.muted).child("Team lead")))))
          .child(h_flex().min_w(0).gap(T.sp.sm).items_center()
            .child(machineChip(t, agentMachine(p, a, live), T.text.sm))
            .child(tagChips(t, mate ? mate.tags : shownTags(p.slug, a, live), { size: T.text.sm }))
            .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim)// Also the name its terminal goes by, where that is another: the bars and the side list call it so (T93).
            .child(`${f.engine}${a.role ? " · " + a.role : ""}${live?.name && live.name !== name ? " · " + live.name : ""}`))
            .child(badge))))
      .child(actions);

    // ---- property strip: every cell the same height, label above value.
    // A row read as the First Mate keeps its tab's name; its sessions are filed under the First Mate's.
    const tk = mate?.tokens ?? actTokens(p.slug, name), tokRead = demo() || actHasData(logs.slug) || logsRead();
    // "none" only after a read that worked: a round that failed leaves them unknown.
    const tokGood = demo() || actHasData(logs.slug) || Boolean(globalThis.__fvActivity?.polls);
    const sum =(v) => v[0] + v[1] + v[2] + v[3];
    const autoOn = autoRestartOn(p, a);
    const cell = (id, label, content, tip, grow = true) => {
      let el = v_flex().id(id).min_w(0).h(60).px(T.pad.card).justify_center().gap(T.sp.xs)
        .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(label))
        .child(typeof content === "string" ? h_flex().h(T.h.btnSm).items_center().min_w(0).truncate().text_size(T.text.sm).text_color(t.foreground).child(content) : content);
      el = grow ? el.flex_1() : el.flex_none();
      return tip ? el.tooltip(tip) : el;
    };
    const machinesN = Object.values(this.agentAccess ?? {}).filter((x) => x.on).length;
    const cells = [
      cell("mp-ag-p-risk", "Risk", riskSeg(t, "mp-ag-risk", riskOf(a), (cx, val) => {
        if (!isEngineProject(p)) { toast("Risk level: not available here", engineRefusal(p, p.name), "info"); return; }
        a.risk = val;
        this.act(cx, ["agent", "set", name], { p: p.slug, risk: val }, `${name}: ${RISKS.find((r) => r[0] === val)[1]}`);
        cx.notify();
      }), null, false),
      cell("mp-ag-p-auto", "Auto-restart", h_flex().h(T.h.btnSm).gap(T.sp.md).items_center()
        .child(autoRestartSwitch(t, p, a, (cx, on) => this.act(cx, ["agent", "set", name], { p: p.slug, autorestart: on ? "on" : "off" }, undefined, `auto:${p.slug}:${name}`)))
        .child(div().text_size(T.text.sm).text_color(autoOn ? t.foreground : t.muted).child(autoOn ? "On" : "Off")),
        p.loose ? "Start it again when it stops while you wait for its answer" : "Start it again when it stops while it still has To Do / In Progress tasks", false),
      cell("mp-ag-p-model", "Model", f.model || (mate ? NOT_KNOWN : "model unknown"),`${f.engine}${f.model ? " · " + f.model : ""}`),
      cell("mp-ag-p-vms", "Machines", machinesN ? `${machinesN}${machinesN === machinesNow(this.machines).length ? " (all)" : ""}` : "None",
        Object.keys(this.agentAccess ?? {}).filter((m) => this.agentAccess[m].on).join(", ") || "No machine access"),
      cell("mp-ag-p-tok", "Tokens today · 7d", tk.has ? `${fmtTok(sum(tk.today))} · ${fmtTok(sum(tk.d7))}` : mate && tokGood ? NOT_KNOWN : tokGood ? "none" : tokRead ? "not read" : "…",
        tk.has ? `Today ${fmtTok(sum(tk.today))} · 7 days ${fmtTok(sum(tk.d7))} · total ${fmtTok(sum(tk.total))}` : !demo() && logsWhy() ? `This computer's session logs could not be read: ${logsWhy()}` : tokGood ? "No session of it is in this computer's logs; one on another machine is counted there" : "Reading this computer's session logs…"),
      cell("mp-ag-p-last", "Last active", live?.status === "working" ? "now" : f.lastT ? relShort(f.lastT) : mate ? NOT_KNOWN : "none", f.lastT ? new Date(f.lastT).toLocaleString() : "No activity recorded"),
    ];
    const per = W >= 1000 ? 6 : 3;
    const stripRows = [];
    for (let i = 0; i < cells.length; i += per) stripRows.push(cells.slice(i, i + per));
    const strip = v_flex().id("mp-ag-props").w_full().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).overflow_hidden()
      .children(stripRows.map((r, ri) => h_flex().id(`mp-ag-props-r${ri}`).w_full().when(ri > 0, (e) => e.border_t_1().border_color(t.border))
        .children(r.map((c, ci) => (ci > 0 ? c.border_l_1().border_color(t.border) : c)))));

    return v_flex().w_full().gap(T.sp.xl)
      .child(head)
      .child(strip)
      .child(this.agentNow(t, p, a, f))
      .child(v_flex().w_full()
        .child(section(t, "Machine access", { count: `${machinesN} of ${Object.keys(this.agentAccess ?? {}).length}`,
          right: h_flex().pr(T.pad.card).gap(T.sp.md).text_size(T.text.xs).text_color(t.dim).child(div().w(52).text_center().child("Access")).child(div().w(52).text_center().child("Sudo")) }))
        .child(this.agentAccessList(t, p, saveAccess)))
      .child(this.agentRuns(t, p, name, logs, Boolean(mate)));
  }

  // "Now": the current task (progress) and what the agent is doing this minute, then its queue.
  agentNow(t, p, a, f) {
    const name = a.name;
    const live = f.live;
    const mine = p.tasks.filter((x) => x.agent === name);
    const order = ["doing", "review", "blocked", "todo", "backlog"];
    const queue = order.flatMap((s) => mine.filter((x) => x.status === s)).filter((x) => x.id !== f.cur?.id);
    const k = f.now ? KIND[f.now.kind] ?? KIND.tool : null;
    const openTasks = () => { this.taskFilter = name; this.taskMode = "agents"; this.laneOpen = { [name]: true }; this.taskFor = p.slug; setShared("mp.view", { kind: "project", slug: p.slug, tab: "tasks" }); };
    const doing = f.cur
      ? h_flex().id("mp-ag-cur").w_full().min_h(T.h.rowTall).px(T.pad.card).gap(T.sp.md).items_center().cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => openTaskPanel(p.slug, f.cur.id))
        .child(div().flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[f.cur.status]))
        .child(div().flex_none().w(36).text_size(T.text.xs).text_color(t.dim).child(`#${f.cur.id}`))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).font_medium().child(f.cur.title))
        .when(f.cur.status === "blocked" && Boolean(f.cur.blocked_reason), (e) => e.child(div().flex_none().max_w(260).truncate().text_size(T.text.xs).text_color(BAD).child(f.cur.blocked_reason)))
        .child(div().flex_none().w(120).child(meter(t, f.cur.progress ?? 0, null, 4)))
        .child(div().flex_none().w(36).text_right().text_size(T.text.xs).text_color(t.muted).child(`${f.cur.progress ?? 0}%`))
      : h_flex().w_full().h(T.h.rowTall).px(T.pad.card).items_center().text_size(T.text.sm).text_color(t.dim)
        .child(isFirstMate(a) && live ? "The First Mate takes its orders from you and works no Task."
          : p.loose ? (live ? "Talking with you in the chat." : agentsRead() ? `${stateText(p, { ...f.a, name }, live)}. A message in the chat starts it.` : READING_AGENT)
            : live ? f.task || agentNoTask(p, a) : agentsRead() ? `${stateText(p, { ...f.a, name }, live)} · no task in progress.` : READING_AGENT);
    const action = h_flex().w_full().h(T.h.row).px(T.pad.card).gap(T.sp.md).items_center().border_t_1().border_color(t.border)
      .child(k ? iconEl(k[0], k[1], 13) : iconEl(live ? "clock" : "square", t.dim, 13))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(f.now ? t.foreground : t.dim)
        .child(f.now ? f.now.text : f.last?.text ? `${agentWord(p, { ...f.a, name }, live)} · last: ${f.last.text}` : agentWord(p, { ...f.a, name }, live)))
      .when(Boolean(f.now?.t ?? f.last?.t), (e) => e.child(relTime(t, "mp-ag-now-ts", f.now?.t ?? f.last.t)));
    const supAction = supervisorStatusOf(p.slug, name)?.lastAction ?? null;
    const shown = queue.slice(0, 4);
    return v_flex().w_full()
      .child(section(t, "Now", { right: mine.length ? h_flex().id("mp-ag-tasks-all").gap(T.sp.xs).items_center().cursor_pointer().on_click((_e, cx) => { openTasks(); cx.notify(); })
        .child(div().text_size(T.text.xs).font_medium().text_color(t.accent).child(`All tasks (${mine.length})`)).child(iconEl("chevron-right", t.accent, 11)) : null }))
      .child(card(t, "mp-ag-now").overflow_hidden()
        .child(doing)
        .child(action)
        .when(Boolean(supAction), (e) => e.child(h_flex().w_full().h(T.h.rowDense).px(T.pad.card).gap(T.sp.md).items_center().border_t_1().border_color(t.border)
          .child(iconEl("bell", t.dim, 12))
          .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(`Watcher: ${supAction.detail}`))
          .when(Boolean(supAction?.ts), (x) => x.child(relTime(t, "mp-ag-sup-ts", supAction.ts)))))
        .when(shown.length > 0, (e) => e.child(v_flex().border_t_1().border_color(t.border).px(T.sp.xs).py(T.sp.xs)
          .child(div().px(T.sp.md).h(20).text_size(T.text.xs).text_color(t.dim).child(`Queue · ${queue.length}`))
          .children(this.agentTaskLines(t, shown)))));
  }

  // Machine access, compact: one 28 px row per machine (health, access and sudo switches).
  agentAccessList(t, p, save) {
    const acc = this.agentAccess ?? {};
    const names = Object.keys(acc);
    const stats = vmStats();
    if (!names.length) return card(t, "mp-ag-acc").child(emptyLine(t, "mp-ag-acc-empty", p.loose ? "No machines yet." : "This project has no machines yet.",
      p.loose ? (engineHas("vm", "add") ? ["Add a machine", () => openForm("vm-add", {})] : null) : (p.herdr || engineHas("project", "attach")) ? ["Attach one", () => openForm("vm-attach", { project: p.slug, attached: p.machines })] : null));
    // As they are now: the page's own copy of the list called a cut machine Online (task P30.SS1.SH1.T63).
    const machines = machinesNow(this.machines);
    return card(t, "mp-ag-acc").overflow_hidden().py(T.sp.xs).children(names.map((n, i) => {
      const x = acc[n];
      const m = machines.find((y) => y.name === n);
      const [label, color] = vmHealth(stats[n], m);
      const why = label === "Degraded" ? degradedReason(stats[n], m) : "";
      const sudoAvail = Boolean(m?.sudo);
      return h_flex().id(`mp-ag-acc-${i}`).h(T.h.row).px(T.pad.card).gap(T.sp.md).items_center()
        .child(tile(n, { kind: "vm", size: 16, radius: 4 }))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(x.on ? t.foreground : t.muted).child(n))
        .when(Boolean(why), (e) => e.child(h_flex().id(`mp-ag-acc-why-${i}`).flex_1().min_w(0).tooltip(why)
          .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(WARN).child(why))))
        .child(h_flex().flex_none().w(110).gap(T.sp.sm).items_center().child(div().size(T.dot).rounded_full().bg(color)).child(div().text_size(T.text.xs).text_color(t.dim).child(label)))
        .child(h_flex().flex_none().w(52).justify_center()
          .child(switchEl(t, `mp-ag-acc-on-${i}`, x.on, (cx) => { x.on = !x.on; if (!x.on) x.sudo = false; save(cx); cx.notify(); })))
        .child(h_flex().id(`mp-ag-acc-sut-${i}`).flex_none().w(52).justify_center().tooltip(sudoAvail ? "Let this agent use sudo here" : "Sudo is off for this machine")
          .child(switchEl(t, `mp-ag-acc-su-${i}`, x.sudo, (cx) => { x.sudo = !x.sudo; if (x.sudo) x.on = true; save(cx); cx.notify(); }, !sudoAvail)));
    }));
  }

  // Recent activity: the agent's last 5 runs; "All runs" opens the project's Activity filtered to it.
  agentRuns(t, p, name, logs = p, mate = false) {
    // Either of the First Mate's names: its steps and its messages may carry different ones.
    const names = namesOfAgent(p.agents.find((x) => x.name === name) ?? { name }).map((n) => n.toLowerCase());
    const runs = projectRuns(this, logs, null).filter((r) => (r.names ?? [r.a]).some((n) => names.includes(String(n).toLowerCase())));
    return v_flex().w_full()
      .child(section(t, "Recent activity", { count: runs.length > 5 ? `5 latest of ${runs.length} runs` : runs.length ? `${runs.length} run${runs.length === 1 ? "" : "s"}` : null,
        right: runs.length ? h_flex().id("mp-ag-runs-all").gap(T.sp.xs).items_center().cursor_pointer().on_click((_e, cx) => { openProjectActivity(this, logs.slug, { agent: name }); cx.notify(); })
          .child(div().text_size(T.text.xs).font_medium().text_color(t.accent).child("All runs")).child(iconEl("chevron-right", t.accent, 11)) : null }))
      .child(card(t, "mp-ag-runs").p(T.sp.xs)
        .when(runs.length === 0, (e) => e.child(emptyLine(t, "mp-ag-runs-empty", this.eventsOf !== p.slug && !demo() ? "Reading the activity…" : chatUnread(p.slug) ?? (mate ? `Last activity ${NOT_KNOWN}.` : "No activity yet."))))
        .children(runList(this, t, logs, runs.slice(0, 5), { showAgent: false, idp: "mp-ag-run" })));
  }

  // Agent detail: open tasks (in progress first; 15 unless expanded) and the 5 latest done.
  agentTaskLines(t, mine) {
    const order = ["doing", "review", "blocked", "todo", "backlog"];
    const act = order.flatMap((s) => mine.filter((x) => x.status === s));
    const done = mine.filter((x) => x.status === "done").sort((a, b) => String(b.completed ?? "").localeCompare(String(a.completed ?? ""))).slice(0, 5);
    const lines = (this.adAllTasks ? act : act.slice(0, 15)).map((x) => this.taskLine(t, x));
    if (act.length > 15) lines.push(h_flex().id("mp-ad-tasks-more").h(28).px(8).items_center().rounded(T.r.panel).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.adAllTasks = !this.adAllTasks; cx.notify(); })
      .child(div().text_size(T.text.xs).text_color(t.accent).child(this.adAllTasks ? "Show less" : `Show ${act.length - 15} more open`)));
    return [...lines, ...done.map((x) => this.taskLine(t, x))];
  }
  // `menu` ({ p, cx }): on the Tasks tab, the line opens the ticket's menu (tasksview.js); the agent's page draws it without.
  taskLine(t, x, menu = null) {
    const [plabel, pcolor] = PRIO[x.priority] ?? PRIO.normal;
    const slug = this.project?.slug;
    const line = h_flex().id(`mp-tl-${x.id}`).h(32).px(8).gap(8).items_center().rounded(T.r.panel).cursor_pointer().hover((s) => s.bg(t.hover))
      .when(Boolean(menu), (el) => el.border_1().border_color(clear))
      .on_click(() => openTaskPanel(slug, x.id))
      .child(div().flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[x.status]))
      .child(div().flex_none().w(36).text_size(T.text.xs).text_color(t.dim).child(`#${x.ref ?? x.id}`))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(x.status === "done" ? t.muted : t.foreground).child(x.title))
      .when(x.epic != null && x.epic !== "", (el) => el.child(div().flex_none().max_w(160).truncate().text_size(T.text.xs).text_color(t.dim)
        .child(`↳ #${x.epic} ${this.project?.tasks?.find((z) => String(z.id) === String(x.epic))?.title ?? ""}`)))
      .when(x.priority !== "normal", (el) => el.child(div().text_size(T.text.xs).text_color(pcolor).child(plabel)))
      .child(div().flex_none().w(90).text_size(T.text.xs).text_color(t.muted).child(TASK_EN[x.status]));
    return this.navMark(menu ? this.withTicketMenu(t, line, x, menu) : line,
    { key: `t:${x.id}`, open: () => openTaskPanel(slug, x.id), ref: { kind: "task", slug, id: x.id }, ...(menu ? { keys: ticketKeys(this, menu.cx, menu.p, "tt", x.id) } : {}) });
  }
  /** A ticket's line or card on the Tasks tab with the right button's menu (task P33.SS1.SH2.T7). */
  withTicketMenu(t, el, x, { p, cx }) { return ticketMenu(this, t, cx, p, "tt", el, x.id); }

  // ------------------------------------------------------------ tasks
  // Unfinished dependencies of a task (byId: Map id -> task, built once per render).
  waitsOf(p, x, byId) {
    return waitsIn(x, byId ?? boardFacts(p.tasks).byId);
  }
  // Compact card (dense board): one line - #id, title, priority mark, agent avatar.
  taskCardSlim(t, p, x, byId) {
    const [plabel, pcolor] = PRIO[x.priority] ?? PRIO.normal;
    const sel = taskPanelOpen(p.slug, x.id);
    const waits = this.waitsOf(p, x, byId);
    return h_flex().id(`mp-card-${x.id}`).min_w(0).h(T.h.row).px(8).gap(6).items_center().rounded(T.r.ctrl).bg(t.surface).border_1()
      .border_color(sel ? t.accent : t.border).cursor_pointer().hover((s) => s.border_color(sel ? t.accent : t.input))
      .tooltip(`#${x.id} ${x.title}${x.agent ? " · " + x.agent : ""}${x.priority !== "normal" ? " · " + plabel : ""}${waits.length ? " · waits for " + waits.map((d) => "#" + d).join(", ") : ""}${x.epic != null ? ` · epic #${x.epic} ${byId?.get(String(x.epic))?.title ?? ""}` : ""}`)
      .on_click(() => openTaskPanel(p.slug, x.id))
      .when(x.priority !== "normal", (el) => el.child(div().flex_none().w(3).h(14).rounded(2).bg(pcolor)))
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`#${x.ref ?? x.id}`))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(x.status === "done" ? t.muted : t.foreground).child(x.title))
      .when(waits.length > 0, (el) => el.child(iconEl("clock", WARN, 11)))
      .when(x.status === "doing", (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.muted).child(`${x.progress ?? 0}%`)))
      .child(agentAvatar(t, x.agent ?? "?", null, 18));
  }
  // Board card, short and neat: the title on one line (12px), then one meta line —
  // #id · agent avatar · priority dot · machine — and a 2px progress line while in progress.
  taskCard(t, p, x, byId) {
    const [plabel, pcolor] = PRIO[x.priority] ?? PRIO.normal;
    const live = x.agent ? liveAgent(p, x.agent) : null;
    const sel = taskPanelOpen(p.slug, x.id);
    const waits = this.waitsOf(p, x, byId);
    const tip = [`#${x.id} ${x.title}`, x.agent ? x.agent : "Unassigned", x.priority !== "normal" ? plabel : null, x.machine || null,
      waits.length ? `waits for ${waits.map((d) => "#" + d).join(", ")}` : null, x.status === "blocked" && x.blocked_reason ? x.blocked_reason : null].filter(Boolean).join(" · ");
    return v_flex().id(`mp-card-${x.id}`).min_w(0).gap(T.sp.xs).px(T.sp.md).pt(T.sp.sm).pb(x.status === "doing" ? T.sp.xs : T.sp.sm).rounded(T.r.ctrl).bg(t.surface).border_1()
      .border_color(sel ? t.accent : t.border).cursor_pointer().hover((s) => s.border_color(sel ? t.accent : t.input)).on_click(() => openTaskPanel(p.slug, x.id))
      .tooltip(tip)
      // Title: up to two wrapped lines (cut with "…" after the second), never a one-line truncation.
      .child(div().min_w(0).max_h(2 * T.lh.sm).overflow_hidden().whitespace_normal().text_size(T.text.sm).line_height(`${T.lh.sm}px`)
        .text_color(x.status === "done" ? t.muted : t.foreground).child(clamp2(x.title, Math.floor(((this.boardColW ?? 220) - 2 * T.sp.md - 2) / (T.text.sm * 0.6)))))
      // Task of an epic: one dim line "↳ #N epic title".
      .when(x.epic != null && x.epic !== "", (el) => el.child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim)
        .child(`↳ #${x.epic} ${byId?.get(String(x.epic))?.title ?? ""}`)))
      .child(h_flex().min_w(0).h(18).gap(T.sp.sm).items_center()
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`#${x.ref ?? x.id}`))
        .child(agentAvatar(t, x.agent ?? "?", live, 18))
        .when(x.priority !== "normal", (el) => el.child(div().flex_none().size(T.dot).rounded_full().bg(pcolor)))
        .when(waits.length > 0, (el) => el.child(iconEl("clock", WARN, 10)))
        .when(x.status === "blocked", (el) => el.child(div().flex_none().size(T.dot).rounded_full().bg(BAD)))
        .when(Boolean(x.machine), (el) => el.child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(x.machine)))
        .child(div().flex_1())
        .when(x.status === "doing", (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.muted).child(`${x.progress ?? 0}%`)))
        .when(x.status === "done", (el) => el.child(relTime(t, `mp-card-ts-${x.id}`, x.completed ?? x.created))))
      .when(x.status === "doing", (el) => el.child(div().pt(T.sp.xs).child(meter(t, x.progress ?? 0, null, 2))));
  }

  // Tasks scale to hundreds: filters (agent, search, quick) narrow the list; columns and lanes show
  // a capped number of cards with "Show more"; the board turns compact (one line per card) when busy.
  taskSearchState() {
    if (!this.taskSearch) {
      this.taskSearch = InputState.new({ placeholder: "Search tasks or #id" });
      this.taskSearch.on("change", (_e, cx) => { this.taskQ = this.taskSearch.value().trim().toLowerCase(); this.colShow = {}; cx.notify(); });
    }
    return this.taskSearch;
  }
  // Agent filter for big teams (> 6 agents): one dropdown with a search field and open-task counts.
  agentDropdown(t, names, openOf) {
    const open = this.agentMenu === true;
    const q = this.agentPickQ ?? "";
    const total = [...openOf.values()].reduce((a, b) => a + b, 0);
    const shown = [...names].filter((n) => !q || n.toLowerCase().includes(q)).sort((a, b) => (openOf.get(b) ?? 0) - (openOf.get(a) ?? 0) || a.localeCompare(b));
    const pick = (n) => (_e, cx) => { this.taskFilter = n; this.agentMenu = false; this.colShow = {}; restoreFocus("agent-filter"); cx.notify(); };
    const item = (key, label, n, on, go, lead) => h_flex().id(`mp-tfd-${key}`).flex_none().h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
      .text_size(T.text.sm).hover((s) => s.bg(t.hover)).on_click(go)
      .child(lead ?? div().w(0)).child(div().flex_1().min_w(0).truncate().child(label))
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(String(n)))
      .child(on ? iconEl("check", t.accent, 12) : div().w(12));
    return Popover.new("mp-tfd").anchor("top_left").open(open)
      .on_open_change((o, cx) => { this.agentMenu = o; popFocus(o, "agent-filter"); if (o) cx.spawn(async () => this.agentPickState().focus()); cx.notify(); })
      .trigger(h_flex().id("mp-tfd-t").flex_none().h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
        .bg(this.taskFilter ? t.selected : t.raised).border_1().border_color(open || this.taskFilter ? t.accent : t.border).text_size(T.text.sm)
        .child(div().text_color(t.dim).child("Agent"))
        .child(div().max_w(150).truncate().text_color(this.taskFilter ? t.foreground : t.muted).child(this.taskFilter ?? "All"))
        .when(Boolean(this.taskFilter), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(String(openOf.get(this.taskFilter) ?? 0))))
        .child(iconEl("chevron-down", t.dim, 11)))
      .content(v_flex().w(260).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_md()
        .child(h_flex().h(T.h.input).mx(T.sp.xs).mt(T.sp.xs).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(iconEl("search", t.dim, 12))
          .child(Input.new(this.agentPickState()).flex_1().h(24).text_size(T.text.sm).text_color(t.foreground)))
        .child(v_flex().id("mp-tfd-l").max_h(300).overflow_y_scroll().py(T.sp.xs)
          .when(!q, (el) => el.child(item("all", "All agents", total, !this.taskFilter, pick(null))))
          .when(shown.length === 0, (el) => el.child(div().px(T.sp.lg).py(T.sp.md).text_size(T.text.sm).text_color(t.dim).child("No agent matches.")))
          .children(shown.map((n) => item(n, n, openOf.get(n) ?? 0, this.taskFilter === n, pick(this.taskFilter === n ? null : n), agentAvatar(t, n, liveAgent(this.project, n), 14))))));
  }
  // Epics (project sub-view "Epics", Alt+4): one row per epic — green bar, EPIC, #id title, lead, plan state,
  // progress n/m, updated. Click / Enter opens the epic in the task panel; the chevron or → lists its tasks
  // (← folds them). Epics never sit in a board column (their status follows their tasks).
  // The Epics page says once what the plan calls its epics (task P30.SS2.SH4.T5, message 7), on the tree and the table.
  epicsWords(p) {
    const epic = levelNames(p.labels).epic;
    return epic === "Epic" ? "" : `${plural(epic, 2)} are this project's epics.`;
  }
  epicsNoteLine(t, p) {
    return div().id("mp-epics-note").text_size(T.text.sm).text_color(t.muted).child(this.epicsWords(p));
  }
  epicsTab(t, p) {
    const all = p.tasks.filter(isEpic);
    const PRI = { urgent: 0, high: 1, normal: 2, low: 3 };
    // An epic whose tasks are all done is done (bug B4), whatever its own status says.
    const epicDone = (e) => { const k = epicKids(p, e); return e.status === "done" || (k.length > 0 && k.every((y) => y.status === "done")); };
    // The most urgent first, then the owner's order, then the number (task P30.SS1.SH1.T62).
    const open = inMyOrder(all.filter((e) => !epicDone(e)).sort(compareTasks)).sort((a, b) => (PRI[a.priority] ?? 2) - (PRI[b.priority] ?? 2));
    const done = all.filter(epicDone).sort((a, b) => String(b.completed ?? "").localeCompare(String(a.completed ?? "")));
    const showDone = Boolean(this.epicsShowDone);
    this.epicOpen ??= {};
    // Design previews (dev bridge): shared "mp.devEpicOpen" = { id, at } expands that epic once.
    const dev = shared("mp.devEpicOpen");
    if (dev?.at && dev.at !== this.devEpicAt) { this.devEpicAt = dev.at; this.epicOpen[dev.id] = true; }
    const ORDER = { doing: 0, review: 1, blocked: 2, todo: 3, backlog: 4, done: 5 };
    const w = Math.floor(this.layoutW()) - 2 * T.sp.xxl;
    // The title keeps at least ~200 px: the side columns give way first (Mac, chat open: a 620 px centre left
    // "Deli…" of "Delivery: the PC first, …"; task P1.SS2.SH1.T13). Updated goes, then the lead's name, then the
    // plan state's words (its dot stays, the words are in the tooltip).
    const showWhen = w >= 900, showLeadName = w >= 760, showPlanWords = w >= 520;
    const planW = showPlanWords ? 132 : 12;
    const newEpic = () => openForm("task-add", { project: p.slug, asEpic: true });
    // Plan state in plain words: needs plan / awaiting approval / revise / in progress / done.
    const planOf = (e, kids) => {
      // A parent's status follows its tasks (bug B4): all done is Done whatever the epic's own status says.
      if (e.status === "done" || (kids.length && kids.every((k) => k.status === "done"))) return ["Done", OK];
      if (!kids.length) return ["Needs plan", t.muted];
      if (e.plan === "pending") return ["Awaiting approval", WARN];
      if (e.plan === "revise") return ["Revise plan", BAD];
      if (kids.some((k) => k.status !== "backlog" && k.status !== "todo")) return ["In progress", TASK_COLOR.doing];
      return ["Planned", TASK_COLOR.todo];
    };
    const latest = (e, kids) => [e, ...kids].flatMap((x) => [x.completed, x.started, x.created]).filter(Boolean).sort().pop() ?? null;
    const head = h_flex().h(T.h.rowDense).pl(T.sp.xxl + T.sp.lg + 3).pr(T.sp.md).gap(T.sp.md).items_center().border_b_1().border_color(t.border)
      .text_size(T.text.xs).text_color(t.dim)
      .child(div().flex_1().min_w(0).child("Epic"))
      .child(div().flex_none().w(showLeadName ? 140 : 24).when(showLeadName, (el) => el.child("Lead")))
      .child(div().flex_none().w(planW).when(showPlanWords, (el) => el.child("Plan")))
      .child(div().flex_none().w(120).child("Progress"))
      .when(showWhen, (el) => el.child(div().flex_none().w(56).child("Updated")));
    const row = (e) => {
      const kids = epicKids(p, e);
      const n = kids.length, d = kids.filter((k) => k.status === "done").length;
      const [label, lc] = planOf(e, kids);
      const isOpen = Boolean(this.epicOpen[e.id]);
      const toggle = (v) => (cx) => { this.epicOpen[e.id] = v ?? !this.epicOpen[e.id]; cx?.notify?.(); };
      const when = latest(e, kids);
      const line = this.navMark(h_flex().id(`mp-epic-${e.id}`).h(T.h.rowTall).pr(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
        .bg(taskPanelOpen(p.slug, e.id) ? t.selected : clear).hover((s) => s.bg(t.hover))
        .on_click(() => openTaskPanel(p.slug, e.id)).tooltip(`Epic #${e.id} ${e.title} · lead ${e.agent ?? "—"} · ${label} · ${d}/${n} done`)
        .child(h_flex().id(`mp-epic-x-${e.id}`).flex_none().size(20).items_center().justify_center().rounded(T.r.chip).hover((s) => s.bg(t.raised))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); toggle()(cx); })
          .tooltip(isOpen ? "Hide its tasks (←)" : "Show its tasks (→)")
          .child(iconEl(isOpen ? "chevron-down" : "chevron-right", t.dim, 11)))
        .child(div().flex_none().w(3).h(20).rounded(2).bg(OK))
        .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(OK).child("EPIC"))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`#${e.ref ?? e.id}`))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(e.status === "done" ? t.muted : t.foreground).child(e.title))
        .child(h_flex().flex_none().w(showLeadName ? 140 : 24).gap(T.sp.sm).items_center()
          .child(agentAvatar(t, e.agent ?? "?", e.agent ? liveAgent(p, e.agent) : null, 18))
          .when(showLeadName, (el) => el.child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(e.agent ?? "Unassigned"))))
        .child(h_flex().flex_none().w(planW).gap(T.sp.sm).items_center()
          .child(div().flex_none().size(T.dot).rounded_full().bg(lc))
          .when(showPlanWords, (el) => el.child(div().min_w(0).truncate().text_size(T.text.xs).text_color(lc === t.muted ? t.muted : lc).child(label))))
        .child(h_flex().flex_none().w(120).gap(T.sp.sm).items_center()
          .child(div().flex_1().child(meter(t, n ? (100 * d) / n : 0, OK, 3)))
          .child(div().flex_none().w(36).text_size(T.text.xs).text_color(t.muted).child(`${d}/${n}`)))
        .when(showWhen, (el) => el.child(div().flex_none().w(56).child(relTime(t, `mp-epic-ts-${e.id}`, when)))),
      { key: `ep:${e.id}`, open: () => openTaskPanel(p.slug, e.id), ref: { kind: "task", slug: p.slug, id: e.id },
        keys: { e: () => openInPlan(p.slug, e.id, true), right: toggle(true), l: toggle(true), left: toggle(false), h: toggle(false) } });
      if (!isOpen) return line;
      const sorted = [...kids].sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3) || compareTasks(a, b));
      return v_flex().child(line).child(v_flex().pl(T.sp.xxl + T.sp.lg + 3).pr(T.sp.md).pb(T.sp.sm)
        .when(!sorted.length, (el) => el.child(h_flex().h(T.h.rowDense).px(T.sp.sm).items_center().text_size(T.text.xs).text_color(t.dim)
          .child(`No tasks yet: ${e.agent ?? "the lead"} plans them (hp epic plan ${e.id}).`)))
        .children(sorted.map((k) => this.navMark(h_flex().id(`mp-ek-${k.id}`).h(T.h.row).px(T.sp.sm).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click(() => openTaskPanel(p.slug, k.id))
          .child(div().flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[k.status] ?? t.dim))
          .child(div().flex_none().w(36).text_size(T.text.xs).text_color(t.dim).child(`#${k.ref ?? k.id}`))
          .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(k.status === "done" ? t.muted : t.foreground).child(k.title))
          .child(div().flex_none().w(84).text_size(T.text.xs).text_color(t.muted).child(TASK_EN[k.status] ?? k.status))
          .child(agentAvatar(t, k.agent ?? "?", k.agent ? liveAgent(p, k.agent) : null, 18)),
        { key: `t:${k.id}`, open: () => openTaskPanel(p.slug, k.id), ref: { kind: "task", slug: p.slug, id: k.id }, keys: { e: () => openInPlan(p.slug, k.id, true) } })))
        .child(h_flex().id(`mp-ek-add-${e.id}`).h(T.h.rowDense).px(T.sp.sm).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click(() => openForm("task-add", { project: p.slug, epic: e.id }))
          .child(iconEl("plus", t.dim, 11)).child(div().text_size(T.text.xs).text_color(t.muted).child("Add task"))));
    };
    const list = [...open, ...(showDone ? done : [])];
    return v_flex().gap(12)
      .when(Boolean(this.epicsWords(p)), (el) => el.child(this.epicsNoteLine(t, p)))
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().text_size(T.text.xs).text_color(t.muted).child(`${open.length} open${done.length ? ` · ${done.length} done` : ""}`))
        .child(div().flex_1())
        .when(done.length > 0, (el) => el.child(button(t, "mp-epics-done", showDone ? "Hide done" : `Show done (${done.length})`, (_e, cx) => { this.epicsShowDone = !showDone; cx?.notify?.(); }, { small: true, ghost: true })))
        .child(button(t, "mp-epics-add", "New Epic", newEpic, { small: true, primary: true, iconName: "plus" })))
      .child(card(t, "mp-epics").p(T.sp.xs)
        .when(!list.length, (el) => el.child(emptyLine(t, "mp-epics-empty", all.length ? "All epics are done." : "No epics yet.", all.length ? null : ["New epic", newEpic])))
        .when(list.length > 0, (el) => el.child(head))
        .children(list.map(row)));
  }
  // Tasks: one quiet line pointing to the Epics view ("3 Planets open →").
  epicHint(t, p) {
    const open = boardFacts(p.tasks).epicsOpen;
    if (!open) return null;
    return h_flex().id("mp-epics-hint").flex_none().gap(T.sp.sm).items_center().cursor_pointer().text_size(T.text.xs).text_color(t.muted)
      .hover((s) => s.text_color(t.foreground)).tooltip("Open the Epics view (Alt+4)")
      .on_click(() => setShared("mp.view", { kind: "project", slug: p.slug, tab: "epics" }))
      .child(div().flex_none().w(3).h(12).rounded(2).bg(OK))
      .child(`${open} ${plural(levelNames(labelsFor(planCtx(p)) ?? p.labels).epic, open)} open`).child(iconEl("chevron-right", t.dim, 10));
  }
  tasksTab(t, p, cx) {
    ticketSeeSplit(this, cx, p, "tt");
    const menu = { p, cx };
    this.agentPickState();
    // Filters (agent, quick, search, view, compact) are kept per project in shared("mp.taskFilters") and
    // restored when you come back to the project's Tasks.
    if (this.taskFor !== p.slug) {
      this.taskFor = p.slug; this.colShow = {}; this.laneOpen = {};
      const f = (shared("mp.taskFilters") ?? {})[p.slug] ?? {};
      this.taskQuick = f.quick ?? null; this.taskQ = String(f.q ?? "").trim().toLowerCase(); this.taskSearch?.set_value(f.q ?? "");
      if (f.agent !== undefined) this.taskFilter = f.agent;
      if (f.mode) this.taskMode = f.mode;
      this.taskDense = f.dense ?? undefined;
    }
    {
      const tf = { agent: this.taskFilter ?? null, quick: this.taskQuick ?? null, q: this.taskSearch?.value?.() ?? "", mode: this.taskMode, dense: this.taskDense ?? null };
      const js = JSON.stringify(tf), slug = p.slug;
      if (js !== this.tfSaved?.[slug]) { (this.tfSaved ??= {})[slug] = js; Promise.resolve().then(() => setShared("mp.taskFilters", { ...(shared("mp.taskFilters") ?? {}), [slug]: tf })); }
    }
    this.colShow ??= {}; this.laneOpen ??= {};
    // Worked out once per plan (counts.js): `openOf` is agent -> open task count (chips and lane order).
    const facts = boardFacts(p.tasks), { byId, openOf, tasks: planTasks } = facts;
    const names = [...new Set([...p.agents.map((a) => a.name), ...facts.agents])];
    // Filters: agent chip, quick filter, text search (#12 or 12 finds the task by id).
    const q = this.taskQ ?? "";
    const qId = idQuery(q);
    const QUICK = { blocked: ["Blocked", BAD], waiting: ["Waiting", WARN], urgent: ["High+", WARN] };
    const quick = QUICK[this.taskQuick] ? QUICK_TASKS[this.taskQuick] : null;
    const { list, cols } = this.taskFilter || quick || q
      ? boardColumnsOf(p.tasks, COLS, JSON.stringify([this.taskFilter ?? null, quick ? this.taskQuick : null, q]), (x) => (!this.taskFilter || x.agent === this.taskFilter) && (!quick || quick(x, byId))
        && (!q || (qId ? matchesId(x, qId) : `${x.title} ${x.desc ?? ""} ${x.agent ?? ""}`.toLowerCase().includes(q))))
      : boardColumnsOf(p.tasks, COLS);
    const filtered = list.length !== planTasks.length;
    // Epics live in their own view (Epics); here only a one-line hint. Columns and lanes hold the tasks.
    const epicsEl = this.epicHint(t, p);
    const cardList = list;
    const chip = (id, label, on, onClick, color) => h_flex().id(id).flex_none().h(T.h.btnSm).px(T.sp.md).gap(6).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.sm)
      .bg(on ? t.selected : t.raised).border_1().border_color(on ? (color ?? t.accent) : t.border)
      .text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(); this.colShow = {}; cx.notify(); }).child(label);
    const count = (n) => div().text_size(T.text.xs).text_color(t.dim).child(String(n));
    // Board density: auto (compact past 60 tasks in view), or forced by the toggle.
    const dense = this.taskDense ?? false; // the board card is already compact; the toggle gives one-line cards
    // Two rows: view + search + quick filters + actions on top, the agent filter (scrolls) below,
    // so agent chips are never clipped behind the buttons.
    const toolbarTop = h_flex().gap(8).items_center().flex_wrap() // wraps instead of clipping the quick filters in a narrow view
      .child(h_flex().flex_none().p(2).gap(2).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border).children([["kanban", "Board"], ["agents", "By agent"]].map(([k, l]) =>
        h_flex().id(`mp-tm-${k}`).h(22).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer().text_size(T.text.sm).font_medium()
          .bg(this.taskMode === k ? t.surface : clear).text_color(this.taskMode === k ? t.foreground : t.muted)
          .on_click((_e, cx) => { this.taskMode = k; cx.notify(); }).child(l))))
      .child(h_flex().id("mp-tq").flex_none().w(220).h(T.h.btnSm).px(8).gap(6).items_center().rounded(T.r.ctrl).bg(t.raised).border_1().border_color(q ? t.accent : t.border)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(iconEl("search", t.dim, 13))
        .child(Input.new(this.taskSearchState()).flex_1().h(24).text_size(T.text.sm).text_color(t.foreground))
        .when(!q, (el) => el.child(kbd(t, "/")))
        .when(Boolean(q), (el) => el.child(iconButton(t, "mp-tq-x", "x", (_e, cx) => { this.taskSearch.set_value(""); this.taskQ = ""; cx.notify(); }, "Clear", { size: 20 }))))
      .children(Object.entries(QUICK).map(([k, [label, color]]) => {
        const n = facts.quick[k]; // tasks only, as the board shows them (plan task 156)
        return chip(`mp-tqk-${k}`, h_flex().gap(6).items_center().child(div().size(6).rounded_full().bg(color)).child(label).child(count(n)),
          this.taskQuick === k, () => { this.taskQuick = this.taskQuick === k ? null : k; }, color);
      }))
      .when(names.length > 6, (el) => el.child(this.agentDropdown(t, names, openOf)))
      .child(div().flex_1())
      .when(this.taskMode !== "agents", (el) => el.child(iconButton(t, "mp-t-dense", dense ? "maximize" : "minimize", (_e, cx) => { this.taskDense = !dense; cx.notify(); },
        dense ? "Show full cards" : "Compact cards (title only)", { filled: true })))
      .child(button(t, "mp-t-add", "New Task", () => openForm("task-add", { project: p.slug }), { small: true, primary: true, iconName: "plus" }));
    const toolbar = v_flex().gap(8).child(toolbarTop)
      .when(names.length > 0 && names.length <= 6, (el) => el.child(h_flex().id("mp-tf").min_w(0).gap(6).items_center().overflow_x_scroll()
        .child(div().flex_none().w(44).text_size(T.text.xs).text_color(t.dim).child("Agent"))
        .child(chip("mp-tf-all", "All", !this.taskFilter, () => { this.taskFilter = null; }))
        .children([...names].sort((a, b) => (openOf.get(b) ?? 0) - (openOf.get(a) ?? 0)).map((n) =>
          chip(`mp-tf-${n}`, h_flex().gap(6).items_center().child(n).child(count(openOf.get(n) ?? 0)), this.taskFilter === n, () => { this.taskFilter = this.taskFilter === n ? null : n; })))));
    const more = (id, label, onClick) => h_flex().id(id).h(28).px(8).items_center().justify_center().rounded(T.r.panel).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onClick(); cx.notify(); }).child(div().text_size(T.text.xs).text_color(t.accent).child(label));
    const note = filtered ? div().text_size(T.text.xs).text_color(t.muted).child(`${list.length} of ${planTasks.length} tasks match`) : null;

    // By agent: one collapsible card per agent (most open tasks first), its tasks as lines.
    if (this.taskMode === "agents") {
      const order = ["doing", "review", "blocked", "todo", "backlog", "done"];
      const groups = new Map();
      for (const x of cardList) { const k = x.agent ?? ""; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
      const shown = (this.taskFilter ? [this.taskFilter] : names).filter((n) => !filtered || groups.has(n))
        .sort((a, b) => (openOf.get(b) ?? 0) - (openOf.get(a) ?? 0));
      // The tickets nobody has, under "No agent" after the agents (task P33.SS1.SH2.T11).
      if (!this.taskFilter && groups.has("")) shown.push("");
      const OPEN_CAP = 12;
      return v_flex().gap(8).child(toolbar).when(Boolean(note), (el) => el.child(note))
        .when(Boolean(epicsEl), (el) => el.child(epicsEl))
        .when(shown.length === 0, (el) => el.child(empty(t, "No tasks match.")))
        .children(shown.map((n) => {
          const mine = groups.get(n) ?? [];
          const live = n ? liveAgent(p, n) : null;
          const openN = n ? openOf.get(n) ?? 0 : mine.filter((x) => x.status !== "done").length;
          const doneN = (n ? p.tasks.filter((x) => x.agent === n && !isEpic(x)) : planTasks.filter((x) => !x.agent)).filter((x) => x.status === "done").length;
          // Open by default when filtered, with few agents, or for the 3 busiest.
          const isOpen = this.laneOpen[n] ?? (filtered || shown.length <= 4 || shown.indexOf(n) < 3);
          const act = order.slice(0, 5).flatMap((s) => mine.filter((x) => x.status === s).sort(byPick));
          const done = mine.filter((x) => x.status === "done").sort(byCompleted);
          const all = this.colShow[`lane-${n}`];
          const lines = [...(all ? act : act.slice(0, OPEN_CAP)), ...done.slice(0, all ? 50 : filtered ? 10 : 3)];
          const hidden = act.length + Math.min(done.length, 50) - lines.length;
          const busy = mine.filter((x) => x.status === "doing").length, blocked = mine.filter((x) => x.status === "blocked").length;
          return card(t, `mp-tlane-${n}`)
            .child(h_flex().id(`mp-tlane-h-${n}`).px(12).py(12).gap(12).items_center().cursor_pointer().rounded(T.r.panel).hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => { this.laneOpen[n] = !isOpen; cx.notify(); })
              .child(iconEl(isOpen ? "chevron-down" : "chevron-right", t.dim, 14))
              .child(agentAvatar(t, n || "?", live, 28))
              .child(v_flex().flex_1().min_w(0).child(div().text_size(T.text.base).font_semibold().truncate().child(n || "No agent"))
                .when(Boolean(n), (el) => el.child(div().text_size(T.text.xs).text_color(live ? statusColor(t, live.status) : t.dim).child(stateText(p, p.agents.find((x) => x.name === n) ?? { name: n }, live)))))
              .when(blocked > 0, (el) => el.child(pill(t, `${blocked} blocked`, BAD)))
              .when(busy > 0, (el) => el.child(pill(t, `${busy} in progress`, WARN)))
              .child(div().flex_none().text_size(T.text.xs).text_color(t.muted).child(`${openN} open · ${planNumber(p, doneN, "all")} done`)))
            .when(isOpen, (el) => el.child(v_flex().px(8).pb(8)
              .when(lines.length === 0, (el) => el.child(empty(t, filtered ? "No matching tasks." : "No tasks yet.")))
              .children(lines.map((x) => this.taskLine(t, x, menu)))
              .when(hidden > 0 || Boolean(all), (el) => el.child(more(`mp-tlane-more-${n}`, all ? "Show less" : `Show ${hidden} more`, () => { this.colShow[`lane-${n}`] = !all; })))));
        }));
    }
    // Board: six columns in one row when each gets >= 200 px, else two rows of three (Backlog · To Do ·
    // In Progress, then Review · Blocked · Done). Equal widths fill the view: no sideways scroll, nothing
    // folded; titles wrap to two lines. 6 cards per column, then "+N more".
    const card_ = (x) => (dense ? this.taskCardSlim(t, p, x, byId) : this.taskCard(t, p, x, byId));
    const colHead = (s, total) => h_flex().h(T.h.rowDense).px(T.sp.xs).gap(T.sp.sm).items_center().border_b_1().border_color(t.border)
      .child(div().flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[s]))
      .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(t.muted).child(TASK_EN[s]))
      .child(div().flex_1().text_size(T.text.xs).text_color(t.dim).child(String(s === "done" ? planNumber(p, total, "all") : total)));
    // Widths come from the view's own measured width (minus its 24 px gutters), never from the board's size.
    const GAP = T.sp.md, MIN = 200;
    const avail = Math.max(320, Math.floor(this.layoutW()) - 2 * T.sp.xxl - 2);
    const perRow = (avail - GAP * (COLS.length - 1)) / COLS.length >= MIN ? COLS.length : 3;
    const colW = Math.floor((avail - GAP * (perRow - 1)) / perRow);
    this.boardColW = colW; // card titles wrap to the width they get (taskCard)
    const column = (s, ci) => {
      const items = cols[s];
      const total = items.length;
      const cap = this.colShow[s] ?? COL_SHOW;
      const shown = items.slice(0, cap);
      return v_flex().id(`mp-col-${s}`).flex_none().w(colW).min_w(0).gap(dense ? 4 : 6)
        .child(colHead(s, total))
        .when(total === 0, (el) => el.child(div().h(T.h.row).px(T.sp.xs).pt(T.sp.sm).text_size(T.text.xs).text_color(t.dim).child(filtered ? "No matches" : "none")))
        .children(shown.map((x) => this.navMark(this.withTicketMenu(t, card_(x), x, menu),
          { key: `t:${x.id}`, col: ci, open: () => openTaskPanel(p.slug, x.id), ref: { kind: "task", slug: p.slug, id: x.id }, keys: ticketKeys(this, cx, p, "tt", x.id) }, true)))
        .when(total > cap, (el) => el.child(more(`mp-col-more-${s}`, `+${total - cap} more`, () => { this.colShow[s] = cap + 30; })))
        .when(cap > COL_SHOW && total > COL_SHOW, (el) => el.child(more(`mp-col-less-${s}`, "Show less", () => { delete this.colShow[s]; })));
    };
    const rows = perRow === COLS.length ? [COLS] : [COLS.slice(0, 3), COLS.slice(3)];
    return v_flex().gap(12).child(toolbar).when(Boolean(note), (el) => el.child(note))
      .when(Boolean(epicsEl), (el) => el.child(epicsEl))
      .child(v_flex().id("mp-kanban").w(avail).max_w_full().min_w(0).gap(T.sp.xl).pb(T.sp.xs)
        .children(rows.map((r, ri) => h_flex().id(`mp-kanban-r${ri}`).w_full().min_w(0).gap(GAP).items_start()
          .children(r.map((s) => column(s, COLS.indexOf(s)))))));
  }

  // ------------------------------------------------------------ project settings
  settingsTab(t, p) {
    const strays = this.straysCard(t, p);
    const privacy = projectPrivacyLine(this, t, p, this.rcx);
    if (!isEngineProject(p)) return v_flex().gap(16).child(card(t, "mp-ps-main").child(cardHeader(t, "Project", null))
      .child(v_flex().px(12).pb(12).child(this.metaRow(t, "Name", p.name)).child(this.metaRow(t, "Folder", shownPath(p) || "—")).child(this.metaRow(t, "Description", p.desc || "—"))
        .child(div().pt(8).text_size(T.text.sm).text_color(t.muted).whitespace_normal().child(engineRefusal(p, p.name)))))
      .when(Boolean(privacy), (e) => e.child(privacy))
      .when(Boolean(strays), (e) => e.child(strays));
    return v_flex().gap(16)
      .child(card(t, "mp-ps-main").child(cardHeader(t, "Project", button(t, "mp-ps-edit", "Edit", () => openForm("project-edit", { project: p.slug, name: p.name, desc: p.desc ?? "" }), { small: true })))
        .child(v_flex().px(12).pb(12).child(this.metaRow(t, "Name", p.name)).child(this.metaRow(t, "ID", p.slug)).child(this.metaRow(t, "Folder", shownPath(p)))
          .child(this.metaRow(t, "Description", p.desc || "—"))))
      .when(Boolean(privacy), (e) => e.child(privacy))
      .when(Boolean(strays), (e) => e.child(strays))
      .child(card(t, "mp-ps-danger").child(cardHeader(t, "Delete project", this.confirmButton(t, "mp-ps-rm", "Delete Project", (_e, cx) => {
          cx.spawn(async (cx) => {
            const r = await hp(["project", "rm"], { p: p.slug, confirm: p.slug });
            if (!r.ok) { toast("Could not delete project", r.err, "error"); return; }
            const sp = projectSpace(p);
            if (sp) run("space.close", { id: sp.id, confirmed: true });
            const rest = (await listProjects()).filter((x) => x.slug !== p.slug);
            selectProject(rest[0]?.slug ?? null, "overview", { keepSpace: true });
            toast(`Deleted ${p.name}`, "Removed from the fleet.", "success");
          });
        }, { small: true, iconName: "x" }).tooltip("Stops its agents and removes the project from the fleet. Machines and secrets stay."))))
      .when(engineHas("project", "docs"), (el) => el.child(card(t, "mp-ps-agents").child(cardHeader(t, "Agent instructions", button(t, "mp-ps-docs", "Regenerate AGENTS.md", (_e, cx) => this.act(cx, ["project", "docs"], { p: p.slug }, "AGENTS.md regenerated"), { small: true })))
        .child(v_flex().px(12).pb(12).child(this.metaRow(t, "File", `${shownPath(p)}/AGENTS.md`)).child(this.metaRow(t, "Claude Code", "CLAUDE.md imports AGENTS.md")))));
  }
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./workspace.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("workspace", SELF_MOD);
