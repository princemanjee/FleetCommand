// The Plan tab of a project: the plan tree (Planets, Space Stations, Ships, with their tasks and targets), the
// task board and one task's workspace (Chat, Diff, Terminal, Merge), all on the plan store through fleetctl.
// The model and every engine call are in planmodel.js; this file only draws them.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { T } from "./tokens.js";
import { fleetctlFor, demo, button, meter, iconEl, scrollY, toast, ago, TASK_EN, TASK_COLOR, PRIO, OK, WARN, BAD, clear, pause, liveNewest, livePlanetWhole, livePlanRows, liveReadingCount, liveReadingPlans, livePrioritizePlanet, planOld, planPartText, planStopped, selectProject, showCenter, liveValues, liveDownNote, liveDownBanner, projectAsked, livePaged, livePageReady, liveReadNow, liveReadIn, liveHere, isLocalFleet, planHolds } from "./lib.js";
import { asOfText } from "./chatsaved.js";
import { token } from "./livestore-read.js";
import { headOf, SMALL_PLAN } from "./pagereads.js";
import { noteLater } from "./drawpace.js";
import { keepPlan, planLast } from "./planlast.js";
import { emptyLine } from "./ide.js";
import { isTaskItem, rolledUp, tallied, treeOf } from "./planmodel.js";
import { busy, runRefresh } from "./pagerefresh.js";
import { demoPlanItems } from "./demo.js";
import { settings, shared, setShared } from "herdr";
import { keepInput, sentOk, sentSuperseded } from "./ownerkeep.js";
import { bindDraft, clearDraft } from "./drafts.js";
import {
  STATUSES, buildPlanModel, levelNames, planListCall, treeRows, summaryLine, progressText, boardColumns, boardSign,
  waitingOn, pathNames, childrenOf, countsOf, isCounted, chatCall, inboxListCall, messageStateLines, berthListCall, berthDiffCall, agentListCall, berthOf, terminalOf,
  detailRows, workflowViewCall, workflowRows, DELEGATE_CLASSES, delegateCall, agentChip,
  commentsCall, commentCall, noteComments, commentRows, commentToast, commentTrouble,
} from "./planmodel.js";
import { pressLand, landPress, seeLand, landWords, landFailed, stillLanding } from "./landpress.js";
import { planCtx, withEdits, editSign, heldPlan, forgetPlan, priorityOf, authorizedIn, GONE } from "./planedit.js";
import { ROWS, ROWS_TOP, SHORT_ROWS, drawnPart, restBlocks, rowBlocks, countWide, pageCx, blocksOff, cardBlock, CARD_BLOCK, farCard, moreRows, planSort, sortSwitch, offlineLine, readDrafts, wantFull, planRow, planCard, planRows, priorityChip, tight, cramped, rowMark, itemPanel, gonePanel, keepLabels, labelsFor, readLabels, planSaved, seeSplit, canEdit, startEdit, rowTitle } from "./planeditview.js";

const PANEL_TABS = [["detail", "Detail"], ["comments", "Comments"], ["chat", "Chat"], ["diff", "Diff"], ["terminal", "Terminal"], ["merge", "Merge"]];
const rootOf = (p) => p?.path ?? p?.root ?? p?.repo ?? null;
// One state per spacedock (plan task 156: one state for every spacedock showed the first one's plan, or its
// error, on all the others).
const HOSTS = (globalThis.__fvPlanHosts ??= []); // the pages that hold such states: one for each of the two looks at most
/**
 * Task P30.SS2.SH2.T9: what was built of the plans that no page shows goes (`shown`: the slug of the project whose page is open,
 * or null; `trees`: the names of the row blocks a page may show now), and with it the project as it was before its values went. What was opened, picked and
 * typed stays. `kept`: the slug of the plan left a moment ago, whose one build stays too (livestart.js createKeeper, task P31.SS1.SH1.T15).
 */
export function letPlansGo(shown = null, trees = [`tree plan ${shown}`, `tree p:${shown}`], kept = null) {
  if (demo()) return;
  if (kept) trees = [...trees, `tree plan ${kept}`, `tree p:${kept}`];
  for (const host of HOSTS) {
    for (const [slug, s] of Object.entries(host.planStates)) if (slug === kept) s.p = liveNewest(s.p);
    else if (slug !== shown) {
      Object.assign(s, { model: null, rows: null, view: null, viewOf: null, cols: null, colsOf: null, keptOf: null, p: liveNewest(s.p) });
      for (const k of Object.keys(s.o ?? {})) delete s.o[k]; // what its rows and cards work on: the next draw fills it
    }
    if (host.treeParts?.name && !trees.includes(host.treeParts.name)) restBlocks(host.treeParts); // its rows' draws hold the plan
    host.project = liveNewest(host.project);
    if (Array.isArray(host.projects)) host.projects = host.projects.map(liveNewest);
  }
}
const state = (host, p) => {
  const all = (host.planStates ??= {});
  if (!HOSTS.includes(host)) { HOSTS.push(host); if (HOSTS.length > 2) HOSTS.shift(); }
  return (all[p?.slug ?? ""] ??= { model: null, rows: null, labels: null, loading: false, error: null, open: new Set(), scope: null, sel: null, tab: "chat", panel: {} });
};
// fleetctl for this spacedock's own fleet (a spacedock on the Mac is read there, not on this computer).
const fc = (p, [positional, options], timeout) => fleetctlFor(p?.fleet, positional, options, timeout);

// Read the plan: the rows (the spacedock's snapshot already holds them: no program; else `plan ls --json`) and
// the level names (`plan export`, once per spacedock). A demo spacedock's plan is laid out from its own tasks
// with the default names: its folder is made up, so fleetctl is never run (bug B15).
export async function loadPlan(p, s = {}) {
  if (demo()) {
    const rows = demoPlanItems(p), labels = levelNames(null);
    return { error: null, model: buildPlanModel(rows, labels), labels, rows };
  }
  let rows = Array.isArray(p?.planItems) ? p.planItems : null;
  if (!rows) {
    const r = await fc(p, planListCall(rootOf(p)));
    if (!r.ok) return { error: r.err || "No plan", model: null, labels: s.labels ?? null };
    rows = r.json ?? [];
  }
  let labels = s.labels ?? null;
  if (!labels) labels = await readLabels(planCtx(p) ?? { fleet: p?.fleet, name: p?.name, root: rootOf(p) });
  return { error: null, model: buildPlanModel(rows, labels ?? levelNames(null)), labels, rows };
}

export function reloadPlan(host, p, cx) {
  const s = state(host, p);
  if (s.loading) return;
  s.loading = true;
  cx.spawn(async (cx) => {
    const r = await loadPlan(p, s);
    s.loading = false;
    s.error = r.error;
    if (r.model || !s.model) {
      s.model = r.model;
      s.rows = Array.isArray(p?.planItems) ? r.rows ?? null : null; // the rows this model was built from
    } else s.gone = true; // a plan that cannot be read now never takes the open item, and an edit in it, off the screen
    s.labels = r.labels ?? s.labels;
    keepLabels(planCtx(p), s.labels);
    openPlanets(s);
    cx.notify();
    await readBeside(p, s); // the plan waits for neither
    cx.notify();
  });
}
/** The project's workflow runs, with their phases and calls (task P21.SS4.SH1.T3; none to show in a demo), and its terminals. */
async function readBeside(p, s) {
  const w = demo() ? null : await fc(p, workflowViewCall(rootOf(p)));
  s.workflows = w?.ok && Array.isArray(w.json) ? w.json : [];
  await loadTerminals(p, s);
}
/**
 * Refresh. A page that holds a copy of its plan has the copy read again: reloadPlan would build the same old rows once more, so
 * a Task that had started went on saying "First in line" until the page's own next turn (task P33.SS1.SH2.T10).
 */
export function refreshPlan(host, p, cx) {
  if (demo() || !Array.isArray(p?.planItems)) return reloadPlan(host, p, cx);
  const ctx = planCtx(p);
  projectAsked(p.slug);
  state(host, p).extras = false; // the next draw reads what stands beside the plan again too
  if (ctx) planSaved(ctx, cx);
  host.reload?.(cx);
}
const openPlanets = (s) => { if (s.model && s.open.size === 0) for (const e of childrenOf(s.model, null)) s.open.add(e.id); };

// ---------------------------------------------------------------- a plan read in parts
// Task P39.SS2.SH2.T1, the owner's order of 30 Dec: the Plan and Epics pages read the Planets and Space Stations (reads-plan.js),
// an opened row's children when it is opened and an item's texts when it is clicked. The Tasks not finished come from the
// project's summary, which every page has, and so do the counts. With the whole plan here nothing below applies.
const ALL = { all: true };
// The summary's task rows of the project: asked for when the board comes on screen, and given back when the page is left.
const ROWS_READ = { rows: true, read: true };
/** The summary of the copy of `p` the page shows, or null. */
function summaryFor(p) {
  const m = isLocalFleet(p.fleet) ? liveHere() : token(String(p.fleet));
  return headOf(liveValues(), `${m}.${token(p.name)}`) ?? null;
}
/** How many items the plan has by its summary, and how many of them are loaded here, counted once per change of the values. */
const LOADED = new Map();
function loadedOf(p) {
  const values = liveValues(), m = isLocalFleet(p.fleet) ? liveHere() : token(String(p.fleet)), at = `${m}.${token(p.name)}.`;
  const rev = typeof values.revOf === "function" ? values.revOf("tasks") : values.rev, had = LOADED.get(at);
  if (had && had.values === values && had.rev === rev) return had.n;
  const n = values.keys("tasks").filter((k) => k.startsWith(at) && k !== `${at}plan`).length;
  LOADED.set(at, { values, rev, n });
  return n;
}
const totalOf = (p) => Object.values(summaryFor(p)?.counts ?? {}).reduce((n, x) => n + Number(x || 0), 0);
/** Whether the page looks after this plan itself: a window that loads page by page, and a machine that counts more than a small plan. */
export const planByParts = (p) => !demo() && livePaged() && Array.isArray(p?.planItems) && totalOf(p) > SMALL_PLAN;
/**
 * Whether the page has a part of this plan only, by design. By what is loaded, not by a plan once marked as read
 * (lib.js planHolds): this machine's own records leave that mark, and the rows under it may be a few.
 */
