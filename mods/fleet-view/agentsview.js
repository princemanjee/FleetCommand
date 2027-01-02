// Project "Agents" tab: a dense, sortable table of every agent (Linear / GitHub list density) with row
// selection and a slim bulk bar (Start, Stop, Restart, Set risk, Auto-restart). Overview shows only a
// compact summary that links here. State lives on the Workspace (ws.ag*): sort, selection per project.
// Keyboard (workspace.js navMark): j/k move, Space / x select, Enter opens the agent, → its actions,
// 1-9 sort by that column (again: reverse), a selects all / none.
import { T } from "./tokens.js";
import { countsOf, countsText, wordRank } from "./crew.js";
import { div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { run, shared, setShared } from "herdr";
import { cardHead, relShort, exactTime, kbd, emptyLine } from "./ide.js";
import {
  liveAgent, currentTask, nextTask, taskWithId, startAgent, agentAvatar, iconEl, button, card, clear, demo, hp, toast, openTab, fmtTok,
  ENGINES, statusColor, OK, WARN, BAD, INFO, popFocus, restoreFocus, leadOf,
  isEngineProject, engineRefusal, stopAgentTerminal, stopTree, stopTreeSaid, stopNote, stopNoteShown, fmRefresh,
  sendStartRequest, stateText, wordOf, wordText, seenText, groupText, awayLine,
  agentMachine, machineChip, agentTags, tagChips, toolName, arr, TASK_EN, isLocalFleet,
 hereFleetName, agentsOf, crewOfProject, crewLive, showAgentTerminal, offText, offTextOf, machineShort, everyPageRead } from "./lib.js";
import { readState, stateText as readText } from "./readstate.js";
import { openForm, RISKS, riskOf } from "./form.js";
import { agentsThatRan, noneRunningText } from "./projectactivity.js";
import { actCurrent, actTokens } from "./activity.js";
import { KIND, isFirstMate, namesOfAgent, stepsOf, shownTags } from "./activityview.js";
import { lastLineFrom } from "./counts.js";
import { markManualStop, resetRestarts } from "./supervisor.js";
import { openAgentPage } from "./toolbar.js";

const sum4 = (v) => (v ? v[0] + v[1] + v[2] + v[3] : 0);

// The machines an agent's row counts. A running terminal is on one machine whatever the spacedock lists (plan task
// 159); with no machine recorded it is still on one (P8.SS1.SH1.T48: the PC's workers read "all 0").
export function agentMachines(a, p) {
  const own = arr(a.machines);
  if (a.term) return { machines: own.length ? own : [a.machine ?? a.term.machine ?? hereFleetName() ?? "this machine"], allMachines: false };
  if (own.length) return { machines: own.filter((m) => arr(p.machines).includes(m)), allMachines: false };
  if (arr(p.machines).length) return { machines: arr(p.machines), allMachines: true };
  // No list on the agent or its spacedock: it runs on its fleet's machine (the Mac's workers, seen from the PC,
  // still read "all 0" after the first fix).
  return { machines: [a.machine ?? (isLocalFleet(p.fleet) ? hereFleetName() ?? "this machine" : String(p.fleet))], allMachines: false };
}
const linkedTask = (p, a) => (a?.task != null ? taskWithId(p.tasks, a.task) : null);
// One row of data per agent (everything the table shows and sorts by).
export function agentFacts(ws, p, a, live = liveAgent(p, a.name)) {
  const cur = currentTask(p, a.name);
  const names = namesOfAgent(a);
  const now = live ? names.map((n) => actCurrent(p.slug, n)).find(Boolean) : null;
  const items = stepsOf(p.slug, a);
  // The newest thing known of it: a step in this computer's session logs, or a line it wrote.
  const said = names.map((n) => lastLineFrom(ws.events, n)).filter(Boolean)
    .map((e) => ({ t: new Date(e.ts).getTime() || 0, text: String(e.text ?? "").replace(/\s+/g, " ") }));
  const last = [...said, ...(items[0] ? [{ t: items[0].t, text: items[0].l }] : [])].sort((x, y) => y.t - x.t)[0] ?? null;
  const linked = linkedTask(p, a), next = cur || linked ? null : nextTask(p, a.name);
  const lastT = last?.t ?? 0;
  const tk = actTokens(p.slug, a.name);
  // Model: what dispatch recorded first (right for remote agents too), else the newest session's or most used one.
  const tags = agentTags(a, live);
  const model = tags?.model && tags.model !== "default model" ? tags.model : "";
  // A running terminal is on one machine whatever the spacedock lists (plan task 159).
  const { machines, allMachines } = agentMachines(a, p);
  // What the Commander last said with `fleetctl report` (task P30.SS1.SH1.T70), from its terminal row.
  const rep = a.term?.report ?? a.report; // the live store's row carries its own
  return {
    report: rep ? [rep.state, rep.line].filter(Boolean).join(" · ") : "", reported: rep?.state ?? "",
    a, live, cur, now: now && !now.done ? now : null, last, lastT, model, risk: riskOf(a),
    engine: tags?.harness ?? (a.term ? toolName(a.term.app ?? a.class) : ENGINES[a.app]?.name ?? (a.herdr ? a.role || a.app : "Claude Code")),
    status: stateText(p, a, live), word: wordOf(p, a, live),
    statusRank: live ? wordRank(wordOf(p, a, live)) : wordRank("ended"),
    tok7: sum4(tk.d7), machines, allMachines,
    // A dispatched Commander's Task is the one its terminal names (fleet.task), whatever its status (plan task 156).
    task: cur ? `#${cur.id} ${cur.title}` : linked ? `#${linked.id} ${linked.title} · ${TASK_EN[linked.status] ?? linked.status}` : next ? `Next: #${next.id} ${next.title}` : "",
  };
}

// Machine access entries for an agent page. A FleetCommand spacedock carries p.machines = [] even though it lives
// on its fleet's machine and its agents run on a real machine; derive the access map from the fleet's machines so
// the agent page never says "Machines: None" / "This project has no machines yet" (P1.SS2.SH1.T18).
// Saves a spacedock agent's Machine access: `agent set <name> --machines … --sudo …`. An agent the roster does not
// have yet (a live terminal only) is joined with that access instead, so the first switch click keeps it and the
// switches show its real access after (task P4.SS1.SH1.T6). `args` is { p, machines, sudo }.
export async function saveAgentAccess(name, args, hpFn = hp) {
  const r = await hpFn(["agent", "set", name], args);
  if (r.ok || !/no agent named/i.test(String(r.err ?? ""))) return r;
  return hpFn(["agent", "join", name], args);
}

// The scripted flip waiting for this agent's page, taken once. Shared state outlives a mod reload and an app restart,
// so it is cleared as it is read, and one left behind is not run: a view made later flipped the switch again by itself
// (task P10.SS1.SH1.T77). A fresh one for another agent stays for that agent's page.
const ACCESS_CMD_MS = 60000; // as before this task: the agent page can take a while to have its data
export function takeAccessCommand(slug, agent, now = Date.now()) {
  const ac = shared("mp.accessCmd");
  if (!ac) return null;
  const fresh = now - Number(ac.at) < ACCESS_CMD_MS;
  if (fresh && (ac.slug !== slug || ac.agent !== agent)) return null;
  setShared("mp.accessCmd", null);
  return fresh ? ac : null;
}

// A scripted switch flip (palette `access-flip:<spacedock>/<agent>/<machine>[/sudo]`): changes `access` as a click on
// that switch does and returns true, or false when the page has no row for that machine.
export function flipAccess(access, machine, kind = "on") {
  const x = access?.[machine];
  if (!x) return false;
  if (kind === "sudo") { x.sudo = !x.sudo; if (x.sudo) x.on = true; }
  else { x.on = !x.on; if (!x.on) x.sudo = false; }
  return true;
}

export function agentMachineAccess(p, a, live, allMachines = []) {
  const all = !(a?.machines ?? []).length;
  const pm = arr(p?.machines);
  const ms = arr(allMachines);
  // The First Mate commands every machine of the fleet, not only its spacedock's (ticket D2). Its terminal row names the one
  // machine it runs on, which is no list of what it may use; a roster row's own list is.
  if (isFirstMate(a) && (a.firstMate || a.term || live?.address)) {
    return Object.fromEntries(ms.map((m) => [m.name, { on: Boolean(a.term) || all || a.machines.includes(m.name), sudo: arr(a.sudo).includes(m.name) }]));
  }
  if (p?.loose) {
    const names = ms.map((m) => m.name);
    const runM = agentMachine(p, a, live);
    return Object.fromEntries(names.map((m) => [m, { on: pm.includes(m) || (!pm.length && runM === m), sudo: arr(a?.sudo).includes(m) }]));
  }
  if (pm.length) {
    return Object.fromEntries(pm.map((m) => [m, { on: all || arr(a?.machines).includes(m), sudo: arr(a?.sudo).includes(m) }]));
  }
  if (!p?.herdr && !p?.fm) {
    const home = isLocalFleet(p?.fleet) ? ms.find((m) => m.here)?.name : p?.fleet;
    const runM = agentMachine(p, a, live) ?? home;
    const names = [home, ...ms.map((m) => m.name).filter((n) => n !== home)].filter(Boolean);
    return Object.fromEntries(names.map((m) => [m, { on: Boolean(runM && m === runM), sudo: arr(a?.sudo).includes(m) }]));
  }
  return {};
}

// The Report column sorts what asks for someone first.
const REPORT_RANK = { blocked: 0, failed: 1, "needs-decision": 2, unknown: 3, paused: 4, working: 5, resolved: 6, done: 7 };
const REPORT_COLOR = { blocked: BAD, failed: BAD, "needs-decision": WARN, unknown: WARN, paused: WARN, working: INFO, resolved: INFO, done: OK };
// [key, label, width ("grow" = flexible), right-aligned, sort value, minimum view width to show]
const COLS = [
  ["name", "Name", 230, false, (f) => f.a.name.toLowerCase(), 0],
  ["status", "Status", 150, false, (f) => f.statusRank, 0],
  // Below 1090 there is no room for it beside the task (task P30.SS1.SH1.T70).
  ["report", "Report", 210, false, (f) => (f.reported ? REPORT_RANK[f.reported] ?? 8 : 9), 1090],
  ["engine", "Engine / model", 150, false, (f) => `${f.engine} ${f.model}`.toLowerCase(), 1420],
  ["risk", "Risk", 84, false, (f) => RISKS.findIndex((r) => r[0] === f.risk), 760],
  ["task", "Current task", "grow", false, (f) => (f.cur ? `0${f.task}` : f.task ? `1${f.task}` : "2").toLowerCase(), 0],
  ["active", "Last active", 76, true, (f) => -(f.live?.status === "working" ? Date.now() : f.lastT), 880],
  ["tok7", "Tokens 7d", 72, true, (f) => -f.tok7, 680],
  ["machines", "Machines", 64, true, (f) => -f.machines.length, 1120],
];
const visibleCols = (W) => COLS.filter((c) => W >= c[5]);

export function sortAgents(ws, p, facts) {
  const s = ws.agSort ?? { key: "status", dir: 1 };
  const col = COLS.find((c) => c[0] === s.key) ?? COLS[1];
  const v = col[4];
  return [...facts].sort((x, y) => {
    const a = v(x), b = v(y);
    const c = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
    return (c || x.a.name.localeCompare(y.a.name)) * s.dir;
  });
}
function setSort(ws, key) {
  const s = ws.agSort ?? { key: "status", dir: 1 };
  ws.agSort = s.key === key ? { key, dir: -s.dir } : { key, dir: 1 };
}

// Selection (names) of this project's table.
function selOf(ws, p) {
  if (ws.agSelFor !== p.slug) { ws.agSelFor = p.slug; ws.agSel = new Set(); }
  for (const n of [...ws.agSel]) if (!p.agents.some((a) => a.name === n)) ws.agSel.delete(n);
  return ws.agSel;
}

function checkbox(t, id, on, mixed, onToggle) {
  return h_flex().id(id).flex_none().size(14).rounded(T.r.chip).items_center().justify_center().cursor_pointer()
    .border_1().border_color(on || mixed ? t.accent : t.input).bg(on || mixed ? t.accent : clear)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onToggle(cx); cx.notify(); })
    .when(on, (el) => el.child(iconEl("check", t.accent_foreground, 10)))
    .when(!on && mixed, (el) => el.child(div().w(8).h(2).rounded_full().bg(t.accent_foreground)));
}

