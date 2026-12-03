// The plan screen's data, with no gpui import so it loads in tests and on every platform.
// Everything here is a pure function of what `fleetctl plan ls --json` and `fleetctl plan export` print:
// the five levels (Planet, Space Station, Ship, Task, Target, named by the plan's own labels), the status
// columns, the dependencies and the counts at each level. The screen (planview.js) only draws this model.

export const LEVELS = ["epic", "feature", "sprint", "task", "item"];
export const STATUSES = ["backlog", "todo", "doing", "review", "blocked", "done"];
export const PRIORITIES = ["urgent", "high", "normal", "low"];
export const DEFAULT_LABELS = { epic: "Planet", feature: "Space Station", sprint: "Ship", task: "Task", item: "Target" };
const PRIO_RANK = { urgent: 0, high: 1, normal: 2, low: 3 };

const arr = (x) => (Array.isArray(x) ? x : x == null ? [] : [x]);

// The level names come from the plan's own labels; a level with no label keeps its default name.
export function levelNames(labels) {
  const out = { ...DEFAULT_LABELS };
  for (const l of LEVELS) if (typeof labels?.[l] === "string" && labels[l] !== "") out[l] = labels[l];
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
  const openTaskSince = (item, since, seen) => {
    if (since == null || seen.has(String(item.id))) return false;
    seen.add(String(item.id));
    for (const k of kids.get(String(item.id)) ?? []) {
      if (k.level === "item") continue;
      if (k.level !== "task") { if (openTaskSince(k, since, seen)) return true; continue; }
      if (k.status !== "done" && (String(k.created ?? "") > since || String(k.started ?? "") > since)) return true;
    }
    return false;
  };
  const rolled = (item, path) => {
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
  return list.map((i) => {
    if (!i || i.level === "task" || i.level === "item") return i;
    const status = rolled(i, new Set());
    return status === i.status ? i : { ...i, status };
  });
}

const emptyCounts = () => ({ total: 0, done: 0, byStatus: Object.fromEntries(STATUSES.map((s) => [s, 0])) });

// The model: items by id, children by parent, and for every item the counts of the tasks below it
// (a task counts itself). `percent` is whole tasks done; an item with no tasks has 0 of 0.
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
  const tally = (item) => {
    const c = emptyCounts();
    if (item.level === "task") {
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
    c.percent = c.total ? Math.round((100 * c.done) / c.total) : 0;
    counts.set(item.id, c);
    return c;
  };
  for (const root of children.get(null) ?? []) tally(root);
  const levelCount = Object.fromEntries(LEVELS.map((l) => [l, list.filter((i) => i.level === l).length]));
  return { items: list, byId, children, counts, order, names: levelNames(labels), levelCount };
}

export const countsOf = (model, id) => model.counts.get(id) ?? { ...emptyCounts(), percent: 0 };
export const childrenOf = (model, id) => model.children.get(id ?? null) ?? [];

// Flat rows of the tree for the screen: an item is shown when every ancestor is open. `open` is a set of ids.
// The tree stops at Ships unless a Ship is opened (its tasks) and a task is opened (its targets).
export function treeRows(model, open) {
  const rows = [];
  const walk = (item, depth) => {
    const kids = childrenOf(model, item.id);
    const isOpen = open?.has?.(item.id) ?? false;
    rows.push({ item, depth, counts: countsOf(model, item.id), hasKids: kids.length > 0, open: isOpen });
    if (isOpen) for (const k of kids) walk(k, depth + 1);
  };
  for (const r of childrenOf(model, null)) walk(r, 0);
  return rows;
}

// A header line: "2 Planets · 3 Space Stations · 5 Ships · 9 Tasks".
export function summaryLine(model) {
  return ["epic", "feature", "sprint", "task"].map((l) => `${model.levelCount[l]} ${plural(model.names[l], model.levelCount[l])}`).join(" · ");
}
// One row's progress text: "3/5 done".
export const progressText = (c) => `${c.done}/${c.total} done`;

// The board: tasks in status columns, optionally only those under one item, ordered by priority then number.
export function boardColumns(model, scopeId) {
  const inScope = (item) => {
    if (!scopeId) return true;
    for (let cur = item, hops = 0; cur && hops < 64; hops++) {
      if (cur.id === scopeId) return true;
      cur = cur.parent != null ? model.byId.get(cur.parent) : null;
    }
    return false;
  };
  const tasks = model.items.filter((i) => i.level === "task" && inScope(i));
  const cols = STATUSES.map((s) => ({ status: s, tasks: [] }));
  for (const t of tasks) (cols.find((c) => c.status === t.status) ?? cols[0]).tasks.push(t);
  for (const c of cols) c.tasks.sort((a, b) => (PRIO_RANK[a.priority] ?? 2) - (PRIO_RANK[b.priority] ?? 2) || (a.ref ?? 1e9) - (b.ref ?? 1e9) || (model.order.get(a.id) ?? 0) - (model.order.get(b.id) ?? 0));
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

// Parse `plan export` text for the labels; anything unreadable gives the default names.
export function labelsFromExport(text) {
  try {
    return levelNames(JSON.parse(String(text ?? "")).labels);
  } catch {
    return levelNames(null);
  }
}

// ---------------------------------------------------------------- the task panel
// Chat: the message goes to the Commander's steering inbox (`inbox send`), which survives a restart.
export const chatCall = (task, text, root) => [["inbox", "send", String(task), String(text)], rootOpt(root)];
// Merge: the task's branch into its Ship's branch. It never runs without the Fleet Admiral's click.
export const mergeCall = (task, root) => [["ship", "merge", String(task)], root ? { repo: root } : {}];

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