export const planInParts = (p) => {
  if (demo() || !livePaged() || !Array.isArray(p?.planItems)) return false;
  // A small plan is one of the page's own reads (pagereads.js): it is waited for as any whole plan is.
  const total = totalOf(p);
  return total ? total > SMALL_PLAN && loadedOf(p) < total : planHolds(p) !== "all" && !liveReadIn(p.slug, ALL);
};
// A Station of a watcher that does not count finished Ships is read with their Tasks, and counted from them.
const kidsWhat = (p, x) => ({ ...(x.level === "feature" && !summaryFor(p)?.finished ? { branch: x.id } : { kids: x.id, targets: x.level === "sprint" }), read: true });
/** The rows of a part of a plan, each Planet, Station and Ship with the summary's counts (`counted`), its status by them (`rolled`) and whether its children are still to be read (`more`). */
function partialItems(p, s, rows) {
  const sum = summaryFor(p);
  // The Tasks not finished under each item: all of them are here, from the summary's rows. Before those are read (the
  // board asks for them), the head says the status of each by its parent's id.
  const byId = new Map(rows.map((x) => [x.id, x])), open = new Map();
  const under = (id, x) => (open.get(id) ?? open.set(id, []).get(id)).push(x);
  for (const x of rows) {
    if (!isTaskItem(x) || x.status === "done") continue;
    for (let up = byId.get(x.parent), hops = 0; up && hops < 64; up = byId.get(up.parent), hops++) under(up.id, x);
  }
  if (!liveReadIn(p.slug, ROWS_READ)) for (const [parent, tasks] of Object.entries(sum?.settled ?? {})) {
    const working = Object.values(tasks).filter((v) => typeof v === "string" && v !== "done");
    // An id says what stands above it by its parts.
    for (let up = parent; up && working.length; up = up.slice(0, Math.max(0, up.lastIndexOf(".")))) if (byId.has(up)) for (const status of working) under(up, { status });
  }
  return rows.map((x) => {
    if (x.level === "task" || x.level === "item") {
      const desc = x.desc === undefined && s.selRead === x.id && liveReadIn(p.slug, { ids: [x.id], read: true }) ? "" : x.desc;
      return { ...x, ...(x.ref === undefined && x.num !== undefined ? { ref: x.num } : {}), ...(desc === undefined ? {} : { desc }) };
    }
    const read = x.level === "epic" || (s.wanted?.has(x.id) && liveReadIn(p.slug, kidsWhat(p, x)));
    // A Ship read to its Tasks counts them itself where the summary does not.
    const n = sum?.progress?.[x.id] ?? x.progressOf ?? sum?.finished?.[x.id] ?? null;
    if (!n && x.level === "sprint" && read) return { ...x, more: false };
    const working = open.get(x.id) ?? [];
    const reopened = working.some((k) => String(k.created ?? "") > String(x.completed ?? "￿") || String(k.started ?? "") > String(x.completed ?? "￿"));
    const rolled = !n?.total ? null : n.done >= n.total || (x.status === "done" && !reopened) ? "done"
      : n.done > 0 || working.some((k) => !["backlog", "todo"].includes(k.status)) ? "doing" : "backlog";
    return { ...x, counted: { total: n?.total ?? 0, done: n?.done ?? 0, percent: n?.total ? Math.round((100 * n.done) / n.total) : 0 }, ...(rolled ? { rolled } : {}),
      more: !read && (x.level === "feature" || (x.level === "sprint" && (!n || n.total > 0))) };
  });
}
/** How many items each level has, by the summary (planmodel.js isTaskItem: a decision kept in the plan is no Task). */
function levelTotals(sum) {
  if (!sum?.counts) return null;
  const out = {};
  for (const [k, n] of Object.entries(sum.counts)) {
    const [level] = k.split(":"), l = level === "duplicate" ? "task" : level;
    out[l] = (out[l] ?? 0) + Number(n || 0);
  }
  return out;
}
/** Of the Tasks finished, how many there are under `scope` (an item) or in all. */
function doneCount(p, model, scope) {
  if (scope) return model.counts.get(scope)?.done ?? 0;
  const c = summaryFor(p)?.counts ?? {};
  return Number(c["task:done"] ?? 0) + Number(c["duplicate:done"] ?? 0);
}
/** How far the read of the whole plan is. */
function allNote(p) {
  const total = totalOf(p);
  return total ? `Reading the whole plan: ${Math.min(loadedOf(p), total)} of ${total}` : "Reading the whole plan…";
}
/** Ask for all of it, and draw again until it is in. */
function readAll(p, s, cx = null, said = true) {
  if (said) s.askedAll = true; // a press asked for it: the head says how far it is
  liveReadNow(p.slug, ALL);
  // A timer of a page that was left never runs: after a second another is set.
  if (cx && !(Date.now() - (s.allTick ?? 0) < 1000)) { s.allTick = Date.now(); cx.timer?.after?.(300, (cx) => { s.allTick = 0; cx.notify(); }); }
}
/** What is on screen is asked for: the children of the rows that stand open, and the item that is clicked. */
function see(p, s, { pick = null, open = [], all = false }, cx) {
  // The Tasks the panel names, of which no title is here, are read by their keys, whether or not the plan is in parts.
  const named = untitled(s, pick);
  if (pick !== s.selRead) s.selAlso = null;
  if (named.length) s.selAlso = { of: pick, ids: named };
  const also = s.selAlso?.of === pick && pick ? s.selAlso.ids : [];
  if (!planInParts(p)) {
    if (also.length) liveReadNow(p.slug, { ids: also }, "sel");
    return;
  }
  if (all || s.askedAll) return readAll(p, s, cx);
  if (!summaryFor(p)?.progress) return readAll(p, s, cx, false);
  s.wanted ??= new Set();
  for (const id of open) {
    const x = s.model?.byId.get(id);
    if (!x) continue;
    s.wanted.add(id);
    liveReadNow(p.slug, kidsWhat(p, x));
  }
  // Its texts, and the Tasks named; the ones of the item before are let go.
  const x = pick ? s.model?.byId.get(pick) : null;
  if (pick !== s.selRead) { s.selRead = pick; s.selNeeds = Boolean(pick) && x?.desc === undefined; }
  liveReadNow(p.slug, { ids: [...(s.selNeeds ? [pick] : []), ...also] }, "sel");
  // The panel of a Planet, Station or Ship lists the Tasks under it that are not finished: the summary's rows hold them all.
  if (x && !isTaskItem(x) && x.level !== "item") liveReadNow(p.slug, boardReads(p));
}
/** The ids that the item `pick` and its authorized Tasks wait for, of which no title is here. */
function untitled(s, pick) {
  const model = s.view?.byId.has(pick) ? s.view : s.model, x = pick ? model?.byId.get(pick) : null;
  if (!x) return [];
  const view = { byId: model.byId, kids: { get: (id) => model.children.get(id) } };
  const waiting = [x, ...authorizedIn(view, x).map((a) => a.task)].flatMap((t) => (Array.isArray(t.after) ? t.after : []));
  return [...new Set(waiting)].filter((id) => !view.byId.get(id)?.title);
}
/** What the Epics page's tree needs of a plan read in parts (artifacts.js planTree), or null. */
export function partsOfPlan(p, s, cx) {
  if (!planInParts(p)) return null;
  return { totals: levelTotals(summaryFor(p)), see: (what) => see(p, s, what, cx), readAll: () => readAll(p, s), note: s.askedAll ? allNote(p) : "" };
}
/** What of the asked-for is in: a change of it has the model built again, whether or not a row moved. */
function partsSign(p, s) {
  if (!planInParts(p)) return "whole";
  return [...(s.wanted ?? [])].filter((id) => { const x = s.model?.byId.get(id); return x && liveReadIn(p.slug, kidsWhat(p, x)); }).join()
    + `|${s.selRead && liveReadIn(p.slug, { ids: [s.selRead], read: true }) ? s.selRead : ""}|${liveReadIn(p.slug, boardReads(p))}`;
}
/**
 * Whether the board of a plan read in parts has its cards: a small plan is read whole; of another the rows are asked for
 * while the board is on screen.
 */
function boardReady(p, s, host) {
  if (!planInParts(p)) return true;
  const what = boardReads(p);
  if (liveReadIn(p.slug, what) || liveReadIn(p.slug, ALL)) return true;
  // `s.treeH`: the height of the tree as last drawn (of the rows it draws, not of all it has). A short first draw does not ask.
  if (!host.shortDraw && boardNear(host, s)) liveReadNow(p.slug, what);
  return false;
}
// The rows hold no Task finished more than a week ago: the Done column's cards are the newest ones the summary names.
const boardReads = (p) => ({ ...ROWS_READ, ids: summaryFor(p)?.newest ?? [] });

