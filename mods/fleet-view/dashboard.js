// Dashboard (full-width view, shared("mp.view") = { kind: "dashboard" }): a row of stat tiles (big number +
// sparkline), then "Needs you" (left: one list grouped by state — Needs you → Working → Ready → Done · 7 days)
// beside the charts (activity by project, tokens per day, task throughput), then a short cross-project
// board and the machines heat grid + limits. Stacks below 1100 px.
// Keys (the center view's focus, workspace.js → dashKey): j/k or ↓/↑ move, Enter opens, → actions, a approves, Esc clears.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { shared, setShared, run } from "herdr";
import { view,
  demo, agentCount, runningAgents, agentsKnown, sharedRead, liveValues, liveSpendRev, crewNow, crewLive, fleetAgents, isWatcher, spacedockLabel, listAllProjects, listProjects, loadProject, loadEvents, loadMachines, liveAgent, currentTask, taskWithId, selectProject, showCenter, hp, toast, startAgent,
  vmStats, agentAvatar, clear, arr, tile, colorFor, OK, WARN, BAD, INFO, TASK_COLOR, PRIO,
  say, isWaiting, taskSets, taskCopies, taskCacheGen, stampOf, projectBase,
  showAgentTerminal, agentMachine, machineChip, tagChips, machineShort, shortAgentName,
  machineCount, machineOnline, machineDegraded, shipCounts, liveSync, hms, fmDataAt, isLocalFleet, liveHandle,
  agedText, oldText, liveUsable, liveJoined, liveSpendRead, liveRevNow, liveBearingsNow, listAllProjectsLiveSliced, liveEventsNow, liveProjectsReady, liveProjectsNow, liveHasProjects, liveWaiting, openDecisions, needsYouNow, engineHas, planOld, plansPart,
  button, currentSlug, fleetctlFor, fleetLabel, fleetOrder, hostedFleet, isEngineProject, liveDown, livePageUnread, pageWaitWhy,
} from "./lib.js";
import { countText, readState, stateText } from "./readstate.js";
import { ALL, targetFleets, loadFleetChoices, selectedBearings } from "./fleetsel.js";
import { NOT_JOINED } from "./fleetroster.js";
import { sparkLine, columnChart, legend, heatGrid, loadColor, fmtNum } from "./charts.js";
import { loadMailbox, publishCount } from "./mailbox.js";
import { comparePicks, taskWaits, needsYouItems, needsYouCount, blockedReviewCounts, isPlanet, isClosedDuplicate } from "./counts.js";
import { oneLine } from "./answershape.js";
import { asksForYes } from "./onechat.js";
import { openForm } from "./form.js";
import { openTaskPanel } from "./taskpanel.js";
import { waitingCount, waitingRows, stillBlocked, decisionsVer, syncForDraw as decisionsSync } from "./decisions.js";
import { actCurrent, actDays } from "./activity.js";
import { shownTags } from "./activityview.js";
import { countsOf, countsText } from "./crew.js";
import { extDays, extAt } from "./extusage.js";
import { ensureSpend, ensureHistory, spendTile, spendWeek, spendMonth, spendSince, moneyStrip, wholeSpend, wholeHistory, usageOf, usageRev } from "./spendview.js";
import { ensureWaste, wasteTile, openWasteList } from "./waste.js";
import { T } from "./tokens.js";
import { afterDraw, runRefresh, onePass, busy } from "./pagerefresh.js";
import { TOGETHER_MS, newParts, noteLater, pageAt, partAt, partIs, partsHere, partsLook, partsOff } from "./drawpace.js";
import { asOfText } from "./chatsaved.js";
import { relTime, hoverAction, skeleton, emptyLine } from "./ide.js";
import { projectsWithStrays, STRAY_REMOVE_NOTE } from "./copies.js";
import { limitPanel } from "./limitstext.js";

const DAY = 86400000;
const CLAUDE = "#c98a6c", CODEX = "#6aa58f", GEMINI = "#8e75b2", OTHER = "#6f93c4";
const GROUPS = [
  ["needs", "Needs you", WARN, "need you"],
  // Task P30.SS2.SH5.T1: reported done, blocked or failed, and nothing happened to it since (src/unhandled-work.ts).
  ["unseen", "Finished, not looked at", WARN, "not looked at"],
  ["working", "Working", OK, "working"],
  ["ready", "Ready", INFO, "ready"],
  ["done", "Done · 7 days", OK, "done in 7 days"],
];
const S = {
  at: 0, loading: false, projects: [], machines: [], mail: [], gone: new Set(),
  filter: null, doneOpen: true, whoW: 232, sel: -1, fh: null, replyId: null, input: null, flat: [], hover: null,
};

// ------------------------------------------------------------ data
/**
 * Task P31.SS1.SH1.T40: each load makes a copy of every project, and a panel holds the copy it last drew for as long as its words
 * stand still. Each such copy held a whole plan of its own: one more with each plan opened and left. So whoever holds a copy of an
 * earlier load is given all that the one of `list`, the newest, holds. Task P32.SS1.SH2.T33: the events, agents and the rest
 * too; left as they were, every list of events of an earlier load stayed, and an open Dashboard's heap climbed with them.
 */
let COPIES = []; // every copy somebody still holds, held weakly
export function renewCopies(list) {
  const now = new Map(list.map((p) => [p.slug, p])), newest = new Set(list);
  COPIES = COPIES.filter((r) => {
    const p = r.deref(), is = p && !newest.has(p) ? now.get(p.slug) : null;
    if (is) Object.assign(p, is);
    return p !== undefined && !newest.has(p);
  });
  for (const p of newest) COPIES.push(new WeakRef(p));
}
// The spacedock list comes first and the screen shows it at once; each project's tasks and events are
// filled in as they arrive, so a slow fleetctl shows a partly filled dashboard, never a blank one.
async function load(onPartial, pause = null) {
  // Task P26.SS4.SH1.T1: from the live values: every project with its tasks and its records per day, in one step.
  if (liveUsable()) {
    const since = Date.now() - 31 * DAY;
    // Task P30.SS1.SH1.T13: a few projects per slice (`pause`): every project's records in one slice ran past the
    // runtime's limit, which ends the work without a word, and the Dashboard stayed "reading" for good.
    const out = [];
    const list = await listAllProjectsLiveSliced(pause);
    await pause?.();
    let from = Date.now();
    for (const p0 of list) {
      out.push({ ...p0, agents: arr(p0.agents), machines: arr(p0.machines), tasks: arr(p0.tasks), events: p0.loose ? [] : liveEventsNow(p0, since) });
      if (pause && Date.now() - from >= 15) { await pause(); from = Date.now(); }
    }
    return out;
  }
  const list = await listAllProjects();
  const out = list.map((p0) => ({ ...p0, agents: arr(p0.agents), machines: arr(p0.machines), tasks: [], events: [] }));
  onPartial?.(out.slice());
  await Promise.all(list.map(async (p0, i) => {
    const full = await loadProject(p0.slug).catch(() => null);
    const since = Date.now() - 31 * DAY;
    const events = arr(await loadEvents(p0.slug, { brief: true }).catch(() => [])).filter((e) => ms(e.ts) >= since).map((e) => ({ ts: e.ts }));
    out[i] = { ...(full ?? {}), ...p0, agents: arr(p0.agents), machines: arr(p0.machines), tasks: arr(full?.tasks), events };
    onPartial?.(out.slice());
  }));
  return out;
}
// Tokens per day and provider, as `fleetctl usage --json` counts them for this fleet (every session, wherever it
// ran). Plan task 156: the Dashboard said 0 tokens today (261M counted by fleetctl) because it summed only the
// sessions that ran inside a spacedock's folder. Read at most every USAGE_EVERY ms, while the Dashboard is drawn.
const USAGE_EVERY = 5 * 60000;
const U = (globalThis.__fvDashUsage ??= { at: 0, busy: 0, days: null, sel: null });
export function usageDays(report) {
  const out = {};
  for (const d of Array.isArray(report?.days) ? report.days : []) {
    const day = String(d?.day ?? "");
    if (!day) continue;
    const row = (out[day] ??= { claude: 0, codex: 0 });
    for (const [engine, u] of Object.entries(d?.agents ?? {})) {
      const n = ["input", "output", "cacheRead", "cacheWrite"].reduce((s, k) => s + (Number(u?.[k]) || 0), 0);
      row[engine === "codex" ? "codex" : "claude"] += n;
    }
  }
  // Task P20.SS2.SH1.T2: the `usage.tokens` records (`report.tokens`: day -> ship class -> tokens) are the feed. Where a
  // day has records for Claude Code or Codex they replace that day's session-log figure (the log reader stays only for
  // sessions the records do not cover, such as an agent started outside FleetCommand); every other program (Pi, ACP,
  // Antigravity) is "other". Gemini CLI is left to `ext`, which already counts it.
  for (const [day, byClass] of Object.entries(report?.tokens ?? {})) {
    const row = (out[day] ??= { claude: 0, codex: 0 });
    for (const [cls, n] of Object.entries(byClass ?? {})) {
      const v = Number(n) || 0;
      if (cls === "claude-code") row.claude = v;
      else if (cls === "codex") row.codex = v;
      else if (cls !== "gemini") row.other = (row.other || 0) + v;
    }
  }
  return out;
}
// Sum `fleetctl usage --json` across all selected reachable fleets so Dashboard Tokens today and Tokens per day
// cover both machines just like Spent today does (P1.SS2.SH1.T18). Task P10.SS1.SH1.T93: each answer's `ext` (Gemini
// CLI tokens and Antigravity prompts per day, which only the machine that ran them has on disk) is summed too, so the
// Gemini part of the chart and the Antigravity count are the whole fleet's on every machine.
export function mergeUsageDays(reports) {
  const out = {};
  const row = (day) => (out[day] ??= { claude: 0, codex: 0, gemini: 0, agy: 0 });
  for (const rep of reports ?? []) {
    for (const [day, r] of Object.entries(usageDays(rep))) {
      const cur = row(day);
      cur.claude += r.claude;
      cur.codex += r.codex;
      if (r.other) cur.other = (cur.other || 0) + r.other;
    }
    for (const [day, n] of Object.entries(rep?.ext?.gemini ?? {})) row(day).gemini += Number(n) || 0;
    for (const [day, n] of Object.entries(rep?.ext?.agy ?? {})) row(day).agy += Number(n) || 0;
  }
  return out;
}
/** Whether the usage answers carried `ext` (a fleetctl older than task P10.SS1.SH1.T93 sends none). */
export const usageHasExt = (reports) => (reports ?? []).some((r) => r && typeof r.ext === "object" && r.ext);
// Whether the token read is due. A read in flight is the time it started: a mod reload strands it while U lives
// on globalThis, and a plain true flag froze Tokens today and Tokens per day for good (P10.SS1.SH1.T9, bug B7).
export const USAGE_STALE = 180000;
export const usageReadDue = (u, sel, now = Date.now()) =>
  !(u.busy && now - Number(u.busy) < USAGE_STALE) && !(u.sel === sel && now - u.at < USAGE_EVERY);
// Bug B19: every reachable fleet, whatever the fleet selector says. The Dashboard has no selector, and the choice
// saved on each machine made Tokens today the PC's alone on the PC and both machines' on the Mac.
export const usageFleets = (choices) => targetFleets(ALL, choices);
/** New token numbers: the last charts stay until the new ones are worked out (task P30.SS1.SH1.T64). */
export function usageIn(reports, sel) {
  U.days = mergeUsageDays(reports); U.ext = usageHasExt(reports); U.sel = sel; U.at = Date.now();
  SER = { ...SER, at: -1 };
}
function refreshUsage(cx) {
  const sel = ALL;
  // The reports are the ones the money is made of (spendview.js usageOf): a newer one there is drawn here too, with no program started.
  const newer = !liveJoined() && U.rev !== usageRev() && !(U.busy && Date.now() - Number(U.busy) < USAGE_STALE);
  if (demo() || !(newer || usageReadDue(U, sel))) return;
  U.busy = Date.now();
  cx.spawn(async (cx) => {
    try {
      const names = usageFleets(await loadFleetChoices());
      const got = await Promise.all(names.map((fleet) => usageOf(fleet, USAGE_EVERY)));
      U.rev = usageRev();
      const ok = got.filter(Boolean);
      if (ok.length) { usageIn(ok, sel); cx.notify(); }
      else U.at = Date.now() - USAGE_EVERY + 60000; // failed: try again in a minute
    } finally { U.busy = 0; }
  });
}
// Task P26.SS4.SH1.T1: the Tokens, Money and Waste tiles still read the other machines (`usage`, `spend`, `waste` per fleet:
// the Spend page moves to the store later, decision D7 step 4). With the live store they start SLOW_TILES_MS after the
// draw, never in the click that opened the page, and at most every 30 s, so the page itself draws from memory alone.
export const SLOW_TILES_MS = 5000;
function slowTiles(cx) {
  if (demo()) return;
  if (!liveUsable()) { ensureWaste(cx); return; }
  // A report that came in since is taken at the draw its coming asked for: there may be no later one (task P30.SS2.SH1.T11).
  const rev = liveJoined() ? liveSpendRev() : null;
  if (S.slowAt && Date.now() - S.slowAt < 30000 && (U.days || S.slowRev === rev)) return;
  S.slowAt = Date.now(); S.slowRev = rev;
  // Task P26.SS4.SH1.T3: with a store joined these tiles read the values the watchers put (dollars, usage, failure log):
  // memory only, so they fill at once. Task P30.SS1.SH1.T13: each in a step of its own after the draw: a spawned body begins
  // inside the draw that asks for it, and with the draw's own work that was past the runtime's limit.
  if (liveJoined()) { [refreshUsage, (c) => ensureSpend(c, true), (c) => ensureHistory(c, true), ensureWaste].forEach((f, i) => cx.timer.after(i + 1, (c) => f(c))); return; }
  cx.timer.after(SLOW_TILES_MS, () => { refreshUsage(cx); ensureSpend(cx, true); ensureHistory(cx, true); ensureWaste(cx); });
}
// Task P30.SS2.SH2.T4: the machines, the landings and the mailbox were read one after another, and the page was grey until the
// last was in: a mailbox that waited 5 s for its list held back every tile. Each is now a read of its own beside the projects.
/** A side read that says nothing for this long is given up, and the next refresh starts it again. */
const SIDE_SILENT_MS = 60000;
const SIDES = new Map();
const SIDE_TURNS = new Map(), SIDE_GIVEN = new Map(); // by name: which run is the newest, and how often one was given up since one was in time
/**
 * Runs `work(cx, newest)` as the read `name`, one at a time: asked while it runs, it runs once more after. The page is drawn when
 * it ends. One given up may still run, and end after the one begun in its place: it writes only while `newest()` holds.
 */
