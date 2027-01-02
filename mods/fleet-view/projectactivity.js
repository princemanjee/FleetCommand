// Project Activity. Thousands of steps are summarised as runs (activityview.js buildRuns: one row per
// session / task of an agent, with duration, outcome, counts and the last message; expandable to the key
// steps). Two places:
//   - Overview: an "Activity" card with the 5 newest runs and "Open full activity";
//   - the full view (shared mp.view { kind: "project", slug, tab: "activity" }): runs grouped by day with an
//     agent filter, or "Steps": the raw virtual list (grouped by day, the current day pinned while you scroll,
//     filters All / Edits / Commands / Tests / Errors / Messages), optionally narrowed to one run.
// State lives on the Workspace (ws.pa*). Keyboard: j/k move, Enter opens (run: expand; step: its task), 1-6 filters (Steps).
import { T } from "./tokens.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, Popover, v_virtual_list, Scrollbar } from "gpui-base";
import { cardHead, emptyLine, kbd } from "./ide.js";
import { agents, setShared, terminals } from "herdr";
import { iconEl, card, clear, fmtTime, colorFor, openTab, agentAvatar, liveAgent, liveIndex, liveRevNow, chatUnread, liveReadNow, BAD, OK, popFocus, restoreFocus, agentMachine, agentTags, machineShort } from "./lib.js";
import { actItems, dayOf, activityError } from "./activity.js";
import { KIND, FILTERS, matches, dayLabel, hpItems, fmtDur, buildRuns, readyRuns, runRow, shownTags } from "./activityview.js";
import { openTaskPanel } from "./taskpanel.js";

// "No activity yet" only once the project's messages were read (task P30.SS1.SH1.T13).
const unread = (ws, p) => (ws.eventsOf !== p.slug ? "Reading the activity…" : chatUnread(p.slug));
// A failed read is said in plain words, never as the program's own text (task P30.SS2.SH3.T5: "… is outside every granted read root").
export const whyNotRead = (err) => (/outside every granted/i.test(err) ? "FleetView is not allowed to open the folder it is kept in"
  : err.startsWith("parse:") ? "a session log holds something that cannot be read"
  : err.startsWith("save:") ? "what was read could not be saved"
  : err.startsWith("helper:") ? "fleetctl could not read this computer's session logs"
  : "reading this computer's session logs failed");
const noneText = (ws, p, err) => unread(ws, p) ?? (err ? `Could not read the agents' activity: ${whyNotRead(err)}.` : "No activity yet.");
// The sentence about a failed read is long: it wraps, where an empty line (ide.js) is cut off.
const noneLine = (t, id, ws, p, err) => (err && unread(ws, p) == null
  ? div().id(id).px(T.sp.md).py(T.sp.sm).text_size(T.text.sm).text_color(t.dim).whitespace_normal().child(noneText(ws, p, err))
  : emptyLine(t, id, noneText(ws, p, err)));
const PAGE = 300;
// Rendered by the virtual list: which row is at the top (the pinned day header follows it).
const S = (globalThis.__fvProjAct ??= { top: 0, topDay: null, shown: null });

// Every item of the project, newest first; each has .a (agent, "ty" for you). The list is kept: change it nowhere.
// Task P30.SS1.SH1.T98: what the messages give is kept with their list, and the two lists, each in order already, are laid
// into each other: made and sorted anew at every draw they took 12 ms of its 50.
const SAID = new WeakMap();
function saidItems(events) {
  let x = SAID.get(events);
  if (!x || x.n !== events.length) SAID.set(events, (x = { n: events.length, items: newestFirst(hpItems(events, null)) }));
  return x.items;
}
/**
 * Works out what the Activity card and page need from `events`, a few hundred lines at a time, before the page draws from them:
 * a draw is cut off after about 50 ms, and one that was cut started again from the first line, for good.
 */
