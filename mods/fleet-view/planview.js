// The Plan tab of a project: the plan tree (Planets, Space Stations, Ships, with their tasks and targets), the
// task board and one task's workspace (Chat, Diff, Terminal, Merge), all on the plan store through fleetctl.
// The model and every engine call are in planmodel.js; this file only draws them.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { T } from "./tokens.js";
import { fleetctlFor, demo, button, meter, iconEl, scrollY, toast, liveGet, liveUsable, liveProjectsNow, TASK_EN, TASK_COLOR, PRIO, OK, WARN, BAD, clear } from "./lib.js";
import { emptyLine } from "./ide.js";
import { demoPlanItems } from "./demo.js";
import {
  STATUSES, buildPlanModel, levelNames, labelsFromExport, planListCall, planLabelsCall, treeRows, summaryLine, progressText, boardColumns,
  waitingOn, pathNames, childrenOf, countsOf, chatCall, inboxListCall, messageStateLines, mergeCall, berthListCall, berthDiffCall, agentListCall, berthOf, terminalOf,
  detailRows, workflowViewCall, workflowRows, DELEGATE_CLASSES, delegateCall, agentChip,
} from "./planmodel.js";

const PANEL_TABS = [["detail", "Detail"], ["chat", "Chat"], ["diff", "Diff"], ["terminal", "Terminal"], ["merge", "Merge"]];
const rootOf = (p) => p?.path ?? p?.root ?? p?.repo ?? null;
const hasItems = (p) => Array.isArray(p?.planItems) && p.planItems.length > 0;
// One state per spacedock (plan task 156: one state for every spacedock showed the first one's plan, or its
// error, on all the others).
const state = (host, p) => {
  const all = (host.planStates ??= {});
  return (all[p?.slug ?? ""] ??= { model: null, rows: null, labels: null, loading: false, error: null, open: new Set(), scope: null, sel: null, tab: "chat", panel: {} });
};
// fleetctl for this spacedock's own fleet (a spacedock on the Mac is read there, not on this computer).
const fc = (p, [positional, options], timeout) => fleetctlFor(p?.fleet, positional, options, timeout);

// Read the plan: the rows (the spacedock's snapshot already holds them: no program; else `plan ls --json`) and
// the level names (`plan export`, once per spacedock). A demo spacedock's plan is laid out from its own tasks
// with the default names: its folder is made up, so fleetctl is never run (bug B15).
const labelsOf = (o) => (o && typeof o === "object" && !Array.isArray(o) ? levelNames(o) : null);
// The live values' copy of this spacedock when it holds the plan, else null (task P10.SS1.SH1.T230).
function liveCopy(p) {
  if (!p?.slug || !liveUsable()) return null;
  try {
    const x = liveProjectsNow().find((y) => y.slug === p.slug);
    return hasItems(x) ? x : null;
  } catch {
    return null;
  }
}
export async function loadPlan(p, s = {}) {
  if (demo()) {
    const rows = demoPlanItems(p), labels = levelNames(null);
    return { error: null, model: buildPlanModel(rows, labels), labels, rows };
  }
  // Task P10.SS1.SH1.T230: no items is not "no plan". A project built from live values the store did not send (a window
  // that never finished its first read, or a machine whose tasks it does not read) has planItems []; the page drew
  // "0 Tasks" and an empty tree for every project, on every machine. The plan is read from its copy then.
  // The spacedock open on screen is read from its own fleetctl snapshot (3.5 MB for FleetCommand), which the window may cut
  // off or not have yet; `plan ls` and `plan export` are 3.9 and 3.8 MB more, which it cuts off every time, so the tab
  // stayed on "Reading the plan…". The live values hold the same plan: their copy of this spacedock is used first.
  const lp = liveCopy(p);
  let rows = hasItems(p) ? p.planItems : lp ? lp.planItems : null;
  if (!rows) {
    const r = await fc(p, planListCall(rootOf(p)));
    if (!r.ok) return { error: r.err || "No plan", model: null, labels: s.labels ?? null };
    rows = r.json ?? [];
  }
  // The level names: the live values carry them with the plan (`plan export` is the whole plan, read in full for its
  // labels); else `plan export`.
  let labels = s.labels ?? labelsOf(hasItems(p) ? p.planLabels : null) ?? labelsOf(lp?.planLabels);
  if (!labels) {
    const r = await fc(p, planLabelsCall(rootOf(p)));
    labels = labelsFromExport(r.ok ? r.out : "");
  }
  return { error: null, model: buildPlanModel(rows, labels), labels, rows };
}