export function sideRead(name, cx, work) {
  let s = SIDES.get(name);
  if (!s) {
    s = {};
    s.run = onePass(() => new Promise((done) => {
      const from = (s.from = Date.now()), mine = (SIDE_TURNS.get(name) ?? 0) + 1, newest = () => SIDE_TURNS.get(name) === mine;
      SIDE_TURNS.set(name, mine);
      s.cx.spawn(async (cx) => {
        if (typeof cx?.sleep === "function") await cx.sleep(1); else await null;
        try { await s.work(cx, newest); } finally {
          if (newest()) { s.from = 0; if (Date.now() - from < SIDE_LATE_MS) SIDE_GIVEN.delete(name); wake(cx); }
          done();
        }
      });
    }), { silentMs: SIDE_SILENT_MS });
    SIDES.set(name, s);
  }
  s.cx = cx;
  s.work = work;
  return s.run();
}
const SIDE_LATE_MS = 10000;
/**
 * A side read that died (a step of it was lost, or the view it ran in) is begun anew: nothing else asks for it until a value
 * changes. One that is only slow looks the same, so each time it gets twice as long (16 times at most): on a slow machine it was
 * begun again every 10 s and never ended (P30.SS2.SH3.T5).
 */
function sidesAgain(cx) {
  for (const [name, s] of SIDES) {
    const given = SIDE_GIVEN.get(name) ?? 0;
    if (!s.from || Date.now() - s.from <= (liveUsable() ? SIDE_LATE_MS : SIDE_SILENT_MS) * 2 ** Math.min(given, 4)) continue;
    SIDE_GIVEN.set(name, given + 1);
    SIDES.delete(name);
    sideRead(name, cx, s.work);
  }
}
/**
 * Task P32.SS1.SH2.T23: a read for the page ended. Once the page stands in its panels, what each shows is worked out again and the
 * panels that changed are drawn; reads that end close together are looked at once. Else the page itself is drawn.
 */
let wakeDue = 0;
function wake(cx) {
  if (!S.look || !S.at || demo() || !liveUsable()) { try { cx.notify(); } catch {} return; }
  if (wakeDue && Date.now() < wakeDue + 1000) return;
  wakeDue = Date.now() + TOGETHER_MS;
  try { cx.timer.after(TOGETHER_MS, (c) => { wakeDue = 0; if (view().kind === "dashboard") S.look?.(c ?? cx); }); } catch { wakeDue = 0; cx.notify(); }
}
function refresh(cx) {
  // Task P30.SS1.SH1.T13: while the window is still reading its saved copy (about a second), nothing is read the old way:
  // a read started then took the old programs, and while they ran every later refresh from the copy was held back.
  if (liveWaiting()) { try { cx.timer.after(100, (cx2) => { try { cx2.notify(); } catch {} }); } catch {} return; }
  if (!liveUsable()) {
    refreshUsage(cx);
    if (!demo()) ensureSpend(cx, true); // the whole fleet's spend, kept 30 s (spendview.js; bug B19)
  }
  runRefresh(S, cx, async (cx, beat) => {
    const stamp = () => { S.at = Math.max(Date.now(), S.at + 1); if (!S.look || !liveUsable() || demo()) cx.notify(); };
    // A slice of its own for each heavy step (the runtime ends a long slice without a word).
    const nap = () => { beat(); return typeof cx.sleep === "function" ? cx.sleep(1) : Promise.resolve(); };
    // Task P30.SS1.SH1.T13: the revision the read is of, taken before it: one taken after could name a build of the
    // spacedocks that finished meanwhile, and the tiles then kept the empty list read before it for good.
    const revBefore = liveUsable() ? liveRevNow() : null;
    // Until the spacedocks are built from the copy (a second or two after the open) the tiles stay "reading", never 0.
    if (liveUsable() && !liveProjectsReady()) { liveProjectsNow(); return; }
    const t0 = Date.now();
    const steps = [];
    const step = (s) => steps.push(`${s} ${Date.now() - t0}`);
    // The machines' rows and the picked Tasks (15 to 25 ms each on the real fleet) are made before the first draw that shows
    // them, and not in it: with both the page was cut off at times (task P30.SS1.SH1.T98).
    if (liveUsable()) { try { machineCount(S.machines, vmStats()); } catch {} await nap(); }
    const fromLive = liveUsable();
    const sides = [];
    const beside = () => {
      if (sides.length) return;
      const side = (name, work) => sides.push(sideRead(name, cx, async (_cx, newest) => { await work(newest); step(name); }).catch(() => {}));
      side("machines", async (newest) => { try { const got = await loadMachines(); if (newest()) { S.machines = got; S.machinesErr = null; } } catch (e) { if (newest()) S.machinesErr = e; } });
      side("landing", async (newest) => { try { const got = landingSummary(fromLive ? liveBearingsNow() : await selectedBearings(ALL)); if (newest()) { S.landing = got; S.landErr = null; } } catch (e) { if (newest()) S.landErr = e; } });
      side("mailbox", async (newest) => {
        try {
          const mb = await loadMailbox({ live: fromLive }); // same items as the Mailbox: questions, approvals, blocked and review tasks
          if (!newest()) return;
          S.mail = needsYouItems(mb.items, mb.done);
          S.blockedReview = blockedReviewCounts(mb.items, mb.done);
          publishCount(needsYouCount(mb.items, mb.done));
        } catch (e) { step(`mailbox failed: ${String(e?.message ?? e).slice(0, 120)}`); }
      });
      // How the last refresh went, for a proof that reads the window's shared values.
      Promise.all(sides).then(() => noteLater("mp.dashRefresh", { live: fromLive, steps, at: Date.now() }));
    };
    try {
      S.projects = await load((part) => { try { pickedTasks(part); } catch {} S.projects = part; stamp(); beside(); }, nap);
      if (fromLive) renewCopies(S.projects);
      S.err = null;
    } catch (e) { S.err = e; step(`load failed: ${String(e?.message ?? e).slice(0, 120)}`); }
    step(`projects ${S.projects.length}`);
    await nap();
    // What the draw needs of the tasks, worked out here, a step each, and not in the draw.
    taskCopies(S.projects); await nap();
    taskSets(S.projects); await nap();
    pickedTasks(S.projects); await nap();
    S.liveRev = fromLive ? revBefore : null;
    stamp();
    beside();
    await nap();
    // The charts' numbers and what each panel shows, here and not after two more draws: a window nobody sees draws none by itself.
    if (S.look) { try { await countEvents(S.projects.map((p) => p.events), nap); series(); } catch {} await nap(); decisionRows(cx); S.look(cx); }
    if (fromLive && S.liveRev !== liveRevNow()) cx.notify(); // changed while it was read: the draw begins the next read
  }, { silentMs: liveUsable() ? 10000 : 60000 });
}

// P2.SS1.SH1.T57: accepted work not landed yet, from each fleet's `bearings --json` `landing` (fleetctl land
// status): how many Tasks wait, whether any has waited past 10 minutes (when the watcher wakes the First Mate),
// and one line each, longest wait first.
export const LAND_OVERDUE_MS = 10 * 60 * 1000;
export function landingSummary(docs) {
  const all = [];
  for (const d of arr(docs)) for (const g of arr(d?.json?.landing)) for (const w of arr(g?.waiting)) all.push({ ...w, spacedock: g.spacedock });
  all.sort((a, b) => (Number(b.waited_ms) || 0) - (Number(a.waited_ms) || 0));
  return {
    n: all.length,
    overdue: all.filter((w) => (Number(w.waited_ms) || 0) > LAND_OVERDUE_MS).length,
    lines: all.map((w) => `${w.spacedock} ${String(w.line ?? w.task).replace(/\s+/g, " ")}`),
  };
}

const ms = (ts) => (typeof ts === "string" ? stampOf(ts) : ts ? new Date(ts).getTime() : 0);
function rel(ts) {
  const s = (Date.now() - ms(ts)) / 1000;
  if (!ts || !Number.isFinite(s)) return "";
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) { const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return m && h < 10 ? `${h}h ${m}m` : `${h}h`; }
  return `${Math.floor(s / 86400)}d`;
}
const who = (p) => (p.loose ? "loose" : spacedockLabel(p));
// A row's harness and model: the same as the agent's chip (shownTags), also for one the project does not list.
const rowTags = (r) => shownTags(r.p.slug, (r.p.agents ?? []).find((x) => x.name === r.name) ?? { name: r.name, herdr: true, app: r.live?.app }, r.live, true);
const jump = (p, name, live) => () => showAgentTerminal(p, name, live);
export const openTask = (slug, id) => () => { selectProject(slug, "tasks"); openTaskPanel(slug, id); showCenter("mp-view"); };
function openAgent(p, name) {
  return () => {
    if (p.loose) selectProject(p.slug, "overview");
    else { selectProject(p.slug, "agents"); setShared("mp.openAgent", { slug: p.slug, name, at: Date.now() }); }
    showCenter("mp-view");
  };
}

// Answers go through the engine like the Mailbox does (approve for approval requests, say otherwise).
function send(cx, it, text) {
  S.gone.add(it.id); S.replyId = null; cx.notify();
  if (demo()) { toast("Demo mode", "Nothing was sent.", "info"); return; }
  cx.spawn(async (cx) => {
    const p = it.proj;
    const to = p.loose ? p.agents[0]?.name ?? it.from : it.from;
    // In the asked message's thread (the Mailbox item carries it), so the asker sees what this answers (P8.SS1.SH1.T40).
    const r = await say(it.slug, to, text, it.task, undefined, undefined, it.thread);
    if (r.ok && p.loose && p.agents[0] && !liveAgent(p, p.agents[0].name)) startAgent(p, p.agents[0], text);
    if (!r.ok) { S.gone.delete(it.id); toast("Message not sent", r.err, "error"); cx.notify(); }
  });
}
function approve(cx, it) {
  if (it.kind === "ask") return send(cx, it, "Approved. Go ahead.");
  S.gone.add(it.id); cx.notify();
  if (demo()) { toast("Demo mode", "Nothing was approved.", "info"); return; }
  cx.spawn(async (cx) => {
    const r = await hp(["approve", String(it.approvalId)], { p: it.slug, as: "ty" });
    if (!r.ok) { S.gone.delete(it.id); toast("Not approved", r.err, "error"); cx.notify(); }
  });
}
// B31 (task P2.SS1.SH1.T54): kept in module state, so it can outlive the view that made it; a released one is made again.
function replyInput() {
  S.input = liveHandle(S.input);
  if (!S.input) {
    S.input = InputState.new({ placeholder: "Answer…" });
    S.input.on("submit", (_e, cx) => {
      const it = S.mail.find((x) => x.id === S.replyId);
      const text = S.input.value().trim();
      if (it && text) { S.input.set_value(""); send(cx, it, text); }
    });
  }
  return S.input;
}
function startReply(cx, it) {
  S.replyId = S.replyId === it.id ? null : it.id;
  if (S.replyId) { const inp = replyInput(); inp.set_value(""); inp.focus(); }
  cx.notify();
}

// Row: { key, dot, name, p, live, ts, text, act: [label, fn(cx)], act2?, approve?, open?, item?, prio? }
// Each draw asks for the waiting and the newly finished tasks; picking and sorting them out of every task took a third of the
// time a draw may take (task P30.SS1.SH1.T13). Kept with the task list they are of, for a minute.
const PICKED = new WeakMap();
// Short: the row has little room, and the Task's title comes after it.
const UNSEEN = { done: "Done", blocked: "Blocked", failed: "Failed", message: "Missed a chat line" };
const unseenRow = ({ x, p }, m) => ({ key: `u:${p.slug}:${x.id}${m.kind === "message" ? `:${m.id}` : ""}`, dot: m.kind === "done" ? WARN : BAD, name: x.agent || "–", p, live: null, ts: m.at, taskId: x.id,
  text: `${UNSEEN[m.kind] ?? m.kind} · #${x.id} ${x.title}`, act: ["Open", openTask(p.slug, x.id)] });
function pickedTasks(P) {
  const copies = taskCopies(P), had = PICKED.get(copies);
  if (had && had.gen === taskCacheGen() && Date.now() - had.at < 60000) return had;
  // The tile's seven days: today and the six before it. A rolling week listed 283 beside the tile's 259 (task P30.SS1.SH1.T27).
  const day0 = new Date(); day0.setHours(0, 0, 0, 0); day0.setDate(day0.getDate() - 6);
  const todo = [], done = [], unseen = [], from = day0.getTime() - 1;
  for (const c of copies.values()) {
    // The plan's own mark; one accepted or closed a moment ago leaves before its machine's watcher takes the mark off.
    if (c.x.unhandled?.length && c.x.status !== "done" && !c.x.accepted) for (const m of c.x.unhandled) unseen.push(unseenRow(c, m));
    // Ready: nothing holds it. One with an open question or an unfinished Task before it was listed too (task P30.SS2.SH4.T6).
    if (c.x.status === "todo") { if (!taskWaits(c.x, c.p?.planItems ?? c.p?.tasks)) todo.push(c); }
    else if (c.x.status === "done" && c.x.completed && ms(c.x.completed) > from && !isClosedDuplicate(c.x)) done.push(c);
  }
  todo.sort((a, b) => comparePicks(a.x, b.x) || ms(a.x.created) - ms(b.x.created));
  done.sort((a, b) => ms(b.x.completed) - ms(a.x.completed));
  unseen.sort((a, b) => ms(a.ts) - ms(b.ts)); // the longest wait first
  const got = { gen: taskCacheGen(), at: Date.now(), todo, unseen, done: done.map(({ x, p }) => ({ key: `d:${p.slug}:${x.id}`, dot: TASK_COLOR.done, name: x.agent || "–", p, live: null, ts: x.completed,
    text: `#${x.id} ${x.title}`, act: ["Open", openTask(p.slug, x.id)] })) };
  PICKED.set(copies, got);
  return got;
}
/**
 * Task P30.SS1.SH1.T27: the decisions that wait, as rows, and the blocked Tasks an answer just given has freed, worked out
 * after the draw and again whenever a decision changed: an answer given here shows in the tiles at once.
 */
function decisionRows(cx) {
  const key = `${decisionsVer()}|${S.at}`;
  if (S.decKey === key || (S.decBusy && Date.now() - S.decBusy < 10000)) return;
  S.decBusy = Date.now();
  afterDraw(cx, async (cx) => {
    try {
      S.decRows = waitingRows();
      const all = taskSets(S.projects).blocked;
      const left = new Set(stillBlocked(all));
      S.freed = new Set(all.filter((b) => !left.has(b)).map(blockedKey));
      S.decKey = key;
    } catch {} finally { S.decBusy = 0; }
    wake(cx);
  });
}
const blockedKey = ({ x, p }) => `${projectBase(p)}\t${x.id}`;
/**
 * Task P30.SS1.SH1.T70: a row for each Commander whose newest report (`term.report`, from `screen fleet`) says it
 * is blocked or needs a decision, unless its Task or its question is already a row: a mailbox item, a Task blocked
 * on the Decisions page, or a report with options, which is held there.
 */