export async function readyActivity(p, events, pause) {
  if (!Array.isArray(events) || !p) return;
  if (SAID.get(events)?.n !== events.length) {
    const items = [];
    for (let i = 0; i < events.length; i += 400) { items.push(...hpItems(events.slice(i, i + 400), null)); await pause(); }
    SAID.set(events, { n: events.length, items: newestFirst(items) });
    await pause();
  }
  const all = projectItems({ events }, p);
  await pause();
  await readyRuns(all, pause);
}
function newestFirst(items) {
  const asc = items.every((x, i) => !i || items[i - 1].t < x.t);
  return asc ? items.reverse() : items.sort((a, b) => b.t - a.t);
}
export function projectItems(ws, p) {
  const events = ws.events ?? NO_EVENTS, all = actItems(p.slug, null), said = saidItems(events), kept = SAID.get(events);
  if (kept.did === all && kept.of === all.length) return kept.out;
  const did = all.some((x, i) => i && all[i - 1].t < x.t) ? [...all].sort((a, b) => b.t - a.t) : all;
  const out = [];
  Object.assign(kept, { did: all, of: all.length, out });
  let i = 0, j = 0;
  while (i < did.length && j < said.length) out.push(said[j].t > did[i].t ? said[j++] : did[i++]);
  while (i < did.length) out.push(did[i++]);
  while (j < said.length) out.push(said[j++]);
  return out;
}
const NO_EVENTS = [];

function state(ws, p) {
  if (ws.paFor !== p.slug) { ws.paFor = p.slug; ws.paFilter = "all"; ws.paAgent = null; ws.paLimit = PAGE; ws.paSel = null; ws.paMode = "runs"; ws.paRun = null; ws.paRunsN = RUNS_PAGE; }
  return { f: ws.paFilter ?? "all", agent: ws.paAgent ?? null, limit: ws.paLimit ?? PAGE, mode: ws.paMode ?? "runs", run: ws.paRun ?? null };
}
const RUNS_PAGE = 40;
// Task P39.SS2.SH2.T3: the tickets the runs on screen name are read by key, never the whole plan; until one is in, its run says
// its id. Asked a page of runs at a time, so "Show more" does not have the ones already here sent again.
function askTickets(p, runs) {
  for (let i = 0; i < runs.length; i += RUNS_PAGE) liveReadNow(p.slug, { ids: runs.slice(i, i + RUNS_PAGE).map((r) => r.task) });
}
// Opens the full Activity view of a project: runs of one agent, or the raw steps of one run.
export function openProjectActivity(ws, slug, { agent = null, run = null } = {}) {
  ws.paFor = slug; ws.paFilter = "all"; ws.paLimit = PAGE; ws.paSel = null; ws.paRunsN = RUNS_PAGE;
  ws.paAgent = agent; ws.paMode = run ? "steps" : "runs"; ws.paRun = run ? { from: run.first, to: run.last, a: run.a, title: run.title } : null;
  setShared("mp.view", { kind: "project", slug, tab: "activity" });
}
// Runs of the project (newest first); agent: only that agent's.
// Task P9.SS2.SH3.T4: the terminal lists are read once per call (liveIndex) and each name is looked up once,
// however many runs the project has; a long history with several live agents interrupted the view before.
// Task P30.SS1.SH1.T64: every run was built again at each draw, for the five the Overview shows. They are kept while what they
// are read from is the same: the items, the plan, the values, every terminal's state, and the minute.
const RUNS = new Map();
export function projectRuns(ws, p, agent) {
  const items = projectItems(ws, p);
  const read = { agents: agents(), terminals: terminals() };
  const key = `${agent ?? ""}|${liveRevNow()}|${Math.floor(Date.now() / 60000)}|${JSON.stringify(read)}`;
  const kept = RUNS.get(p.slug);
  if (kept?.key === key && kept.items === items && kept.p === p) return kept.runs;
  const runs = runsNow(items, p, agent, read);
  if (RUNS.size > 8) RUNS.clear();
  RUNS.set(p.slug, { key, items, p, runs });
  return runs;
}
/** The names of the agents that ran in a project, one that is only in the record too; the owner's own messages are no agent's. */
export const agentsThatRan = (ws, p) => new Set(projectRuns(ws, p, null).map((r) => r.a).filter((a) => a && a !== "ty"));
/**
 * What a place without a running agent says: how many ended, or that there was none (task P30.SS2.SH4.T6). `all`: whether every
 * project's record was read. When it was not, the number is "at least", and "No agents yet" is not said.
 */