// ------------------------------------------------------------ bulk actions
async function bulk(ws, cx, p, names, what, val) {
  const list = p.agents.filter((a) => names.includes(a.name));
  if (!list.length) return;
  const label = { start: "Started", stop: "Stopped", restart: "Restarted", risk: "Risk set", auto: "Auto-restart" }[what];
  if (demo()) { toast(`${label}: ${list.length} agent${list.length === 1 ? "" : "s"}`, "Demo mode: nothing was changed.", "success"); return; }
  if (!isEngineProject(p)) {
    if (what === "start" && p.fm) {
      let n = 0, waiting = 0;
      const errs = [];
      for (const a of list) {
        if (liveAgent(p, a.name)) continue;
        const r = await sendStartRequest(p, a, "bulk Start on the Agents page");
        if (r.ok) n++; else if (r.pending) waiting++; else errs.push(`${a.name}: ${r.err}`);
      }
      if (errs.length) toast(`Sent ${n} start request${n === 1 ? "" : "s"}, ${errs.length} failed`, errs.join("\n"), "error");
      else toast(n ? `Start request${n === 1 ? "" : "s"} sent to firstmate: ${n}` : "No start request sent", n ? `Nothing is started yet: firstmate reads the requests and starts the workers.${waiting ? ` ${waiting} already had one waiting.` : ""}`
        : waiting ? `${waiting} already had a request waiting for firstmate.` : "All of them are running.", n ? "success" : "info");
      ws.reload(cx);
      return;
    }
    if (what !== "stop") { toast(`${label === "Started" ? "Start" : label === "Restarted" ? "Restart" : label}: not available here`, engineRefusal(p, p.name), "info"); return; }
    const errs = [];
    let n = 0;
    for (const a of list) {
      const live = liveAgent(p, a.name);
      if (!live) continue;
      const err = await stopAgentTerminal(p, a.name, live);
      if (err) errs.push(`${a.name}: ${err}`); else n++;
    }
    fmRefresh();
    if (errs.length) toast(`Stopped ${n}, ${errs.length} failed`, errs.join("\n"), "error");
    else if (!n || !stopNoteShown(p)) toast(n ? `Stopped ${n} agent${n === 1 ? "" : "s"}` : "Nothing to stop", n ? "" : "None of them is running.", n ? "success" : "info");
    ws.reload(cx);
    return;
  }
  let bad = 0;
  for (const a of list) {
    const live = liveAgent(p, a.name);
    if (what === "start" && !live) { resetRestarts(p.slug, a.name); startAgent(p, a); }
    else if (what === "stop" && live) { markManualStop(p.slug, a.name); stopTreeSaid(live.address, a.name, p); }
    else if (what === "restart") {
      // The start waits for the stop: it ends the old program and all it started (ticket W5).
      if (live) { markManualStop(p.slug, a.name); await stopTreeSaid(live.address, a.name); }
      cx.timer.after(live ? 500 : 0, () => { resetRestarts(p.slug, a.name); startAgent(p, a); });
    } else if (what === "risk" || what === "auto") {
      const r = await hp(["agent", "set", a.name], { p: p.slug, ...(what === "risk" ? { risk: val } : { autorestart: val ? "on" : "off" }) });
      if (!r.ok) bad++;
      else if (what === "risk") a.risk = val; else a.autorestart = val;
    }
  }
  if (bad) toast(`${bad} of ${list.length} not changed`, "fleetctl agent set failed; see fleetctl agent list.", "error");
  else toast(`${label}${what === "risk" ? `: ${RISKS.find((r) => r[0] === val)?.[1]}` : what === "auto" ? (val ? " on" : " off") : ""}`, `${list.length} agent${list.length === 1 ? "" : "s"}`, "success");
  ws.reload(cx);
}