export function reportNeeds(P, liveOf, mail, decided) {
  const rows = [], seen = new Set();
  const once = new Map(fleetAgents(P).map((x) => [x.a, x.p]));
  for (const p of P) for (const a of p.agents ?? []) {
    const rep = a.term?.report ?? a.report, of = a.term?.task ?? a.task;
    if (!rep || (rep.state !== "blocked" && rep.state !== "needs-decision") || rep.held || once.get(a) !== p) continue;
    const live = liveOf(p, a.name);
    if (!live) continue;
    const task = p.loose ? null : currentTask(p, a.name) ?? taskWithId(p.tasks, of);
    const id = task?.id ?? of ?? a.name;
    if (seen.has(id) || mail.some((it) => (it.kind === "task" ? task && it.taskId === task.id : it.slug === p.slug && it.from === a.name))) continue;
    // The live store's row does not say whether options came with it: its decision is titled with the same line.
    if (decided.some((d) => d.title === rep.line || (task && d.title === `Blocked: ${task.title}`))) continue;
    seen.add(id);
    const said = ["Reported " + rep.state, rep.line].filter(Boolean).join(" · ");
    rows.push({ key: `r:${p.slug}:${a.name}`, reported: true, rank: rep.state === "blocked" ? 3 : 2, dot: rep.state === "blocked" ? BAD : WARN,
      name: a.name, p, live, ts: rep.at ?? null, text: task ? `${said} · #${task.id} ${task.title}` : said, act: ["Jump", jump(p, a.name, live)] });
  }
  return rows;
}

export function dashboardRows(P = S.projects, mail = S.mail, gone = S.gone, decided = S.decRows ?? []) {
  const bySlug = new Map(P.map((p) => [p.slug, p]));
  const needs = [], working = [], ready = [];
  const RANK = { approval: 0, ask: 1, wait: 2, blocked: 3, review: 4, msg: 5 };
  const asked = new Set();
  for (const d of decided) needs.push({ key: `dec:${d.key}`, decision: true, rank: 0, dot: WARN, name: "Decision", p: d.p ?? { name: d.project, slug: "", agents: [] }, live: null, ts: d.ts,
    text: d.title, act: ["Decide", () => { openDecisions(); showCenter("mp-view"); }] });
  for (const it of mail) {
    if (gone.has(it.id)) continue;
    const p = bySlug.get(it.slug) ?? it.proj;
    const live = liveAgent(p, it.from);
    if (it.kind === "task") {
      needs.push({ key: it.id, rank: RANK[it.status] ?? 5, dot: it.status === "blocked" ? BAD : INFO, name: it.from, p, live, ts: it.ts,
        text: `${it.status === "blocked" ? "Blocked" : "Review"} · ${it.text}`, act: ["Open", openTask(it.slug, it.taskId)], taskId: it.taskId });
      continue;
    }
    asked.add(`${it.slug}\t${it.from}`);
    const canApprove = (it.kind === "ask" && asksForYes(it)) || (it.kind === "approval" && Boolean(it.approvalId));
    needs.push({ key: it.id, rank: RANK[it.kind] ?? 5, dot: WARN, name: it.from, p, live, ts: it.ts, text: oneLine(it.text), item: it,
      act: canApprove ? ["Approve", (cx) => approve(cx, it)] : ["Answer", (cx) => startReply(cx, it)],
      act2: canApprove ? ["Answer", (cx) => startReply(cx, it)] : null,
      approve: canApprove ? (cx) => approve(cx, it) : null,
      open: (cx) => startReply(cx, it) });
  }
  const reports = reportNeeds(P, liveAgent, mail.filter((it) => !gone.has(it.id)), decided);
  needs.push(...reports);
  // Task P30.SS1.SH1.T10: each agent once: every spacedock of a fleet lists the same agents, so a working agent was a row per spacedock.
  const once = new Map(fleetAgents(P).map((x) => [x.a, x.p]));
  for (const p of P) {
    for (const a of p.agents ?? []) {
      if (isWatcher(a) || once.get(a) !== p) continue;
      const live = liveAgent(p, a.name);
      if (!live) continue;
      const task = p.loose ? null : currentTask(p, a.name);
      if (live.status === "blocked") {
        // Its question, or its report (task P30.SS1.SH1.T70), is already a row.
        if (asked.has(`${p.slug}\t${a.name}`) || reports.some((r) => r.name === a.name && r.p === p)) continue;
        needs.push({ key: `w:${p.slug}:${a.name}`, waiting: true, rank: RANK.wait, dot: WARN, name: a.name, p, live, ts: null,
          text: task ? `Waiting in the terminal · #${task.id} ${task.title}` : "Waiting in the terminal", act: ["Jump", jump(p, a.name, live)] });
      }
    }
  }
  // Task P30.SS1.SH1.T63: the agents working are the crew's: the rows here are the number every other place shows.
  // With the store away the ones counted last stay among them, each with its time (lib.agentsKnown).
  const known = agentsKnown(P), kept = new Set(known.kept);
  for (const r of [...crewNow(P).working, ...known.kept.filter((x) => x.word === "working")]) {
    const p = bySlug.get(r.p?.slug) ?? r.p, { a } = r, live = crewLive(r);
    const task = p.loose ? null : currentTask(p, a.name) ?? arr(p.tasks).find((x) => r.task && String(x.id) === r.task) ?? null;
    const now = actCurrent(p.slug, a.name);
    const doing = now && !now.done ? now.text : null;
    const parts = [doing, task ? `#${task.id} ${task.title}` : r.task ? `#${r.task}` : null].filter(Boolean);
    if (kept.has(r)) parts.push(asOfText(known.at));
    working.push({ key: `a:${p.slug}:${r.name}`, dot: OK, name: r.name, p, live, ts: task?.started ?? (now?.t ? new Date(now.t).toISOString() : null),
      text: parts.join(" · ") || a.role || "Working", act: ["Terminal", jump(p, a.name, live)], open: r.listed ? openAgent(p, a.name) : jump(p, a.name, live) });
  }
  // Each task once, the copy that counts when two machines hold the project (bug B19, lib.taskCopies).
  const picked = pickedTasks(P);
  for (const { x, p } of picked.todo) {
      const live = x.agent ? liveAgent(p, x.agent) : null;
      ready.push({ key: `t:${p.slug}:${x.id}`, dot: INFO, name: x.agent || "unassigned", p, live, ts: x.created, prio: x.priority,
        text: `#${x.id} ${x.title}${live ? " · queued" : ""}`, act: ["Open", openTask(p.slug, x.id)] });
  }
  const newest = (a, b) => ms(b.ts) - ms(a.ts);
  needs.sort((a, b) => a.rank - b.rank || newest(a, b));
  working.sort((a, b) => ms(a.ts) - ms(b.ts));
  return { needs, unseen: picked.unseen, working, ready, done: picked.done };
}