export const noneRunningText = (ended, all = true) => (ended ? `None running, ${all ? "" : "at least "}${ended} ended.` : all ? "No agents yet." : "No agent is running.");
function runsNow(items, p, agent, read) {
  const names = (r) => r.names ?? [r.a];
  const ix = liveIndex(read);
  const lives = new Map();
  const live = (n) => { if (!lives.has(n)) lives.set(n, liveAgent(p, n, ix)); return lives.get(n); };
  // The first of the project's agents (in its order) that the run names.
  const order = new Map();
  for (const [i, x] of (p.agents ?? []).entries()) if (!order.has(x.name)) order.set(x.name, [i, x]);
  const agentOf = (r) => { let best; for (const n of names(r)) { const o = order.get(n); if (o && (!best || o[0] < best[0])) best = o; } return best?.[1]; };
  const liveOf = (r) => names(r).reduce((f, n) => f ?? live(n) ?? null, null);
  // The same tag as the agent's chip (shownTags), worked out once for an agent: it reads that agent's whole log.
  const known = new Map();
  const tagsOf = (name, a, l) => {
    const rec = a ?? (l ? { name, herdr: true, app: l.app } : null);
    if (!rec) return agentTags(a, l);
    if (!known.has(name)) known.set(name, shownTags(p.slug, rec, l, ix)); // `ix`: the lists this draw has read
    return known.get(name);
  };
  const runs = buildRuns(items, p, live).map((r) => { const a = agentOf(r), l = liveOf(r); return { ...r, mach: agentMachine(p, a, l, ix), machOn: r.a && r.a !== "ty" && (Boolean(a) || Boolean(l)), tags: r.a && r.a !== "ty" ? tagsOf(r.a, a, l) : null }; });
  return agent ? runs.filter((r) => names(r).some((n) => n.toLowerCase() === String(agent).toLowerCase())) : runs;
}
// Expanded runs (ids) live on the Workspace.
const openSet = (ws) => (ws.runOpen ??= new Set());
export function runList(ws, t, p, runs, { showAgent, idp }) {
  const onTask = (id) => openTaskPanel(p.slug, Number(id) || id);
  const set = openSet(ws);
  const sel = ws.navSelKey?.();
  return runs.map((r) => {
    const toggle = () => { if (set.has(r.id)) set.delete(r.id); else set.add(r.id); };
    const el = runRow(t, r, { showAgent, idp, open: set.has(r.id), sel: sel === `run:${r.id}`, onToggle: toggle, onTask, onAll: (x) => openProjectActivity(ws, p.slug, { run: x }) });
    ws.navPush?.({ key: `run:${r.id}`, open: toggle, keys: { space: toggle } });
    return el;
  });
}

const who = (a) => (a === "ty" ? "you" : a ?? "");

function chips(ws, t, all, f, idp) {
  const errors = all.filter((x) => matches("errors", x)).length;
  return h_flex().id(`${idp}-f`).flex_none().gap(T.sp.xs).items_center().children(FILTERS.map(([k, label], i) =>
    h_flex().id(`${idp}-f-${k}`).h(22).px(T.sp.md).gap(T.sp.xs).rounded(T.r.ctrl).items_center().cursor_pointer().text_size(T.text.xs).font_medium()
      .bg(f === k ? t.raised : clear).border_1().border_color(f === k ? t.border : clear)
      .text_color(f === k ? t.foreground : t.muted).hover((s) => s.text_color(t.foreground))
      .tooltip(`${label} (${i + 1})`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { ws.paFilter = k; ws.paLimit = PAGE; cx.notify(); })
      .child(label)
      .when(k === "errors" && errors > 0, (el) => el.child(div().text_size(T.text.xs).text_color(BAD).child(String(errors))))));
}

/** An agent's count of lines: a nought only of an activity that was read (task P30.SS2.SH3.T5). */
export const agentCount = (ws, p, n) => (n || (!unread(ws, p) && !activityError()) ? String(n) : "–");