// Task P30.SS1.SH1.T13 (message 28): the plan of the local copy is drawn as soon as its model is built, with the default level
// names until the plan's own are read; it used to wait for three programs. The model is built after the draw, never in it.
function modelFromCopy(p, s, cx) {
  const b = (s.build ??= {});
  const parts = partsSign(p, s);
  if ((s.rows === p.planItems && s.parts === parts) || busy(b)) return;
  runRefresh(b, cx, async (cx) => {
    const rows = p.planItems, kept = heldPlan(planCtx(p)?.key, rows);
    if (!kept.gone || !s.model) {
      let from = Date.now();
      const rest = async () => { if (Date.now() - from >= 10) { await pause(1); from = Date.now(); } };
      const inParts = planInParts(p);
      const model = buildPlanModel(inParts ? partialItems(p, s, kept.items) : kept.items, s.labels), key = planCtx(p)?.key ?? null;
      const totals = inParts ? levelTotals(summaryFor(p)) : null;
      if (totals) model.levelCount = { ...model.levelCount, ...totals };
      // What the page would work out in its first draw of it, ahead of that draw, with a pause whenever a part of the time one
      // step of the script has is used up (task P30.SS1.SH1.T98).
      await rest();
      const sig = viewSig(), view = withEdits(model, key, planSort());
      await rest();
      const under = s.scope && view.byId.has(s.scope) ? s.scope : null, cols = boardColumns(view, under);
      await rest();
      rolledUp(model.items);
      await rest();
      const tree = treeOf(key, model.items, planSort()); // the Epics page's
      await rest();
      tallied(tree);
      await rest();
      Object.assign(s, { model, view, viewOf: model, viewSig: sig, cols, colsOf: view, colsScope: under });
    }
    s.gone = kept.gone;
    s.rows = rows;
    s.parts = parts;
    openPlanets(s);
    cx.notify();
  });
}
// The plan's own level names over the default ones. The items are the same, so what was sorted out from them stays.
function renamed(s, names) {
  const kept = s.viewOf === s.model;
  s.model = { ...s.model, names };
  if (kept && s.view) { s.view.names = names; s.viewOf = s.model; }
}
// The level names, the workflow runs and the terminals: programs, after the plan is on screen; once per project and window.
function planExtras(host, p, s, cx) {
  if (s.extras) return;
  s.extras = true;
  cx.spawn(async (cx) => {
    if (!s.labels) {
      const got = await readLabels(planCtx(p) ?? { fleet: p?.fleet, name: p?.name, root: rootOf(p) });
      if (got) { s.labels = got; keepLabels(planCtx(p), got); if (s.model) renamed(s, levelNames(got)); cx.notify(); }
    }
    await readBeside(p, s);
    cx.notify();
  });
}

// The live terminals (`agent ls --json`) the board cards' agent chips read their state from (task P21.SS2.SH1.T1).
async function loadTerminals(p, s) {
  if (demo()) { s.terminals = []; return; }
  const a = await fc(p, agentListCall());
  s.terminals = a.ok && Array.isArray(a.json) ? a.json : [];
}

const stop = (_e, cx) => cx.stop_propagation();
const statusDot = (status) => div().flex_none().size(T.dot).rounded_full().bg(TASK_COLOR[status] ?? "#9aa3ad");

// ---------------------------------------------------------------- tree
// The model as it is drawn: the changes made here and the sort over the plan's own (task P30.SS1.SH1.T62), worked out when one
// of them changed. `o` is what planeditview.js needs to edit and move its items.
const viewSig = () => editSign(planSort());
function editable(host, p, s, cx) {
  const inParts = planInParts(p);
  const ctx = planCtx(p), sort = planSort(), sig = viewSig();
  if (s.viewOf !== s.model || s.viewSig !== sig) { s.view = withEdits(s.model, ctx?.key ?? null, sort); s.viewOf = s.model; s.viewSig = sig; }
  if (!inParts && ctx && s.sel && s.view.byId.get(s.sel)?.desc === undefined) wantFull(ctx, cx); // a short row, with no details
  // One `o` and one `s.p` for the page, filled anew at each draw. A row's or card's view that did not change keeps the handlers of the
  // draw it was made in, and the app frees no view that has drawn: with an `o` or a project of its own each held a whole plan as it
  // was then, 10 to 50 MiB more a visit (task P30.SS2.SH2.T9). They work on the plan as it is now, too.
  const o = (s.o ??= {});
  for (const k of Object.keys(o)) delete o[k];
  s.p = p;
  Object.assign(o, {
    host, ns: "plan", ctx, sort, partial: inParts, sel: s.sel, names: (l) => s.model.names[l] ?? l,
    why: ctx ? "" : "This project has no folder here, so its plan cannot be changed.",
    view: { items: s.view.items, byId: s.view.byId, kids: { get: (id) => s.view.children.get(id === "" ? null : id) } },
    pick: (id) => selectItem(p, s, id),
    close: (cx) => { s.sel = null; s.scope = null; cx.notify(); },
    refresh: (cx) => { planSaved(ctx, cx); if (Array.isArray(p?.planItems)) host.reload?.(cx); else reloadPlan(host, p, cx); },
  });
  seeSplit(o, cx);
  return o;
}
/** Opens an item in its project's Plan tab from any page, with `edit` its form too. */
export function openInPlan(slug, id, edit = false) {
  setShared("mp.planCmd", { id: String(id), at: Date.now(), edit });
  selectProject(slug, "plan");
  showCenter("mp-view");
}
// A row's click: the item opens in the panel; an epic, feature or sprint is also the board's scope.
function selectItem(p, s, id) {
  selectTask(p, s, id);
  const level = s.model.byId.get(id)?.level;
  if (level !== "task" && level !== "item") s.scope = id;
}
// While the plan is read, "0/0 done" of a Planet is what came in so far, not its count: whatever counts Tasks under `item` says
// "reading…" until its Planet was read whole, as an opened one is, ahead of the rest (task P30.SS1.SH1.T60).
function countWhole(p, s, item, reading) {
  if (!reading) return true;
  let top = item;
  for (let up; top.parent != null && (up = s.model.byId.get(top.parent)); ) top = up;
  return livePlanetWhole(p, s.rows, top.id);
}
const partWord = () => (planStopped() ? "not read" : "reading…");
function treeView(o, t, s, reading) {
  const every = treeRows(s.view, s.open, reading);
  const small = cramped(o), narrow = tight(o), shade = (x) => x.bg(t.hover); // of the page, not of a row
  let whole = true; // a Planet's rows follow it in the tree
  // A short draw (drawpace.js, task P30.SS1.SH1.T64) has the rows that fill a window. The chosen item is always among them.
  const sel = s.sel || s.scope, at = sel ? every.findIndex((r) => r.item.id === sel) : -1;
  const most = Math.max(o.host.shortDraw ? TREE_LIGHT : s.rowsMost ?? ROWS, at + 5), rows = every.slice(0, most);
  const countW = countWide(rows.filter((r) => r.hasKids && r.counts).map((r) => small ? `${r.counts.done}/${r.counts.total}` : progressText(r.counts)), small ? 32 : 72);
  const tree = planRows(o, t, rows.map(({ item, depth, counts, hasKids, open }) => {
    if (depth === 0 && !item.reading) whole = countWhole(s.p, s, item, reading);
    const toggle = hasKids ? (cx) => {
      if (open) s.open.delete(item.id);
      // A Planet opened: its tasks are read ahead of the rest of the plan (T230), so they show within the 3 s.
      else { s.open.add(item.id); if (item.level === "epic") livePrioritizePlanet(s.p.name, item.id); }
      cx.notify();
    } : null;
    return { id: item.id, parent: item.parent, depth, item, toggle, open, counts, hasKids, whole };
  }), ({ item, depth, counts, hasKids, open, toggle, whole }) => {
    if (item.reading) return h_flex().id(`mp-plan-${item.id}`).h(T.h.rowTall).pl(T.sp.md + depth * 16 + 19).items_center().text_size(T.text.xs).text_color(t.muted).child("Reading…");
    const mark = rowMark(o, t, item), group = item.level === "epic" || item.level === "feature" || item.level === "sprint";
    return planRow(o, t, h_flex().id(`mp-plan-${item.id}`).h(T.h.rowTall).pl(T.sp.md + depth * 16).pr(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl)
      .text_size(T.text.xs).bg((s.sel ?? s.scope) === item.id ? t.selected : clear).hover(shade), item, { toggle, open })
      .child(hasKids ? div().id(`mp-plan-tw-${item.id}`).flex_none().w(11).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation?.(); toggle(pageCx(o, cx)); })
        .child(iconEl(open ? "chevron-down" : "chevron-right", t.dim, 11)) : div().flex_none().w(11))
      .child(statusDot(item.status))
      .children([
        !s.sel && !small ? div().flex_none().font_medium().text_color(t.muted).child(s.model.names[item.level]) : null,
        div().flex_none().text_color(t.dim).child(item.id),
        rowTitle(`mp-plan-title-${item.id}`, item.title).text_color(item.status === "done" ? t.muted : t.foreground),
        mark,
        priorityChip(o, t, item),
        group && !narrow ? div().flex_none().w(90).child(meter(t, whole ? counts.percent : 0, OK, 3)) : null, // the titles have its room beside a panel
        group ? div().flex_none().w(countW).whitespace_nowrap().text_color(whole ? t.muted : t.dim).child(!whole ? (small ? "…" : partWord()) : small ? `${counts.done}/${counts.total}` : progressText(counts)) : null,
      ].filter(Boolean));
  }, T.h.rowTall, ROWS_TOP,
  // What a row of this tree shows of its own (planeditview.js rowSign has the rest).
  ({ item, depth, counts, hasKids, open, whole }) => [depth, open, hasKids, counts, whole || partWord(), s.model.names[item.level] ?? "", (s.sel ?? s.scope) === item.id, countW]);
  s.treeH = rows.length * T.h.rowTall; // where the board under it begins (boardNear)
  return every.length > most ? v_flex().child(tree).child(moreRows(t, "plan", every.length - most, () => { s.rowsMost = most + ROWS; })) : tree;
}