// ------------------------------------------------------------ list
const txt = (size, color) => div().text_size(size).text_color(color);
function ghost(t, id, [label, fn]) {
  return h_flex().id(id).flex_none().h(24).px(T.sp.md).rounded(T.r.ctrl).items_center().cursor_pointer()
    .text_size(T.text.xs).font_medium().text_color(t.muted).hover((s) => s.bg(t.raised).text_color(t.foreground))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); }).child(label);
}
export function row(t, r, i) {
  const k = `mp-dk-r-${r.key.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const sel = S.sel === i, hot = S.hover === r.key || sel;
  // Every text is read whole, without hovering: the row grows with its lines (tasks P30.SS1.SH1.T70, P30.SS2.SH3.T3).
  const el = h_flex().id(k).min_h(T.h.row).py(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
    .bg(sel ? t.hover : clear).hover((s) => s.bg(t.hover))
    .on_hover((h, cx) => { const nk = h ? r.key : S.hover === r.key ? null : S.hover; if (nk !== S.hover) { S.hover = nk; cx.notify(); } })
    .on_click((_e, cx) => { S.sel = i; (r.open ?? r.act[1])(cx); cx.notify(); })
    .child(div().flex_none().size(T.dot).rounded_full().bg(r.dot))
    .child(agentAvatar(t, r.name, r.live, 18))
    // Who asks, and under it the question over the row's whole width: beside a column of names it had half (task P32.SS1.SH2.T51).
    .child(v_flex().flex_1().min_w(0).gap(1)
    .child(h_flex().min_w(0).flex_wrap().gap(T.sp.xs).items_center()
      .child(div().flex_none().max_w(S.whoW).whitespace_normal().text_size(T.text.sm).font_medium().child(shortAgentName(r.name)))
      .when(Boolean(r.p) && !r.p.loose && (Boolean(r.live) || (r.p.agents ?? []).some((x) => x.name === r.name)), (e) => e.child(machineChip(t, agentMachine(r.p, (r.p.agents ?? []).find((x) => x.name === r.name), r.live))).child(tagChips(t, rowTags(r), { compact: true })))
      .child(div().flex_none().max_w(S.whoW).whitespace_normal().text_size(T.text.sm).text_color(t.dim).child(`· ${who(r.p)}`))
      // When, on the name's line: halfway between the two lines it read as part of the question's.
      .child(div().flex_1()).child(relTime(t, `${k}-ts`, r.ts, { text: rel(r.ts) })))
    .child(div().w_full().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(t.muted).child(r.text)))
    .when(r.prio === "urgent" || r.prio === "high", (e) => e.child(txt(T.text.xs, r.prio === "urgent" ? BAD : WARN).flex_none().child(r.prio)))
    .child(h_flex().flex_none().w(104).justify_end().when(hot, (e) => e.child(hoverAction(t, `${k}-a`, r.act[0], (cx) => r.act[1](cx), r.approve ? "A" : "Enter"))));
  if (!(r.item && S.replyId === r.item.id)) return el;
  return v_flex().child(el).child(h_flex().pl(38).pr(T.sp.md).pb(T.sp.sm).gap(T.sp.sm).items_center()
    .child(h_flex().id(`${k}-in`).flex_1().h(T.h.input).px(T.sp.md).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background)
      // A field whose view was closed is drawn empty; the click makes a new one (B31).
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); if (!liveHandle(S.input)) { try { replyInput().focus(); } catch {} cx.notify(); } })
      .child(liveHandle(S.input) ? Input.new(S.input).flex_1().h(26).text_size(T.text.sm).text_color(t.foreground) : div().flex_1()))
    .when(Boolean(r.approve), (e) => e.child(ghost(t, `${k}-ok`, ["Approve", r.approve])))
    .child(hoverAction(t, `${k}-x`, "Cancel", () => { S.replyId = null; }, "Esc")));
}
// ------------------------------------------------------------ the ask box (task P29.SS1.SH1.T1)
// One line that asks for work in a project: `fleetctl ask` on the machine that holds it keeps the words as typed and
// makes their Intake (questions, spec, tickets). Nothing is started from here.
const A = (globalThis.__fvAsk ??= { input: null, slug: null, goal: false, pick: false, busy: false, focused: 0 });
// A window on the live store may never read the fleet list, so a container is known by its name too, as in livepages.js.
const isBox = (fleet) => !isLocalFleet(fleet) && (hostedFleet(fleet) || /^fc-/.test(String(fleet)));
// This machine's projects first, then the other machines', the test containers' last (task P29.SS1.SH1.T3).
export const askProjects = (projects) => arr(projects).filter((p) => p && !p.loose && isEngineProject(p))
  .sort((a, b) => Number(isLocalFleet(b.fleet)) - Number(isLocalFleet(a.fleet)) || Number(isBox(a.fleet)) - Number(isBox(b.fleet)) || fleetOrder(a.fleet, b.fleet));
// The project the next ask goes to: the one picked, else the one in view, else FleetCommand on this machine, else on another
// that is no test container, else the first of the list (this machine's first, when it has one).
export function askProject(projects, picked, current) {
  const list = askProjects(projects);
  return list.find((p) => p.slug === picked) ?? list.find((p) => p.slug === current) ?? list.find((p) => p.name === "FleetCommand" && !isBox(p.fleet)) ?? list[0] ?? null;
}
export const askCall = (sd, text, goal) => ({
  fleet: sd?.fleet ?? "local",
  positional: ["ask"],
  options: { text, project: sd?.name, ...(goal ? { "new-planet": true } : {}), json: true },
});
// Sends the ask; true when it was taken, so the box may be emptied.
export async function sendAsk(sd, text, goal) {
  if (text.trim() === "") return false;
  if (!sd) { toast("Not asked", "No project to ask in. Add one first.", "error"); return false; }
  if (demo()) { toast("Demo mode", "Nothing was asked.", "info"); return false; }
  const c = askCall(sd, text, goal);
  const r = await fleetctlFor(c.fleet, c.positional, c.options, 60000).catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
  if (!r?.ok) { toast("Not asked", r?.err || "fleetctl ask failed", "error"); return false; }
  toast(`Asked in ${sd.name}`, r.json?.task ? `Its Intake is ${r.json.task}` : "Its Intake is made", "success");
  return true;
}
function submitAsk(cx) {
  const inp = liveHandle(A.input);
  if (!inp || A.busy) return;
  const text = inp.value();
  if (text.trim() === "") return;
  const sd = askProject(S.projects, A.slug, currentSlug());
  A.busy = true;
  cx.spawn(async (cx) => {
    try { if (await sendAsk(sd, text, A.goal)) { A.text = ""; liveHandle(A.input)?.set_value(""); A.goal = false; } }
    finally { A.busy = false; }
    cx.notify();
  });
}
// The box's input, or null in the draw that asks for it: Herdr lets no input be made, and no cursor be moved, while a
// page is drawn, so a timer does both. The words typed so far come back when the input was released (a look switched).
function askInput(cx) {
  A.input = liveHandle(A.input);
  // The palette's "Ask for work" puts the cursor here.
  const want = shared("mp.askFocus") ?? 0;
  if ((!A.input || (want && want !== A.focused)) && !A.due) {
    A.due = true;
    cx.timer.after(1, (cx) => {
      A.due = false;
      if (!liveHandle(A.input)) {
        const inp = InputState.new({ value: A.text ?? "", placeholder: "Ask for a fix, a change or a goal" });
        inp.on("change", () => { A.text = inp.value(); });
        inp.on("submit", (_e, cx) => submitAsk(cx));
        A.input = inp;
      }
      if (want && want !== A.focused) { A.focused = want; A.input.focus(); }
      cx.notify();
    });
  }
  return A.input;
}
export function askBox(t, cx) {
  const inp = askInput(cx);
  const list = A.pick ? askProjects(S.projects) : []; // only the open list shows them
  const sd = askProject(S.projects, A.slug, currentSlug());
  const nameOf = (p) => (isLocalFleet(p.fleet) ? p.name : `${p.name} · ${fleetLabel(p.fleet)}`);
  const chip = (id, label, on, fn) => h_flex().id(id).flex_none().h(T.h.btn).px(T.sp.md).rounded(T.r.ctrl).items_center().cursor_pointer()
    .border_1().border_color(on ? t.accent : t.border).bg(on ? t.raised : clear).hover((s) => s.bg(t.hover))
    .text_size(T.text.sm).text_color(on ? t.foreground : t.muted)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { fn(cx); cx.notify(); }).child(label);
  return v_flex().id("mp-dk-ask").w_full().min_w(0).gap(T.sp.sm)
    .child(h_flex().w_full().min_w(0).flex_wrap().gap(T.sp.sm).items_center()
      .child(h_flex().id("mp-dk-ask-in").flex_1().min_w(220).h(T.h.input).px(T.sp.md).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .when(Boolean(inp), (e) => e.child(Input.new(inp).flex_1().h(26).text_size(T.text.sm).text_color(t.foreground))))
      .child(chip("mp-dk-ask-project", sd ? `In ${nameOf(sd)}` : "No project", A.pick, () => { A.pick = !A.pick; }))
      .child(chip("mp-dk-ask-goal", "New goal", A.goal, () => { A.goal = !A.goal; }))
      .child(button(t, "mp-dk-ask-send", A.busy ? "Asking…" : "Ask", (_e, cx) => { submitAsk(cx); cx.notify(); }, { primary: true, disabled: A.busy || !sd })))
    .when(A.pick, (e) => e.child(h_flex().id("mp-dk-ask-projects").w_full().flex_wrap().gap(T.sp.xs)
      .children(list.map((p) => chip(`mp-dk-ask-p-${p.slug.replace(/[^A-Za-z0-9_-]/g, "_")}`, nameOf(p), p.slug === sd?.slug, () => { A.slug = p.slug; A.pick = false; })))));
}
const tabCounts = (G, least = plansPartNow() ? "+" : "") => // as the tiles, for the two counted from the plans
  GROUPS.map(([g, label]) => [g, label, `${groupCount(g, G[g])}${g === "ready" || g === "done" || g === "unseen" ? least : ""}`]);
function tabs(t, G) {
  const all = tabCounts(G);
  return h_flex().id("mp-dk-tabs").flex_wrap().gap(T.sp.xxs).items_center()
    .children(all.map(([g, label, n]) => {
      const on = S.filter === g;
      return h_flex().id(`mp-dk-c-${g ?? "all"}`).h(T.h.btn).px(T.sp.md).gap(T.sp.sm).rounded(T.r.ctrl).items_center().cursor_pointer()
        .bg(on ? t.raised : clear).when(!on, (e) => e.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { S.filter = S.filter === g ? null : g; S.sel = -1; if (g === "done") S.doneOpen = true; cx.notify(); })
        .child(txt(T.text.sm, on ? t.foreground : t.muted).font_medium().child(label))
        .child(txt(T.text.xs, t.dim).child(String(n)));
    }));
}
// What a row draws, as text: the same text is the same picture.
function rowSig(r, i) {
  const a = (r.p?.agents ?? []).find((x) => x.name === r.name), l = r.live;
  return [i, r.key, r.dot, r.name, r.text, r.prio, r.ts, rel(r.ts), who(r.p ?? {}), r.p?.loose, l && [l.address, l.status, l.app, l.machine, l.space], a && [a.class, a.model, a.route, a.machine, a.address, a.term],
    isWaiting(r.name, l), r.act[0], r.approve ? 1 : 0, r.item?.id, S.sel === i, S.replyId && r.item?.id === S.replyId ? [S.replyId, Boolean(liveHandle(S.input))] : 0];
}
/** The list line by line, each with its text (`sig`) and how it is drawn, so that a long one is drawn a few lines at a time. */
function listLines(t, G) {
  const flat = [], lines = [];
  const add = (sig, el) => lines.push({ sig, el });
  let first = true;
  for (const [g, label] of GROUPS) {
    if (S.filter && S.filter !== g) continue;
    const items = G[g];
    if (!items.length && g !== "needs") continue;
    const folded = g === "done" && !S.doneOpen && S.filter !== "done";
    const top = first ? 0 : T.sp.lg;
    if (!S.filter) add(["group", g, top, folded], () => h_flex().id(`mp-dk-g-${g}`).h(T.h.rowDense).mt(top).px(T.sp.md).gap(T.sp.sm).items_center()
      .when(g === "done", (e) => e.cursor_pointer().on_click((_e, cx) => { S.doneOpen = !S.doneOpen; cx.notify(); }))
      .child(txt(T.text.xs, t.muted).font_medium().child(label))
      .when(g === "done", (e) => e.child(txt(T.text.xs, t.dim).hover((s) => s.text_color(t.foreground)).child(folded ? "show" : "hide"))));
    first = false;
    if (g === "needs" && !items.length) { const known = needsKnown(G) !== null; add(["empty", known], () => emptyLine(t, "mp-dk-empty", known ? "Nothing needs you right now." : "What needs you is not read yet.", ["Open mailbox", () => modOf("lib", () => import("./lib.js")).then((l) => l.openMailbox()), "G M"])); continue; }
    if (folded) continue;
    const cap = S.filter ? Infinity : g === "needs" ? 8 : 5;
    for (const r of items.slice(0, cap)) { const i = flat.length; flat.push(r); add(() => rowSig(r, i), () => row(t, r, i)); }
    if (items.length > cap) add(["more", g, items.length], () => h_flex().id(`mp-dk-more-${g}`).h(T.h.rowDense).px(T.sp.md).pl(38).items_center().cursor_pointer()
      .on_click((_e, cx) => { S.filter = g; S.sel = -1; if (g === "done") S.doneOpen = true; cx.notify(); })
      .child(txt(T.text.xs, t.accent).hover((s) => s.opacity(0.8)).child(`Show all ${items.length}`)));
  }
  if (S.filter && !flat.length && S.filter !== "needs") add(["none"], () => emptyLine(t, "mp-dk-none", "Nothing here.", ["Show all", () => { S.filter = null; }, "Esc"]));
  S.flat = flat;
  if (S.sel >= flat.length) S.sel = flat.length - 1;
  return lines;
}
function refOf(r) {
  if (!r?.p) return null;
  const m = /^[td]:(.+):([^:]+)$/.exec(r.key);
  if (m) return { kind: "task", slug: r.p.slug, id: m[2] };
  if (r.taskId != null) return { kind: "task", slug: r.p.slug, id: r.taskId };
  if (!r.name || r.name === "unassigned" || r.name === "–" || r.name === "ty") return null;
  return r.p.loose ? { kind: "loose", slug: r.p.slug, label: r.name } : { kind: "agent", slug: r.p.slug, name: r.name };
}
export function dashKey(e, cx) {
  const m = e.modifiers ?? {};
  if (m.control || m.alt || m.platform) return;
  const F = S.flat;
  const k = e.key;
  if (S.replyId) { if (k === "escape") { S.replyId = null; cx.notify(); cx.stop_propagation(); } return; }
  if (k === "j" || k === "down") S.sel = Math.min(F.length - 1, S.sel + 1);
  else if (k === "k" || k === "up") S.sel = Math.max(0, S.sel - 1);
  else if (k === "enter" && F[S.sel]) (F[S.sel].open ?? F[S.sel].act[1])(cx);
  else if (k === "a" && F[S.sel]?.approve) F[S.sel].approve(cx);
  else if ((k === "right" || k === "l" || k === ".") && refOf(F[S.sel])) modOf("actions", () => import("./actions.js")).then((a) => a.openActions(refOf(F[S.sel])));
  else if (k === "escape") { if (S.sel < 0 && S.filter) S.filter = null; S.sel = -1; }
  else return;
  cx.stop_propagation();
  cx.notify();
}

// ------------------------------------------------------------ insights: stat tiles, charts, board, machines
const head = (t, title, meta, right) => h_flex().h(T.h.rowDense).gap(T.sp.sm).items_center()
  .child(txt(T.text.xs, t.muted).font_medium().flex_none().child(title))
  .when(Boolean(meta), (e) => e.child(txt(T.text.xs, t.dim).min_w(0).truncate().child(meta)))
  .child(div().flex_1())
  .when(Boolean(right), (e) => e.child(right));
// A chart's heading: the title line, then its legend on a line of its own that wraps inside the panel
// (P1.SS2.SH1.T12: beside the title, in the fixed-height title row, a legend of 3 to 7 entries wrapped onto
// lines drawn over the panel's top edge and over the chart).
const chartHead = (t, title, meta, items) => v_flex().w_full().min_w(0).gap(T.sp.xs)
  .child(head(t, title, meta))
  .child(Array.isArray(items) ? legend(t, items) : items);
const panel = (t, id) => v_flex().id(id).min_w(0).px(T.pad.cardRoomy).py(T.pad.card).gap(T.sp.md).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border);
const link = (t, id, label, fn) => h_flex().id(id).flex_none().gap(T.sp.xs).items_center().cursor_pointer()
  .on_click((_e, cx) => { fn(cx); cx.notify(); })
  .child(txt(T.text.xs, t.accent).hover((s) => s.opacity(0.8)).child(label));
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const label = (d) => `${MONTH[d.getMonth()]} ${d.getDate()}`;
const N = 30;
const projColor = (p) => p.color ?? colorFor(`project:${p.name}`);
const HIST = (globalThis.__fvDashHist ??= { working: [], needs: [], at: 0 });
function sample(G) {
  if (Date.now() - HIST.at < 5000) return;
  HIST.at = Date.now();
  for (const [k, v] of [["working", G.working.length], ["needs", G.needs.filter(inNumber).length]]) { HIST[k].push(v); if (HIST[k].length > 48) HIST[k].shift(); }
}
// Events per day for each project. One project checked out on two machines is two spacedocks with one name
// (local:FleetCommand and prince-desktop:FleetCommand) and one colour; it is one series, so the legend names each
// project once (P1.SS2.SH1.T12: "FleetCommand" twice in one colour). The name decides, not the remote: one copy may
// report its remote and the other none (the Mac's FleetCommand had none, the PC's had one), and the colour already
// follows the name.
export function activityByProject(spacedocks, n, dayIndex, count = null) {
  const by = new Map();
  for (const p of spacedocks) {
    // Two spacedocks of one name on one machine (bug B45) are two projects, two series named with their folders.
    const key = `${String(p.name ?? "").toLowerCase()}${p.dupe ? `@${p.fleet}:${p.path}` : ""}`;
    let x = by.get(key);
    if (!x) { x = { name: spacedockLabel(p), slug: p.slug, color: projColor(p), v: new Array(n).fill(0) }; by.set(key, x); }
    if (count) count(p.events ?? []).forEach((c, i) => { x.v[i] += c; });
    else for (const e of p.events ?? []) { const i = dayIndex(e.ts); if (i >= 0) x.v[i]++; }
  }
  return [...by.values()];
}
/** The chart's 30 days to today, and the place of a time among them (-1: none). */
function dayWindow() {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Array.from({ length: N }, (_, i) => new Date(today.getTime() - (N - 1 - i) * DAY));
  const idx = new Map(days.map((d, i) => [dayKey(d), i]));
  return { today: dayKey(today), days, at: (ts) => { const d = new Date(ts); return isNaN(d) ? -1 : idx.get(dayKey(d)) ?? -1; } };
}
// Each list's events by day, counted once: about 88,000 of them in one step could pass the 50 ms Herdr gives, and the
// charts stayed old (task P30.SS2.SH3.T1, found by P30.SS2.SH2.T4).
const EVENT_DAYS = new WeakMap();
const keptDays = (events, today) => { const k = EVENT_DAYS.get(events); return k?.today === today && k.n === events.length ? k.v : null; };
const COUNT_STEP = 1000;
/** Counts each list of events by day in short steps, with `nap` between them. */
export async function countEvents(lists, nap) {
  const { today, at } = dayWindow();
  let step = 0;
  for (const events of lists) {
    if (!events?.length || keptDays(events, today)) continue;
    const v = new Array(N).fill(0), n = events.length;
    for (let i = 0; i < n; i++) {
      const d = at(events[i].ts);
      if (d >= 0) v[d]++;
      if (++step >= COUNT_STEP) { step = 0; await nap(); }
    }
    EVENT_DAYS.set(events, { today, n, v });
  }
}
/** One list's events by day: as counted ahead, else counted now. */
export function daysOfEvents(events) {
  const { today, at } = dayWindow();
  let v = keptDays(events, today);
  if (!v) {
    v = new Array(N).fill(0);
    for (const e of events) { const i = at(e.ts); if (i >= 0) v[i]++; }
    EVENT_DAYS.set(events, { today, n: events.length, v });
  }
  return v;
}
/**
 * The finished tasks with no date (task P30.SS1.SH1.T13): per project the ones listed, or the number its summary gives (the
 * largest of its copies', which hold one plan) where that is more: a project drawn from its summary lists none of them.
 */
export function undatedDone(projects) {
  const listed = new Map(), told = new Map();
  for (const { x, p } of taskCopies(projects).values()) if (x.status === "done" && !x.completed && !isClosedDuplicate(x)) { const b = projectBase(p); listed.set(b, (listed.get(b) ?? 0) + 1); }
  for (const p of projects) if (p.undated > 0) { const b = projectBase(p); told.set(b, Math.max(told.get(b) ?? 0, p.undated)); }
  let n = 0;
  for (const b of new Set([...listed.keys(), ...told.keys()])) n += Math.max(listed.get(b) ?? 0, told.get(b) ?? 0);
  return n;
}
let SER = { at: -1 };
const seriesFresh = () => SER.at === S.at && SER.demo === demo() && SER.ext === extAt();
// Task P4.SS1.SH1.T13: the owner's PC showed no Dashboard on 11 Dec. Herdr stops a view's draw after about 50 ms
// of script time, and series() walks every task and event of every spacedock (32 ms of QuickJS on the ROG, more
// with the PC's plans). It ran inside the draw each time a load moved S.at, so a draw that ran out of time never
// kept its answer and every later draw started it again. The draw now shows the last series (a skeleton before
// the first) and series() runs in a task of its own, apart from the draw; the draw after it shows the new one.
export function seriesNow(cx) {
  if (seriesFresh()) return SER;
  // As a refresh is run (task P30.SS2.SH1.T11): a plain mark that a run was on stayed set after one that was cut off, or whose
  // view was dropped, and the charts were never worked out again.
  if (!busy(SER_RUN)) runRefresh(SER_RUN, cx, async (cx, beat) => {
    await countEvents(S.projects.map((p) => p.events), () => { beat(); return typeof cx.sleep === "function" ? cx.sleep(1) : Promise.resolve(); });
    series();
    cx.notify();
  }, { silentMs: 10000 });
  return SER.days ? SER : null;
}
const SER_RUN = { loading: 0, n: 0 };
// How many times series() worked the charts out (test/dashboard-draws.test.ts: never inside a draw).
export const seriesCount = () => SER_RUN.n;
function series() {
  if (seriesFresh()) return SER;
  SER_RUN.n++;
  const { days, at } = dayWindow();
  const D = demo();
  const wave = (i, seed, base, amp) => { const d = days[i], wk = d.getDay() === 0 || d.getDay() === 6; return Math.max(0, Math.round((wk ? base * 0.35 : base) + amp * Math.sin((i + seed * 3) / 4.2) + amp * 0.6 * Math.sin(i * 1.7 + seed))); };
  const real = S.projects.filter((p) => !p.loose);
  const per = activityByProject(real, N, at, daysOfEvents);
  if (D) per.forEach((x, pi) => { for (let i = 0; i < N - 1; i++) x.v[i] += wave(i, pi + 1, [14, 9, 6, 5][pi % 4], [6, 4, 3, 2][pi % 4]); });
  const loose = new Array(N).fill(0);
  for (const p of S.projects.filter((x) => x.loose)) daysOfEvents(p.events ?? []).forEach((c, i) => { loose[i] += c; });
  if (D) for (let i = 0; i < N - 1; i++) loose[i] += wave(i, 7, 3, 2);
  per.sort((a, b) => b.v.reduce((s, x) => s + x, 0) - a.v.reduce((s, x) => s + x, 0));
  const act = per.slice(0, 5);
  const other = per.slice(5).reduce((acc, x) => acc.map((n, i) => n + x.v[i]), new Array(N).fill(0));
  if (other.some(Boolean)) act.push({ name: "Other", color: "#6b6b80", v: other });
  if (loose.some(Boolean)) act.push({ name: "Loose agents", color: "#5f7f76", v: loose });
  const done = new Array(N).fill(0), created = new Array(N).fill(0);
  let openNow = 0, undated = 0;
  const tasks = [];
  // Each task once, the copy that counts when two machines hold the project (bug B19, lib.taskCopies).
  for (const { x } of taskCopies(real).values()) {
    tasks.push(x);
    if (isClosedDuplicate(x)) continue; // a second ticket for the same work: neither made nor done
    // A task finished before the plan kept dates (or imported finished) has no completion day: it is counted
    // apart, not as "not done this week" (plan task 156: 0 done in 7 days while 133 were done).
    if (x.status === "done") { const i = at(x.completed); if (i >= 0) done[i]++; } else if (!isPlanet(x)) openNow++;
    const c = at(x.created); if (c >= 0) created[c]++;
  }
  undated = undatedDone(real);
  if (D) for (let i = 0; i < N - 1; i++) { done[i] += wave(i, 3, 4, 2); created[i] += wave(i, 5, 4, 2); }
  const open = new Array(N).fill(0);
  open[N - 1] = openNow;
  for (let i = N - 2; i >= 0; i--) open[i] = Math.max(0, open[i + 1] - created[i + 1] + done[i + 1]);
  const tok = actDays(S.projects.map((p) => p.slug), N);
  const claude = tok.map((x) => (U.days ? U.days[x.day]?.claude ?? 0 : x.claude ?? 0)), codex = tok.map((x) => (U.days ? U.days[x.day]?.codex ?? 0 : x.codex ?? 0));
  if (D && !claude.some(Boolean) && !codex.some(Boolean)) for (let i = 0; i < N; i++) { claude[i] = wave(i, 2, 9, 4) * 61000 + (i === N - 1 ? 180000 : 0); codex[i] = wave(i, 4, 5, 3) * 47000; }
  // Every machine's Gemini and Antigravity use from the usage answers; this machine's files only when no fleetctl sent it.
  const ext = D ? { gemini: new Array(N).fill(0), agy: new Array(N).fill(0) }
    : U.days && U.ext ? { gemini: tok.map((x) => U.days[x.day]?.gemini ?? 0), agy: tok.map((x) => U.days[x.day]?.agy ?? 0) }
    : extDays(tok.map((x) => x.day));
  const otherTok = tok.map((x) => (!D && U.days ? U.days[x.day]?.other ?? 0 : 0));
  SER = { at: S.at, of: S.projects.length, ext: extAt(), demo: D, days, labels: days.map(label), act, done, created, open, openNow, undated, claude, codex, other: otherTok, gemini: ext.gemini, agy: ext.agy, tasks };
  return SER;
}
const sum = (a, from = 0, to = a.length) => a.slice(from, to).reduce((s, x) => s + x, 0);

// P8.SS1.SH1.T42: tiles per row from the room there is, so every tile's big number shows in full. T39's "8 from
// 1000 px" gave ~120 px tiles and cut the numbers ("~$8...", "20..."). A tile is at least TILE_MIN wide (a 36 px
// number such as "20,123,456" or "~$123.45" plus its padding); the rows are then evened out (8 tiles: 4 + 4, not 6 + 2).
export const TILE_MIN = 250;
export function tilesPerRow(cw, n, gap = 12) {
  const fit = Math.max(1, Math.min(n, Math.floor((cw + gap) / (TILE_MIN + gap))));
  return Math.ceil(n / Math.ceil(n / fit));
}
export function statTile(t, id, { label: lab, value, sub, color, values, spark: sc, onClick }) {
  return v_flex().id(id).w_full().min_w(0).flex_grow_1().px(T.pad.cardRoomy).pt(T.pad.card).pb(T.sp.md).gap(T.sp.xs).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border)
    .when(Boolean(onClick), (e) => e.cursor_pointer().hover((s) => s.border_color(t.input)).on_click((_e, cx) => { onClick(cx); cx.notify(); }))
    .child(txt(T.text.xs, t.muted).font_medium().whitespace_normal().child(lab))
    .child(div().text_size(T.text.display).line_height(`${T.lh.display}px`).font_medium().text_color(color ?? t.foreground).truncate().child(String(value)))
    .child(txt(T.text.xs, t.dim).min_h(T.lh.xs).whitespace_normal().child(sub ?? ""))
    .child(div().mt_auto().pt(T.sp.xs).child(sparkLine(`${id}-sp`, values?.length ? values : [0, 0], sc ?? t.accent, "100%", 28, { stroke: 1.5 })));
}
// The tile counts open mailbox items only (V21); an agent waiting in its terminal is a row of the list but not
// counted, so the line names those apart (P8.SS1.SH1.T48: it read "2 waiting · 12 blocked · 4 review" under 18,
// beside a list tab of 20).
export function needsSub(needs) {
  const counted = needs.filter(inNumber);
  const n = (f) => counted.filter(f).length;
  const blk = n((r) => r.taskId != null && /^Blocked/.test(r.text ?? "")), rev = n((r) => r.taskId != null && /^Review/.test(r.text ?? ""));
  const dec = n((r) => r.decision);
  const ask = counted.length - blk - rev - dec, rep = needs.filter((r) => r.reported).length, wait = needs.length - counted.length - rep;
  return [dec && `${dec} decision${dec === 1 ? "" : "s"}`, blk && `${blk} blocked`, rev && `${rev} review`, ask && `${ask} asking`, rep && `+${rep} reported`, wait && `+${wait} waiting in a terminal`].filter(Boolean).join(" · ") || "questions, approvals, decisions";
}
// A row the sidebar's badge counts too: not an agent waiting in its terminal, and not a report (task P30.SS1.SH1.T70).
const inNumber = (r) => !r.waiting && !r.reported;
// The tile's number: the rows that wait, with the decisions counted as published, so an answer takes one off at once.
function needsTotal(G) {
  const mail = G.needs.filter((r) => inNumber(r) && !r.decision).length;
  try { return mail + waitingCount(); } catch { return mail; }
}
// Null while a part was not read and nothing was found: "0" and "all clear" are said only of what was read (task P30.SS2.SH4.T6).
const needsKnown = (G) => needsTotal(G) || (demo() || needsYouNow() !== null ? 0 : null);
/** What an empty fleet is told to do first. */
export const FIRST_STEP = "No project here yet. Start by adding the folder of a git repository; its Tasks and agents then show here.";
// The list tab's number: the tile's count, and the waiting rows after a "+" (P8.SS1.SH1.T48).
export function groupCount(g, rows) {
  if (g !== "needs") return String(rows.length);
  const wait = rows.filter((r) => !inNumber(r)).length;
  return `${rows.length - wait}${wait ? ` +${wait}` : ""}`;
}
/** `taskSets` rows by their project's name, the most first: [name, rows]. */
export function byProject(list) {
  const m = new Map();
  for (const b of list) { const k = String(b.p.name ?? "").replace(/ \([^)]*\)$/, ""); if (!m.has(k)) m.set(k, []); m.get(k).push(b); }
  return [...m].sort((a, b) => b[1].length - a[1].length);
}
const blockedBy = (list) => byProject(list).map(([k, rows]) => `${k} ${rows.length}`).join(" · ");
/** The "Machines online" card, from a list loadMachines gave: the status bar's own count, at this draw (task P30.SS1.SH1.T37). */
export function machinesTile(kept, t) {
  const stats = vmStats(), { list, online, degraded } = machineCount(kept, stats);
  const hs = online.map((m) => stats[m.name]?.cpuHistory ?? []).filter((h) => h.length), n = Math.min(30, ...hs.map((h) => h.length));
  const cpu = hs.length ? Array.from({ length: n }, (_, i) => hs.reduce((s, h) => s + h[h.length - n + i], 0) / hs.length) : [];
  // This machine is always one of them, so an empty list was not read (readstate.js).
  if (!list.length) return { wait: !S.machinesErr, value: "–", color: null, sub: S.machinesErr ? `could not be read: ${String(S.machinesErr?.message ?? S.machinesErr)}` : "reading the machines…", values: [], spark: t.accent };
  return { value: `${online.length}/${list.length}`, color: online.length < list.length || degraded.length ? WARN : null, sub: `${degraded.length ? `${degraded.length} degraded (${degraded.map((m) => m.label ?? m.name).join(", ")}) · ` : ""}read ${liveSync().map((r) => `${machineShort(r.machine)} ${r.ok ? hms(r.at) : r.at ? `NOT READ since ${hms(r.at)}` : "not read yet"}`).join(" · ")}`, values: cpu, spark: t.accent };
}
/**
 * The blocked rows that wait now: not freed by an answer given here, not only on a machine that is not heard from. Task
 * P30.SS1.SH1.T64: whether a machine is heard from is asked once for each machine, not for each of its rows.
 */
export function stillCurrent(rows, freed, aged = agedText) {
  const by = new Map();
  const old = (fleet) => { let v = by.get(fleet); if (v === undefined) by.set(fleet, (v = Boolean(aged(fleet)))); return v; };
  return rows.filter((b) => !(freed?.size && freed.has(blockedKey(b))) && !old(b.p?.fleet));
}
/**
 * Task P32.SS1.SH2.T49: the blocked Tasks the tile counts and the list it opens shows. One function for both, so the number
 * and the rows cannot differ.
 */
export const blockedNow = (projects, freed = S.freed) => stillCurrent(taskSets(projects).blocked, freed);
const fromLastRead = () => demo() || !liveUsable();
/** The projects the tile counts and the list shows: the live values as they are now, else the Dashboard's last read. */
const blockedProjects = () => (fromLastRead() || !liveProjectsReady() ? S.projects : liveProjectsNow());
/** Those projects for the list, and whether they are read; with no live values an old read is made again. */
export function blockedSource(cx) {
  if (fromLastRead() && !busy(S) && (!S.at || Date.now() - S.at > 6000)) refresh(cx);
  return { projects: blockedProjects(), ready: fromLastRead() ? Boolean(S.at) : liveProjectsReady() };
}
/**
 * Whether the live store was read and no machine has put a report of this kind there: nothing is being read then, so no tile
 * says it is (task P30.SS2.SH1.T11). The report is drawn when it comes: its coming draws the page.
 */
const noReport = (kind) => liveJoined() && !liveDown() && sharedRead() && !liveValues().keys("spend").some((k) => k.endsWith(`._.${kind}`));
/** The failure log's tile: with the store away nothing is being read, so it does not say it is (it said so for good). */
export const wasteSaid = (w) => (w.tone === "wait" && noReport("waste") ? { value: "–", sub: "no failure log reported yet", tone: "dim" } : w.tone === "wait" && liveJoined() && liveDown() ? { value: "–", sub: "not known: the live store is not answering, and no earlier report is kept here", tone: "dim", unread: true } : w);
/** What a press on the Blocked tile opens: the Tasks page with the blocked ones only. */
const BLOCKED_LIST = { kind: "tasks-page", only: "blocked" };
/** The tiles in order: what each says and what a press on it does. */
/**
 * The line under "Agents working". Asleep are the ones the LCARS side list names (the crew's): one whose Task is done is over, and
 * shipCounts had it among them (task P30.SS2.SH1.T11).
 */
export function agentsSub(projects, RA = runningAgents(projects)) {
  const crew = crewNow();
  // Those counted last and not heard of since the store went (lib.agentsKnown), each by what it did.
  const kept = RA.kept ?? [];
  const c = countsOf([...crew.running, ...kept], crew.asleep.length + kept.filter((r) => r.word === "asleep").length);
  const unheard = RA.at ? 0 : shipCounts(projects).unheard;
  return `${countsText(c)}${unheard ? ` · ${unheard} not counted` : ""}`;
}
function tileList(t, G, X, cx) {
  // Task P30.SS1.SH1.T13 (review 1): running and working agents each once, as fleetctl agent ls and the status bar count
  // them; "of 59" was every agent ever named, finished and torn down ones too.
  const RA = agentsKnown(S.projects);
  const d7 = sum(X.done, N - 7), p7 = sum(X.done, N - 14, N - 7);
  const delta = d7 - p7;
  const TSd = taskSets(S.projects);
  const { review: mbReview } = S.blockedReview ?? { review: TSd.review.length };
  // Task P30.SS1.SH1.T32: a Task only a machine not heard from lists is an old value, not one that waits now.
  const blockedRows = blockedNow(blockedProjects());
  const old = oldText() || planOld(S.projects), aged = (sub) => (old ? `${old} · ${sub}` : sub);
  const blocked = blockedRows.length, review = TSd.review.length || mbReview;
  // A project whose plan is here in part gives only what is in: these are "at least" then (task P30.SS1.SH1.T60).
  const least = plansPartNow() ? "+" : "";
  const needsMail = G.needs.filter((r) => !r.waiting);
  const reported = needsMail.some((r) => r.reported); // listed with no number of its own: the line still names them
  const needsN = needsKnown(G); // same rule as the badge (lib.needsYouNow): questions, approvals and decisions
  const tokToday = X.claude[N - 1] + X.codex[N - 1] + X.other[N - 1] + X.gemini[N - 1], tokY = X.claude[N - 2] + X.codex[N - 2] + X.other[N - 2] + X.gemini[N - 2];
  // 0 and "all landed" only after a read that worked (readstate.js, task P30.SS2.SH2.T1).
  const tokRead = demo() || Boolean(U.days);
  const landState = readState({ done: demo() || Boolean(S.landing), n: S.landing?.n ?? 0, err: S.landErr });
  const pad = (h, v) => (h.length >= 2 && !demo() ? h : demo() ? Array.from({ length: 16 }, (_, i) => Math.max(0, v + Math.round(Math.sin(i / 2) * 1.2 - 0.4))) : [v, v]);
  return [
    // The value: the agents working now, as the status bar counts them (lib.runningAgents); the line under it is the same words as the status bar's and the Agents page's (crew.js).
    { label: "Agents working", value: RA.working, sub: RA.at && !old ? `${asOfText(RA.at)} · ${agentsSub(S.projects, RA)}` : aged(agentsSub(S.projects, RA)), values: pad(HIST.working, RA.working), spark: OK, onClick: () => { S.filter = "working"; S.sel = -1; } },
    { label: "Needs you", wait: needsN === null, value: needsN ?? "–", color: needsN ? WARN : null, sub: needsN || reported ? aged(needsSub(needsMail)) : old || (needsN === null ? "not read yet" : "all clear"), values: pad(HIST.needs, needsN ?? 0), spark: WARN, onClick: () => { S.filter = "needs"; S.sel = -1; } },
    // Not "waiting on you": what does is in "Needs you" (counts.js waitsOnOwner); most blocked Tasks wait for something else.
    { label: "Blocked", value: `${blocked}${least}`, color: blocked ? BAD : null, sub: blocked ? aged(blockedBy(blockedRows)) : old || (least ? "not every plan is read" : "nothing blocked"), values: [blocked, blocked], spark: BAD,
      onClick: toPage(BLOCKED_LIST) },
    { label: "Tasks done · 7d", value: `${d7}${least}`, sub: least ? "not every plan is read" : [`${delta >= 0 ? "+" : ""}${delta} vs previous 7d`, X.undated ? `${X.undated} more done, no date recorded` : ""].filter(Boolean).join(" · "), values: X.done, spark: INFO,
      // P1.SS2.SH1.T12: every tile opens what it counts (these three did nothing on a click).
      onClick: () => { S.filter = "done"; S.doneOpen = true; S.sel = -1; } },
    { label: "Open tasks", value: `${TSd.open}${least}`, sub: aged(`${least ? "not every plan is read · " : ""}${blocked}${least} blocked · ${review}${least} in review · ${TSd.open - TSd.board}${least} backlog`), values: X.open, spark: "#9aa3ad", onClick: () => { setShared("mp.view", { kind: "tasks-page" }); showCenter("mp-view"); } },
    { label: "Machines online", ...machinesTile(S.machines, t), onClick: () => setShared("mp.view", { kind: "machines" }) },
    // P8.SS1.SH1.T39: money spent today, the Spend page's own number (fleetctl spend panel, session logs when it
    // cannot be read); a click opens the Spend page.
    // The money strip above says it as "Spent today", so the tile is there only where the strip is not (task P30.SS2.SH4.T6).
    ...((sp) => !demo() ? [] : [{ label: "Spend today", value: sp.value, color: sp.tone === "bad" ? BAD : sp.tone === "dim" || sp.tone === "wait" ? t.dim : null, sub: sp.sub, values: [0, 0], spark: OK,
      onClick: () => { setShared("mp.view", { kind: "spend" }); showCenter("mp-view"); } }])(spendTile(wholeSpend())),
    // P8.SS1.SH1.T68: dollars wasted, the sum of the failure log's Est. cost lines, and the failure tally (fleetctl
    // waste), read every 30 s; a click opens the list of every failure (waste.js).
    ...((w) => [{ label: "Dollars wasted", wait: w.tone === "wait" || Boolean(w.unread), away: Boolean(w.unread), value: w.value, color: w.tone === "bad" ? BAD : w.tone === "dim" || w.tone === "wait" ? t.dim : null, sub: w.sub, values: [0, 0], spark: BAD,
      onClick: () => openWasteList() }])(wasteSaid(wasteTile(undefined, cx))),
    // P2.SS1.SH1.T57: accepted work that has not landed yet (merge, push, post-land steps); amber past 10 minutes.
    ...((L) => [{ label: "Not landed", wait: landState.is === "reading", value: countText(landState), color: L.overdue ? WARN : null, sub: L.n ? `${L.overdue ? `${L.overdue} over 10 min · ` : ""}${L.lines[0]}` : stateText(landState, { what: "what has landed", none: "all accepted work has landed" }), values: [L.n, L.n], spark: WARN,
      onClick: () => toast("Accepted work not landed", L.n ? `${L.lines.join("\n")}\nfleetctl land status shows it; fleetctl land retry <task> runs it again.` : stateText(landState, { what: "what has landed", none: "Everything accepted has landed." }), "info") }])(S.landing ?? landingSummary([])),
    { label: "Tokens today", wait: !tokToday && !tokRead && !noReport("usage"), value: tokToday || tokRead ? fmtNum(tokToday) : "–", sub: !tokToday && !tokRead ? (noReport("usage") ? "no token use reported yet" : "reading the token use…") : tokY ? `${tokToday >= tokY ? "+" : ""}${Math.round(((tokToday - tokY) / Math.max(1, tokY)) * 100)}% vs yesterday` : `Claude + Codex + Gemini${X.agy[N - 1] ? ` · ${X.agy[N - 1]} Antigravity prompts` : ""}`, values: X.claude.map((c, i) => c + X.codex[i] + X.other[i] + X.gemini[i]), spark: CLAUDE,
      onClick: () => { setShared("mp.view", { kind: "spend" }); showCenter("mp-view"); } },
  ];
}
// P8.SS1.SH1.T69: the Activity board shows one project alone when it is clicked (its legend entry or its part of
// a bar), on a scale of its own: the highest day of that project, not of all projects. A second click on it, or
// "All projects", shows them all again. The choice is shared "mp.dashAct" (a project's name; null for all).
export function actView(act, sel) {
  const key = (s) => String(s ?? "").toLowerCase();
  const hit = sel ? act.find((p) => key(p.name) === key(sel)) : null;
  const shown = hit ? [hit] : act;
  const n = Math.max(0, ...shown.map((p) => p.v.length));
  const days = Array.from({ length: n }, (_, i) => shown.reduce((s, p) => s + (Number(p.v[i]) || 0), 0));
  return { sel: hit ? hit.name : null, shown, max: Math.max(1, ...days), total: sum(days) };
}
export const actToggle = (cur, name) => (cur && String(cur).toLowerCase() === String(name).toLowerCase() ? null : name);
const setAct = (name) => setShared("mp.dashAct", name ?? null);
function actChip(t, id, label, color, on, dim, tip, fn) {
  return h_flex().id(id).flex_none().h(22).px(T.sp.sm).gap(6).items_center().rounded(T.r.ctrl).cursor_pointer()
    .border_1().border_color(on ? (color ?? t.accent) : t.surface).when(on, (e) => e.bg(t.raised))
    .hover((s) => s.bg(t.hover)).tooltip(tip)
    .on_click((_e, cx) => { fn(); cx.notify(); })
    .when(Boolean(color), (e) => e.child(div().flex_none().size(8).rounded(2).bg(color).when(dim, (x) => x.opacity(0.45))))
    .child(txt(T.text.xs, on ? t.foreground : dim ? t.dim : t.muted).when(on, (e) => e.font_medium()).child(label));
}
function activityPanel(t, X, h) {
  const V = actView(X.act, shared("mp.dashAct"));
  const cols = X.labels.map((l, i) => {
    const segs = V.shown.map((p) => [p.v[i], p.color]);
    const tot = segs.reduce((s, [v]) => s + v, 0);
    return { label: l, segs, tip: `${l} · ${tot} event${tot === 1 ? "" : "s"}${tot ? `\n${V.shown.filter((p) => p.v[i]).map((p) => `${p.name} ${p.v[i]}`).join(" · ")}` : ""}\n${V.sel ? "Click to show all projects" : "Click a project to show it alone"}` };
  });
  const legendRow = h_flex().flex_wrap().gap(T.sp.xs).items_center()
    .child(actChip(t, "mp-dk-act-all", "All projects", null, !V.sel, false, "Show every project, on the full scale", () => setAct(null)))
    .children(X.act.map((p, i) => {
      const on = V.sel === p.name;
      return actChip(t, `mp-dk-act-l${i}`, p.name, p.color, on, Boolean(V.sel) && !on, on ? "Click again to show all projects" : `Show ${p.name} alone, on its own scale`, () => setAct(actToggle(shared("mp.dashAct"), p.name)));
    }));
  return panel(t, "mp-dk-act")
    .child(chartHead(t, "Activity", `${fmtNum(V.total)} events · 30 days${V.sel ? ` · ${V.sel} only` : ""}`, legendRow))
    .child(columnChart(t, "mp-dk-actc", cols, { h, max: V.max, onSeg: (_i, k) => setAct(actToggle(shared("mp.dashAct"), V.shown[k]?.name)) }));
}
function tokensPanel(t, X, h) {
  const total = sum(X.claude) + sum(X.codex) + sum(X.other) + sum(X.gemini), agy = sum(X.agy);
  const cols = X.labels.map((l, i) => ({ label: l, segs: [[X.claude[i], CLAUDE], [X.codex[i], CODEX], [X.other[i], OTHER], [X.gemini[i], GEMINI]], tip: `${l} · ${fmtNum(X.claude[i] + X.codex[i] + X.other[i] + X.gemini[i])} tokens\nClaude ${fmtNum(X.claude[i])} · Codex ${fmtNum(X.codex[i])} · Pi, ACP and others ${fmtNum(X.other[i])} · Gemini ${fmtNum(X.gemini[i])}${X.agy[i] ? ` · Antigravity ${X.agy[i]} prompts` : ""}` }));
  return panel(t, "mp-dk-tok").flex_1()
    .child(chartHead(t, "Tokens per day", `${fmtNum(total)} · 30 days${agy ? ` · Antigravity ${agy} prompts` : ""}`, [["Claude", CLAUDE], ["Codex", CODEX], ["Pi, ACP, other", OTHER], ["Gemini", GEMINI]]))
    .child(columnChart(t, "mp-dk-tokc", cols, { h, xEvery: 7 }));
}
function throughputPanel(t, X, h) {
  const total = sum(X.done), least = plansPartNow() ? "+" : ""; // as the tiles
  const cols = X.labels.map((l, i) => ({ label: l, segs: [], tip: `${l} · ${X.done[i]} done · ${X.created[i]} created` }));
  return panel(t, "mp-dk-thr").flex_1()
    .child(chartHead(t, "Tasks throughput", `${total}${least} done · ${(total / N).toFixed(1)}${least}/day`, [["Done", OK], ["Created", "#9aa3ad"]]))
    .child(columnChart(t, "mp-dk-thrc", cols.map((c, i) => ({ ...c, segs: [[X.created[i], "#9aa3ad33"]] })), { h, xEvery: 7, max: Math.max(...X.done, ...X.created, 1), line: { values: X.done, color: OK, fill: true } }));
}
const BOARD = [["todo", "To Do"], ["doing", "In Progress"], ["review", "Review"], ["blocked", "Blocked"]];
// Each column's rows in order, kept as long as taskSets keeps its answer (task P30.SS1.SH1.T64: sorted at every draw).
const ORDERED = new WeakMap();
// Whether a project's plan is held in part, asked once a draw: four panels ask, each of every project (task P30.SS1.SH1.T101).
let PART = null;
function plansPartNow() {
  if (PART?.of !== S.projects) {
    PART = { of: S.projects, is: plansPart(S.projects) };
    Promise.resolve().then(() => { PART = null; });
  }
  return PART.is;
}
export function boardOrder(sets) {
  let by = ORDERED.get(sets);
  if (!by) ORDERED.set(sets, (by = Object.fromEntries(BOARD.map(([s]) => [s, [...sets[s]].sort((a, b) => comparePicks(a.x, b.x) || ms(b.x.started ?? b.x.created) - ms(a.x.started ?? a.x.created))]))));
  return by;
}
/** A Task on the board: its title is read whole, the card grows with its lines (task P30.SS2.SH1.T11). */
export function boardCard(t, { x, p }) {
  const live = x.agent ? liveAgent(p, x.agent) : null;
  const [, pc] = PRIO[x.priority] ?? PRIO.normal;
  return v_flex().id(`mp-dk-b-${p.slug}-${x.id}`).w_full().min_w(0).px(T.sp.md).py(T.sp.sm).gap(T.sp.xs).rounded(T.r.ctrl).bg(t.background).border_1().border_color(t.border)
    .cursor_pointer().hover((s) => s.border_color(t.input)).on_click((_e, cx) => { openTask(p.slug, x.id)(); cx.notify(); })
    .tooltip(`#${x.id} ${x.title}${x.agent ? ` · ${x.agent}` : ""} · ${spacedockLabel(p)}`)
    .child(txt(T.text.sm, t.foreground).whitespace_normal().child(x.title))
    .child(h_flex().gap(T.sp.sm).items_center()
      .child(tile(spacedockLabel(p), { kind: "project", size: 12, color: p.color }))
      .child(txt(T.text.xs, t.dim).flex_none().child(`#${x.ref ?? x.id}`))
      .when(x.priority === "urgent" || x.priority === "high", (e) => e.child(div().flex_none().size(T.dot).rounded_full().bg(pc)))
      .when(x.status === "doing" && x.progress, (e) => e.child(txt(T.text.xs, t.muted).flex_none().child(`${x.progress}%`)))
      .child(div().flex_1())
      .child(agentAvatar(t, x.agent ?? "?", live, 14)));
}
function boardPanel(t, cw) {
  const least = plansPartNow() ? "+" : ""; // as the tiles
  const by = boardOrder(taskSets(S.projects));
  const cols = BOARD.map(([s, lab]) => {
    const items = by[s];
    const rest = items.slice(4);
    const top = Object.entries(rest.reduce((m, { p }) => ((m[p.slug] = (m[p.slug] ?? 0) + 1), m), {})).sort((a, b) => b[1] - a[1])[0];
    return v_flex().flex_1().min_w(0).gap(T.sp.sm)
      .child(h_flex().h(T.h.rowDense - 4).gap(T.sp.sm).items_center()
        .child(div().flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[s]))
        .child(txt(T.text.xs, t.muted).font_medium().child(lab))
        .child(txt(T.text.xs, t.dim).child(`${items.length}${least}`)))
      .when(!items.length, (e) => e.child(txt(T.text.xs, t.dim).h(T.h.rowDense).child("none")))
      .children(items.slice(0, 4).map((c) => boardCard(t, c)))
      .when(rest.length > 0, (e) => e.child(link(t, `mp-dk-bm-${s}`, `+${rest.length} more`, () => { selectProject(top[0], "tasks"); showCenter("mp-view"); })));
  });
  const total = BOARD.reduce((n, [s]) => n + by[s].length, 0);
  return panel(t, "mp-dk-board").flex_1()
    .child(head(t, "Board", `${total}${least} on the board · ${taskSets(S.projects).open}${least} open with backlog · ${S.projects.filter((p) => !p.loose).length} projects`))
    .child(cw >= 640 ? h_flex().w_full().gap(T.sp.lg).items_start().children(cols) : v_flex().w_full().gap(T.sp.lg).children(cols));
}
/** A machine's row: its name is always whole, and what is said of it wraps in the room left (task P30.SS2.SH3.T3). */
export function machineLine(t, r, i, state) {
  return h_flex().id(`mp-dk-mh-${i}`).min_h(T.h.rowDense - 4).gap(T.sp.sm).items_center().cursor_pointer()
    .on_click(() => modOf("lib", () => import("./lib.js")).then((l) => l.openVm(r.m.name)))
    .when(Boolean(r.degraded), (e) => e.tooltip(`Degraded: ${r.degraded}`))
    .child(div().flex_none().size(T.dot).rounded_full().bg(r.degraded ? WARN : r.st?.ok ? loadColor(Math.max(45, r.st.cpu), t) : r.on ? OK : BAD))
    .child(txt(T.text.xs, t.muted).flex_none().max_w(180).whitespace_normal().hover((s) => s.text_color(t.foreground)).child(r.m.label ?? r.m.name))
    .child(txt(T.text.xs, r.degraded ? WARN : r.st?.ok ? (r.st.cpu >= 85 ? BAD : r.st.cpu >= 70 ? WARN : t.dim) : r.on ? t.dim : BAD).flex_1().min_w(0).whitespace_normal().text_right().child(r.degraded ? `${state} · ${r.degraded}` : state));
}
function machinesPanel(t) {
  const stats = vmStats(), { list: M, online: up, degraded: weak } = machineCount(S.machines, stats); // the status bar's own count (task P30.SS1.SH1.T37)
  // Task P10.SS1.SH1.T131: a member whose upgrade failed or has not finished is Degraded with why, never Offline.
  const rows = M.map((m) => ({ m, st: m.unheard ? undefined : stats[m.name], on: machineOnline(m, stats), degraded: machineDegraded(m) ?? m.degraded ?? null }));
  const online = up.length;
  const hot = rows.filter((r) => r.st?.ok && !r.degraded).sort((a, b) => b.st.cpu - a.st.cpu).slice(0, 3);
  const off = rows.filter((r) => r.on === false);
  const degraded = rows.filter((r) => r.degraded);
  const cells = rows.map((r) => ({ key: r.m.name, color: r.degraded && !r.st?.ok ? `${WARN}55` : r.st?.ok ? loadColor(r.st.cpu, t) : r.on === false ? `${BAD}33` : t.raised, outline: r.degraded ? WARN : r.on === false ? BAD : null,
    tip: `${r.m.label ?? r.m.name} · ${r.degraded ? `Degraded: ${r.degraded}` : r.st?.ok ? `CPU ${Math.round(r.st.cpu)}% · RAM ${Math.round(r.st.ram)}% · Disk ${Math.round(r.st.disk)}%` : r.on ? "online (no stats read)" : r.on === false ? `Not connected${r.m.unheard ? ` · ${r.m.state}` : ""}` : "Checking"}${r.m.unjoined ? ` · ${NOT_JOINED}` : ""}`,
    onClick: () => modOf("lib", () => import("./lib.js")).then((l) => l.openVm(r.m.name)) }));
  const line = (r, i) => machineLine(t, r, i, r.degraded ? "Degraded" : r.st?.ok ? `CPU ${Math.round(r.st.cpu)}%` : r.on ? "online · no stats" : r.on === false ? `Not connected${r.m.unheard ? ` · ${r.m.state}` : ""}` : "Checking");
  return v_flex().gap(T.sp.md)
    .child(head(t, "Machines", M.length ? `${online}/${M.length} online${weak.length ? ` · ${weak.length} degraded` : ""}` : "none", link(t, "mp-dk-m-all", "View all", () => setShared("mp.view", { kind: "machines" }))))
    .when(M.length > 0, (e) => e.child(heatGrid(t, "mp-dk-heat", cells, { size: M.length > 60 ? 10 : 14, gap: 3 })))
    .when(M.length > 0, (e) => e.children([...degraded, ...off.slice(0, 2), ...hot].slice(0, Math.max(4, degraded.length)).map(line)))
    .when(!M.length, (e) => e.child(txt(T.text.xs, t.dim).child("No machines yet.")));
}
function limits(t) {
  const L = shared("mp.limits");
  // Task P30.SS2.SH4.T5: a window that ended since it was read is not a bar at 100% (limitstext.js limitPanel); the
  // heading says when the oldest reading shown was taken, once that is a while ago. Claude and Codex are always both
  // there: one with no running window has a line in the status bar's words ("Claude limit: not read"), where the
  // panel said nothing of it beside the other's bar (message 25).
  const P = limitPanel(L, { canRead: engineHas("limits") });
  return v_flex().gap(T.sp.sm)
    .child(head(t, "Limits left", P.read ?? undefined))
    .children(P.rows.map((r) => {
      if (r.text) return div().id(`mp-dk-lim-${r.key}`).tooltip(r.tip).child(txt(T.text.xs, t.dim).child(r.text));
      const lab = r.label, v = r.pct, color = r.key === "claude" ? CLAUDE : CODEX;
      const c = v < 15 ? BAD : v < 35 ? WARN : color;
      return h_flex().gap(T.sp.md).items_center()
        .child(txt(T.text.xs, t.dim).w(112).flex_none().truncate().child(lab))
        .child(div().flex_1().h(4).rounded_full().bg(t.border).overflow_hidden().child(div().h_full().w(`${v}%`).rounded_full().bg(c)))
        .child(txt(T.text.xs, v < 35 ? c : t.muted).w(36).flex_none().text_right().child(`${Math.round(v)}%`));
    }));
}