/** A plan read still running after this long (ms) is started again (task P10.SS1.SH1.T230): one that runs fleetctl. */
export const READ_AGAIN_MS = 8000;
/** The same for a read from memory (the project's items or the live values'), which takes well under 100 ms. */
export const READ_AGAIN_MEMORY_MS = 1500;
export function reloadPlan(host, p, cx) {
  const s = state(host, p);
  // Task P10.SS1.SH1.T230: a read the window cut off (it lets no job run long: building FleetCommand's 2,300-item plan,
  // about 40 ms, was stopped part way in about one window in three) never ends, so one still running after its limit is
  // given up and started again; a timer draws the tab again then, as nothing else may.
  if (s.loading && Date.now() - (s.loadingAt ?? 0) < (s.loadingLimit ?? READ_AGAIN_MS)) return;
  s.loading = true;
  s.loadingAt = Date.now();
  s.loadingLimit = hasItems(p) || liveCopy(p) ? READ_AGAIN_MEMORY_MS : READ_AGAIN_MS;
  try {
    cx.timer?.after?.(s.loadingLimit + 50, (c) => c?.notify?.());
  } catch {}
  const mine = (s.readNo = (s.readNo ?? 0) + 1);
  cx.spawn(async (cx) => {
    // Task P10.SS1.SH1.T230: the plan draws as soon as it is read; the workflow runs and terminals follow. A read that
    // throws ends as an error line, never as a tab that loads for ever.
    try {
      const r = await loadPlan(p, s);
      if (mine !== s.readNo) return; // a newer read was started meanwhile
      s.error = r.error;
      s.model = r.model;
      s.detailAsked = null;
      s.labels = r.labels;
      s.rows = p?.planItems ?? null;
      if (r.model && s.open.size === 0) for (const e of childrenOf(r.model, null)) s.open.add(e.id);
    } catch (e) {
      if (mine !== s.readNo) return;
      s.error = String(e?.message ?? e).split(/\r?\n/)[0] || "The plan could not be read";
    }
    s.loading = false;
    cx.notify();
    try {
      // Task P21.SS4.SH1.T3: the project's workflow runs, with their phases and calls (none to show in a demo).
      if (!demo()) {
        const w = await fc(p, workflowViewCall(rootOf(p)));
        s.workflows = w.ok && Array.isArray(w.json) ? w.json : [];
      } else s.workflows = [];
      await loadTerminals(p, s);
    } catch {}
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
function treeView(host, t, p, s) {
  const rows = treeRows(s.model, s.open);
  return v_flex().gap(1).children(rows.map(({ item, depth, counts, hasKids, open }) => {
    // A task opens to its work items and shows its detail; a work item shows its detail (task P10.SS1.SH1.T84).
    const isTask = item.level === "task";
    const isItem = item.level === "item";
    const click = (_e, cx) => {
      if (isTask || isItem) selectTask(p, s, item.id); else { s.scope = s.scope === item.id ? null : item.id; }
      if (hasKids) { open ? s.open.delete(item.id) : s.open.add(item.id); }
      cx.notify();
    };
    return h_flex().id(`mp-plan-${item.id}`).h(T.h.rowTall).pl(T.sp.md + depth * 16).pr(T.sp.md).gap(T.sp.md).items_center().rounded(T.r.ctrl).cursor_pointer()
      .bg(s.sel === item.id || s.scope === item.id ? t.selected : clear).hover((x) => x.bg(t.hover)).on_click(click)
      .child(hasKids ? iconEl(open ? "chevron-down" : "chevron-right", t.dim, 11) : div().flex_none().w(11))
      .child(statusDot(item.status))
      .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(t.muted).child(s.model.names[item.level]))
      .child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(item.id))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).text_color(item.status === "done" ? t.muted : t.foreground).child(item.title))
      .when(item.level === "epic" || item.level === "feature" || item.level === "sprint", (el) => el
        .child(div().flex_none().w(90).child(meter(t, counts.percent, OK, 3)))
        .child(div().flex_none().w(72).text_size(T.text.xs).text_color(t.muted).child(progressText(counts))));
  }));
}