// ---------------------------------------------------------------- workflow runs
// Each run under the Workflows Ship: its phases, and under each phase every call with its state, Task, tokens and
// dollars. A running run is always open; a finished one opens on a click.
const CALL_DOT = { running: WARN, done: OK, failed: BAD, pending: "#9aa3ad" };
function workflowsCard(t, s) {
  const rows = workflowRows(s.workflows, s.wfOpen ??= new Set());
  if (rows.length === 0) return null;
  return v_flex().id("mp-plan-workflows").on_size_change((size) => { s.flowsH = Math.round(size.height / (settings().zoom || 1)); }).rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).p(T.sp.xs)
    .child(div().px(T.sp.md).h(T.h.rowDense).text_size(T.text.xs).font_medium().text_color(t.muted).child("Workflow runs"))
    .children(rows.map((r) => {
      const pad = T.sp.md + (r.kind === "run" ? 0 : r.kind === "phase" ? 16 : 32);
      const row = h_flex().id(`mp-plan-wf-${r.id}`).h(T.h.rowTall).pl(pad).pr(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl)
        .child(r.kind === "run" ? iconEl(r.open ? "chevron-down" : "chevron-right", t.dim, 11) : div().flex_none().w(11))
        .child(div().flex_none().size(T.dot).rounded_full().bg(CALL_DOT[r.status] ?? (r.status === "held" ? WARN : "#9aa3ad")))
        .child(div().flex_1().min_w(0).truncate().text_size(r.kind === "call" ? T.text.xs : T.text.sm)
          .text_color(r.kind === "call" ? t.muted : t.foreground).when(r.kind === "run", (e) => e.font_medium()).child(r.text));
      return r.kind === "run"
        ? row.cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => { s.wfOpen.has(r.id) ? s.wfOpen.delete(r.id) : s.wfOpen.add(r.id); cx.notify(); })
        : row;
    }));
}

// ---------------------------------------------------------------- board
/** How many cards a column shows, and how many more a click brings. */
export const CARDS = 20;
/** While draws must be short (drawpace.js) the tree has the rows that fill a window, and each column of the board two cards. */
export const TREE_LIGHT = 30;
export const CARDS_LIGHT = 2;
// Sorted once per model and scope; the board and its own line (boardSign) read the same columns.
function boardCols(s) {
  const under = s.scope && s.view.byId.has(s.scope) ? s.scope : null; // one taken out of the plan holds no Task: every Task then
  if (s.colsOf !== s.view || s.colsScope !== under) { s.cols = boardColumns(s.view, under); s.colsOf = s.view; s.colsScope = under; }
  // Of a plan read in parts the finished Tasks here are the newest ones; the column says how many there are.
  const done = s.cols.find((c) => c.status === "done");
  if (done) done.n = s.p && planInParts(s.p) ? Math.max(doneCount(s.p, s.model, under), done.tasks.length) : undefined;
  return s.cols;
}
/**
 * Whether the board, which stands under the tree, is near the part on screen (task P30.SS2.SH2.T3). While the reader is further up
 * an empty room as high as it was last drawn is in its place. What stands between the two is not reckoned, so it comes early.
 */
const boardNear = (host, s) => { const part = drawnPart(host); return !part || ROWS_TOP + (s.treeH ?? 0) <= part.bottom; };
const CARD_H = 130; // about how high a card is, for one not drawn yet
const BOARD_HEAD = 90; // what stands over the first card under the tree, about: the board's two lines and its columns' names
const BOARD_LESS = 100; // of what is drawn above and below the screen (planeditview.js MORE_PX), left out here: six columns are many cards
/**
 * The cards of one column near the part on screen, an empty room as high as the others in their place (task P30.SS2.SH1.T11): the
 * whole board was 4,886 calls, over twice what a draw has. A card is as high as its words, so each says its height once it is laid
 * out; one not made yet counts as high as the others are on average. `far(x)` tells the keyboard of a card not made.
 */
function columnNear(o, t, host, s, name, list, card, far, sign) {
  const part = drawnPart(host);
  if (!part) return list.map(card);
  const by = (s.cardHs ??= new Map()), els = [];
  const guess = by.size ? Math.round([...by.values()].reduce((n, h) => n + h, 0) / by.size) : CARD_H;
  let y = ROWS_TOP + (s.treeH ?? 0) + (s.flowsH ?? 0) + BOARD_HEAD, room = 0;
  const close = () => { if (room) els.push(div().id(`mp-plan-room-${name}-${els.length}`).flex_none().h(room - T.sp.sm)); room = 0; };
  const sized = (x, el) => el.flex_none().on_size_change((size, cx) => {
    const h = Math.round(size.height / (settings().zoom || 1)), had = by.get(x.id) ?? guess;
    by.set(x.id, h);
    if (Math.abs(h - had) > 1) pageCx(o, cx)?.notify?.();
  });
  // In blocks of a few cards, each a view of its own, where the window can (task P30.SS2.SH1.T11). A board of few cards
  // is drawn with the page, as a short list is (planeditview.js SHORT_ROWS).
  if (o.blocks && !o.fewCards) {
    for (let i = 0; i < list.length; i += CARD_BLOCK) {
      const some = list.slice(i, i + CARD_BLOCK), high = some.reduce((n, x) => n + (by.get(x.id) ?? guess) + T.sp.sm, 0), stay = some.some((x) => s.delegate?.task === x.id);
      for (const x of some) far(x);
      if ((y + high < part.top + BOARD_LESS || y > part.bottom - BOARD_LESS) && !stay) room += high;
      else { close(); els.push(cardBlock(o, t, `cards ${name} ${i}`, some, (x) => sized(x, card(x)), sign, high - T.sp.sm, stay)); }
      y += high;
    }
    close();
    return els;
  }
  for (const x of list) {
    const high = by.get(x.id) ?? guess;
    // The card an agent is being chosen on stays, wherever it is.
    if ((y + high < part.top + BOARD_LESS || y > part.bottom - BOARD_LESS) && s.delegate?.task !== x.id) { room += high + T.sp.sm; far(x); }
    else {
      close();
      els.push(sized(x, card(x)));
    }
    y += high + T.sp.sm;
  }
  close();
  return els;
}
function board(o, host, t, s) {
  // A column draws its first cards only: every Task of the plan at once (1,388 of them)
  // was more than the runtime lets one draw do (task P30.SS1.SH1.T13).
  const cols = boardCols(s), most = (st) => (host.shortDraw ? CARDS_LIGHT : s.cards?.[st] ?? CARDS);
  // All that a card shows, as text (planeditview.js cardBlock): one left out here would stay as it was on the card.
  const sign = (x) => [x.id, x.ref, x.title, x.status, priorityOf(s.view.byId, x).value, waitingOn(s.model, x), s.sel === x.id, agentChip(x, terminalOf(s.terminals, x.id, null)),
    s.delegate?.task === x.id && s.delegate, commentCount(s, x)];
  if (!boardNear(host, s)) {
    if (o.blocks) blocksOff(o.blocks, "cards", []);
    for (const c of cols) for (const x of c.tasks.slice(0, most(c.status))) farCard(o, x, () => selectTask(s.p, s, x.id));
    return div().id("mp-plan-board-room").h(s.boardH ?? Math.max(0, ...cols.map((c) => Math.min(c.tasks.length, most(c.status)))) * CARD_H);
  }
  o.fewCards = cols.reduce((n, c) => n + Math.min(c.tasks.length, most(c.status)), 0) <= SHORT_ROWS;
  const drawn = h_flex().on_size_change((size) => { s.boardH = Math.round(size.height / (settings().zoom || 1)); }).gap(T.sp.md).items_start().children(cols.map((c) => v_flex().id(`mp-plan-col-${c.status}`).w(190).flex_none().gap(T.sp.sm)
    .child(h_flex().gap(T.sp.sm).items_center().h(T.h.rowDense).text_size(T.text.xs).font_medium().text_color(t.muted)
      .child(statusDot(c.status)).child(TASK_EN[c.status]).child(div().text_color(t.dim).child(String(c.n ?? c.tasks.length))))
    .children(columnNear(o, t, host, s, c.status, c.tasks.slice(0, most(c.status)), (x) => {
      const wait = waitingOn(s.model, x);
      const [plabel, pcolor] = PRIO[priorityOf(s.view.byId, x).value] ?? PRIO.normal;
      return planCard(o, v_flex().id(`mp-plan-card-${x.id}`).p(T.sp.md).gap(4).rounded(T.r.ctrl).bg(s.sel === x.id ? t.selected : t.surface).border_1().border_color(t.border)
        .cursor_pointer().hover((e) => e.bg(t.hover)).on_click((_e, cx) => { selectTask(s.p, s, x.id); pageCx(o, cx).notify(); })
        .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(x.title))
        .child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).text_color(t.dim)
          .child(div().child(x.ref != null ? `#${x.ref}` : x.id))
          .child(div().text_color(pcolor).child(plabel)))
        // A line of its own, as wide as the card, that wraps: beside the id it ran over the card's edge into the next one
        // (task P30.SS2.SH4.T12).
        .children([
          wait.length ? div().id(`mp-plan-after-${x.id}`).w_full().min_w(0).whitespace_normal().text_size(T.text.xs).text_color(WARN).child(`after ${wait.join(", ")}`) : null,
          delegateRow(host, t, s, x, (cx) => pageCx(o, cx)),
          commentsLink(t, s, x, (cx) => pageCx(o, cx)),
        ].filter(Boolean)), x, () => selectTask(s.p, s, x.id));
    }, (x) => farCard(o, x, () => selectTask(s.p, s, x.id)), sign))
    // While the draw is short the two cards are the limit whatever is pressed, so the rest is said, not offered: a
    // "1 more" button stood under a column of three for those seconds and a press did nothing (task P30.SS2.SH1.T14).
    .when((c.n ?? c.tasks.length) > Math.min(c.tasks.length, most(c.status)), (el) => { const left = (c.n ?? c.tasks.length) - Math.min(c.tasks.length, most(c.status)); return el.child(host.shortDraw
      ? div().id(`mp-plan-rest-${c.status}`).whitespace_normal().text_size(T.text.xs).text_color(t.dim).child(`${left} more, drawn in a moment`)
      : button(t, `mp-plan-more-${c.status}`, `${left} more`,
        (_e, cx) => { (s.cards ??= {})[c.status] = (s.cards[c.status] ?? CARDS) + CARDS; if ((c.n ?? 0) > c.tasks.length) readAll(s.p, s, cx); cx.notify(); }, { small: true, ghost: true })); })));
  if (o.blocks) blocksOff(o.blocks, "cards", o.fewCards ? [] : o.cardNames ?? []);
  return drawn;
}

