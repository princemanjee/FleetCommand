// The plan screen's data, with no gpui import so it loads in tests and on every platform.
// Everything here is a pure function of what `fleetctl plan ls --json` and `fleetctl plan export` print:
// the five levels (Planet, Space Station, Ship, Task, Target, named by the plan's own labels), the status
// columns, the dependencies and the counts at each level. The screen (planview.js) only draws this model.

export const LEVELS = ["epic", "feature", "sprint", "task", "item"];
export const STATUSES = ["backlog", "todo", "doing", "review", "blocked", "done"];
export const PRIORITIES = ["urgent", "high", "normal", "low"];
// The same two tables as src/level-words.ts, which the window cannot import; test/level-words.test.ts holds them together.
export const DEFAULT_LABELS = { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Mission", item: "Target" };
export const OLD_LABELS = { task: "Task" }; // a renamed default a plan may still store: read as today's word

const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);
/** A plan item that is a Task: a decision kept in the plan has a Task's level and is none (task P30.SS1.SH1.T27). */
export const isTaskItem = (x) => x?.level === "task" && !isDecision(x);

// The level names come from the plan's own labels; a level with no label, or an old default, takes today's name.
export function levelNames(labels) {
  const out = { ...DEFAULT_LABELS };
  for (const l of LEVELS) if (typeof labels?.[l] === "string" && labels[l] !== "" && labels[l] !== OLD_LABELS[l]) out[l] = labels[l];
  return out;
}
// "Space Station" -> "Space Stations" (a name that ends in s, x or h gets "es").
export const plural = (name, n) => (n === 1 ? name : /(s|x|ch|sh)$/i.test(name) ? `${name}es` : `${name}s`);

// The status a parent's children give it (bugs B4 and B30), the same rule as `fleetctl plan list`: every child
// counts, a Task by its own status and any other parent by the status its children give it. A parent is done
// only when every child is done; all backlog or todo is not started (backlog); otherwise in progress (doing).
// A parent with no child (or only Targets) keeps its own status, and so does a Task or Target.
// A parent the plan itself marks done stays done (bug B33): only an open Task below it added or started after
// the parent was completed reopens it, and a parent done with no completion time (imported history) stays done.
export function rollUpStatuses(items) {
  const list = arr(items);
  const kids = new Map();
  for (const i of list) if (i?.parent != null) (kids.get(String(i.parent)) ?? kids.set(String(i.parent), []).get(String(i.parent))).push(i);
  const openTaskSince = function openTaskSince(item, since, seen) {
    if (since == null || seen.has(String(item.id))) return false;
    seen.add(String(item.id));
    for (const k of kids.get(String(item.id)) ?? []) {
      if (k.level === "item") continue;
      if (k.level !== "task") { if (openTaskSince(k, since, seen)) return true; continue; }
      if (k.status !== "done" && (String(k.created ?? "") > since || String(k.started ?? "") > since)) return true;
    }
    return false;
  };
  const rolled = function rolled(item, path) {
    if (item.rolled) return item.rolled; // its Tasks are not all here (planview.js partialItems)
    path.add(String(item.id));
    const statuses = [];
    for (const k of kids.get(String(item.id)) ?? []) {
      if (k.level === "item" || path.has(String(k.id))) continue;
      statuses.push(k.level === "task" ? k.status : rolled(k, new Set(path)));
    }
    if (!statuses.length) return item.status;
    if (statuses.every((s) => s === "done")) return "done";
    if (item.status === "done" && !openTaskSince(item, item.completed, new Set())) return "done";
    if (statuses.every((s) => s === "backlog" || s === "todo" || s == null)) return "backlog";
    return "doing";
  };
  // A work item under a done Task reads done (task P10.SS1.SH1.T84): a finished Task never shows open work items,
  // even in a plan written before `task done` closed them (`fleetctl plan close-items` fixes the file).
  const doneTask = new Set(list.filter((i) => i?.level === "task" && i.status === "done").map((i) => String(i.id)));
  return list.map((i) => {
    if (i?.level === "item" && i.status !== "done" && i.parent != null && doneTask.has(String(i.parent))) return { ...i, status: "done" };
    if (!i || i.level === "task" || i.level === "item") return i;
    const status = rolled(i, new Set());
    return status === i.status ? i : { ...i, status };
  });
}

const emptyCounts = () => ({ total: 0, done: 0, byStatus: Object.fromEntries(STATUSES.map((s) => [s, 0])) });

// The model: items by id, children by parent, and for every item the counts of the tasks below it
// (a task counts itself). `percent` is whole tasks done; an item with no tasks has 0 of 0.
// What a plan's items come to by their Tasks is worked out once per list (task P30.SS1.SH1.T98), and can be ahead of the draw.
const ROLLED = new WeakMap();
export function rolledUp(items) {
  if (!Array.isArray(items)) return rollUpStatuses(items);
  // A change made here is the one time an item of the same list can read otherwise.
  let x = ROLLED.get(items);
  if (!x || x.n !== items.length || x.ver !== editVersion()) ROLLED.set(items, (x = { n: items.length, ver: editVersion(), list: rollUpStatuses(items) }));
  return x.list;
}