function bulkBar(ws, t, p, sel) {
  const names = [...sel];
  const n = names.length;
  const go = (what, val) => (_e, cx) => { ws.agMenu = null; restoreFocus("ag-menu"); cx.spawn(async (cx) => bulk(ws, cx, p, names, what, val)); cx.notify(); };
  const menu = (k, label, items) => Popover.new(`mp-agb-dd-${k}`).anchor("top_left").open(ws.agMenu === k)
    .on_open_change((o, cx) => { ws.agMenu = o ? k : null; popFocus(o, "ag-menu"); cx.notify(); })
    .trigger(h_flex().id(`mp-agb-${k}`).flex_none().h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
      .text_size(T.text.sm).font_medium().text_color(t.foreground).hover((s) => s.bg(t.hover))
      .child(label).child(iconEl("chevron-right", t.dim, 11)))
    .content(v_flex().w(220).py(T.sp.xs).mt(T.sp.xs).rounded(T.r.panel).bg(t.popover).border_1().border_color(t.border).shadow_md()
      .children(items.map((it) => h_flex().id(`mp-agb-${k}-${it.key}`).h(T.h.rowDense).mx(T.sp.xs).px(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
        .text_size(T.text.sm).hover((s) => s.bg(t.hover)).on_click(it.go)
        // The label never shrinks; a long hint ("restart while work is open") is cut instead (it hid "On").
        .child(it.lead ?? div().w(0)).child(div().flex_none().child(it.label))
        .when(Boolean(it.sub), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(it.sub))))));
  const act = (k, label, icon, fn) => h_flex().id(`mp-agb-${k}`).flex_none().h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
    .text_size(T.text.sm).font_medium().text_color(t.foreground).hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(fn)
    .child(iconEl(icon, t.muted, 12)).child(label);
  const sep = () => div().flex_none().w(1).h(14).bg(t.border);
  return h_flex().id("mp-agb").h(T.h.row).px(T.sp.md).gap(T.sp.xs).items_center().rounded(T.r.ctrl).bg(t.raised).border_1().border_color(t.border)
    .child(div().flex_none().pr(T.sp.md).text_size(T.text.sm).font_medium().child(`${n} selected`))
    .child(sep())
    .child(act("start", "Start", "play", go("start")))
    .child(act("stop", "Stop", "square", go("stop")))
    .child(act("restart", "Restart", "loop", go("restart")))
    .child(sep())
    .child(menu("risk", "Set risk", RISKS.map(([val, short, _full, color]) => ({ key: val, label: short, sub: "", lead: div().size(T.dot).rounded_full().bg(color), go: go("risk", val) }))))
    .child(menu("auto", "Auto-restart", [{ key: "on", label: "On", sub: "restart while work is open", go: go("auto", true) }, { key: "off", label: "Off", go: go("auto", false) }]))
    .child(div().flex_1())
    .child(h_flex().id("mp-agb-clear").flex_none().h(T.h.btnSm).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
      .text_size(T.text.xs).text_color(t.muted).hover((s) => s.text_color(t.foreground))
      .on_click((_e, cx) => { sel.clear(); cx.notify(); }).child("Clear").child(kbd(t, "Esc")));
}