// ---------------------------------------------------------------- delegate (task P21.SS2.SH1.T1)
const CHIP_COLOR = { working: OK, idle: "#9aa3ad", assigned: "#9aa3ad", review: "#6f9fd0", blocked: BAD, done: OK, exited: BAD, asleep: WARN };
// Hands the card to an agent: `fleetctl task delegate`, then the plan and the terminals are read again so the chip turns.
function delegate(host, p, s, id, cx) {
  const d = s.delegate;
  if (!d?.cls || d.busy) return;
  d.busy = true; d.error = null; cx.notify();
  cx.spawn(async (cx) => {
    const r = await fc(p, delegateCall(id, d.cls, d.model, rootOf(p)), 120000);
    if (r.ok) {
      s.delegate = null;
      toast("Delegated", `${id} handed to ${d.cls}${d.model ? ` (${d.model})` : ""}`, "success");
      s.loading = false;
      refreshPlan(host, p, cx);
    } else { d.busy = false; d.error = String(r.err ?? "not delegated").replace(/^fleetctl task delegate: /, ""); }
    cx.notify();
  });
}
// The agent chip (agent · live state) and, until the card is running, the Delegate button with its picker.
// `whose(cx)`: the `cx` of the view that answers a press, the page's also for a card in a block.
function delegateRow(host, t, s, x, whose = (cx) => cx) {
  const chip = agentChip(x, terminalOf(s.terminals, x.id, null));
  const d = s.delegate?.task === x.id ? s.delegate : null;
  // Nearly every card of a big plan: no agent and nothing to hand over (task P30.SS1.SH1.T101).
  if (!chip && !d && x.status === "done") return v_flex().gap(T.sp.sm).id(`mp-plan-agent-${x.id}`);
  const open = (_e, cx) => { s.delegate = { task: x.id, cls: null, model: null, busy: false, error: null }; whose(cx).notify(); };
  const pick = (id, label, on, click) => h_flex().id(id).h(22).px(T.sp.md).rounded(T.r.chip).items_center().text_size(T.text.xs).font_medium().cursor_pointer()
    .bg(on ? t.accent : t.raised).text_color(on ? t.accent_foreground : t.foreground).on_mouse_down("left", stop).on_click(click).child(label);
  const cls = d ? DELEGATE_CLASSES.find((c) => c.id === d.cls) : null;
  return v_flex().gap(T.sp.sm).id(`mp-plan-agent-${x.id}`)
    .when(Boolean(chip), (el) => el.child(h_flex().id(`mp-plan-chip-${x.id}`).gap(T.sp.sm).items_center().h(20).px(T.sp.md).rounded(T.r.chip).bg(t.raised).self_start()
      .child(div().flex_none().size(T.dot).rounded_full().bg(CHIP_COLOR[chip.state] ?? "#9aa3ad"))
      .child(div().text_size(T.text.xs).text_color(t.foreground).child(chip.text))))
    .when(Boolean(chip?.report), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(chip.report)))
    .when(!d && (!chip || chip.state === "assigned") && x.status !== "done", (el) => el.child(button(t, `mp-plan-delegate-${x.id}`, "Delegate", open, { small: true, iconName: "send" })))
    .when(Boolean(d), (el) => el.child(v_flex().gap(T.sp.sm)
      .child(div().text_size(T.text.xs).text_color(t.muted).child("Ship Class"))
      .child(h_flex().gap(T.sp.xs).flex_wrap().children(DELEGATE_CLASSES.map((c) => pick(`mp-plan-dc-${x.id}-${c.id}`, c.label, d.cls === c.id, (_e, cx) => { d.cls = c.id; d.model = c.models[0] ?? null; whose(cx).notify(); }))))
      .when(Boolean(cls?.models.length), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).child("Model"))
        .child(h_flex().gap(T.sp.xs).flex_wrap().children(cls.models.map((m) => pick(`mp-plan-dm-${x.id}-${m}`, m[0].toUpperCase() + m.slice(1), d.model === m, (_e, cx) => { d.model = m; whose(cx).notify(); })))))
      .when(Boolean(d.error), (el) => el.child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(d.error)))
      .child(h_flex().gap(T.sp.sm)
        .child(button(t, `mp-plan-dgo-${x.id}`, d.busy ? "Delegating…" : "Delegate", (_e, cx) => delegate(host, s.p, s, x.id, whose(cx)), { small: true, primary: true }))
        .child(button(t, `mp-plan-dno-${x.id}`, "Cancel", (_e, cx) => { s.delegate = null; whose(cx).notify(); }, { small: true, ghost: true })))));
}