// ---------------------------------------------------------------- workflow runs
// Each run under the Workflows Ship: its phases, and under each phase every call with its state, Task, tokens and
// dollars. A running run is always open; a finished one opens on a click.
const CALL_DOT = { running: WARN, done: OK, failed: BAD, pending: "#9aa3ad" };
function workflowsCard(t, s) {
  const rows = workflowRows(s.workflows, s.wfOpen ??= new Set());
  if (rows.length === 0) return null;
  return v_flex().id("mp-plan-workflows").rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).p(T.sp.xs)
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
// Task P10.SS1.SH1.T230: the most cards one board column draws. FleetCommand's whole board is about 1,800 cards; drawing
// them all took longer than the window gives one draw, so the draw was cut off and the tab never left "Reading the plan…".
export const BOARD_CARDS = 30;
function board(host, t, p, s) {
  const cols = boardColumns(s.model, s.scope);
  return h_flex().gap(T.sp.md).items_start().children(cols.map((c) => v_flex().id(`mp-plan-col-${c.status}`).w(190).flex_none().gap(T.sp.sm)
    .child(h_flex().gap(T.sp.sm).items_center().h(T.h.rowDense).text_size(T.text.xs).font_medium().text_color(t.muted)
      .child(statusDot(c.status)).child(TASK_EN[c.status]).child(div().text_color(t.dim).child(String(c.tasks.length))))
    .children(c.tasks.slice(0, BOARD_CARDS).map((x) => {
      const wait = waitingOn(s.model, x);
      const [plabel, pcolor] = PRIO[x.priority] ?? PRIO.normal;
      return v_flex().id(`mp-plan-card-${x.id}`).p(T.sp.md).gap(4).rounded(T.r.ctrl).bg(s.sel === x.id ? t.selected : t.surface).border_1().border_color(t.border)
        .cursor_pointer().hover((e) => e.bg(t.hover)).on_click((_e, cx) => { selectTask(p, s, x.id); cx.notify(); })
        .child(div().text_size(T.text.sm).text_color(t.foreground).whitespace_normal().child(x.title))
        .child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).text_color(t.dim)
          .child(div().child(x.ref != null ? `#${x.ref}` : x.id))
          .child(div().text_color(pcolor).child(plabel))
          .when(wait.length > 0, (el) => el.child(div().text_color(WARN).child(`after ${wait.join(", ")}`))))
        .child(delegateRow(host, t, p, s, x));
    }))
    .when(c.tasks.length > BOARD_CARDS, (el) => el.child(div().id(`mp-plan-col-${c.status}-more`).text_size(T.text.xs).text_color(t.dim).whitespace_normal()
      .child(`${c.tasks.length - BOARD_CARDS} more. Pick a ${s.model.names.epic ?? "Planet"}, ${s.model.names.feature ?? "Space Station"} or ${s.model.names.sprint ?? "Ship"} above to see only its tasks.`)))));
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
      reloadPlan(host, p, cx);
    } else { d.busy = false; d.error = String(r.err ?? "not delegated").replace(/^fleetctl task delegate: /, ""); }
    cx.notify();
  });
}
// The agent chip (agent · live state) and, until the card is running, the Delegate button with its picker.
function delegateRow(host, t, p, s, x) {
  const chip = agentChip(x, terminalOf(s.terminals, x.id, null));
  const d = s.delegate?.task === x.id ? s.delegate : null;
  const open = (_e, cx) => { s.delegate = { task: x.id, cls: null, model: null, busy: false, error: null }; cx.notify(); };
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
      .child(h_flex().gap(T.sp.xs).flex_wrap().children(DELEGATE_CLASSES.map((c) => pick(`mp-plan-dc-${x.id}-${c.id}`, c.label, d.cls === c.id, (_e, cx) => { d.cls = c.id; d.model = c.models[0] ?? null; cx.notify(); }))))
      .when(Boolean(cls?.models.length), (el) => el.child(div().text_size(T.text.xs).text_color(t.muted).child("Model"))
        .child(h_flex().gap(T.sp.xs).flex_wrap().children(cls.models.map((m) => pick(`mp-plan-dm-${x.id}-${m}`, m[0].toUpperCase() + m.slice(1), d.model === m, (_e, cx) => { d.model = m; cx.notify(); })))))
      .when(Boolean(d.error), (el) => el.child(div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(d.error)))
      .child(h_flex().gap(T.sp.sm)
        .child(button(t, `mp-plan-dgo-${x.id}`, d.busy ? "Delegating…" : "Delegate", (_e, cx) => delegate(host, p, s, x.id, cx), { small: true, primary: true }))
        .child(button(t, `mp-plan-dno-${x.id}`, "Cancel", (_e, cx) => { s.delegate = null; cx.notify(); }, { small: true, ghost: true })))));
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
    const r = await fc(p, chatCall(id, text, rootOf(p)));
    if (r.ok) { s.input.set_value?.(""); toast("Sent", `Message accepted for ${id}`, "success"); } else toast("Not sent", r.err, "error");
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
// Task P10.SS1.SH1.T230: a task from the live values comes without its write-up (livestore.js keepValue); it is read whole
// from the store when its detail shows. A work item's detail also reads its task's. The key's id as the store writes it
// (src/livestore-keys.ts idToken).
const idKey = (id) => String(id ?? "").replace(/[^A-Za-z0-9_.=/-]/g, "_").replace(/\.{2,}/g, ".").replace(/^\.+|\.+$/g, "") || "_";
function wantDetail(p, s, x, cx) {
  const w = p?.liveWhere ?? liveCopy(p)?.liveWhere; // a project read from its snapshot has none (task P10.SS1.SH1.T230)
  if (!w || !x) return;
  // Read once per task until Refresh (s.detailAsked: id -> its write-up, or null while it is being read); a plan built
  // again from newer values gets the write-ups already read.
  const asked = (s.detailAsked ??= new Map());
  const put = (y, d) => { y.detail = d.detail; y.detail_sources = d.detail_sources; delete y.detailLeft; };
  const need = [];
  for (const y of [x, x.level === "item" && x.parent != null ? s.model.byId.get(x.parent) : null]) {
    if (!y?.detailLeft) continue;
    const had = asked.get(y.id);
    if (had) put(y, had);
    else if (had === undefined) need.push(y);
  }
  if (!need.length) return;
  for (const y of need) asked.set(y.id, null);
  cx.spawn(async (cx) => {
    for (const y of need) {
      try {
        const v = await liveGet("tasks", `${w.machine}.${w.spacedock}.${idKey(y.id)}`);
        if (v && typeof v === "object") {
          const d = { detail: v.detail, detail_sources: v.detail_sources };
          asked.set(y.id, d);
          put(s.model?.byId.get(y.id) ?? y, d);
        }
      } catch {}
    }
    cx.notify();
  });
}