// Agent picker: a dropdown with counts (the project may have many agents).
function agentPicker(ws, t, p, all, agent, idp) {
  const counts = new Map();
  for (const x of all) if (x.a) counts.set(x.a, (counts.get(x.a) ?? 0) + 1);
  const names = [...new Set([...p.agents.map((a) => a.name), ...counts.keys()])].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  const open = ws.paMenu === idp;
  const pick = (n) => (_e, cx) => { ws.paAgent = n; ws.paLimit = PAGE; ws.paMenu = null; restoreFocus("pa-menu"); cx.notify(); };
  const item = (key, label, n, on, go, lead) => h_flex().id(`${idp}-ag-${key}`).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
    .text_size(T.text.sm).hover((s) => s.bg(t.hover)).on_click(go)
    .child(lead ?? div().w(0)).child(div().flex_1().min_w(0).truncate().child(label))
    .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(agentCount(ws, p, n)))
    .child(on ? iconEl("check", t.accent, 12) : div().w(12));
  return Popover.new(`${idp}-ag`).anchor("top_left").open(open)
    .on_open_change((o, cx) => { ws.paMenu = o ? idp : null; popFocus(o, "pa-menu"); cx.notify(); })
    .trigger(h_flex().id(`${idp}-ag-t`).flex_none().h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
      .bg(t.raised).border_1().border_color(open || agent ? t.accent : t.border).text_size(T.text.sm)
      .child(div().text_color(t.dim).child("Agent")).child(div().max_w(160).truncate().child(agent ? who(agent) : "All")).child(iconEl("chevron-down", t.dim, 11)))
    .content(v_flex().id(`${idp}-ag-l`).w(240).max_h(320).overflow_y_scroll().py(T.sp.xs).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_md()
      .child(item("all", "All agents", all.length, !agent, pick(null)))
      .children(names.map((n) => item(n, n === "ty" || !(p.agents ?? []).some((x) => x.name === n) ? who(n) : `${who(n)} · ${machineShort(agentMachine(p, (p.agents ?? []).find((x) => x.name === n), liveAgent(p, n)))}`, counts.get(n) ?? 0,
 agent === n, pick(n), n === "ty" ? null : agentAvatar(t, n, liveAgent(p, n), 14)))));
}

// One timeline row (as activityview.timelineRow, plus the agent). Inside the virtual list no handlers or
// tooltips are allowed: clicks go through the list's on_item_click.
function row(t, x, id, sel, interactive, onTask) {
  const [ic, color] = KIND[x.k] ?? KIND.tool;
  const fail = x.x === "fail" || x.k === "error";
  const running = x.x === "run" && Date.now() - x.t < 15 * 60 * 1000;
  let el = h_flex().id(id).h(24).gap(T.sp.md).items_center().rounded(T.r.chip).px(T.sp.xs).when(sel, (e) => e.bg(t.hover));
  if (interactive) el = el.hover((s) => s.bg(t.hover)).tooltip(`${new Date(x.t).toLocaleString()}${x.d ? ` · ${fmtDur(x.d)}` : ""}\n${x.l}`)
    .when(Boolean(x.task && onTask), (e) => e.cursor_pointer().on_click(() => onTask(x.task)));
  return el
    .child(iconEl(ic, fail ? BAD : color, 13))
    .child(h_flex().flex_none().w(124).gap(T.sp.sm).items_center().min_w(0)
      .child(div().flex_none().size(T.dot).rounded_full().bg(x.a === "ty" ? t.dim : colorFor(`agent:${x.a}`)))
      .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.muted).child(String(who(x.a) ?? ""))))
    .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(fail ? BAD : x.k === "prompt" || x.k === "message" ? t.foreground : t.muted).child(String(x.l ?? "")))
    .when(running, (e) => e.child(h_flex().flex_none().gap(T.sp.xs).items_center()
      .child(div().size(T.dot).rounded_full().bg(OK)).child(div().text_size(T.text.xs).text_color(OK).child("running"))))
    .when(Boolean(x.task), (e) => e.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(`#${x.task}`)))
    .child(div().flex_none().w(52).text_right().text_size(T.text.xs).text_color(t.dim).child(running ? "" : String(fmtDur(x.d) ?? "")))
    .child(div().flex_none().w(36).text_right().text_size(T.text.xs).text_color(t.dim).child(fmtTime(x.t)));
}
const dayHead = (t, id, label, n) => h_flex().id(id).h(24).px(T.sp.xs).gap(T.sp.md).items_center().bg(t.surface).border_b_1().border_color(t.border)
  .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(String(label ?? "")))
  .child(div().text_size(T.text.xs).text_color(t.dim).child(String(n)));