function straysPanel(t) {
  const items = projectsWithStrays(S.projects);
  if (!items.length) return null;
  return panel(t, "mp-dk-strays").border_color(WARN).gap(T.sp.sm)
    .child(head(t, "Duplicate clones", `${items.length} spacedock${items.length === 1 ? "" : "s"} with stray clones`))
    .children(items.map((it, i) => h_flex().id(`mp-dk-stray-${i}`).min_h(T.h.rowDense).px(T.sp.sm).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
      .hover((s) => s.bg(t.hover)).tooltip(it.tip)
      .on_click((_e, cx) => { selectProject(it.slug, "overview"); showCenter("mp-view"); cx.notify(); })
      .child(div().flex_none().size(T.dot).rounded_full().bg(WARN))
      .child(txt(T.text.sm, t.foreground).font_medium().flex_none().child(`${it.name} (${it.machine})`))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(`registered: ${it.registered} · stray: ${it.strays.join(", ")}`))))
    .child(txt(T.text.xs, t.dim).whitespace_normal().child(`${STRAY_REMOVE_NOTE} Upgrades refuse to run from a stray clone.`));
}

// ------------------------------------------------------------ view
/**
 * Task P30.SS1.SH1.T60: the page's list was read before the store's projects were in, so it is empty while the store has some
 * (or has not said), or the charts were made from that empty list (`of` projects). Its 0s are then not totals.
 */