// ---------------------------------------------------------------- comments (task P21.SS2.SH1.T2)
/** The open card's comments are read again this often, so an agent's answer shows without a click. */
export const COMMENTS_MS = 5000;
const KIND_COLOR = { owner: "#6f9fd0", agent: OK, system: "#9aa3ad" };
// The card's number travels with the Task's row, in the live copy as in `plan ls` (`comments`, src/livestore-keys.ts
// taskValue), so no program is started for it. While the card's tab is open it is the rows shown there, and those stand
// after it until the row's number moves: the window reads the store every 5 minutes or on a click, so the row may be the
// older one. A row from an older fleetctl has none: null, and the card shows no number.
function commentCount(s, x) {
  if (demo()) return noteComments(x).length;
  const c = s.comments?.[x.id], open = s.sel === x.id && s.tab === "comments";
  if (c?.rows && (open || (typeof x.comments === "number" && x.comments === c.rowSaid))) return c.rows.length;
  return typeof x.comments === "number" ? x.comments : null;
}
// The card's way to its comments: a click opens the panel on them.
function commentsLink(t, s, x, whose = (cx) => cx) {
  const n = commentCount(s, x);
  return button(t, `mp-plan-comments-${x.id}`, n ? `Comments (${n})` : "Comments", (_e, cx) => { selectTask(s.p, s, x.id, "comments"); whose(cx).notify(); }, { small: true, ghost: true, iconName: "messages" });
}
async function loadComments(p, s, x) {
  const c = ((s.comments ??= {})[x.id] ??= {});
  if (demo()) { c.rows = noteComments(x); c.at = Date.now(); return; }
  const r = await fc(p, commentsCall(x.id, rootOf(p)));
  let list = null;
  try { list = r.ok ? (r.json ?? JSON.parse(r.out)) : null; } catch { list = null; }
  if (Array.isArray(list)) { c.rows = list; c.rowSaid = x.comments; c.error = null; } else c.error = r.err || "fleetctl gave no comments";
  c.at = Date.now();
}
// Read when the tab is drawn and its last read is old; one timer wakes the next read, and none runs once the tab is left.
function wantComments(p, s, x, cx) {
  const c = ((s.comments ??= {})[x.id] ??= {});
  const run = (c.run ??= {});
  if (busy(run) || (c.at && Date.now() - c.at < COMMENTS_MS)) return;
  runRefresh(run, cx, async (cx) => {
    await loadComments(p, s, x);
    cx.notify();
    if (!demo()) cx.timer?.after?.(COMMENTS_MS + 50, (c2) => { if (s.sel === x.id && s.tab === "comments") (c2 ?? cx).notify(); });
  });
}
function sendComment(p, s, id, cx) {
  const box = s.commentBoxes?.[id];
  const text = box?.value().trim();
  if (!text || s.commenting) return;
  if (demo()) { toast("Comment added", "Demo mode: nothing was sent.", "success"); return; }
  s.commenting = true;
  cx.notify();
  cx.spawn(async (cx) => {
    let kept = null;
    try {
      try { kept = await keepInput({ kind: "card-comment", where: rootOf(p) ?? p?.slug ?? null, to: String(id), task: String(id), text }); } catch (e) {
        const what = "Your comment could not be kept on this computer, so it was not sent.";
        (s.commentFail ??= {})[id] = { what, todo: "Check that the disk is not full. Your words are still in the box: press Comment to try again.", raw: String(e?.message ?? e) };
        toast("Not kept, so not sent", "Your words are still in the box.", "error");
        return;
      }
      // The same words sent again after a failure carry their first time: the first try may have saved them.
      const t = s.commentTry?.id === id && s.commentTry.text === text ? s.commentTry : (s.commentTry = { id, text, at: new Date().toISOString() });
      const r = await fc(p, commentCall(id, text, rootOf(p), t.at, kept));
      if (r.ok) {
        s.commentTry = null;
        if (s.commentFail) delete s.commentFail[id];
        sentOk(kept);
        clearDraft(`plan-comment:${id}`, text);
        box.set_value?.("");
        toast(...commentToast(id, r.out));
      } else { sentSuperseded(kept, `not sent (${r.err}); the words are still in the box`); const f = ((s.commentFail ??= {})[id] = commentTrouble(r.err, "send")); toast("Comment not sent", f.what, "error"); }
      const x = s.model?.byId.get(id);
      if (x) await loadComments(p, s, x);
    } finally { s.commenting = false; cx.notify(); }
  });
}
// A program's own message, closed until Details is clicked.
function rawDetails(t, s, key, raw) {
  const open = (s.commentRaw ??= new Set());
  const on = open.has(key);
  return v_flex().gap(2).items_start()
    .child(button(t, `mp-plan-comment-raw-${key}`, on ? "Hide details" : "Details", (_e, cx) => { if (on) open.delete(key); else open.add(key); cx.notify(); }, { small: true, ghost: true }))
    .when(on, (el) => el.child(div().w_full().text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(raw)));
}
function commentsView(t, p, s, x, cx) {
  wantComments(p, s, x, cx);
  const c = s.comments[x.id];
  const rows = commentRows(c.rows ?? noteComments(x));
  const box = s.commentBoxes?.[x.id];
  // A failed send says more than a failed read, while its words are still in the box.
  const bad = (box?.value().trim() && s.commentFail?.[x.id]) || (c.error ? commentTrouble(c.error, "read") : null);
  return v_flex().id("mp-plan-comments").gap(T.sp.md)
    .when(Boolean(bad), (el) => el.child(v_flex().id("mp-plan-comment-error").gap(2)
      .child(div().text_size(T.text.sm).text_color(BAD).whitespace_normal().child(bad.what))
      .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(bad.todo))
      .when(Boolean(bad.raw), (e) => e.child(rawDetails(t, s, x.id, bad.raw)))))
    .when(rows.length === 0, (el) => el.child(div().text_size(T.text.sm).text_color(t.dim).child(c.at ? "No comments yet." : "Reading the comments…")))
    .children(rows.map((r, i) => v_flex().id(`mp-plan-comment-${i}`).gap(2)
      .child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs)
        .child(div().flex_none().size(T.dot).rounded_full().bg(KIND_COLOR[r.kind] ?? "#9aa3ad"))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(r.kind === "system" ? t.dim : t.foreground).child(r.who))
        .child(div().flex_none().text_color(t.dim).child(ago(r.ts))))
      .child(div().text_size(r.kind === "system" ? T.text.xs : T.text.sm).text_color(r.kind === "system" ? t.muted : t.foreground).whitespace_normal().child(r.text))
      .when(Boolean(r.foot), (el) => el.child(div().text_size(r.warn ? T.text.sm : T.text.xs).text_color(r.warn ? t.foreground : t.dim).whitespace_normal().child(r.foot)))
      .when(Boolean(r.raw), (el) => el.child(rawDetails(t, s, `${x.id}-${i}`, r.raw)))))
    .when(Boolean(box), (el) => el.child(h_flex().id("mp-plan-comment-box").on_click(() => { try { box.focus(); } catch {} }).w_full().min_w(0).h(T.h.inputLg).px(8).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background)
      .child(Input.new(box).flex_1().h(28).text_size(T.text.sm).text_color(t.foreground))))
    .child(button(t, "mp-plan-comment-send", s.commenting ? "Sending…" : "Comment", (_e, cx) => sendComment(p, s, x.id, cx), { primary: true, small: true, iconName: "send" }));
}

// ---------------------------------------------------------------- task panel
function runPanel(host, p, key, fn) {
  return (_e, cx) => cx.spawn(async (cx) => {
    const st = state(host, p).panel;
    st[key] = { busy: true };
    cx.notify();
    st[key] = await fn();
    cx.notify();
  });
}
const call = async (p, c) => {
  const r = await fc(p, c, 90000);
  return r.ok ? { text: r.out || "done" } : { error: r.err };
};

// The Chat message field. Made in the click that selects a task, never during render (InputState.new cannot
// run in render; plan task 156), with one submit handler that sends to the task selected at that time.
function sendChat(p, s, cx) {
  const id = s.sel;
  const text = s.input?.value().trim();
  if (!id || !text) return;
  cx.spawn(async (cx) => {
    // Task P10.SS1.SH1.T234: kept in the owner-input backup before it is sent.
    let kept = null;
    try { kept = await keepInput({ kind: "commander-inbox", where: rootOf(p) ?? p?.slug ?? null, to: String(id), task: String(id), text }); } catch (e) {
      toast("Not kept, so not sent", `Your message could not be saved on this computer (${String(e?.message ?? e)}); it is still in the box.`, "error");
      cx.notify();
      return;
    }
    const r = await fc(p, chatCall(id, text, rootOf(p)));
    if (r.ok) { sentOk(kept); clearDraft("plan-commander-inbox", text); s.input.set_value?.(""); toast("Sent", `Message accepted for ${id}`, "success"); } else { sentSuperseded(kept, `not sent (${r.err}); the words are still in the box`); toast("Not sent", r.err, "error"); }
    await loadMessages(p, s);
    cx.notify();
  });
}
// Each message's state (accepted, delivered, completed) from `inbox list --json`, shown under the Chat field.
async function loadMessages(p, s) {
  const id = s.sel;
  if (!id) return;
  const r = await fc(p, inboxListCall(id, rootOf(p)));
  let rows = null;
  try { rows = r.ok ? (r.json ?? JSON.parse(r.out)) : null; } catch { rows = null; }
  s.panel.messages = r.ok ? { rows: messageStateLines(rows) } : { error: r.err };
}
function selectTask(p, s, id, tab = "detail") {
  s.sel = id;
  s.tab = tab;
  // One box per card, so words typed for one card never go to another.
  const boxes = (s.commentBoxes ??= {});
  if (!boxes[id] && s.model?.byId.get(id)?.level === "task") {
    boxes[id] = InputState.new({ placeholder: "Comment on this card…" });
    boxes[id].on?.("submit", (_e, cx) => sendComment(s.p, s, id, cx));
    bindDraft(boxes[id], `plan-comment:${id}`);
  }
  if (!s.input) {
    s.input = InputState.new({ placeholder: "Message the Commander on this task…" });
    s.input.on?.("submit", (_e, cx) => sendChat(s.p, s, cx));
    bindDraft(s.input, "plan-commander-inbox"); // task P10.SS1.SH1.T234
  }
}

function messageStates(t, m) {
  if (!m) return div().text_size(T.text.xs).text_color(t.dim).child("Not loaded.");
  if (m.error) return div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(m.error);
  if (m.rows.length === 0) return div().text_size(T.text.xs).text_color(t.dim).child("No messages sent to this task.");
  return v_flex().gap(2).children(m.rows.map((l, i) => div().id(`mp-plan-msg-${i}`).text_size(T.text.xs).text_color(t.foreground).whitespace_normal().child(l)));
}