// ------------------------------------------------------------ Overview card
export function activitySection(ws, t, p) {
  const runs = projectRuns(ws, p, null);
  const err = activityError();
  const today = runs.filter((r) => dayOf(r.last) === dayOf(Date.now())).length;
  const shown = runs.slice(0, ws.shortDraw ? 2 : 5);
  askTickets(p, runs.slice(0, 5)); // the same five on a short draw: another list would be another read
  return card(t, "mp-pa-ov")
    .child(cardHead(t, "Activity", h_flex().id("mp-pa-open").flex_none().gap(T.sp.xs).items_center().cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { openTab("activity"); cx.notify(); })
      .child(div().text_size(T.text.xs).font_medium().text_color(t.accent).hover((s) => s.opacity(0.8)).child("Open full activity")).child(iconEl("chevron-right", t.accent, 11)),
      runs.length ? `${today} run${today === 1 ? "" : "s"} today` : null))
    .child(v_flex().px(T.sp.xs).pb(T.sp.xs)
      .when(runs.length === 0, (el) => el.child(noneLine(t, "mp-pa-ov-empty", ws, p, err)))
      .children(runList(ws, t, p, shown, { showAgent: true, idp: "mp-pa-ov" })));
}

// ------------------------------------------------------------ full view
export function activityView(ws, t, p) {
  const { f, agent, limit, mode, run } = state(ws, p);
  if (mode === "runs") return runsView(ws, t, p, agent);
  const all = projectItems(ws, p);
  const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
  const inRun = (x) => !run || (same(x.a, run.a) && x.t >= run.from - 1000 && x.t <= run.to + 1000);
  const mine = all.filter((x) => (!agent || same(x.a, agent)) && inRun(x));
  const list = mine.filter((x) => matches(f, x));
  const shown = list.slice(0, limit);
  // Flat rows for the virtual list: day headers + items (+ "Load more").
  const rows = [];
  const perDay = new Map();
  for (const x of shown) { const d = dayOf(x.t); perDay.set(d, (perDay.get(d) ?? 0) + 1); }
  let last = null;
  shown.forEach((x, i) => {
    const d = dayOf(x.t);
    if (d !== last) { rows.push({ day: d }); last = d; }
    rows.push({ x, i });
  });
  if (list.length > shown.length) rows.push({ more: list.length - shown.length });
  const onTask = (id) => openTaskPanel(p.slug, Number(id) || id);
  // Keyboard rows (no navMark: the virtual list allows no handlers; the highlight is drawn here).
  const selKey = ws.navSelKey?.();
  rows.forEach((r, idx) => { if (r.x) ws.navPush?.({ key: `pa:${r.i}`, idx, open: () => { if (r.x.task) onTask(r.x.task); } }); });
  ws.navKeys = Object.fromEntries(FILTERS.map(([k], i) => [String(i + 1), () => { ws.paFilter = k; ws.paLimit = PAGE; }]));
  const selIdx = rows.findIndex((r) => r.x && `pa:${r.i}` === selKey);
  if (selIdx >= 0 && selIdx !== ws.paScrolledTo && ws.paScroll) { ws.paScrolledTo = selIdx; try { ws.paScroll.scroll_to_item(selIdx, "center"); } catch {} }
  // Pinned day: the day of the top visible row (S.top / S.topDay come from the list's last layout).
  const dayAt = (i) => { const r = rows[Math.min(i, rows.length - 1)]; return r ? r.day ?? (r.x ? dayOf(r.x.t) : last) : null; };
  const topDay = S.top > 0 ? dayAt(S.top) : null;
  S.shown = topDay;
  const H = Math.max(240, (ws.height ?? 700) - 16 - 24 - 44 - T.h.rowDense - 16);
  const err = activityError();
  let listEl = v_virtual_list("mp-pa-list", rows.length, 24, (i) => (rows[i].day ? `d:${rows[i].day}` : rows[i].more ? "more" : `r:${rows[i].i}`), (range) => {
    S.top = range.start;
    S.topDay = range.start > 0 ? dayAt(range.start) : null;
    const out = [];
    for (let i = range.start; i < range.end; i++) {
      const r = rows[i];
      if (!r) continue;
      if (r.day) out.push(dayHead(t, `mp-pa-d-${r.day}`, dayLabel(r.day), perDay.get(r.day) ?? 0));
      else if (r.more) out.push(h_flex().id("mp-pa-more").h(24).items_center().justify_center().rounded(T.r.chip).border_1().border_color(t.border)
        .child(div().text_size(T.text.xs).text_color(t.accent).child(`Load more (${r.more})`)));
      else out.push(row(t, r.x, `mp-pa-r-${r.i}`, i === selIdx, false));
    }
    return out;
  }).size_full();
  if (ws.paScroll) listEl = listEl.track_scroll(ws.paScroll);
  listEl = listEl.on_item_click((key, cx) => {
      if (key === "more") { ws.paLimit = (ws.paLimit ?? PAGE) + PAGE; cx.notify(); return; }
      if (!key.startsWith("r:")) return;
      const x = shown[Number(key.slice(2))];
      ws.navSelSet?.(`pa:${key.slice(2)}`);
      if (x?.task) onTask(x.task);
      cx.notify();
    });
  return v_flex().gap(T.sp.md)
    .child(toolbar(ws, t, p, "steps", `${list.length}${list.length !== all.length ? ` of ${all.length}` : ""} steps`, all, agent)
      .when(Boolean(run), (el) => el.child(h_flex().id("mp-pa-run").flex_none().max_w(260).h(T.h.btnSm).pl(T.sp.md).pr(T.sp.xs).gap(T.sp.xs).items_center().rounded(T.r.ctrl)
        .bg(`${t.accent}1f`).cursor_pointer().tooltip("Show all steps").on_click((_e, cx) => { ws.paRun = null; cx.notify(); })
        .child(div().min_w(0).truncate().text_size(T.text.xs).text_color(t.accent).child(`Run: ${run.title}`)).child(iconEl("x", t.accent, 11))))
      .child(chips(ws, t, mine, f, "mp-pa")))
    .child(card(t, "mp-pa").overflow_hidden()
      .when(rows.length === 0, (el) => el.child(all.length ? emptyLine(t, "mp-pa-empty", "Nothing matches this filter.", ["Show all", () => { ws.paFilter = "all"; ws.paAgent = null; }])
        : noneLine(t, "mp-pa-empty", ws, p, err)))
      .when(rows.length > 0, (el) => el.child(v_flex().relative().w_full().h(H).px(T.sp.md)
        .child(listEl)
        // Pinned day header: covers the list's first row with the day you are in.
        .when(Boolean(topDay) && S.top > 0, (e) => e.child(div().absolute().top(0).left(T.sp.md).right(T.sp.md)
          .child(dayHead(t, "mp-pa-pin", dayLabel(topDay), perDay.get(topDay) ?? 0))))
        .child(div().absolute().top(2).bottom(2).right(0).w(6).child(Scrollbar.vertical("mp-pa-list").mode("scrolling").size_full())))))
    .child(h_flex().gap(T.sp.lg).items_center().text_size(T.text.xs).text_color(t.dim)
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "J")).child(kbd(t, "K")).child("move"))
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "↵")).child("open task"))
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "1-6")).child("filter")));
}