export const dashUnread = (mine, of = null) => liveUsable() && (mine.length ? of === 0 : !liveProjectsReady() || liveHasProjects());
// ------------------------------------------------------------ the last figures (task P30.SS2.SH2.T4)
// Kept in the window's shared values, which the app reads before the first frame, as the Plan tab's last rows are
// (planlast.js). They stand in the tiles, each with the time it is of, until its own read is in.
export const DASH_KEY = "mp.dashLast";
const KEEP_EVERY_MS = 30000;
const KEPT_ROWS = 8;
/** What the page showed last: { at, tiles, rows }, or null. */
export function dashLast() {
  if (demo()) return null;
  try {
    const s = shared(DASH_KEY);
    return s && Number.isFinite(s.at) && Array.isArray(s.tiles) && s.tiles.length ? { ...s, rows: arr(s.rows) } : null;
  } catch { return null; }
}
/** Keep the figures the tiles show; a tile not read yet keeps the one it had, with that one's time. */
export function keepDash(tiles, rows, now = Date.now()) {
  if (demo() || now - (S.keptAt ?? 0) < KEEP_EVERY_MS) return;
  const last = dashLast();
  // With the store away the page has only this machine's part: that does not take the place of the whole fleet's figures.
  if (last && liveJoined() && liveDown()) return;
  const all = tiles.map((x) => (x.wait ? last?.tiles.find((y) => y.label === x.label)
    : { label: x.label, value: x.value, color: x.color ?? null, sub: x.sub ?? "", values: arr(x.values).slice(-30), spark: x.spark ?? null, at: now })).filter(Boolean);
  if (!all.length) return;
  S.keptAt = now;
  noteLater(DASH_KEY, { at: now, tiles: all, rows });
}
/** The first rows of the list, as text. */
const keptRows = (G) => GROUPS.slice(0, 3).flatMap(([g, label]) => G[g].map((r) => ({ group: label, dot: r.dot, name: shortAgentName(r.name), who: r.p ? who(r.p) : "", text: String(r.text ?? "").slice(0, 160) }))).slice(0, KEPT_ROWS);
/** Tile `x`, or its last figure while it is not read. An old 0 is no 0 now (readstate.js). */
export function lastTile(x, last = x.wait ? dashLast() : null) {
  const k = x.wait ? last?.tiles.find((y) => y.label === x.label) : null;
  if (!k) return x;
  const old = asOfText(k.at), none = k.value === 0 || k.value === "0";
  return { ...x, value: none ? "–" : k.value, color: none ? null : k.color, sub: none ? `none ${old}` : /^as of /.test(k.sub) ? k.sub : [old, k.sub].filter(Boolean).join(" · "), values: arr(k.values), spark: k.spark ?? x.spark };
}
const toPage = (view) => () => { setShared("mp.view", view); showCenter("mp-view"); };
/** The tiles before the projects are read: their names, and what a press opens where that needs none of the figures. */
const TILE_NAMES = [["Agents working"], ["Needs you"], ["Blocked", (cx) => toPage(BLOCKED_LIST)(cx)], ["Tasks done · 7d"], ["Open tasks", toPage({ kind: "tasks-page" })], ["Machines online", toPage({ kind: "machines" })],
  ["Dollars wasted", () => openWasteList()], ["Not landed"], ["Tokens today", toPage({ kind: "spend" })]];