// The palette's "project-plan-pick:<spacedock>|<id>" (task P10.SS1.SH1.T230): kept until that spacedock's Plan tab has its
// plan, then applied there once, as clicks down the tree to the item would.
let PICK = null;
export function planPick(slug, id) { PICK = { slug: String(slug ?? ""), id: String(id ?? "") }; }
function applyPick(p, s) {
  if (!PICK || PICK.slug !== p?.slug || !s.model) return;
  const want = s.model.byId.get(PICK.id);
  PICK = null;
  if (!want) return;
  for (let cur = want.parent != null ? s.model.byId.get(want.parent) : null, hops = 0; cur && hops < 64; hops++) {
    s.open.add(cur.id);
    cur = cur.parent != null ? s.model.byId.get(cur.parent) : null;
  }
  // Applied during a draw, where no field may be made: the chat field comes with the next click on a task.
  if (want.level === "task" || want.level === "item") { s.sel = want.id; s.tab = "detail"; s.open.add(want.id); }
  else { s.scope = want.id; s.open.add(want.id); }
}

function selectTask(p, s, id) {
  s.sel = id;
  s.tab = "detail";
  if (!s.input) {
    s.input = InputState.new({ placeholder: "Message the Commander on this task…" });
    s.input.on?.("submit", (_e, cx) => sendChat(p, s, cx));
  }
}