function tabBody(host, t, p, s, x, cx) {
  const root = rootOf(p);
  const st = s.panel;
  const out = (key, empty) => {
    const v = st[key];
    if (!v) return div().text_size(T.text.sm).text_color(t.dim).child(empty);
    if (v.busy) return div().text_size(T.text.sm).text_color(t.dim).child("Working…");
    return div().text_size(T.text.xs).text_color(v.error ? BAD : t.foreground).whitespace_normal().child(v.error ?? v.text);
  };
  if (s.tab === "detail") return detailView(t, s, x, p?.skillSources);
  if (s.tab === "comments") return commentsView(t, p, s, x, cx);
  if (s.tab === "chat") {
    const send = (_e, cx) => sendChat(p, s, cx);
    return v_flex().gap(T.sp.md).child(div().text_size(T.text.xs).text_color(t.dim).child("Messages go to the Commander's steering inbox and survive a restart."))
      // on_click (after the view's own mouse-down took focus) gives the keyboard to the field
      .when(Boolean(s.input), (el) => el.child(h_flex().id("mp-plan-msg").on_click(() => { try { s.input.focus(); } catch {} }).w_full().min_w(0).h(T.h.inputLg).px(8).items_center().rounded(T.r.ctrl).border_1().border_color(t.input).bg(t.background)
        .child(Input.new(s.input).flex_1().h(28).text_size(T.text.sm).text_color(t.foreground))))
      .child(button(t, "mp-plan-send", "Send", send, { primary: true, small: true, iconName: "send" }))
      .child(button(t, "mp-plan-msgs", "Show message states", (_e, cx) => cx.spawn(async (cx) => { await loadMessages(p, s); cx.notify(); }), { small: true, iconName: "inbox" }))
      .child(messageStates(t, st.messages));
  }
  if (s.tab === "diff") {
    // `fleetctl berth diff` on the spacedock's own machine: git ran here, so a PC task's diff from the Mac asked
    // this computer's git about a W:\ folder (task P1.SS2.SH1.T13). It also shows the commits against the Ship's branch.
    const load = runPanel(host, p, "diff", () => call(p, berthDiffCall(x.id, root)));
    return v_flex().gap(T.sp.md).child(button(t, "mp-plan-diff", "Show changes", load, { small: true, iconName: "git" })).child(out("diff", "Not loaded."));
  }
  if (s.tab === "terminal") {
    const load = runPanel(host, p, "terminal", async () => {
      const rows = await fc(p, berthListCall(root));
      const berth = rows.ok ? berthOf(rows.json, x.id) : null;
      const agents = await fc(p, agentListCall());
      if (!agents.ok) return { error: agents.err };
      const a = terminalOf(agents.json, x.id, berth);
      return a ? { text: `${a.name ?? a.class} · ${a.state}${a.cwd ? ` · ${a.cwd}` : ""}\naddress ${a.address}` } : { error: "No Commander is running on this task." };
    });
    return v_flex().gap(T.sp.md).child(button(t, "mp-plan-term", "Find terminal", load, { small: true, iconName: "terminal" })).child(out("terminal", "Not loaded."));
  }
  // merge: needs a second click so it never lands by accident
  const armed = st.mergeArmed === x.id;
  const rec = landPress(p, x.id);
  const merge = (_e, cx) => { st.mergeArmed = null; cx.spawn((cx) => pressLand(cx, p, x, (cx) => cx.notify())); };
  const arm = (_e, cx) => { st.mergeArmed = x.id; cx.notify(); };
  return v_flex().gap(T.sp.md)
    .child(div().text_size(T.text.xs).text_color(t.dim).child("Puts this accepted task on the landing queue: it is checked, merged and pushed, and its copy is removed."))
    .when(!stillLanding(rec) && rec?.state !== "landed", (el) => el.child(button(t, "mp-plan-merge", armed ? "Click again to merge" : "Merge", armed ? merge : arm, { danger: armed, small: true, iconName: "git-merge" })))
    .child(div().id("mp-plan-land").text_size(T.text.xs).text_color(landFailed(rec) ? BAD : t.foreground).whitespace_normal().child(landWords(rec) || "Not merged."));
}

// The detail of a task or work item: each field, its value (or "not recorded") and where the value came from.
function detailView(t, s, x, skillSources) {
  return v_flex().id("mp-plan-detail").gap(T.sp.sm).children(detailRows(s.model, x, skillSources).filter((r) => r.key !== "requires" || String(r.value).trim() !== String(x.desc ?? "").trim()).map((r) => v_flex().id(`mp-plan-detail-${r.key}`).gap(1)
    .child(h_flex().gap(T.sp.sm).items_center()
      .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(r.label))
      .when(Boolean(r.source), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(r.source))))
    .child(div().text_size(T.text.sm).text_color(r.missing ? t.dim : t.foreground).whitespace_normal().child(r.value))));
}

// The panel of the open item, whatever its level: its title, full details, priority and Edit (planeditview.js), and below them
// a Task's run, comments, chat, changes, terminal and merge, or a work item's run.
function itemPanelView(host, o, t, p, s, x, cx, reading) {
  if (x.level === "task") seeLand("plan", p, x);
  const path = pathNames(s.view, x);
  const tabs = x.level === "task" ? PANEL_TABS : PANEL_TABS.slice(0, 1);
  if (x.level !== "task") s.tab = "detail";
  const extra = x.level !== "task" && x.level !== "item" ? null : v_flex().gap(T.sp.md)
    .when(tabs.length > 1, (el) => el.child(h_flex().gap(T.sp.lg).children(tabs.map(([k, label]) => div().id(`mp-plan-tab-${k}`).cursor_pointer().h(T.h.rowDense)
      .text_size(T.text.sm).font_medium().text_color(s.tab === k ? t.foreground : t.muted)
      .on_click((_e, cx) => { s.tab = k; cx.notify(); }).child(label)))))
    .child(tabBody(host, t, p, s, x, cx));
  const c = countsOf(s.view, x.id);
  const growth = x.level === "epic" && countWhole(p, s, x, reading) ? growthWords(s.view, x, x.counted ? { first: summaryFor(p)?.started?.[x.id], now: c.total } : null) : "";
  return itemPanel(o, t, x, { path: path.map((n) => `${n.name} ${n.title}`).join(" › "), status: [TASK_EN[x.status] ?? x.status, TASK_COLOR[x.status] ?? "#9aa3ad"],
    progress: extra ? "" : !countWhole(p, s, x, reading) ? partWord() : !c.total ? "" : `${c.done} of ${c.total} ${c.total === 1 ? "task" : "tasks"} done`,
    extra: growth ? div().id("mp-plan-growth").text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(growth) : extra });
}
// How much a Planet has grown, and whether it is closed for new tasks (task P32.SS1.SH2.T6). It started with the tasks
// it had when work on the first of them began; before that, with all it has.
function growthWords(view, planet, total = null) {
  const tasks = [], left = [planet.id];
  while (left.length) for (const x of childrenOf(view, left.pop())) { if (isCounted(x)) tasks.push(x); left.push(x.id); }
  const begun = Math.min(...tasks.map((x) => Date.parse(x.started)).filter(Number.isFinite));
  const first = tasks.filter((x) => !(Date.parse(x.created) > begun)).length;
  const next = planet.detail?.closed_next;
  // Of a plan read in parts the summary says both.
  const said = total === null ? null : { first: total.first ?? first, now: total.now };
  const [a, b] = said ? [said.first, said.now] : [first, tasks.length];
  return [
    b ? `Started with ${a} ${a === 1 ? "task" : "tasks"}, now ${b}` : "",
    next ? `Closed for new tasks: they go to ${next}` : "",
  ].filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------- the tab
// The task a "plan-open" command named, once: cleared as it is read, and one left over for more than 15 s is not run.
function takePlanCommand(now = Date.now()) {
  const pc = shared("mp.planCmd");
  if (!pc) return null;
  setShared("mp.planCmd", null);
  return now - Number(pc.at) < 15000 ? { ...pc, id: String(pc.id), edit: Boolean(pc.edit) } : null;
}
// Task P10.SS1.SH1.T230 (timing): what the Plan tab last drew, for a check to time it: shared "mp.planDraw" with the Planets
// drawn and whether the plan is still being read. Written only when that changes.
function planDrawn(p, s, reading) {
  // Timing (T230): the expanded Planets' tasks as drawn (done of total), written when they change.
  if (s?.model) {
    const open = {};
    for (const id of s.open) { const c = s.model.counts.get(id); if (c && s.model.byId.get(id)?.level === "epic") open[id] = { done: c.done, total: c.total, whole: !reading || livePlanetWhole(p, s.rows, id) }; }
    const sigOpen = JSON.stringify(open);
    if (s.openSig !== sigOpen) { s.openSig = sigOpen; noteLater("mp.planOpen", { plan: p?.name ?? null, open, at: Date.now() }); }
  }
  const planets = s?.model?.levelCount?.epic ?? 0;
  const sig = `${planets}|${reading}`;
  if (s) { if (s.drawSig === sig) return; s.drawSig = sig; }
  noteLater("mp.planDraw", { plan: p?.name ?? null, planets, reading, at: Date.now() });
}
// What the Plan tab showed since the window opened and when, for the proof: "none", "saved" or "plan".
const SEEN = (globalThis.__fvPlanSeen ??= []);
function planSeen(what) {
  if (SEEN.at(-1)?.what === what || SEEN.length > 20) return;
  SEEN.push({ what, at: Date.now(), ms: Date.now() - (globalThis.__fvOpenedAt ?? Date.now()) }); // `ms`: since the window's script began
  noteLater("mp.planSeen", [...SEEN]);
}
const planNone = (el) => { planSeen("none"); return el; };
/** The plan a restarted window draws until its own is in (planlast.js), with its time; null when none is kept for `slug`. */
export function planLastView(t, slug) {
  const s = planLast(slug);
  if (!s) return null;
  planSeen("saved");
  const old = asOfText(s.at);
  return v_flex().id("mp-plan-last").gap(T.sp.lg)
    // The page's own note says the time as soon as the window has read that it joined a store.
    .when(!liveDownNote(), (el) => el.child(liveDownBanner(t, { kind: "reading", text: `${old} · reading the live store; these are the last values` })))
    .child(div().text_size(T.text.sm).text_color(t.muted).child(s.summary))
    .child(v_flex().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).p(T.sp.xs).gap(1).children(s.rows.map((r) =>
      h_flex().id(`mp-plan-last-${r.id}`).h(T.h.rowTall).pl(T.sp.md + r.depth * 16).pr(T.sp.md).gap(T.sp.md).items_center()
        .child(r.kids ? iconEl(r.open ? "chevron-down" : "chevron-right", t.dim, 11) : div().flex_none().w(11))
        .child(statusDot(r.status))
        .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(t.muted).child(r.level))
        .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(r.id))
        .child(rowTitle(`mp-plan-last-title-${r.id}`, r.title).text_color(r.status === "done" ? t.muted : t.foreground))
        .when(r.kids && r.total != null, (el) => el
          .child(div().flex_none().w(90).child(meter(t, r.percent, OK, 3)))
          .child(div().flex_none().w(72).text_size(T.text.xs).text_color(t.muted).child(`${r.done}/${r.total} done`))))))
    .when(s.more > 0, (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child(`${s.more} more rows once the plan is read`)));
}
/** The project's plan as this tab holds it, read when it is due: its state, with `model` once there is one (also for its Epics page). */
export function planHeld(host, p, cx) {
  const s = state(host, p);
  // The store's names may arrive after the model was built.
  if (!s.labels) {
    const got = labelsFor(planCtx(p));
    if (got) { s.labels = got; if (s.model) renamed(s, levelNames(got)); }
  }
  // The copy's plan, and each newer one, is built into the model after this draw; without a copy the plan is read by a program.
  const held = !demo() && Array.isArray(p?.planItems);
  if (held && livePlanRows(p) !== p.planItems) p = { ...p, planItems: livePlanRows(p) };
  if (held) { modelFromCopy(p, s, cx); if (s.model) planExtras(host, p, s, cx); } else if (!s.model && !s.loading && !s.error) reloadPlan(host, p, cx);
  return s;
}
/** What stands in the plan's place while there is no model of it. */
export const planMissing = (host, t, p, s) => emptyLine(t, "mp-plan-empty", (!demo() && Array.isArray(p?.planItems)) || s.loading ? "Reading the plan…" : s.error ?? "No plan yet.",
  s.error ? ["Try again", (_e, c) => { s.error = null; reloadPlan(host, p, c); }] : null);