function waitTiles(t, cx) {
  const last = dashLast(), w = wasteSaid(wasteTile(undefined, cx));
  return TILE_NAMES.map(([label, onClick]) => lastTile(label === "Dollars wasted" && w.tone !== "wait" && !w.unread
    ? { label, value: w.value, sub: w.sub, color: w.tone === "bad" ? BAD : t.dim, values: [0, 0], spark: BAD, onClick }
    : { label, wait: true, value: "–", sub: "reading…", color: t.dim, values: [0, 0], onClick }, last));
}
/**
 * The page while the projects are read, and until its panels have their places: every tile with what is known of it, the money
 * and the first rows. `host.list`: the panels already worked out (lookAgain); their numbers go before the kept ones.
 */
function waitPage(t, cw, cx, host = null) {
  if (demo()) return greyLines(t, cx);
  const last = dashLast(), by = new Map(arr(host?.list).map(([name, , draw]) => [name, draw]));
  const tiles = by.size ? null : waitTiles(t, cx);
  const money = () => moneyStrip(t, "mp-dk-money", cx, { later: true }).items_stretch();
  // The very first start: only what is known, never a page of tiles with a dash each.
  if (!by.size && !last) {
    const known = tiles.filter((x) => !x.wait);
    return v_flex().w_full().gap(T.sp.lg).child(greyLines(t, cx)).child(money())
      .when(known.length > 0, (e) => e.child(h_flex().id("mp-dk-known").w_full().items_stretch().gap(T.sp.lg).children(known.map((x, i) => v_flex().flex_1().min_w(0).child(statTile(t, `mp-dk-t${i}`, x))))));
  }
  const P = { ...pageOf(t, cw, null, null), tiles: { length: TILE_NAMES.length }, lists: 1, strays: false, known: true };
  const rows = arr(last?.rows);
  const quiet = {
    // In the ask box's place, so nothing moves when the page is whole.
    ask: () => div().h(T.h.btn).overflow_hidden().child(by.size ? txt(T.text.sm, t.dim).px(T.sp.md).child("Reading the charts…") : greyLines(t, cx, { bars: 0, last })),
    money,
    tabs: () => txt(T.text.sm, t.muted).font_medium().child("Needs you"),
    list0: () => (rows.length ? v_flex().w_full().children(rows.map((r, i) => h_flex().id(`mp-dk-last-${i}`).min_h(T.h.row).py(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center()
      .child(div().flex_none().size(T.dot).rounded_full().bg(r.dot ?? t.dim))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().min_w(0).flex_wrap().gap(T.sp.xs)
          .child(txt(T.text.sm, t.foreground).max_w(220).whitespace_normal().font_medium().child(String(r.name ?? "")))
          .child(txt(T.text.sm, t.dim).max_w(160).whitespace_normal().child(`· ${r.who ?? ""}`)))
        .child(txt(T.text.sm, t.muted).w_full().min_w(0).whitespace_normal().child(String(r.text ?? ""))))))
      : txt(T.text.sm, t.dim).child("Reading what waits and what is at work…")),
  };
  const titles = { activity: ["Activity", P.chartH + 106], tokens: ["Tokens per day", P.small + 102], done: ["Tasks throughput", P.small + 102], board: ["Board", 366], side: ["Machines", 208] };
  const at = (name) => {
    const i = /^tile(\d+)$/.exec(name)?.[1];
    if (i != null) return by.has(name) ? by.get(name)(cx) : statTile(t, `mp-dk-t${i}`, tiles?.[i] ?? { label: TILE_NAMES[i][0], value: "–", sub: "reading…" });
    if (titles[name]) return blankPanel(t, name, titles[name][1], titles[name][0]).child(txt(T.text.xs, t.dim).child("Reading…"));
    // The kept rows stand until the page is whole: the list and its tabs here too made this draw 1,366 calls (task P30.SS2.SH1.T11).
    return (quiet[name] ?? by.get(name)?.bind(null, cx))?.() ?? div();
  };
  return layout(P, at);
}
/** How long the grey lines only say "Reading"; after that the page says what it waits for (task P30.SS2.SH2.T1). */
export const GREY_SAID_MS = 5000;
function greyLines(t, cx, { bars = 6, last = null } = {}) {
  S.greyFrom ||= Date.now();
  const left = GREY_SAID_MS - (Date.now() - S.greyFrom);
  if (left > 0 && !S.greyAsked) { S.greyAsked = true; try { cx.timer.after(left + 1, (cx2) => { S.greyAsked = false; try { cx2.notify(); } catch {} }); } catch { S.greyAsked = false; } }
  const st = readState({ err: S.err });
  const why = st.is === "failed" ? stateText(st, { what: "the projects" }) : left > 0 ? "Reading the projects…" : liveDown() ? `Reading the projects. ${pageWaitWhy()}` : "Reading the projects: `fleetctl` has not answered yet…";
  return v_flex().w_full().pt(bars > 0 ? T.sp.lg : 0).child(emptyLine(t, "mp-dk-wait", last ? `The last figures, ${asOfText(last.at)}. ${why}` : why)).when(bars > 0, (e) => e.child(skeleton(t, bars)));
}
// ------------------------------------------------------------ the panels (task P30.SS2.SH2.T6)
// Every tile and panel is always on the page, each a part of its own (drawpace.js): `sig` is what it shows, as text, and a
// panel is drawn again only when that changed. So a value a panel draws must stand in its `sig`.
/** Lines of the list in one part. */
export const LINES = 8;
const TILES = () => (demo() ? 10 : 9);
/** What the page shows now: the rows, the charts' numbers and how wide it is. */
function pageOf(t, cw, X, G = dashboardRows()) {
  const wide = cw >= 1000, leftW = wide ? Math.max(480, Math.min(760, Math.round(cw * 0.42))) : cw;
  S.whoW = leftW >= 640 ? 200 : 150;
  return { t, look: JSON.stringify(t), G, X, cw, wide, leftW, chartH: cw >= 1800 ? 220 : 170, small: cw >= 1800 ? 140 : 110, plus: plansPartNow(), known: Boolean(S.projects.length) || demo() };
}
const subLine = (G) => { const n = needsKnown(G), ready = G.ready.length, rep = G.needs.filter((r) => r.reported).length; return `${n ? `${n} need${n === 1 ? "s" : ""} you${rep ? ` · +${rep} reported` : ""}` : rep ? `${rep} reported` : n === null ? "What needs you is not read yet" : "Nothing needs you"} ·${G.working.length} working${ready ? ` · ${ready} ready` : ""}`; };
const askSig = () => { const sd = askProject(S.projects, A.slug, currentSlug()); return [A.pick, A.goal, A.busy, Boolean(liveHandle(A.input)), shared("mp.askFocus") ?? 0, sd && [sd.slug, sd.name, sd.fleet, fleetLabel(sd.fleet)], A.pick ? askProjects(S.projects).map((p) => [p.slug, p.name, fleetLabel(p.fleet)]) : 0]; };
const moneySig = () => { const st = wholeSpend(); return [spendTile(st), spendWeek(st), spendMonth(st), spendSince(wholeHistory(), st)]; };
function boardSig(P) {
  const sets = taskSets(S.projects), by = boardOrder(sets);
  return [P.plus, P.cw >= 640, sets.open, S.projects.filter((p) => !p.loose).length, BOARD.map(([s]) => [by[s].length, by[s].slice(0, 4).map(({ x, p }) => {
    const live = x.agent ? liveAgent(p, x.agent) : null;
    return [p.slug, x.id, x.ref, x.title, x.agent, x.priority, x.status, x.progress, p.color, spacedockLabel(p), live?.status, isWaiting(x.agent ?? "?", live)];
  })])];
}
function sideSig() {
  const stats = vmStats(), { list: M, online, degraded } = machineCount(S.machines, stats);
  return [M.map((m) => { const st = m.unheard ? null : stats[m.name]; return [m.name, m.label, m.unheard, m.state, m.unjoined, machineOnline(m, stats), machineDegraded(m) ?? m.degraded, st?.ok, st?.ok && [st.cpu, st.ram, st.disk].map(Math.round)]; }), online.length, degraded.length,
    limitPanel(shared("mp.limits"), { canRead: engineHas("limits") })];
}
const sidePanel = (t) => panel(t, "mp-dk-side").gap(T.sp.lg).child(machinesPanel(t)).child(div().h(1).bg(t.border)).child(limits(t));
/** A panel that has no picture yet: its frame, its title and the room it takes. */
const blankPanel = (t, name, room, title) => panel(t, `mp-dk-blank-${name}`).w_full().h(room).child(txt(T.text.xs, t.muted).font_medium().truncate().child(title));
/** The panels in the order they stand: [name, sig, draw, room, title]. Each `sig` is a step of its own; `P` is pageOf's. */
function panels(P, cx) {
  const { t, G, X } = P;
  const out = [["ask", askSig, (cx) => askBox(t, cx), T.h.btn, null]];
  if (!demo()) out.push(["money", moneySig, (cx) => moneyStrip(t, "mp-dk-money", cx, { later: liveUsable() }).items_stretch(), 111, "Money spent"]);
  P.tiles = tileList(t, G, X, cx).map((x) => lastTile(x));
  // Until a tile has a picture of its own its place shows the tile itself, not an empty box (task P30.SS2.SH2.T4).
  P.tiles.forEach((x, i) => { const el = () => statTile(t, `mp-dk-t${i}`, x); out.push([`tile${i}`, () => x, el, 140, x.label, el]); });
  out.push(["tabs", () => [S.filter, tabCounts(G)], () => tabs(t, G), T.h.btn, null]);
  const lines = listLines(t, G);
  for (let i = 0; i * LINES < lines.length; i++) {
    const some = lines.slice(i * LINES, (i + 1) * LINES);
    out.push([`list${i}`, () => some.map((l) => (typeof l.sig === "function" ? l.sig() : l.sig)), () => v_flex().w_full().children(some.map((l) => l.el())), some.length * T.h.row, null]);
  }
  P.lists = Math.ceil(lines.length / LINES);
  out.push(["activity", () => [P.chartH, X.labels, X.act, shared("mp.dashAct")], () => activityPanel(t, X, P.chartH), P.chartH + 106, "Activity"]);
  out.push(["tokens", () => [P.small, X.labels, X.claude, X.codex, X.other, X.gemini, X.agy], () => tokensPanel(t, X, P.small), P.small + 102, "Tokens per day"]);
  out.push(["done", () => [P.small, P.plus, X.labels, X.done, X.created], () => throughputPanel(t, X, P.small), P.small + 102, "Tasks throughput"]);
  out.push(["board", () => boardSig(P), () => boardPanel(t, P.wide ? P.cw - 340 : P.cw), 366, "Board"]);
  out.push(["side", sideSig, () => sidePanel(t), 208, "Machines"]);
  const strays = projectsWithStrays(S.projects);
  P.strays = strays.length > 0;
  if (P.strays) out.push(["strays", () => strays, () => straysPanel(t), 80, "Duplicate clones"]);
  return out;
}
/** Where each panel stands. `at(name)` gives the panel, or its place. */
function layout(P, at) {
  const { t, cw, wide, leftW } = P, n = P.tiles?.length ?? TILES(), per = tilesPerRow(cw, n, T.sp.lg), row = () => h_flex().w_full().gap(T.sp.lg).items_start();
  const cell = (name) => div().flex_1().min_w(0).child(at(name));
  // The tiles of a row end level: the row stretches its cells, and each hands its height down to the tile (task P30.SS2.SH1.T11).
  const tileCell = (name) => v_flex().flex_1().min_w(0).child(at(name));
  const tileRows = [];
  for (let i = 0; i < n; i += per) tileRows.push(h_flex().id(`mp-dk-tr${i}`).w_full().items_stretch().gap(T.sp.lg).children(Array.from({ length: Math.min(per, n - i) }, (_, j) => tileCell(`tile${i + j}`))));
  const needs = panel(t, "mp-dk-main").gap(T.sp.sm).child(at("tabs"))
    .child(v_flex().w_full().children(Array.from({ length: P.lists ?? 1 }, (_, i) => at(`list${i}`))));
  const charts = v_flex().flex_1().min_w(0).gap(T.sp.lg).child(at("activity"))
    .child(cw >= 760 ? row().child(cell("tokens")).child(cell("done")) : v_flex().w_full().gap(T.sp.lg).child(at("tokens")).child(at("done")));
  return v_flex().id("mp-dk").w_full().gap(T.sp.lg)
    .child(at("ask"))
    // P8.SS1.SH1.T42: money spent in dollars, today and this week, first and large.
    .when(!demo(), (e) => e.child(at("money")))
    .when(!P.known, (e) => e.child(emptyLine(t, "mp-dk-first", FIRST_STEP, ["Add a project", () => openForm("project-new")])))
    .when(Boolean(P.strays), (e) => e.child(at("strays")))
    .child(v_flex().w_full().gap(T.sp.lg).children(tileRows))
    .child(wide ? row().child(div().w(leftW).flex_none().child(needs)).child(charts) : v_flex().w_full().gap(T.sp.lg).child(needs).child(charts))
    .child(wide ? row().child(cell("board")).child(div().w(320).flex_none().child(at("side"))) : v_flex().w_full().gap(T.sp.lg).child(at("board")).child(at("side")));
}
/** The Dashboard's figures in a line, for the checks that read the window's shared values: no view shows it. */
let lineSaid = null;
const sayLine = (sub) => { if (lineSaid !== sub) noteLater("mp.dashSub", (lineSaid = sub)); };
/** After a draw: what each panel shows is worked out, a few at a time, and the panels that changed are drawn. */
function lookAgain(host, cx) {
  let P;
  const say = (name, sig, draw, how) => partIs(host, name, JSON.stringify([P.look, sig]), draw, how);
  partsLook(host, cx, (cx) => {
    const { t, cw } = host.page;
    const G = dashboardRows(), sub = subLine(G);
    sayLine(sub);
    const X = seriesNow(cx);
    if (!X) return [];
    sample(G);
    return [(cx) => {
      P = pageOf(t, cw, X, G);
      const list = (host.list = panels(P, cx)), names = new Set(list.map(([name]) => name));
      return [
        () => { if (host.places.get("page")?.front >= 0) tilesWait(host.page.ws, P.tiles, host.page.cx); },
        () => keepDash(P.tiles, keptRows(G)),
        ...list.map(([name, sig, draw, room, title, blank]) => () => say(name, sig(), draw, { room, blank: blank ?? (title ? () => blankPanel(t, name, room, title) : null), fill: name.startsWith("tile"), stay: name === "ask" ? Boolean(A.text) : name.startsWith("list") && Boolean(S.replyId) })),
        () => { partsOff(host, names); say("page", [cw, P.tiles.length, P.lists, P.strays, P.known, demo()], () => layout(P, (name) => partAt(host, name)), { room: 900, frame: true }); },
      ];
    }];
  });
}
/** How often the page is drawn again while something on it waits: after 1, 2, 4 … 128 s, and then no more. */
const WAIT_AGAIN_MS = 1000, WAIT_TIMES = 8;
/** How long after the first draw that waits the store is looked for every 200 ms. */
const WAIT_CLOSE_MS = 10000;
/**
 * The page, or a tile on it, still waits: it is drawn again, whatever became of the step that should have said so (task
 * P30.SS2.SH1.T11). One lost step, or a read that ended with the view before this one, left the charts on "Reading" until
 * some value changed. One rule for all that waits. A few times only: with the store away for hours the page was drawn
 * five times a second all that time. What comes in later draws the page by itself. Kept on the window's own view (`ws`):
 * the timers of one that was dropped never come. `why`: what is waited for. The count is of that alone: the store away for five
 * minutes used it up, and one step lost of the read after it left the charts on "Reading" for hours (P30.SS2.SH2.T8, 95b93344).
 */