// The tree a plan is drawn as (artifacts.js planTree) and what is under each of its items, laid out once for each list, change
// and sort. The Plan tab's build asks for both ahead of the draws: in the Epics page's own they took 28 ms (task P30.SS1.SH1.T101).
const TREES = new WeakMap();
let treeBuilds = 0;
/** How many trees were laid out so far (test/p30-t101-draws.test.ts: a draw lays out none). */
export const treeWork = () => treeBuilds;
/** `items` as a page draws them: planView of what they come to by their Tasks. */
export function treeOf(key, items, sort) {
  const sign = `${key ?? ""}\0${editSign(sort)}`;
  let x = TREES.get(items);
  if (x?.sign !== sign || x.n !== items.length) { treeBuilds++; TREES.set(items, (x = { sign, n: items.length, view: planView(key, rolledUp(items), sort) })); }
  return x.view;
}
/** What an "n of m done" holds: no decision kept in the plan and no Task closed as a duplicate (task P30.SS1.SH1.T103). */
export const isCounted = (x) => isTaskItem(x) && !isClosedDuplicate(x);
// Each item's Tasks (all, done) and how many items each level has, counted once per view of the plan (task P30.SS1.SH1.T98).
const TALLIED = new WeakMap();
export function tallied(view) {
  const had = TALLIED.get(view);
  if (had) return had;
  const { items, kids } = view, roll = new Map();
  const count = function count(x) {
    const r = { n: 0, d: 0 };
    // Tasks are what is counted; an Epic, Feature or Sprint with no Task under it adds none (plan task 156:
    // an empty Ship made "134 of 142 tasks done" for 141 Tasks).
    if (x.level === "task") { if (isCounted(x)) { r.n = 1; r.d = x.status === "done" ? 1 : 0; } }
    else for (const y of kids.get(x.id) ?? []) { const c = count(y); r.n += c.n; r.d += c.d; }
    if (x.counted) { r.n = x.counted.total; r.d = x.counted.done; }
    roll.set(x.id, r);
    return r;
  };
  for (const x of kids.get("") ?? []) count(x);
  const totals = Object.fromEntries(LEVELS.map((l) => [l, 0]));
  for (const x of items) {
    if (x.level === "item" && kids.size) count(x);
    if (x.level !== "task" && totals[x.level] !== undefined) totals[x.level]++;
    if (isTaskItem(x)) totals.task++;
  }
  const out = { roll, totals };
  TALLIED.set(view, out);
  return out;
}

export function buildPlanModel(items, labels) {
  const list = rollUpStatuses(items);
  const byId = new Map(list.map((i) => [i.id, i]));
  const children = new Map();
  const order = new Map(list.map((i, n) => [i.id, n]));
  for (const i of list) {
    const key = i.parent != null && byId.has(i.parent) ? i.parent : null;
    if (!children.has(key)) children.set(key, []);
    children.get(key).push(i);
  }
  const counts = new Map();
  const tally = function tally(item) {
    const c = emptyCounts();
    if (isTaskItem(item) && !isClosedDuplicate(item)) {
      c.total = 1;
      if (c.byStatus[item.status] !== undefined) c.byStatus[item.status] = 1;
      c.done = item.status === "done" ? 1 : 0;
    }
    for (const k of children.get(item.id) ?? []) {
      const kc = tally(k);
      c.total += kc.total;
      c.done += kc.done;
      for (const s of STATUSES) c.byStatus[s] += kc.byStatus[s];
    }
    if (item.counted) Object.assign(c, item.counted);
    c.percent = c.total ? Math.round((100 * c.done) / c.total) : 0;
    counts.set(item.id, c);
    return c;
  };
  for (const root of children.get(null) ?? []) tally(root);
  const levelCount = Object.fromEntries(LEVELS.map((l) => [l, list.filter((i) => (l === "task" ? isTaskItem(i) : i.level === l)).length]));
  return { items: list, byId, children, counts, order, names: levelNames(labels), levelCount };
}

export const countsOf = (model, id) => model.counts.get(id) ?? { ...emptyCounts(), percent: 0 };
export const childrenOf = (model, id) => model.children.get(id ?? null) ?? [];

// Flat rows of the tree for the screen: an item is shown when every ancestor is open. `open` is a set of ids.
// The tree stops at Ships unless a Ship is opened (its tasks) and a task is opened (its targets).
// `reading`: a part of the plan is here; what stands under an item not in yet waits for it. Hundreds of such rows at the top
// level took a draw past the runtime's limit ("could not be re-rendered", task P30.SS1.SH1.T60).
export function treeRows(model, open, reading = false) {
  const rows = [];
  const walk = function walk(item, depth) {
    const kids = childrenOf(model, item.id);
    const isOpen = open?.has?.(item.id) ?? false;
    rows.push({ item, depth, counts: countsOf(model, item.id), hasKids: kids.length > 0 || Boolean(item.more), open: isOpen });
    if (isOpen && item.more) rows.push({ item: { id: `${item.id}/reading`, parent: item.id, reading: true }, depth: depth + 1, counts: null, hasKids: false, open: false });
    else if (isOpen) for (const k of kids) walk(k, depth + 1);
  };
  for (const r of childrenOf(model, null)) if (!reading || r.parent == null) walk(r, 0);
  return rows;
}