export function planTab(host, t, p, cx) {
  // Task P10.SS1.SH1.T230: while the plan is read, the Planets already in are drawn under "Reading the plan: N so far",
  // never as a total; before the first one is in, only "Reading the plan…" shows.
  // Task P30.SS1.SH1.T60: and until the model drawn here is built from the whole read, not only until the read ends.
  if (!demo() && Array.isArray(p?.planItems)) {
    const rows = livePlanRows(p); // the page may still hold the project of the build before
    if (rows !== p.planItems) p = { ...p, planItems: rows };
  }
  const had = state(host, p);
  const inParts = planInParts(p);
  // Where the summary counts the plan, the page waits for its own reads alone: nothing else is coming.
  const reading = !demo() && (inParts ? !livePageReady() : !planByParts(p) && liveReadingPlans(had.model ? had.rows : p?.planItems));
  const count = reading ? liveReadingCount(p) : null;
  // Until the plan is in and built, its last rows (task P30.SS1.SH1.T64).
  const last = () => (demo() ? null : planLastView(t, p?.slug));
  if (reading && (!count || inParts)) { planDrawn(p, had, true); return last() ?? planNone(emptyLine(t, "mp-plan-empty", planPartText(0), null)); }
  const s = planHeld(host, p, cx);
  if (!s.model) return (s.error ? null : last()) ?? planNone(planMissing(host, t, p, s));
  planSeen("plan");
  // A "plan-open" command (palette.js) selects its task as a click on its row would, once the model holds it (T230).
  const pc = takePlanCommand();
  if (pc) s.wantEdit = pc.edit ? pc.id : null;
  if (pc && inParts) s.pc = s.model.byId.has(pc.id) ? null : pc; // one finished a while ago is read first
  const go = pc ?? s.pc;
  if (s.pc && s.model.byId.has(s.pc.id)) s.pc = null;
  if (go && s.model.byId.has(go.id)) {
    const pc = go;
    // A Planet opened from the palette is expanded as its row's click would, and its tasks are read ahead (T230).
    if (s.model.byId.get(pc.id).level === "epic") { s.open.add(pc.id); livePrioritizePlanet(p.name, pc.id); } else {
      s.sel = pc.id;
      s.tab = pc.tab ?? "detail";
      // The boxes are made after this draw: an InputState made while drawing throws.
      cx.spawn(async (cx) => {
        if (typeof cx?.sleep === "function") await cx.sleep(1); else await null;
        selectTask(p, s, pc.id, pc.tab);
        // "plan-comment-details" opens the error's raw text, as a click on Details does.
        if (pc.details) (s.commentRaw ??= new Set()).add(pc.id);
        cx.notify();
      });
    }
  }
  see(p, s, { pick: s.sel ?? s.pc?.id ?? null, open: treeRows(s.model, s.open).filter((r) => r.open && r.item.more).map((r) => r.item.id) }, cx);
  planDrawn(p, s, reading);
  if (!reading && !demo()) {
    const asOf = liveValues().asOf ?? Date.now(), kept = `${[...s.open].join(",")}|${Math.floor(asOf / 60000)}`;
    if (s.keptOf !== s.model || s.kept !== kept) {
      s.keptOf = s.model; s.kept = kept;
      keepPlan(p.slug, { summary: summaryLine(s.model), rows: treeRows(s.model, s.open), names: s.model.names, at: asOf });
    }
  }
  readDrafts(cx);
  const o = editable(host, p, s, cx);
  o.blocks = rowBlocks(host, `plan ${p.slug}`, cx); // by project: one's rows never stand in another's blocks (task P30.SS2.SH1.T11)
  // Edit pressed on another page (openInPlan): the form opens once the item's details are in; its boxes are never made in a draw.
  if (s.wantEdit && s.wantEdit !== s.sel) s.wantEdit = null;
  if (s.wantEdit && canEdit(o, s.wantEdit)) { const id = s.wantEdit; s.wantEdit = null; cx?.timer?.after?.(1, (cx) => startEdit(o, id, cx)); }
  const x = s.sel ? s.view.byId.get(s.sel) : null;
  const scope = s.scope ? s.view.byId.get(s.scope) : null;
  const panel = x ? itemPanelView(host, o, t, p, s, x, cx, reading) : s.sel ? gonePanel(o, t) : null;
  // The panel stands beside the page where the page has room for it (workspace.js takeSide), else beside the tree.
  const aside = Boolean(panel && host.takeSide);
  if (aside) { host.takeSide(); host.side = panel; }
  const head = reading ? planPartText(count.read) : [s.askedAll && inParts ? allNote(p) : "", summaryLine(s.model), planOld(p)].filter(Boolean).join(" · ");
  // Task P30.SS1.SH1.T60: no board while the plan is read. It would hold a part of the Tasks only, and its cards (120 of
  // wrapped text) are drawn again at every draw of the window.
  // The first draw knows no height of the tree yet, and made the whole board too, far below the screen: 8,093 calls, now 3,214 (P30.SS2.SH1.T11).
  s.treeH ??= Math.min(treeRows(s.model, s.open).length, host.shortDraw ? TREE_LIGHT : ROWS) * T.h.rowTall;
  const boarded = !reading && boardReady(p, s, host);
  const cards = boarded ? board(o, host, t, s) : null;
  if (!cards && o.blocks) blocksOff(o.blocks, "cards", []);
  return h_flex().gap(T.sp.lg).items_start()
    .child(v_flex().flex_1().min_w(0).gap(T.sp.lg)
      .child(h_flex().gap(T.sp.md).items_center().flex_wrap()
        .child(div().text_size(T.text.sm).text_color(t.muted).child(head))
        .child(div().flex_1())
        .child(sortSwitch(t, "plan"))
        .child(button(t, "mp-plan-reload", "Refresh", (_e, c) => { if (s.gone) { forgetPlan(planCtx(p)?.key); s.gone = false; } refreshPlan(host, p, c); }, { small: true, ghost: true })))
      .when(Boolean(offlineLine(t, o)), (el) => el.child(offlineLine(t, o)))
      .when(Boolean(s.gone), (el) => el.child(div().id("mp-plan-gone").text_size(T.text.sm).text_color(WARN).whitespace_normal().child(GONE)))
      .child(v_flex().id("mp-plan-tree").rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).p(T.sp.xs).child(treeView(o, t, s, reading)))
      .when(workflowRows(s.workflows).length > 0, (el) => el.child(workflowsCard(t, s)))
      .child(div().text_size(T.text.xs).text_color(t.dim).child(reading ? "The board shows once the whole plan is read." : !boarded ? "Reading the board…" : scope ?`Board: ${s.model.names[scope.level]} ${scope.title} (${countsOf(s.model, scope.id).total} tasks)` : "Board: every task"))
      // What the board holds and that it scrolls (review, message 2): it showed three columns and hid the rest.
      .when(boarded && Boolean(boardSign(boardCols(s), TASK_EN)),(el) => el.child(div().id("mp-plan-board-sign").text_size(T.text.xs).text_color(t.dim).whitespace_normal().child(boardSign(boardCols(s), TASK_EN))))
      // six fixed-width columns: scroll sideways when the task panel leaves too little room (plan task 156)
      .when(Boolean(cards), (el) => el.child(div().id("mp-plan-board").w_full().min_w(0).overflow_x_scrollbar().child(cards))))
    .when(Boolean(panel) && !aside, (el) => el.child(v_flex().id("mp-plan-panel").w(400).flex_none().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).p(T.sp.lg).child(panel)));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planview.js";
import { registerMod } from "./modreg.js";
registerMod("planview", SELF_MOD);