/**
 * Task P30.SS1.SH1.T63: a project's agents as its pages list them, on every machine that holds a copy of it: { on, asleep,
 * away, working }, facts of the crew (crew.js) and of those started by hand; `f.p` is the copy an agent is in, `f.own` whether it is `p`.
 */
// `brief`: without the ended ones and those last seen long ago, for a place that lists neither (the Overview's card worked out
// every agent the project ever had, hundreds of them, at every draw: task P30.SS1.SH1.T98).
export function projectAgents(ws, p, { brief = false } = {}) {
  const crew = crewOfProject(p);
  const mine = new Map(agentsOf(p).map((a) => [a.name, a]));
  const factOf = (r, live) => {
    const own = r.p?.slug === p.slug && mine.has(r.a.name);
    const q = own ? p : r.p, a = own ? mine.get(r.a.name) : r.a;
    if (own) mine.delete(r.a.name);
    return { ...agentFacts(ws, q, a, live), p: q, own, listed: r.listed !== false };
  };
  const on = crew.running.map((r) => ({ ...factOf(r, crewLive(r)), works: r.state === "working", word: r.word, status: wordText(r.word), statusRank: wordRank(r.word) }));
  const asleep = crew.asleep.map((r) => ({ ...factOf(r, null), status: offText(r) }));
  if (brief) for (const r of [...crew.ended, ...crew.away.filter((m) => m.old).flatMap((m) => m.rows)]) if (r.p?.slug === p.slug) mine.delete(r.a.name);
  const ended = (brief ? [] : crew.ended).map((r) => ({ ...factOf(r, null), word: r.word, status: offText(r) }));
  // One whose last live sign is old keeps its row, with what it was last seen doing: it is counted nowhere.
  const seen = brief ? [] : crew.away.filter((m) => m.old).flatMap((m) => m.rows).map((r) => ({ ...factOf(r, null), status: wordText(seenText(r)) }));
  // The ones of a machine not heard from: nothing says whether they run, so they are named with the machine and nowhere else.
  const away = crew.away.filter((m) => !m.old && m.rows.length);
  for (const m of away) for (const r of m.rows) if (r.p?.slug === p.slug) mine.delete(r.a.name);
  // `over`: how many ended, also for the short list that names none of them (the Overview said "No agents yet" beside three that ran).
  let over = crew.ended.length;
  for (const a of mine.values()) {
    if (!a.asleep && !liveAgent(p, a.name)) { over++; if (brief) continue; }
    const f = { ...agentFacts(ws, p, a), p, own: true, listed: true };
    if (f.live) on.push({ ...f, works: false }); // started by hand, or known to this page alone
    // One the crew does not count as asleep (its Task is done) is in no list here either: this page said 27, the others 9.
    else if (!a.asleep) ended.push({ ...f, status: offTextOf(a) });
  }
  return { on, seen, asleep, ended, away, working: crew.working.length, over, counts: countsOf(crew.running, crew.asleep.length) };
}