function messageStates(t, m) {
  if (!m) return div().text_size(T.text.xs).text_color(t.dim).child("Not loaded.");
  if (m.error) return div().text_size(T.text.xs).text_color(BAD).whitespace_normal().child(m.error);
  if (m.rows.length === 0) return div().text_size(T.text.xs).text_color(t.dim).child("No messages sent to this task.");
  return v_flex().gap(2).children(m.rows.map((l, i) => div().id(`mp-plan-msg-${i}`).text_size(T.text.xs).text_color(t.foreground).whitespace_normal().child(l)));
}

function panelBody(host, t, p, s, x) {
  const root = rootOf(p);
  const st = s.panel;
  const out = (key, empty) => {
    const v = st[key];
    if (!v) return div().text_size(T.text.sm).text_color(t.dim).child(empty);
    if (v.busy) return div().text_size(T.text.sm).text_color(t.dim).child("Working…");
    return div().text_size(T.text.xs).text_color(v.error ? BAD : t.foreground).whitespace_normal().child(v.error ?? v.text);
  };
  if (s.tab === "detail") return detailView(t, s, x, p?.skillSources);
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
  const merge = runPanel(host, p, "merge", async () => { st.mergeArmed = null; return call(p, mergeCall(x.id, root)); });
  const arm = (_e, cx) => { st.mergeArmed = x.id; cx.notify(); };
  return v_flex().gap(T.sp.md)
    .child(div().text_size(T.text.xs).text_color(t.dim).child("Merges this task's branch into its Ship's branch. Run it only after the Fleet Admiral has said to."))
    .child(button(t, "mp-plan-merge", armed ? "Click again to merge" : "Merge into the Ship", armed ? merge : arm, { danger: armed, small: true, iconName: "git-merge" }))
    .child(out("merge", "Not merged."));
}

// The detail of a task or work item: each field, its value (or "not recorded") and where the value came from.
function detailView(t, s, x, skillSources) {
  return v_flex().id("mp-plan-detail").gap(T.sp.sm).children(detailRows(s.model, x, skillSources).map((r) => v_flex().id(`mp-plan-detail-${r.key}`).gap(1)
    .child(h_flex().gap(T.sp.sm).items_center()
      .child(div().text_size(T.text.xs).font_medium().text_color(t.muted).child(r.label))
      .when(Boolean(r.source), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(r.source))))
    .child(div().text_size(T.text.sm).text_color(r.missing ? t.dim : t.foreground).whitespace_normal().child(r.value))));
}