// A header line: "2 Planets · 3 Space Stations · 5 Ships · 9 Tasks".
export function summaryLine(model) {
  return ["epic", "feature", "sprint", "task"].map((l) => `${model.levelCount[l]} ${plural(model.names[l], model.levelCount[l])}`).join(" · ");
}
// One row's progress text: "3/5 done".
export const progressText = (c) => `${c.done}/${c.total} done`;

// The board's own line (review, message 2 of task P30.SS2.SH4.T5): it is wider than the page and showed three columns
// with no sign of the rest, so it names every column with its count and says that it scrolls.
export function boardSign(cols, names = {}) {
  const list = (cols ?? []).map((c) => `${names[c.status] ?? c.status} ${c.n ?? c.tasks.length}`);
  return list.length > 3 ? `${list.length} columns, scroll sideways for all: ${list.join(" · ")}` : "";
}

// The board: tasks in status columns, optionally only those under one item, in the order work is picked.
export function boardColumns(model, scopeId) {
  const inScope = (item) => {
    if (!scopeId) return true;
    for (let cur = item, hops = 0; cur && hops < 64; hops++) {
      if (cur.id === scopeId) return true;
      cur = cur.parent != null ? model.byId.get(cur.parent) : null;
    }
    return false;
  };
  const tasks = model.items.filter((i) => isTaskItem(i) && inScope(i));
  const cols = STATUSES.map((s) => ({ status: s, tasks: [] }));
  for (const t of tasks) (cols.find((c) => c.status === t.status) ?? cols[0]).tasks.push(t);
  const place = (model.place ??= pickPlaces(model.mine ? model : planView(null, model.items)));
  for (const c of cols) c.tasks.sort((a, b) => (place.get(a.id) ?? 1e9) - (place.get(b.id) ?? 1e9));
  return cols;
}

// A task is waiting while one of the tasks it comes after is not done.
export function waitingOn(model, task) {
  return arr(task?.after).filter((id) => model.byId.get(id) && model.byId.get(id).status !== "done");
}

// "Planet / Space Station / Ship" names above an item, nearest last.
export function pathNames(model, item) {
  const out = [];
  for (let cur = item?.parent != null ? model.byId.get(item.parent) : null, hops = 0; cur && hops < 64; hops++) {
    out.unshift({ id: cur.id, level: cur.level, name: model.names[cur.level], title: cur.title });
    cur = cur.parent != null ? model.byId.get(cur.parent) : null;
  }
  return out;
}

// ---------------------------------------------------------------- engine calls (argument lists for fleetctl)
const rootOpt = (root) => (root ? { root } : {});
export const planListCall = (root) => [["plan", "ls"], { json: true, ...rootOpt(root) }];
export const planLabelsCall = (root) => [["plan", "export"], { ...rootOpt(root) }];
// Task P21.SS4.SH1.T3: the workflow runs of a project, each with its phases and every call's state (`workflow view`).
export const workflowViewCall = (root) => [["workflow", "view"], { json: true, ...rootOpt(root) }];