/** What stands where no agent is listed: "none" only once the crew was read (readstate.js, task P30.SS2.SH2.T1). */
const noAgentsText = (none) => readText(readState({ done: everyPageRead(), n: 0 }), { what: "the agents", none });

// ------------------------------------------------------------ the tab
export function agentsTab(ws, t, p) {
  const sel = selOf(ws, p);
  const W = ws.width;
  const cols = visibleCols(W);
  const A = projectAgents(ws, p);
  const every = sortAgents(ws, p, A.on), slept = sortAgents(ws, p, A.asleep), over = sortAgents(ws, p, A.ended);
  const done = every.filter((f) => f.word === "finished"), busy = every.filter((f) => f.word !== "finished");
  const agents = [...every, ...A.seen, ...slept, ...over];
  const facts = agents.filter((f) => f.own); // the ones a selection can act on: this copy's
  const s = ws.agSort ?? { key: "status", dir: 1 };
  const all = facts.length > 0 && facts.every((f) => sel.has(f.a.name));
  const some = facts.some((f) => sel.has(f.a.name));
  ws.navKeys = {
    a: () => { if (all) sel.clear(); else for (const f of facts) sel.add(f.a.name); },
    ...Object.fromEntries(cols.map((c, i) => [String(i + 1), () => setSort(ws, c[0])])),
  };
  if (sel.size) ws.navEsc = () => sel.clear();
  const toggle = (name) => { if (sel.has(name)) sel.delete(name); else sel.add(name); };
  const cellW = (el, c) => (c[2] === "grow" ? el.flex_1().min_w(80) : el.flex_none().w(c[2]));
  const head = h_flex().id("mp-agt-head").h(T.h.rowDense).pl(T.sp.lg).pr(T.sp.lg).gap(T.sp.lg).items_center().border_b_1().border_color(t.border)
    .child(checkbox(t, "mp-agt-all", all, some && !all, () => { if (all) sel.clear(); else for (const f of facts) sel.add(f.a.name); }))
    .children(cols.map((c, i) => cellW(h_flex().id(`mp-agt-h-${c[0]}`).gap(T.sp.xs).items_center().min_w(0).cursor_pointer()
      .when(c[3], (el) => el.justify_end())
      .tooltip(`Sort by ${c[1].toLowerCase()} (${i + 1})`)
      .on_click((_e, cx) => { setSort(ws, c[0]); cx.notify(); })
      .child(div().min_w(0).truncate().text_size(T.text.xs).font_medium().text_color(s.key === c[0] ? t.foreground : t.dim).hover((x) => x.text_color(t.foreground)).child(c[1]))
      .when(s.key === c[0], (el) => el.child(iconEl(s.dir > 0 ? "chevron-up" : "chevron-down", t.muted, 10))), c)));
  const rowsOf = (l) => l.map((f) => row(ws, t, f.p, f, cols, f.own && sel.has(f.a.name), f.own ? () => toggle(f.a.name) : null));
  // The ones that sleep, and the ones that ended: closed until opened. The ended ones are in no count, so theirs has no number.
  const group = (key, id, label, l, n) => (!l.length ? [] : [h_flex().id(id).h(T.h.rowDense).px(T.sp.lg).gap(T.sp.sm).items_center().cursor_pointer().hover((x) => x.bg(t.hover))
    .on_click((_e, cx) => { ws[key] = !ws[key]; cx.notify(); })
    .child(iconEl(ws[key] ? "chevron-down" : "chevron-right", t.dim, 12))
    .child(div().text_size(T.text.sm).font_medium().text_color(t.muted).child(label))
    .when(n != null, (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(String(n)))), ...(ws[key] ? rowsOf(l) : [])]);
  return v_flex().gap(T.sp.md)
    .child(h_flex().gap(T.sp.md).items_center()
      .child(div().text_size(T.text.lg).font_semibold().child(`Agents in ${p.name}`))
      .child(div().text_size(T.text.sm).text_color(t.dim).child(!agents.length && !everyPageRead() ? "reading" : countsText(A.counts)))
      .when(Boolean(stopNote(p)), (el) => el.child(div().id("mp-agt-stopped").min_w(0).truncate().text_size(T.text.sm).text_color(t.muted).child(stopNote(p))))
      .child(div().flex_1())
      .child(button(t, "mp-agt-add", "Add Agent", () => openForm("agent-new", { project: p.slug }), { small: true, ghost: true, iconName: "plus" })))
    .when(sel.size > 0, (el) => el.child(bulkBar(ws, t, p, sel)))
    .child(card(t, "mp-agt").overflow_hidden()
      .when(agents.length === 0 && !A.away.length,(el) => el.child(emptyLine(t, "mp-agt-empty", noAgentsText("No agents yet."), ["Add an agent", () => openForm("agent-new", { project: p.slug })])))
      .when(agents.length > 0 || A.away.length > 0, (el) => el.child(head).children(rowsOf(busy)).children(rowsOf(A.seen))
        .children(A.away.map((m) => h_flex().id(`mp-agt-away-${m.machine}`).h(T.h.rowDense).px(T.sp.lg).gap(T.sp.sm).items_center()
          .tooltip(m.rows.map((r) => r.a.name).join(", "))
          .child(iconEl("alert", WARN, 12))
          .child(div().text_size(T.text.sm).font_medium().text_color(t.muted).child(machineShort(m.machine)))
          .child(div().text_size(T.text.xs).text_color(t.dim).child(`${awayLine(m)} · ${m.rows.length} agent${m.rows.length === 1 ? "" : "s"} not counted`))))
        .children(group("agFinished", "mp-agt-finished", "Finished", done, done.length))
        .children(group("agAsleep", "mp-agt-asleep", "Asleep", slept, slept.length))
        .children(group("agEnded", "mp-agt-ended", groupText(over), over))))
    .child(h_flex().gap(T.sp.lg).items_center().text_size(T.text.xs).text_color(t.dim)
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "Space")).child("select"))
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "↵")).child("open"))
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "→")).child("actions"))
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "1-9")).child("sort"))
      .child(h_flex().gap(T.sp.xs).items_center().child(kbd(t, "A")).child("select all")));
}