function waitAgain(ws, cx, why) {
  const now = Date.now();
  if (!ws.dashWait?.on || ws.dashWait.why !== why) { if (ws.dashWait) ws.dashWait.on = false; ws.dashWait = { on: true, why, from: now, n: 0, due: 0 }; }
  const w = ws.dashWait;
  if (w.n >= WAIT_TIMES || now < w.due + WAIT_AGAIN_MS) return w;
  const ms = WAIT_AGAIN_MS * 2 ** w.n++;
  w.due = now + ms;
  try { cx.timer.after(ms, (cx2) => { w.due = 0; if (w.on) try { cx2.notify(); } catch {} }); } catch {}
  return w;
}
/** The page is whole: it goes on asking only while one of its tiles is being read (not one that says its value is not known). */
export function tilesWait(ws, tiles, cx) {
  // By name: one that is never answered does not use up the draws of another that waits later.
  const wait = arr(tiles).flatMap((x, i) => (x.wait && !x.away ? [i] : []));
  if (wait.length) waitAgain(ws, cx, `tiles ${wait}`);
  else if (ws.dashWait) ws.dashWait.on = false;
}
export function dashboardView(ws, t, cx) {
  // The window still puts its copy together: the last figures stand, and no read starts (task P30.SS2.SH2.T4).
  if (livePageUnread()) {
    const w = waitAgain(ws, cx, "store");
    if (Date.now() - w.from < WAIT_CLOSE_MS && (!S.askedAt || Date.now() - S.askedAt > 1000)) {
      S.askedAt = Date.now();
      try { cx.timer.after(200, (cx2) => { S.askedAt = 0; try { cx2.notify(); } catch {} }); } catch {}
    }
    return waitPage(t, ws.contentW?.() ?? 1200, cx);
  }
  decisionsSync(cx); // the Decisions tile counts the same live values as the Decisions page and the badge
  // With the live store the Dashboard reads memory: it is read again when a value it draws changed (at most once a
  // second), not on a timer, so a change made on another machine shows within a second or two.
  const due = liveUsable() ? (S.liveRev !== liveRevNow() && Date.now() - S.at > 1000) || !S.at : Date.now() - S.at > 6000;
  if (due && !busy(S)) refresh(cx);
  // A change less than a second after the last read, or while one ran: nothing else draws the page then (task P32.SS1.SH2.T23).
  else if (liveUsable() && S.liveRev !== liveRevNow() && !(S.wake > Date.now() - 1000)) {
    const ms = Math.max(100, 1020 - (Date.now() - S.at));
    S.wake = Date.now() + ms;
    try { cx.timer.after(ms, (cx) => { S.wake = 0; if (S.liveRev !== liveRevNow()) cx.notify(); }); } catch { S.wake = 0; }
  }
  sidesAgain(cx);
  slowTiles(cx); // the failure log's total, read again every 30 s (waste.js); in live mode with Tokens and Money, later
  decisionRows(cx);
  const here = partsHere(cx);
  const G = here ? dashboardRows() : null;
  const said = (G) => { const sub = subLine(G); if (S.at) sayLine(sub); };
  if (here) said(G);
  const cw = ws.contentW?.() ?? 1200;
  const host = here ? null : (ws.parts ??= newParts("dashboard"));
  if (host) {
    host.page = { t, cw, ws, cx }; // the page's own `cx`: the look also runs from a panel's, whose notify draws that panel only
    host.look = (cx) => lookAgain(host, cx);
    S.look = (cx) => host.look(cx); // a refresh that ends works the panels out, with no draw between
  }
  const unread = (why) => { console.warn("DBG", Date.now() % 1000000, "view unread", why, S.at, Boolean(host?.list), host?.places.get("page")?.front); if (!here) said(dashboardRows()); waitAgain(ws, cx, why); return waitPage(t, cw, cx, host); };
  if (!S.at || dashUnread(S.projects)) return unread("projects");
  const X = seriesNow(cx);
  if (!X || dashUnread(S.projects, X.of)) return unread("charts");
  if (here) {
    S.greyFrom = 0;
    sample(G);
    const P = pageOf(t, cw, X, G), by = new Map(panels(P, cx).map(([name, , draw]) => [name, draw]));
    tilesWait(ws, P.tiles, cx);
    return layout(P, (name) => by.get(name)(cx));
  }
  console.warn("DBG", Date.now() % 1000000, "view page", host.places.get("page")?.front, host.places.get("page")?.asked, Boolean(host.places.get("page")?.copies[0]));
  host.look(cx);
  if (host.places.get("page")?.front >= 0) S.greyFrom = 0;
  return pageAt(host, "page", cx, () => { waitAgain(ws, cx, "page"); return waitPage(t, cw, cx, host); });
}
/** What this page holds is let go (a test's own start). */
export function forgetDash() {
  SIDES.clear(); SIDE_GIVEN.clear();
  Object.assign(S, { at: 0, slowAt: 0, liveRev: null, loading: 0, retryAt: 0, projects: [], machines: [], machinesErr: null, mail: [], err: null, landing: null, landErr: null, blockedReview: null, decRows: null, decKey: null, freed: null, greyFrom: 0, askedAt: 0, keptAt: 0, look: null });
  SER = { at: -1 };
  Object.assign(SER_RUN, { loading: 0, retryAt: 0 });
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./dashboard.js";
import { registerMod, modOf } from "./modreg.js";
registerMod("dashboard", SELF_MOD);