const CALL_STATE = { running: "running", done: "done", failed: "failed" };
const money = (n) => `$${(Math.round((Number(n) || 0) * 100) / 100).toFixed(2)}`;
const tokText = (n) => { const v = Number(n) || 0; return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}k` : String(v); };

// The Plans page's workflow rows, newest run first: a run line, then for each phase a line and for each call a line.
// `open` is a set of run ids shown in full; a running run is always shown in full. Each row has `kind`
// ("run" | "phase" | "call"), the `text` to show and the `status` that colours its dot.
export function workflowRows(runs, open = new Set()) {
  const rows = [];
  for (const r of arr(runs)) {
    const full = open.has(r.id) || r.status === "running";
    const counts = `${r.done ?? 0}/${r.calls ?? 0} calls done${r.running ? `, ${r.running} running` : ""}${r.failed ? `, ${r.failed} failed` : ""}`;
    rows.push({ kind: "run", id: r.id, status: r.status, hasKids: arr(r.phases).length > 0, open: full, text: `${r.name} · ${r.status} · ${counts} · ${tokText(r.tokens)} tokens · ${money(r.cost_usd)}` });
    if (!full) continue;
    for (const p of arr(r.phases)) {
      rows.push({ kind: "phase", id: `${r.id}/${p.title}`, status: p.failed ? "failed" : p.running ? "running" : p.calls?.length && p.done === p.calls.length ? "done" : "pending", text: `${p.title} · ${p.done ?? 0}/${arr(p.calls).length} done${p.running ? `, ${p.running} running` : ""}${p.failed ? `, ${p.failed} failed` : ""}` });
      for (const c of arr(p.calls)) {
        const what = c.label ?? `call ${Number(c.index) + 1}`;
        const tail = c.status === "failed" ? `failed${c.error ? `: ${c.error}` : ""}` : `${CALL_STATE[c.status] ?? c.status}${c.replayed ? " (replayed)" : ""}`;
        rows.push({ kind: "call", id: `${r.id}/${c.index}`, status: c.status, text: `${what} · ${c.task ?? "no Task"} · ${tail} · ${tokText(c.tokens)} tokens${c.cost_usd == null ? "" : ` · ${money(c.cost_usd)}`}` });
      }
    }
  }
  return rows;
}

// Parse `plan export` text for the labels; anything unreadable gives the default names.
export function labelsFromExport(text) {
  try {
    return levelNames(JSON.parse(String(text ?? "")).labels);
  } catch {
    return levelNames(null);
  }
}

// ---------------------------------------------------------------- hand a card to an agent (task P21.SS2.SH1.T1)
// The Ship Classes and models the Delegate picker offers: the same names `fleetctl task delegate --class --model` takes.
export const DELEGATE_CLASSES = [
  { id: "claude-code", label: "Claude Code", models: ["sonnet", "opus", "haiku"] },
  { id: "codex", label: "Codex", models: [] },
  { id: "antigravity", label: "Antigravity", models: [] },
  { id: "opencode", label: "OpenCode", models: [] },
];
/** `fleetctl task delegate <id> --class <c> [--model <m>]`: assigns, dispatches and notes "Dispatched to <agent>". */
export const delegateCall = (task, cls, model, root) => [["task", "delegate", String(task)], { class: cls, ...(model ? { model } : {}), ...rootOpt(root) }];
const BY_SYSTEM = new Set(["system", "admiral", "owner"]);
/** The last report an agent left on the card: the newest note not written by the system or the owner. */
export function lastReport(task) {
  const notes = arr(task?.notes).filter((n) => n && !BY_SYSTEM.has(String(n.by)));
  return notes.length ? notes[notes.length - 1] : null;
}
/**
 * The agent chip of a board card: `{ agent, state, text }`, or null when nobody has the card. The agent is the
 * assignee; the state is the live terminal's state when `terminal` (from `agent ls`) is given, else the last
 * report's first words, else "assigned" (an old record shows its chip at once from the assignee alone).
 */
export function agentChip(task, terminal) {
  const agent = task?.assignee ? String(task.assignee) : terminal ? String(terminal.name ?? terminal.class ?? "") : "";
  if (!agent) return null;
  let state = "assigned";
  if (terminal?.state) state = String(terminal.state);
  else if (task.status === "done") state = "done";
  else if (task.status === "review") state = "review";
  else if (task.status === "blocked") state = "blocked";
  else if (task.status === "doing") state = "working";
  const rep = lastReport(task);
  const report = rep ? String(rep.text ?? "").split(/\r?\n/)[0].slice(0, 60) : "";
  return { agent, state, report, text: `${agent} · ${state}` };
}

// ---------------------------------------------------------------- a card's comments (task P21.SS2.SH1.T2)
/** `fleetctl task comments <id> --json`: notes, the agent's reports, dispatches, acceptances and rejections, oldest first. */
export const commentsCall = (task, root) => [["task", "comments", String(task)], { json: true, ...rootOpt(root) }];
/** The owner's comment: a Task note, which fleetctl also sends to the Task's running agent through its inbox. Its words and
 * their option are one argument, so words such as "--fleet=pc" are never read as an option. `input` is the kept owner input
 * that holds them: it shows that the words are the owner's, whichever terminal started this window. */
export const commentCall = (task, text, root, at, input) => [["task", "note", String(task), `--text=${text}`], { at, by: "admiral", ...(input ? { input } : {}), ...rootOpt(root) }];
const OWNER_BY = new Set(["admiral", "ty", "fleet-admiral", "owner"]);
const SYSTEM_BY = new Set(["system", "fleetctl", "watcher"]);
/** The kind of a comment from who wrote it; the same rule as src/task-comments.ts. */
export function commentKind(by) {
  const name = String(by ?? "").trim().toLowerCase();
  return OWNER_BY.has(name) ? "owner" : SYSTEM_BY.has(name) ? "system" : "agent";
}
/** The comments the plan itself holds (its notes), shown until fleetctl has answered and in a demo. The plan alone does not
 * say whether a note by "admiral" is the owner's or an old one of the First Mate's, so the row does not either (`unsure`). */
export const noteComments = (task) => arr(task?.notes).filter((n) => n && typeof n === "object")
  .map((n) => ({ ...n, kind: commentKind(n.by), source: "note", ...(String(n.by).trim().toLowerCase() === "admiral" ? { unsure: true } : {}) }));
const RECEIPT_WORDS = { accepted: "sent, waiting for the agent", delivered: "delivered to the agent", completed: "the agent has finished with it", cancelled: "cancelled before the agent got it" };
// A reason whose brackets hold a program's own message (src/task-comments.ts): the plain part, and that message.
function plainWhy(reason) {
  const m = /^(could not see whether an agent is running|the message could not be written) \(([\s\S]*)\)$/.exec(String(reason ?? ""));
  return m ? { why: m[1], raw: m[2] } : { why: String(reason ?? ""), raw: "" };
}
/**
 * A failed read or send of comments (`doing`: "read" or "send") in plain words: what failed, what to do, and the raw
 * text, which the page shows only behind Details.
 */
export function commentTrouble(err, doing) {
  const raw = String(err ?? "").trim(), send = doing === "send";
  const is = (re) => re.test(raw);
  const [what, first] = is(/not valid JSON|JSON Parse/i) ? ["This project's plan file is damaged, so its comments cannot be read or saved.", "Ask the First Mate to repair it."]
    : is(/did not answer|took longer|timed out|timeout/i) ? ["The computer that holds this plan did not answer in time.", "Wait a moment."]
      : is(/ENOSPC|EACCES|EPERM|EROFS|permission denied|read-only|no space left/i) ? [`This computer did not let FleetCommand ${send ? "save the comment" : "read the comments"}.`, "Check that the disk is not full and that the project's folder can be changed."]
        : is(/no such item/i) ? ["This Task is no longer in the plan.", "Press Refresh to read the plan again."]
          : [send ? "The comment could not be saved." : "The comments could not be read.", "If it goes on, give the First Mate the text under Details."];
  return { what, todo: `${first} ${send ? "Your words are still in the box: press Comment to try again." : "The comments are read again every few seconds."}`, raw };
}
/** What became of an owner's comment, and whether it is something he must know (`warn`: drawn as normal text). */
function commentFate(c) {
  const said = (lead, reason) => { const { why, raw } = plainWhy(reason); return { foot: `${lead}: ${why}`, warn: true, ...(raw ? { raw } : {}) }; };
  if (c.notSent) return said("Saved on the card, not sent", c.notSent);
  if (c.receipt?.stuck) return said("Not delivered yet", c.receipt.stuck);
  return { foot: c.receipt ? (RECEIPT_WORDS[c.receipt.state] ?? String(c.receipt.state)) : "on the card; not sent through the inbox", warn: false };
}
/** The toast after `task note`, from what fleetctl printed: `[title, body, level]`. */
export function commentToast(id, out) {
  const said = (re) => re.exec(String(out ?? ""))?.[1].trim();
  const sent = said(/^sent (to .+)$/m);
  if (sent) return ["Comment sent", `Sent ${sent}`, "success"];
  const why = plainWhy(said(/^not sent: (.+)$/m)).why;
  // The reason first: a toast shows one short line.
  const lead = why ? `${why[0].toUpperCase()}${why.slice(1)}` : "It went to no agent";
  return ["Comment saved, not sent", `${lead}. It is on the card of ${id}.`, "info"];
}
/**
 * The rows the Comments tab draws: `{ kind, who, text, ts, foot, warn }`. `foot` is an owner's comment's receipt, or why
 * no agent got it; for a report it is its state. Bad input is no rows.
 */
export function commentRows(list) {
  return arr(list).filter((c) => c && typeof c === "object").map((c) => ({
    kind: c.kind,
    who: c.unsure ? "Fleet Admiral or First Mate" : c.kind === "owner" ? "Fleet Admiral" :c.kind === "system" ? "FleetCommand" : String(c.by ?? "agent"),
    text: String(c.text ?? ""),
    ts: c.ts,
    ...(c.kind === "owner" ? commentFate(c) : { foot: c.source === "report" && c.state ? `report: ${c.state}` : "", warn: false }),
  }));
}

// ---------------------------------------------------------------- the task panel
// Chat: the message goes to the Commander's steering inbox (`inbox send`), which survives a restart.
export const chatCall = (task, text, root) => [["inbox", "send", String(task), String(text), "--from", "admiral"], rootOpt(root)];
// The state of each message sent to the Commander: `inbox list <task> --all --json` (task P18.SS1.SH1.T1).
export const inboxListCall = (task, root) => [["inbox", "list", String(task)], { all: true, json: true, ...rootOpt(root) }];
const STATE_WORDS = { accepted: "accepted, waiting for the Commander to go idle", delivered: "delivered", completed: "completed", untracked: "sent before receipts" };
/** One line per message, newest last: `0002 delivered: text`. `rows` is the parsed `inbox list --json`; bad input is none. */
export function messageStateLines(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  return rows.map((m) => `${String(m.num).padStart(4, "0")} ${STATE_WORDS[m.state] ?? String(m.state)}: ${m.line}${m.handled ? " (read)" : ""}`);
}

// The berth of a task from `berth ls --json` (rows carry task, state, branch and path).
export function berthOf(rows, task) {
  return arr(rows).find((b) => String(b?.task) === String(task)) ?? null;
}
// The task's branch against its Ship's branch (commits and changes), read on the spacedock's own machine.
export const berthDiffCall = (task, root) => [["berth", "diff", String(task)], root ? { repo: root } : {}];
export const berthListCall = (root) => [["berth", "ls"], { json: true, ...(root ? { repo: root } : {}) }];
export const agentListCall = () => [["agent", "ls"], { json: true }];
// The terminal of a task from `agent ls --json` (rows carry address, name, class, state, cwd): the one working in
// the task's berth folder, else the one named for the task. Folders compare with / and without case.
const sameFolder = (a, b) => {
  const f = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return f(a) !== "" && f(a) === f(b);
};
export function terminalOf(rows, task, berth) {
  const list = arr(rows);
  return (berth?.path ? list.find((t) => sameFolder(t?.cwd, berth.path)) : null) ?? list.find((t) => String(t?.name ?? "") === String(task)) ?? null;
}

// ------------------------------------------------------------ one plan per project (task P10.SS1.SH1.T83)
// Each machine that holds a copy of a project (the PC, the Mac, the ROG, the fc-* test containers on the Mac) lists
// it as a spacedock, but a project has one plan, kept on its plan home (`fleetctl plan home`). The plans page shows
// one entry per project: the plan home's copy, else this machine's, else the first real machine's. A hosted test
// container's copy is never an entry of its own, and a project only test containers hold is not listed.

/** What makes copies one project: the remote (`github.com/<owner>/<repo>`), else the name. */
export function projectKey(sd) {
  const r = String(sd?.remote ?? "").trim().toLowerCase().replace(/\.git$/, "").replace(/\/+$/, "");
  return r ? `remote:${r}` : `name:${String(sd?.name ?? "").trim().toLowerCase()}`;
}
const canonName = (s) => String(s ?? "").trim().toLowerCase().replace(/\.local$/, "");
const isLocalCopy = (fleet, choice) => fleet == null || fleet === "" || fleet === "local" || Boolean(choice?.local);

/**
 * The copies to show, one per project: [{ sd, machines, hidden }]. `choices` are the fleet selector's entries
 * (`value`, `local`, `via`, `hosted`, `host`); `home` is `fleetctl plan home --json` ({ home, here }) or null.
 * `machines` names the real machines holding a copy (the chosen one first); `hidden` counts test containers' copies.
 */
export function onePlanCopies(sds, { choices = [], home = null } = {}) {
  const choiceOf = (fleet) => (choices ?? []).find((c) => c?.value === String(fleet));
  const hosted = (sd) => {
    const c = choiceOf(sd.fleet);
    return !isLocalCopy(sd.fleet, c) && Boolean(c?.via || c?.hosted);
  };
  const groups = new Map();
  const list0 = (sds ?? []).filter((sd) => sd && typeof sd === "object");
  const nameOf = (sd) => String(sd?.name ?? "").trim().toLowerCase();
  // A copy with no remote (an older fleetctl does not list one) joins the one project of its name.
  const byName = new Map();
  for (const sd of list0) if (String(sd.remote ?? "").trim()) {
    const k = projectKey(sd);
    const n = nameOf(sd);
    byName.set(n, byName.has(n) && byName.get(n) !== k ? null : k);
  }
  for (const sd of list0) {
    const k = String(sd.remote ?? "").trim() ? projectKey(sd) : (byName.get(nameOf(sd)) ?? projectKey(sd));
    (groups.get(k) ?? groups.set(k, []).get(k)).push(sd);
  }
  const out = [];
  for (const list of groups.values()) {
    const real = list.filter((sd) => !hosted(sd));
    if (!real.length) continue;
    const present = real.filter((sd) => !sd.missing);
    const pool = present.length ? present : real;
    const want = canonName(home?.home);
    // Task P10.SS1.SH1.T92: `fleet` is the listing's own name for the home (screen fleet resolves it: the PC is
    // `windows` to itself and `prince-desktop` to the Mac), so the Mac picks the PC's copy as the PC does.
    const homeFleet = home?.fleet ? String(home.fleet) : "";
    const byFleet = homeFleet
      ? pool.find((sd) => (homeFleet === "local" ? isLocalCopy(sd.fleet, choiceOf(sd.fleet)) : !isLocalCopy(sd.fleet, choiceOf(sd.fleet)) && String(sd.fleet) === homeFleet))
      : undefined;
    const atHome = byFleet ?? (want
      ? pool.find((sd) => (home?.here ? isLocalCopy(sd.fleet, choiceOf(sd.fleet)) : false))
        ?? pool.find((sd) => !isLocalCopy(sd.fleet, choiceOf(sd.fleet)) && (canonName(sd.fleet) === want || canonName(choiceOf(sd.fleet)?.host) === want))
      : undefined);
    const pick = atHome
      ?? pool.find((sd) => isLocalCopy(sd.fleet, choiceOf(sd.fleet)))
      ?? [...pool].sort((a, b) => String(a.fleet).localeCompare(String(b.fleet)))[0];
    // The other real copies in one order on every machine (task P10.SS1.SH1.T92): by the machine's host name, which
    // every machine knows alike (this fleet's own entry carries this machine's host).
    const machineOf = (sd) => (isLocalCopy(sd.fleet, choiceOf(sd.fleet)) ? "local" : String(sd.fleet));
    const hostOf = (sd) => canonName(choiceOf(sd.fleet)?.host || (isLocalCopy(sd.fleet, choiceOf(sd.fleet)) ? "" : sd.fleet));
    const alt = real.filter((sd) => sd !== pick).sort((a, b) => hostOf(a).localeCompare(hostOf(b)) || String(a.path).localeCompare(String(b.path)))
      .map((sd) => ({ sd, machine: machineOf(sd) }));
    const machines = [machineOf(pick), ...alt.map((a) => a.machine)];
    out.push({ sd: pick, machines: [...new Set(machines)], hidden: list.length - real.length, copies: list, alt });
  }
  return out;
}

/** The tasks and work items of a plan, counted by the machine assigned to each ("" for none). */
export function machineCounts(items) {
  const m = new Map();
  for (const x of items ?? []) {
    if (!x || (x.level !== "task" && x.level !== "item") || x.hold) continue;
    const k = String(x.machine ?? "");
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}

// ------------------------------------------------------------ the detail view (task P10.SS1.SH1.T84)
// Clicking a task or work item on the plans page shows what it requires, why it is done, the problem it solves and
// the expected result (from the item's own words), then the run: machine, agent, inference tool, models, tools,
// worktree, branch, start, finish, time taken, tests and tokens, as fleetctl recorded them (`detail`) or mined them
// from the ledger and the agents' chat transcripts (`fleetctl plan mine`). A field with no value says "not recorded".

// A Task's skills and where each came from (task P20.SS4.SH1.T2). `sources` is the snapshot's `skillSources`:
// [{ name, source: "built-in" | "library" | "missing" }], read on the spacedock's own machine.
export const SKILL_SOURCE_WORDS = { "built-in": "built-in", library: "owner's library", missing: "not found" };
/** [{ name, source }] for a task's skills, in the task's order; source is the words, "" when not yet known. */
export function skillsOf(item, sources) {
  const names = Array.isArray(item?.skills) ? item.skills.map(String) : [];
  const by = new Map((Array.isArray(sources) ? sources : []).map((s) => [String(s?.name), s?.source]));
  return names.map((name) => ({ name, source: SKILL_SOURCE_WORDS[by.get(name)] ?? "" }));
}
/** "decisions (built-in), mine (owner's library)"; "" for a task that names none. */
export const skillsText = (item, sources) => skillsOf(item, sources).map((s) => (s.source ? `${s.name} (${s.source})` : s.name)).join(", ");

export const NOT_RECORDED = "not recorded";
export const DETAIL_FIELDS = [
  ["requires", "What it requires"],
  ["why", "Why it is being done"],
  ["problem", "Problem it solves"],
  ["expected", "Expected result"],
  ["machine", "Machine"],
  ["agent", "Agent"],
  ["harness", "Inference tool"],
  ["models", "Models"],
  ["tools", "Tools used"],
  ["worktree", "Worktree"],
  ["branch", "Branch"],
  ["started", "Started"],
  ["finished", "Finished"],
  ["duration", "Time taken"],
  ["tests", "Test results"],
  ["tokens", "Tokens spent"],
  ["landed", "Landed"],
  ["outcome", "Outcome"],
];
const FROM_DESC = "plan description";

/** The owner's words, the problem, the expected result and the rest of an item's description (each may be ""). */
export function descParts(desc, title = "") {
  let text = String(desc ?? "").replace(/\s+/g, " ").trim();
  const owner = /(?:The )?Owner(?:'s words)?[^"]{0,90}?:\s*(?:"[^"]+"|'[^']+'(?=[;.,\s]|$))[.;]?/i.exec(text);
  const why = owner ? owner[0].trim() : "";
  if (owner) text = (text.slice(0, owner.index) + text.slice(owner.index + owner[0].length)).replace(/\s+/g, " ").trim();
  const sentences = text.split(/(?<=[.!?])\s+(?=[A-Z])/).filter(Boolean);
  const acc = /\b(Acceptance|Done when|Definition of done)\s*:\s*(.+)$/i.exec(text);
  const expected = acc ? acc[2].trim() : sentences.filter((s) => /^(Prove|Report|Show|Screenshots?)\b/.test(s)).join(" ");
  const probe = /\b(Today|Currently|still|bug|instead of|does not|doesn't|cannot|can't|fails?|broken|missing|only)\b/i;
  let problem = sentences.find((s) => probe.test(s) && !/^(Prove|Report|Acceptance)/i.test(s)) ?? "";
  if (!problem && /^fix\b/i.test(String(title))) problem = String(title);
  const requires = (acc ? text.slice(0, acc.index) : text).trim() || String(title ?? "");
  return { why, problem, expected, requires };
}

const pad = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
/** "16 Dec 2026 10:20" in this computer's time; a bare day as "4 Mar 2026"; the text itself when it is not a time. */
export function whenText(iso) {
  const s = String(iso ?? "");
  const m = DAY_ONLY.exec(s);
  if (m) return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  const d = new Date(s);
  if (!iso || Number.isNaN(d.getTime())) return s;
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** "1 h 37 min" between two times; "" when either is missing or the end is before the start. */
export function durationText(from, to) {
  const a = Date.parse(String(from ?? "")), b = Date.parse(String(to ?? ""));
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return "";
  const min = Math.round((b - a) / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), d = Math.floor(h / 24);
  if (d >= 1) return `${d} d ${h % 24} h`;
  return `${h} h ${min % 60} min`;
}
// 43616165 -> "43,616,165" (the window's script engine has no toLocaleString grouping).
export const groupDigits = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const big = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
/** "43,616,165 (input 382 · output 122K · cache read 43.0M · cache write 483K)". */
export function tokensText(d) {
  const total = Number(d?.tokens);
  if (!Number.isFinite(total)) return "";
  const parts = [["input", d.tokens_input], ["output", d.tokens_output], ["cache read", d.tokens_cache_read], ["cache write", d.tokens_cache_write]]
    .filter(([, v]) => Number.isFinite(Number(v))).map(([k, v]) => `${k} ${big(Number(v))}`);
  return `${groupDigits(total)}${parts.length ? ` (${parts.join(" · ")})` : ""}`;
}
const listText = (v) => (Array.isArray(v) ? v.join(", ") : v == null ? "" : String(v));
/** Where a value came from, said shortly: "recorded", "ledger", "transcript <file>#<line>", "plan description". */
export function sourceText(src) {
  const s = String(src ?? "");
  if (!s) return "";
  if (s === "recorded") return "recorded by fleetctl";
  if (s.startsWith("ledger:")) return "ledger";
  if (s.startsWith("transcript:")) {
    const first = s.slice(11).split(",")[0];
    const name = first.replace(/\\/g, "/").split("/").slice(-2).join("/");
    return `chat transcript ${name}`;
  }
  return s;
}

/**
 * The rows of the detail view for one task or work item: [{ key, label, value, source, missing }]. A work item takes
 * its run (machine, agent, tools, times, tokens…) from its task, said in the source; its words are its own.
 */
export function detailRows(model, item, skillSources) {
  if (!item) return [];
  const task = item.level === "item" && item.parent != null ? model?.byId?.get(item.parent) ?? null : null;
  const own = item.detail ?? {};
  const ownSrc = item.detail_sources ?? {};
  const run = task ? (task.detail ?? {}) : own;
  const runSrc = task ? (task.detail_sources ?? {}) : ownSrc;
  const runHost = task ?? item;
  const from = (src) => (task ? `from its task ${task.id}${src ? `, ${sourceText(src)}` : ""}` : sourceText(src));
  const parts = descParts(item.desc, item.title);
  const rows = [];
  const add = (key, label, value, source) => {
    const v = value == null ? "" : String(value);
    rows.push({ key, label, value: v || NOT_RECORDED, source: v ? source : "", missing: !v });
  };
  for (const [key, label] of DETAIL_FIELDS) {
    if (key === "requires" || key === "why" || key === "problem" || key === "expected") {
      if (own[key] != null) add(key, label, listText(own[key]), sourceText(ownSrc[key]));
      else add(key, label, parts[key], FROM_DESC);
      continue;
    }
    if (key === "machine") {
      const m = item.machine ?? runHost.machine ?? run.machine;
      add(key, label, m, item.machine != null ? "plan" : runHost.machine != null ? from("plan") : from(runSrc.machine));
      continue;
    }
    if (key === "agent") {
      const a = run.agent ? `${run.agent}${run.agent_class ? ` (${run.agent_class})` : ""}` : (runHost.assignee ?? "");
      add(key, label, a, run.agent ? from(runSrc.agent) : from("plan"));
      continue;
    }
    if (key === "harness") {
      add(key, label, run.harness ? `${run.harness}${run.harness_version ? ` ${run.harness_version}` : ""}` : "", from(runSrc.harness));
      continue;
    }
    if (key === "started") {
      const s = run.started ?? runHost.started;
      add(key, label, s ? whenText(s) : "", run.started ? from(runSrc.started) : from("plan"));
      continue;
    }
    if (key === "finished") {
      const f = run.finished ?? runHost.completed;
      add(key, label, f ? whenText(f) : "", run.finished ? from(runSrc.finished) : from("plan"));
      continue;
    }
    if (key === "duration") {
      const s = run.started ?? runHost.started, f = run.finished ?? runHost.completed;
      add(key, label, durationText(s, f), from(run.finished ? runSrc.finished : "plan"));
      continue;
    }
    if (key === "tokens") {
      add(key, label, tokensText(run), from(runSrc.tokens));
      continue;
    }
    if (key === "landed") {
      add(key, label, run.landed ? `${whenText(run.landed)}${run.merge_commit ? ` · ${String(run.merge_commit).slice(0, 10)}` : ""}` : "", from(runSrc.landed));
      continue;
    }
    if (key === "tests") {
      const t = [...(Array.isArray(run.tests) ? run.tests : run.tests ? [run.tests] : []), ...(Array.isArray(run.landing_checks) ? run.landing_checks.map((l) => `landing ${l}`) : [])];
      add(key, label, t.join("\n"), from(runSrc.tests ?? runSrc.landing_checks));
      continue;
    }
    add(key, label, listText(run[key]), from(runSrc[key]));
    // The task's skills sit under the tools; a task that names none has no row.
    if (key === "tools" && item.level === "task" && skillsOf(item).length > 0) {
      rows.push({ key: "skills", label: "Skills", value: skillsText(item, skillSources), source: "plan", missing: false });
    }
  }
  return rows;
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./planmodel.js";
import { isDecision, isClosedDuplicate } from "./counts.js";
import { planView, pickPlaces, editVersion, editSign } from "./planedit.js";
import { registerMod } from "./modreg.js";
registerMod("planmodel", SELF_MOD);