// The report's dot and words, whole: a long line wraps and the row grows. Nothing where the agent has made none.
const reportLine = (t, f) => h_flex().gap(T.sp.sm).items_center().min_w(0)
  .when(Boolean(f.report), (el) => el.child(div().flex_none().size(T.dot).rounded_full().bg(REPORT_COLOR[f.reported] ?? INFO)))
  .child(div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(t.foreground).child(f.report));

// The current task's text wraps and its row grows: it is read whole without pointing (task P30.SS2.SH3.T3).
export const taskText = (t, f, text) => div().flex_1().min_w(0).whitespace_normal().text_size(T.text.sm).text_color(f.cur ? t.foreground : t.dim).child(text);

function row(ws, t, p, f, cols, on, toggle) {
  const a = f.a;
  const id = f.own === false ? `${p.slug}-${a.name}` : a.name;
  const open = () => (f.listed === false ? showAgentTerminal(p, a.name, f.live) : openAgentPage(p.slug, a.name, "projects"));
  const r = RISKS.find((x) => x[0] === f.risk);
  const cellOf = (c) => {
    switch (c[0]) {
      // Two lines: the name keeps the column's width, its machine, harness and model tags sit under it.
      case "name": return h_flex().gap(T.sp.md).items_center().min_w(0)
        .child(agentAvatar(t, a.name, f.live, 18, p.slug))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().gap(T.sp.md).items_center().min_w(0)
        .child(div().flex_shrink_1().min_w(0).whitespace_normal().text_size(T.text.sm).font_medium().child(a.name))
        .when(Boolean(a.outside), (el) => el.child(div().id(`mp-agt-out-${a.name}`).flex_none().px(4).rounded(3).border_1().border_color(t.border).text_size(T.text.xs).text_color(t.dim).child("outside").tooltip("Launched outside FleetCommand")))
        .when(a.name === leadOf(p), (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child("lead"))))
          .child(h_flex().gap(3).items_center().min_w(0).overflow_hidden()
            .child(machineChip(t, agentMachine(p, a, f.live)))
            .child(tagChips(t, shownTags(p.slug, a, f.live)))));
      case "status": return h_flex().gap(T.sp.sm).items_center().min_w(0)
        .child(div().flex_none().size(T.dot).rounded_full().bg(f.live ? statusColor(t, f.live.status) : t.dim))
        .child(div().min_w(0).truncate().text_size(T.text.sm).text_color(f.live ? t.foreground : t.muted).child(f.status));
      case "report": return reportLine(t, f);
      case "engine": return div().min_w(0).truncate().text_size(T.text.sm).text_color(t.muted).child(f.model ? `${f.engine} · ${f.model}` : f.engine);
      case "risk": return div().min_w(0).truncate().text_size(T.text.sm).text_color(f.risk === "balanced" ? t.muted : r[3]).child(r[1]);
      case "task": {
        const k = f.now ? KIND[f.now.kind] ?? KIND.tool : null;
        const line = h_flex().gap(T.sp.sm).items_center().min_w(0)
          .when(Boolean(k), (el) => el.child(iconEl(k[0], k[1], 12)))
          .when(f.cur?.status === "blocked", (el) => el.child(div().flex_none().size(T.dot).rounded_full().bg(BAD)))
          .child(taskText(t, f, f.now ? `${f.now.text}${f.cur ? ` · #${f.cur.id}` : ""}` : f.task || a.term?.msg || "No task"));
        // Too narrow for the Report column: the report stands under the task (task P30.SS1.SH1.T70).
        if (!f.report || cols.some((x) => x[0] === "report")) return line;
        return v_flex().min_w(0).gap(1).child(line).child(reportLine(t, f));
      }
      case "active": return div().min_w(0).truncate().text_size(T.text.sm).text_color(t.muted)
        .child(f.live?.status === "working" ? "now" : f.lastT ? relShort(f.lastT) : "");
      case "tok7": return div().min_w(0).truncate().text_size(T.text.sm).text_color(t.foreground).child(f.tok7 ? fmtTok(f.tok7) : "");
      case "machines": return div().min_w(0).truncate().text_size(T.text.sm).text_color(t.muted).child(f.allMachines ? `all ${f.machines.length}` : String(f.machines.length));
    }
    return div();
  };
  const tip = (c) => c[0] === "status" ? f.status :c[0] === "task" ? (f.now ? f.now.text : f.task) :c[0] === "active" ? (f.lastT ? exactTime(f.lastT) : "No activity recorded")
    : c[0] === "machines" ? (f.machines.length ? f.machines.join(", ") : "No machines") : c[0] === "risk" ? r[2] : c[0] === "engine" ? `${f.engine}${f.model ? " · " + f.model : ""}` : null;
  const el = h_flex().id(`mp-agt-r-${id}`).min_h(T.h.rowTall).py(T.sp.xs).pl(T.sp.lg).pr(T.sp.lg).gap(T.sp.lg).items_center().border_b_1().border_color(t.border).cursor_pointer()
    .when(on, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
    .on_click((_e, cx) => { open(); cx.notify(); })
    // Another machine's copy: its page opens, and it is not acted on in bulk from here.
    .child(toggle ? checkbox(t, `mp-agt-c-${a.name}`, on, false, toggle) : div().flex_none().size(14))
    .children(cols.map((c) => {
      let x = cellOf(c);
      x = c[2] === "grow" ? x.flex_1().min_w(80) : x.flex_none().w(c[2]);
      if (c[3]) x = x.text_right().justify_end();
      const tp = tip(c);
      return tp ? h_flex().id(`mp-agt-${c[0]}-${id}`).min_w(0).when(c[2] === "grow", (e) => e.flex_1()).when(c[2] !== "grow", (e) => e.flex_none()).when(c[3], (e) => e.justify_end()).tooltip(tp).child(x) : x;
    }));
  return ws.navMark(el, {
    key: `a:${id}`, open, ref: { kind: "agent", slug: p.slug, name: a.name },
    keys: toggle ? { space: toggle, x: toggle } : {},
  });
}

// ------------------------------------------------------------ overview summary
export function agentsSummary(ws, t, p) {
  const A = projectAgents(ws, p, { brief: true });
  const agents = [...A.on, ...A.asleep], facts = A.on;
  // An agent that is only in the record still ran: the Activity card under this one lists its run (task P30.SS2.SH4.T6).
  const over = agents.length ? 0 : Math.max(A.over, agentsThatRan(ws, p).size);
  const by = (k) => (k === "asleep" ? A.asleep.length : k === "working" ? A.working : facts.filter((f) => f.word === k).length);
  const stats = [["working", OK], ["waiting", WARN], ["asks", WARN], ["error", BAD], ["starting", t.dim], ["silent", BAD], ["finished", INFO], ["asleep", t.dim]].map(([k, c]) => [by(k), wordText(k).toLowerCase(), c]).filter(([n]) => n);
  const tok = facts.reduce((s, f) => s + f.tok7, 0);
  const waiting = facts.filter((f) => f.live?.status === "blocked" || f.cur?.status === "blocked").slice(0, 3);
  const open = (_e, cx) => { openTab("agents"); cx?.notify?.(); };
  return card(t, "mp-agents").overflow_hidden()
    // Before the crew was read no nought is said (the rule of mailbox.js).
    .child(cardHead(t, `Agents (${facts.length || everyPageRead() ? facts.length : "–"})`,h_flex().id("mp-ag-open").flex_none().gap(T.sp.xs).items_center().cursor_pointer()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click(open).child(div().text_size(T.text.xs).font_medium().text_color(t.accent).hover((s) => s.opacity(0.8)).child("Open table")).child(iconEl("chevron-right", t.accent, 11))))
    .when(agents.length === 0, (el) => el.child(emptyLine(t, "mp-ag-empty", noAgentsText(noneRunningText(over)), ["Add an agent", () => openForm("agent-new", { project: p.slug })])))
    .when(agents.length > 0, (el) => el
      .child(h_flex().px(T.pad.card).pb(T.sp.md).gap(T.sp.lg).items_center().flex_wrap()
        .children(stats.map(([n, label, c]) => h_flex().gap(T.sp.sm).items_center()
          .child(div().size(T.dot).rounded_full().bg(c)).child(div().text_size(T.text.sm).child(String(n))).child(div().text_size(T.text.xs).text_color(t.muted).child(label))))
        .child(div().flex_1())
        .when(tok > 0, (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(`${fmtTok(tok)} tokens · 7d`))))
      .child(h_flex().px(T.pad.card).pb(waiting.length ? T.sp.sm : T.pad.card).gap(T.sp.xs).flex_wrap()
        .children(sortAgents({ agSort: { key: "status", dir: 1 } }, p, facts).map((f) => ws.navMark(h_flex().id(`mp-ag-chip-${f.p.slug}-${f.a.name}`).h(T.h.btnSm).pl(T.sp.xs).pr(T.sp.md).gap(T.sp.sm).items_center()
          .rounded(T.r.ctrl).border_1().border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover))
          .tooltip(`${f.status}${f.task ? " · " + f.task : ""}`)
          .on_click((_e, cx) => { openAgentPage(f.p.slug, f.a.name, "projects"); cx.notify(); })
          .child(agentAvatar(t, f.a.name, f.live, 16, f.p.slug)).child(div().text_size(T.text.sm).child(f.a.name)).child(machineChip(t, agentMachine(f.p, f.a, f.live))).child(tagChips(t, shownTags(f.p.slug, f.a, f.live, true), { compact: true }))
          .when(f.a.name === leadOf(p), (el) => el.child(div().text_size(T.text.xs).text_color(t.dim).child("lead"))),
        { key: `a:${f.p.slug}:${f.a.name}`, open: () => openAgentPage(f.p.slug, f.a.name, "projects"), ref: { kind: "agent", slug: f.p.slug, name: f.a.name } }))))
      .children(waiting.map((f) => h_flex().id(`mp-ag-wait-${f.a.name}`).h(T.h.rowDense).mx(T.sp.md).px(T.sp.sm).gap(T.sp.md).items_center().rounded(T.r.ctrl)
        .cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { openAgentPage(p.slug, f.a.name, "projects"); cx.notify(); })
        .child(div().flex_none().size(T.dot).rounded_full().bg(f.live?.status === "blocked" ? WARN : BAD))
        .child(div().flex_none().text_size(T.text.sm).font_medium().child(f.a.name))
        .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(t.muted)
          .child(f.live?.status === "blocked" ? "asks a question" : `blocked: ${f.cur.title}${f.cur.blocked_reason ? " — " + f.cur.blocked_reason : ""}`))))
      .when(waiting.length > 0, (e) => e.child(div().h(T.sp.md))));
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./agentsview.js";
import { registerMod } from "./modreg.js";
registerMod("agentsview", SELF_MOD);