function taskPanelView(host, t, p, s, x) {
  const path = pathNames(s.model, x);
  const tabs = x.level === "task" ? PANEL_TABS : PANEL_TABS.slice(0, 1);
  if (x.level !== "task") s.tab = "detail";
  return v_flex().id("mp-plan-panel").w(360).flex_none().rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).p(T.sp.lg).gap(T.sp.md)
    .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(path.map((n) => `${n.name} ${n.title}`).join(" › ")))
    .child(div().text_size(T.text.lg).font_semibold().whitespace_normal().child(x.title))
    .child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).text_color(t.muted).child(statusDot(x.status)).child(TASK_EN[x.status] ?? x.status)
      .child(div().child(x.id)).child(div().text_color((PRIO[x.priority] ?? PRIO.normal)[1]).child((PRIO[x.priority] ?? PRIO.normal)[0])))
    .child(h_flex().gap(T.sp.lg).children(tabs.map(([k, label]) => div().id(`mp-plan-tab-${k}`).cursor_pointer().h(T.h.rowDense)
      .text_size(T.text.sm).font_medium().text_color(s.tab === k ? t.foreground : t.muted)
      .on_click((_e, cx) => { s.tab = k; cx.notify(); }).child(label))))
    .child(scrollY("mp-plan-panel-body", v_flex().gap(T.sp.md).child(panelBody(host, t, p, s, x)), { grow: false }));
}

// ---------------------------------------------------------------- the tab
export function planTab(host, t, p, cx) {
  const s = state(host, p);
  // A newer snapshot of the spacedock: the plan is built again from it (no program). An empty one never replaces a plan
  // read from its copy (task P10.SS1.SH1.T230).
  if (s.model && s.labels && hasItems(p) && s.rows !== p.planItems) { s.model = buildPlanModel(p.planItems, s.labels); s.rows = p.planItems; }
  if (!s.model && !s.error) reloadPlan(host, p, cx); // reloadPlan starts one read, and again only after READ_AGAIN_MS
  if (!s.model) {
    return emptyLine(t, "mp-plan-empty", s.loading ? "Reading the plan…" : s.error ?? "No plan yet.", s.error ? ["Try again", (_e, c) => { s.error = null; reloadPlan(host, p, c); }] : null);
  }
  applyPick(p, s);
  const x = s.sel ? s.model.byId.get(s.sel) : null;
  if (x && (x.level === "task" || x.level === "item")) wantDetail(p, s, x, cx);
  const scope = s.scope ? s.model.byId.get(s.scope) : null;
  return h_flex().gap(T.sp.lg).items_start()
    .child(v_flex().flex_1().min_w(0).gap(T.sp.lg)
      .child(h_flex().gap(T.sp.md).items_center()
        .child(div().text_size(T.text.sm).text_color(t.muted).child(summaryLine(s.model)))
        .child(div().flex_1())
        .child(button(t, "mp-plan-reload", "Refresh", (_e, c) => reloadPlan(host, p, c), { small: true, ghost: true })))
      .child(v_flex().id("mp-plan-tree").rounded(T.r.panel).bg(t.surface).border_1().border_color(t.border).p(T.sp.xs).child(treeView(host, t, p, s)))
      .when(workflowRows(s.workflows).length > 0, (el) => el.child(workflowsCard(t, s)))
      .child(div().text_size(T.text.xs).text_color(t.dim).child(scope ? `Board: ${s.model.names[scope.level]} ${scope.title} (${countsOf(s.model, scope.id).total} tasks)` : "Board: every task"))
      // six fixed-width columns: scroll sideways when the task panel leaves too little room (plan task 156)
      .child(div().id("mp-plan-board").w_full().min_w(0).overflow_x_scrollbar().child(board(host, t, p, s))))
    .when(Boolean(x) && (x.level === "task" || x.level === "item"), (el) => el.child(taskPanelView(host, t, p, s, x)));
}