// Toolbar of the full view: title, count, Runs | Steps, the agent picker (and the step filters, added by the caller).
function toolbar(ws, t, p, mode, count, all, agent) {
  const seg = h_flex().flex_none().p(T.sp.xxs).gap(T.sp.xxs).rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
    .children([["runs", "Runs"], ["steps", "Steps"]].map(([k, l]) => h_flex().id(`mp-pa-m-${k}`).h(22).px(T.sp.md).rounded(T.r.chip).items_center().cursor_pointer()
      .text_size(T.text.sm).font_medium().bg(mode === k ? t.surface : clear).text_color(mode === k ? t.foreground : t.muted)
      .on_click((_e, cx) => { ws.paMode = k; if (k === "runs") ws.paRun = null; cx.notify(); }).child(l)));
  return h_flex().gap(T.sp.md).items_center()
    .child(div().text_size(T.text.lg).font_semibold().child("Activity"))
    .child(div().text_size(T.text.sm).text_color(t.dim).child(!all.length && (unread(ws, p) || activityError()) ? "" : count)) // no "0 runs" before they are read, or after a read that failed
    .child(div().flex_1())
    .child(seg)
    .child(agentPicker(ws, t, p, all, agent, "mp-pa"));
}

// Runs grouped by the day they ended (newest first), "Show more" pages of 40.
function runsView(ws, t, p, agent) {
  const all = projectRuns(ws, p, null);
  const runs = agent ? all.filter((r) => (r.names ?? [r.a]).some((n) => String(n).toLowerCase() === String(agent).toLowerCase())) : all;
  const shown = runs.slice(0, ws.paRunsN ?? RUNS_PAGE);
  askTickets(p, shown);
  const groups = [];
  for (const r of shown) { const d = dayOf(r.last); if (groups[groups.length - 1]?.day !== d) groups.push({ day: d, runs: [] }); groups[groups.length - 1].runs.push(r); }
  const err = activityError();
  const steps = runs.reduce((n, r) => n + r.steps.length, 0);
  return v_flex().gap(T.sp.md)
    .child(toolbar(ws, t, p, "runs", `${runs.length} run${runs.length === 1 ? "" : "s"} · ${steps} steps`, all, agent))
    .when(runs.length === 0, (el) => el.child(card(t, "mp-pa-runs-empty").child(agent
      ? emptyLine(t, "mp-pa-empty", unread(ws, p) ?? `No runs of ${who(agent)} yet.`, ["Show all agents", () => { ws.paAgent = null; }])
      : noneLine(t, "mp-pa-empty", ws, p, err))))
    .children(groups.map((g) => v_flex().gap(T.sp.xs)
      .child(h_flex().h(T.h.rowDense).px(T.sp.xs).gap(T.sp.md).items_center()
        .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(dayLabel(g.day)))
        .child(div().text_size(T.text.xs).text_color(t.dim).child(`${g.runs.length} run${g.runs.length === 1 ? "" : "s"}`)))
      .child(card(t, `mp-pa-day-${g.day}`).p(T.sp.xs).children(runList(ws, t, p, g.runs, { showAgent: !agent, idp: "mp-pa-run" })))))
    .when(runs.length > shown.length, (el) => el.child(h_flex().id("mp-pa-runs-more").h(T.h.btnSm).items_center().justify_center().rounded(T.r.ctrl).cursor_pointer()
      .border_1().border_color(t.border).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { ws.paRunsN = (ws.paRunsN ?? RUNS_PAGE) + RUNS_PAGE; cx.notify(); })
      .child(div().text_size(T.text.xs).text_color(t.accent).child(`Show ${Math.min(RUNS_PAGE, runs.length - shown.length)} more of ${runs.length - shown.length}`))))
    .child(h_flex().gap(T.sp.lg).items_center().text_size(T.text.xs).text_color(t.dim)
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "J")).child(kbd(t, "K")).child("move"))
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "↵")).child("expand")));
}

// Polled by the Workspace (250 ms) while the view is open: re-render when the list scrolled into another day.
export const pinnedStale = () => S.shown !== S.topDay;

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectactivity.js";
import { registerMod } from "./modreg.js";
registerMod("projectactivity", SELF_MOD);
