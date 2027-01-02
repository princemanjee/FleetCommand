// Artifacts. The plans and reports firstmate's workers have written (data/<id>/report.md in each
// firstmate home of firstmate-homes.json in the fleet home), to read and to convert into a project's plan.
// A plan's breakdown is a five-level tree: epic > feature > sprint > task > item (plan-tree.json beside
// the report; an older tasks.json gives epic > task). "Convert" makes that breakdown the project's plan:
// it writes data/project-tasks/<Project>.from naming the artifact, which lib.js then loads for the
// project's Tasks and Epics pages. planTree() draws the branching tree, here and on the Epics page.
import * as fs from "./safefs.js";
import { T } from "./tokens.js";
import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { settings, setShared, shared } from "herdr";
import { moving, view, demo, arr, button, card, empty, meter, toast, iconEl, fmHomes, fmExec, fmBacklog, fmPlan, fmRefresh, OK, WARN, BAD, INFO, TASK_EN, barPicture, fmProjects, taskSets, listProjects, spacedockData, isLocalFleet, spacedockLabel, fleetData, machineChip, machineShort, liveListReady, everyPageRead } from "./lib.js";
import { DEFAULT_LABELS, levelNames, plural, LEVELS, rollUpStatuses, onePlanCopies, machineCounts, detailRows, isTaskItem, isCounted, tallied, treeOf } from "./planmodel.js";
import { isClosedDuplicate, taskTally } from "./counts.js";
import { loadFleetChoices, fleetChoicesNow } from "./fleetsel.js";
import { DEMO_PROJECT } from "./demo.js";
import { planCtx, isShort, fullPlan, heldPlan, GONE } from "./planedit.js";
import { ROWS, ROWS_TOP, drawnPart, rowBlocks, countWide, moreRows, planSort, sortSwitch, offlineLine, readDrafts, wantFull, followAuthorized, planRow, planRows, priorityChip, tight, cramped, rowMark, itemPanel, gonePanel, labelsFor, planSaved, resumeEdit, rowTitle, seeSplit } from "./planeditview.js";

import { pause, planHolds, planOld, planPartText, planStopped, planSavedComing, liveHere,liveListed, liveRevNow, liveValues } from "./lib.js";
import { token as liveToken } from "./livestore-read.js";
import { headOf } from "./pagereads.js";
import { createPlanTree, planReaderNow, planSourceOf } from "./plantree.js";
import { FOLLOW_MS } from "./planeditview.js";
import { readState, stateLine } from "./readstate.js";
import { proposalFor } from "./proposalview.js";

const PART = "Reading the whole plan…";
const A = (globalThis.__fvArt ??= { at: 0, busy: 0, list: [], sel: null, tab: "plan", body: {}, open: {}, converting: null });
A.pick ??= {}; // the task or work item whose detail each tree shows (task P10.SS1.SH1.T84)
const EVERY = 60000, PART_EVERY = 1500;
const safe = (s) => String(s ?? "").replace(/[^A-Za-z0-9._-]/g, "");
// A project's plan names its machine the same way on every machine ("PC", "Mac"; task P10.SS1.SH1.T92), where a report
// names this computer or the machine it is on.
const where = (h) => h.where ?? h.machine ?? "this computer";

// ------------------------------------------------------------ data
async function listHome(h) {
  const local = async (d) => {
    const rows = [];
    for (const ent of await fs.readdir(`${d}/data`, { withFileTypes: true }).catch(() => [])) {
      if (!ent.isDirectory()) continue;
      const x = `${d}/data/${ent.name}`, r = `${x}/report.md`;
      const body = await fs.readFile(r, "utf8").catch(() => null);
      if (body == null) continue;
      const files = new Set(await fs.readdir(x).catch(() => []));
      const first = body.split(/\r?\n/)[0] ?? "";
      const a = files.has("plan-tree.json") ? 1 : 0;
      const b = files.has("tasks.json") ? 1 : 0;
      const st = typeof fs.stat === "function" ? await fs.stat(r).catch(() => null) : null;
      const mt = st?.mtime ? st.mtime.toISOString().replace(/\.\d+Z$/, "Z") : "";
      rows.push(`@@ ${ent.name}|${mt}|${a}|${b}|${first}`);
    }
    const froms = [];
    for (const f of await fs.readdir(`${d}/data/project-tasks`).catch(() => [])) {
      if (!f.endsWith(".from")) continue;
      froms.push(`${f.slice(0, -5)}|${(await fs.readFile(`${d}/data/project-tasks/${f}`, "utf8").catch(() => "")).trim()}`);
    }
    const bl = await fs.readFile(`${d}/data/backlog.md`, "utf8").catch(() => "");
    return `${rows.join("\n")}\n@@FROM\n${froms.join("\n")}\n@@BACKLOG\n${bl}`;
  };
  const sh = `for r in "$d"/data/*/report.md; do [ -f "$r" ] || continue; x=$(dirname "$r"); m=$(date -u -r "$r" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null); a=0; b=0; [ -f "$x/plan-tree.json" ] && a=1; [ -f "$x/tasks.json" ] && b=1; echo "@@ $(basename "$x")|$m|$a|$b|$(head -n 1 "$r")"; done; echo @@FROM; for f in "$d"/data/project-tasks/*.from; do [ -f "$f" ] && echo "$(basename "$f" .from)|$(cat "$f")"; done; echo @@BACKLOG; cat "$d/data/backlog.md" 2>/dev/null; true`;
  const out = await fmExec(h, local, sh, 20000, 30000);
  const [head, rest = ""] = out.split(/^@@FROM\n/m);
  const [fromPart, backlog = ""] = rest.split(/^@@BACKLOG\n/m);
  const repoOf = new Map(fmBacklog(backlog).map((x) => [x.id, x]));
  const used = new Map(fromPart.split("\n").map((l) => l.trim().split("|")).filter((x) => x.length === 2).map(([proj, id]) => [id, proj]));
  const list = [];
  for (const line of head.split("\n")) {
    if (!line.startsWith("@@ ")) continue;
    const [id, mtime, tree, tasks, ...title] = line.slice(3).split("|");
    const row = repoOf.get(id);
    list.push({ key: `${h.machine ?? ""}|${id}`, id, h, mtime, hasTree: tree === "1", hasTasks: tasks === "1",
      title: title.join("|").replace(/^#+\s*/, "").trim() || row?.title || id, project: row?.repo ?? "", planOf: used.get(id) ?? null });
  }
  return list;
}
// Task P31.SS1.SH1.T42: two machines never carry the same name on this page. A short name ("Mac") that two machines
// would share gives way to each one's own name. `ids`: the machines the text at hand names; the fleet's are added.
function pageMachine(m, ids = []) {
  const choices = fleetChoicesNow().filter((c) => c.value !== "all" && !c.hosted);
  const bare = (s) => String(s ?? "").replace(/\.local$/i, "");
  const kind = /^(mac|macos|pc|windows|linux)$/i; // a plan's "Mac" says which kind of machine, not which one
  const own = (x) => {
    const local = isLocalFleet(x), c = choices.find((c) => (local ? c.local : c.value === x));
    // This machine's own name: the fleets' list may not have it (with the live store only the store does).
    const said = (local ? [c?.label, c?.host, liveHere()] : [x]).find((s) => s && s !== "This fleet" && !kind.test(s));
    if (said) return { id: bare(c?.host || said).toLowerCase(), name: bare(said) };
    // The store knows this machine only by its kind ("macos"): it is still not the other one of that kind.
    return local && liveHere() ? { id: "local", name: `this ${machineShort(x)}` } : null;
  };
  const tag = machineShort(m);
  const same = new Set([m, ...ids, ...choices.map((c) => c.value)].filter((x) => machineShort(x) === tag).map((x) => own(x)?.id).filter(Boolean));
  return same.size > 1 ? (own(m)?.name ?? tag) : tag;
}
// Each commissioned spacedock's own plan (`fleetctl plan list --json`), listed first: its tree and map
// need no report or conversion. Its body is built here, so loadBody never reads a file for it.
// Task P10.SS1.SH1.T83: a project has one plan, whichever machines hold a copy (`one`: { machines, hidden } from
// planmodel.onePlanCopies). The entry is the project's, named once; it says which machine holds the plan, which other
// machines hold copies and how its Tasks are spread across machines.
// `holds` (lib.js planHolds): how much of the plan `items` are. A part is not counted (task P30.SS1.SH1.T60).
// Its body is made when it is first asked for, and `letBody` gives it back with the list it is made of (task P30.SS2.SH2.T9): of
// some thirty plans one is on screen, and a large one laid out is tens of megabytes.
export function spacedockPlanEntry(sd, items, one = null, holds = "all") {
  const part = holds !== "all", at = Date.now();
  const name = one ? String(sd.name) : spacedockLabel(sd); // one entry per project; else with its folder when its fleet holds two of its name (bug B45)
  const h = { machine: isLocalFleet(sd.fleet) ? null : String(sd.fleet), ...(one ? { where: pageMachine(one.machines[0], one.machines) } : {}) };
  let from = arr(items).filter((x) => x && x.id != null && x.title && LEVELS.includes(x.level)), body = null;
  return { key: `sd|${sd.slug}`, id: name, h, mtime: "", hasTree: from.length > 0, hasTasks: false,
    title: `${name} plan`, project: name, planOf: name, spacedock: true, ...(part ? { part, whole: (all) => (sd ? spacedockPlanEntry(sd, all, one).body.textOf : () => "") } : {}), ctx: planCtx(sd),
    size: from.length, has: (id) => Boolean(from?.some((x) => String(x.id) === id)),
    // Its Plan tab's text over other rows than its own: those of a plan read level by level (lazyPlan). Counted when it is asked for.
    textOver(rows, partWords) { let f = null; return (names) => (sd ? (f ??= planText(sd, rows, one, partWords, name))(names) : ""); },
    get built() { return body != null; },
    get left() { return from == null; }, // its rows were given back
    get body() { return from ? (body ??= planBody(sd, from, one, part, name, at)) : { text: "", tree: [], labels: null, project: name, loading: true, at: 0 }; },
    letBody(all = false) { body = null; if (all) from = sd = one = null; } }; // the project it was made from holds the plan too
}
function planBody(sd, items, one, part, name, at) {
  const tree = rollUpStatuses(items.map((x) => ({ ...x, id: String(x.id), parent: x.parent == null ? null : String(x.parent), status: x.status ?? "backlog" })));
  const textOf = planText(sd, tree, one, part, name);
  return { text: textOf(DEFAULT_LABELS), textOf, tree, labels: null, project: name, at };
}
/** The Plan tab's text of `tree`, as a function of the plan's names for its levels. `part`: its rows are not the whole plan. */
function planText(sd, tree, one, part, name) {
  // Counted once: the text is kept beside other rows (`whole`), and must not hold these.
  const levels = LEVELS.map((l) => [l, tree.filter((x) => (l === "task" ? isTaskItem(x) : x.level === l)).length]).filter(([, n]) => n > 0);
  const counts = (names) => levels.map(([l, n]) => countedLabel(n, names[l], plural(names[l], 2))).join(" · ");
  const taskItems = tree.filter(isTaskItem), twice = taskItems.filter(isClosedDuplicate).length;
  const { done } = taskTally(taskItems);
  const tasks = taskItems.length - twice;
  const byMachine = [...machineCounts(tree)].filter(([m]) => m);
  const ids = [...(one?.machines ?? []), ...byMachine.map(([m]) => m)];
  const on = (m) => pageMachine(m, ids);
  const held = one ? `\n\nOne plan for the project, held on ${on(one.machines[0])}${one.machines.length > 1 ? `; ${one.machines.slice(1).map(on).join(", ")} ${one.machines.length > 2 ? "hold copies that merge" : "holds a copy that merges"} into it` : ""}.` : "";
  // Two spellings of one machine are one count.
  const counted = new Map();
  for (const [m, n] of byMachine) counted.set(on(m), (counted.get(on(m)) ?? 0) + n);
  const spread = [...counted].map(([m, n]) => `${n} on ${m}`).join(", ");
  // In the plan's own names for its levels once they are read (labelsFor).
  return (names) => `# ${name}\n\nThe plan of the spacedock ${sd.name} (${sd.path}), as \`fleetctl plan list\` gives it${planOld(sd) ? `, ${planOld(sd)}` : ""}.${held}\n\n${part ? PART : counts(names) || "No items yet."}${tasks && !part ? `\n\n${done} of ${tasks} ${plural(names.task, 2)} done${twice ? `; ${twice} more closed as duplicates` : ""}.` : ""}${spread && !part ? `\n\nTasks and work items by machine: ${spread}.` : ""}`;
}
async function spacedockPlans() {
  const out = [];
  // A list that cannot be read fails the whole read (loadArtifacts says why): an empty one here said "No plans yet".
  const sds = arr(await listProjects()).filter((sd) => sd && !sd.loose && sd.path);
  const choices = await loadFleetChoices().catch(() => fleetChoicesNow());
  const home = (await fleetData().catch(() => null))?.planHome ?? null; // `plan home --json` (task P10.SS1.SH1.T83)
  for (const one of onePlanCopies(sds, { choices, home })) {
    let used = one, err = null; // why a copy could not be read, for a plan no copy gave
    const planOf = async (sd) => { try { return (await spacedockData(sd))?.plan; } catch (e) { err ??= e; return null; } };
    let plan = await planOf(one.sd); // the spacedock's snapshot (plan task 157)
    // Task P10.SS1.SH1.T92: every registered project is listed. When the home's copy has no plan (the PC's OmniRoute,
    // whose plan is the Mac's), the next real copy's plan is shown, in the same order on every machine; a project
    // with no plan anywhere is listed with none, never left out.
    if (!Array.isArray(plan))
      for (const a of one.alt ?? []) {
        const p2 = await planOf(a.sd);
        if (!Array.isArray(p2)) continue;
        plan = p2;
        used = { ...one, sd: a.sd, machines: [a.machine, ...one.machines.filter((m) => m !== a.machine)] };
        break;
      }
    const kept = heldPlan(planCtx(used.sd)?.key, arr(plan));
    out.push(Object.assign(spacedockPlanEntry(used.sd, kept.items, used, planHolds(used.sd, plan)), { gone: kept.gone, err: Array.isArray(plan) ? null : err }));
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}
// Demo mode reads nothing: the demo project's epics and their Tasks, as one spacedock plan (bug B14: the
// page stayed on "Loading plans…" because demo mode returned before marking the list read).
export function demoArtifacts() {
  const items = arr(DEMO_PROJECT.tasks).map((x) => ({ id: x.id, title: x.title, status: x.status,
    level: x.kind === "epic" ? "epic" : "task", parent: x.epic ?? null }));
  return [spacedockPlanEntry({ name: DEMO_PROJECT.name, slug: DEMO_PROJECT.slug, path: DEMO_PROJECT.dir, fleet: "local" }, items)];
}
// Task P30.SS1.SH1.T64: `A.unread` while the copy the plans are listed from is not in: nothing is listed then, the plans of
// before stay, and the next draw tries again. An empty list read too early said "No plans yet" on a slow PC.
export async function loadArtifacts(force = false, waitMs = 5000) {
  if (demo()) {
    A.list = demoArtifacts();
    if (!A.list.some((x) => x.key === A.sel)) A.sel = A.list[0]?.key ?? null;
    A.at = Date.now(); A.busy = 0; A.demo = true;
    return;
  }
  if (A.demo) { A.demo = false; A.list = []; A.at = 0; force = true; } // leaving demo mode drops the demo plans
  // The rest of the plan on screen came into the window's copy: it is listed again soon, not after the minute.
  // (A plan read level by level is always a part in the list, and follows its own changes: lazyPlan.)
  const cur = A.list.find((x) => x.key === A.sel), rev = liveRevNow();
  if (!force && Date.now() - A.at < (cur?.part && rev !== A.rev && A.lazy?.key !== cur.key ? PART_EVERY : EVERY)) return;
  if (A.busy && Date.now() - A.busy < 30000) return;
  A.busy = Date.now();
  A.rev = rev;
  A.unread = !(await liveListReady(waitMs)); // an early read found no plan and kept that (task P30.SS1.SH1.T19)
  if (A.unread) { A.busy = 0; return; }
  try {
    const all = [];
    for (const h of await fmHomes()) { try { all.push(...(await listHome(h))); } catch {} }
    const plans = await spacedockPlans();
    // Laid out and counted here, not in the first draw of it (task P30.SS1.SH1.T101): the one on screen (`choose` has the others).
    await laidOut(plans.find((x) => x.key === A.sel) ?? (A.sel ? null : plans[0]));
    A.list = [...plans, ...all.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)))];
    A.err = null;
    if (!A.sel && A.list.length) A.sel = A.list[0].key;
  } catch (e) { A.err = e; } // the plans of before stay, and the page says why no newer ones are here
  // An early empty read (before spacedocks loaded) retries in 5 s instead of staying empty for a minute.
  A.at = A.list.length ? Date.now() : Date.now() - EVERY + 5000; A.busy = 0;
}
async function laidOut(a) {
  if (!a?.spacedock || !a.size || lazyCopy(a)) return; // one read level by level is laid out from its summary, when that is in
  await pause(1);
  const { tree } = a.body;
  await pause(1);
  mapFacts(treeOf(a.ctx?.key ?? null, tree, planSort()));
}
/** A plan of more items than this is laid out before it is put on screen, in steps of its own. */
const LARGE = 300;
/** Puts entry `x` on screen; `then` says what else that changes. */
export function choose(x, cx, then = () => {}) {
  A.chosen = x.key;
  const show = () => { if (A.chosen === x.key) { A.sel = x.key; then(); } }; // unless another was picked meanwhile
  if (!(x.size > LARGE) || x.built) return show();
  cx.spawn(async (cx) => { await laidOut(x); show(); cx.notify(); });
}
/**
 * Task P30.SS2.SH2.T9: the project, { name, machine }, whose plan is on screen here (null: a report, or none). The page then is
 * one of that project's (livestart.js), so its plan comes from the same copy as its Plan page, and is let go with it.
 */
export function artifactPlan() {
  const a = demo() ? null : A.list.find((x) => x.key === A.sel);
  return a?.ctx ? { name: a.ctx.name, machine: isLocalFleet(a.ctx.fleet) ? liveHere() : liveToken(a.ctx.fleet) } : null;
}
/** The page was left: its list stays, to be drawn at once, and all that was read and laid out for it goes. False: its list is being read, ask again. */
export function letArtifactsGo() {
  if (A.demo) return true;
  if (A.busy && Date.now() - A.busy < 30000) return false;
  for (const x of A.list) { x.letBody?.(true); delete x.wholeOf; delete x.wholeText; }
  dropLazy();
  A.body = {};
  A.shown = null;
  A.at = 0;
  return true;
}

// ------------------------------------------------------------ a project's plan, level by level (task P31.SS1.SH1.T37)
// The owner's design of 30 Dec 2026: the breakdown opens with its top level; a level's rows are read when it is opened and an
// item's details when it is clicked, and both are given back when it is closed. The page holds no whole plan and reads none: a
// project's plan was once a page of that project (5,117 values for FleetCommand's, each Task with its details), was laid out
// again here, and its file was read again every 10 s while an authorized Task had not started.
/** The summary is asked for what changed this often; sooner once the project's own numbers moved, and after a read that failed. */
const TREE_EVERY = 60000, TREE_SOON = 2000, TREE_AGAIN = 5000;
/** A read or a look that has not come back after this long was lost with the view that began it (ms). */
const TREE_LOST = 60000;
/** Whose copy of which plan entry `a` is in the live store, { name, machine }; null for one that is read whole. */
function lazyCopy(a) {
  if (!a?.spacedock || !a.ctx || demo() || !liveListed() || !planReaderNow()) return null;
  const machine = isLocalFleet(a.ctx.fleet) ? liveHere() : liveToken(a.ctx.fleet);
  return machine ? { name: a.ctx.name, machine } : null;
}
function dropLazy() {
  const z = A.lazy;
  A.lazy = null;
  try { z?.t.close(); } catch {}
}
/** The breakdown of entry `a`, begun when there is none: { key, t, ... }, or null for a plan that is read whole. One at a time. */
function lazyOf(a) {
  const copy = lazyCopy(a), reader = copy ? planReaderNow() : null;
  if (!copy) { dropLazy(); return null; }
  if (A.lazy?.key === a.key && A.lazy.reader === reader) return A.lazy;
  dropLazy();
  const source = planSourceOf(copy);
  if (!source) return null;
  return (A.lazy = { key: a.key, reader, copy, t: createPlanTree(source), sig: null, asked: 0, reading: 0, tick: 0, sum: undefined, text: null, go: null });
}
/** The levels that stand open in the tree `ns` changed: what the page shows is worked out again. */
const openMoved = () => { A.openVer = (A.openVer ?? 0) + 1; };
/**
 * The plan on screen, read level by level: what the draw needs of it, { t, tree, part, note, textOf, labels, at }, or null for a
 * plan that is read whole. Asks for the summary when it is due, and for the rows and details the page shows now.
 */
function lazyPlan(a, cx) {
  const z = lazyOf(a);
  if (!z) return null;
  const t = z.t, now = Date.now(), ns = `a:${a.key}`;
  // A link to one item (planGo) that came before the summary: the levels above it open once it is known.
  if (z.go && t.whole()) {
    const path = t.path(z.go.id);
    if (path) { const open = (A.open[ns] = {}); for (const id of path) open[id] = true; openMoved(); }
    z.go = null;
  }
  // The project's own numbers come with what every page shares: they move when its plan does.
  const sum = headOf(liveValues(), `${liveToken(z.copy.machine)}.${liveToken(z.copy.name)}`);
  if (z.waits?.rev !== t.rev()) z.waits = { rev: t.rev(), on: t.items().some((x) => x.authorized?.at && !x.authorized.off && ["backlog", "todo", "blocked"].includes(x.status)) };
  const every = !z.asked ? 0 : t.err() ? TREE_AGAIN : sum !== z.sum ? TREE_SOON : z.waits.on ? FOLLOW_MS : TREE_EVERY;
  const reads = z.reading && now - z.reading < TREE_LOST;
  if (!reads && (z.due || now - z.asked >= every)) {
    z.reading = z.asked = now; z.sum = sum; z.due = false;
    cx.spawn(async (cx) => { await t.read().catch(() => {}); z.reading = 0; cx.notify(); });
  }
  const pick = (A.tab === "tree" ? A.pick[ns] : A.tab === "map" ? A.pick[`m:${a.key}`] : null) ?? null;
  const sig = `${A.tab}|${A.openVer ?? 0}|${pick ?? ""}`;
  if (sig !== z.sig) {
    z.sig = sig;
    const open = A.tab === "tree" ? Object.keys(A.open[ns] ?? {}).filter((id) => A.open[ns][id]) : [];
    const want = { open, all: A.tab === "map", pick };
    cx.spawn(async (cx) => {
      await t.show(want);
      cx.notify();
      // The Tasks the clicked one comes after are named in its panel: their rows too, wherever they stand.
      const x = pick ? t.items().find((y) => y.id === pick) : null, also = arr(x?.after).map(String);
      if (also.length && z.sig === sig) { await t.show({ ...want, also }); cx.notify(); }
    });
  }
  // The next look: soon while something is read (the view that asked may be gone by then), else when the summary is due again.
  if (!(z.tick && now - z.tick < TREE_LOST)) {
    z.tick = now;
    cx.timer?.after?.(z.reading || t.busy() ? 300 : Math.max(1000, every - (now - z.asked)), (cx) => { z.tick = 0; if (A.lazy === z) cx.notify(); });
  }
  const part = t.whole() ? null : t.err() ? `The plan could not be read from the live store: ${t.err()}. It is asked again.` : planPartText(t.size());
  const note = t.whole() && t.err() ? `The plan could not be read again from the live store (${t.err()}). This is how it last was.` : null;
  const tree = t.items();
  if (z.text?.tree !== tree || z.text.part !== part) z.text = { tree, part, of: a.textOver(tree, part) };
  return { t, tree, part, note, textOf: z.text.of, labels: t.labels(), at: t.at() };
}
/** The names of the row blocks this page may show now. */
export const artifactTrees = () => (A.tab === "tree" ? [`tree a:${A.sel ?? A.list[0]?.key}`] : []);
/**
 * The page is on screen when values went (task P30.SS2.SH2.T9): every plan of its list but the one shown held its project as it was, for
 * the minute until the list is read again. The next draw reads it. False: it is being read, ask again.
 */
export function letListGo(gone) {
  if (gone) A.old = true;
  if (A.demo || !A.old) return true;
  if (A.busy && Date.now() - A.busy < 30000) return false;
  const on = onScreen();
  for (const x of A.list) if (x !== on) { x.letBody?.(true); delete x.wholeOf; delete x.wholeText; }
  A.old = false;
  A.at = 0;
  return true;
}
const onScreen = () => A.list.find((x) => x.key === A.sel) ?? A.list[0];
/** The key of the project whose plan is on screen here (planedit.js planCtx), or null. */
export const artifactKey = () => onScreen()?.ctx?.key ?? null;
/** How long an entry just put on screen waits for its saved copy to begin to load (livestart.js VIEW_EVERY_MS), before its file is read. */
const COPY_WAIT_MS = 400;
function planComing(a, cx) {
  if (planSavedComing(a.ctx, Boolean(a.part))) return true;
  const left = liveListed() ? A.shownAt + COPY_WAIT_MS - Date.now() : 0;
  if (left > 0 && A.waited !== A.shownAt) { A.waited = A.shownAt; cx.timer?.after?.(left + 20, (cx) => cx.notify()); }
  return left > 0;
}
async function loadBody(a) {
  const id = safe(a.id);
  const local = async (d) => {
    const x = `${d}/data/${id}`;
    const rep = await fs.readFile(`${x}/report.md`, "utf8");
    const tree = await fs.readFile(`${x}/plan-tree.json`, "utf8").catch(() => fs.readFile(`${x}/tasks.json`, "utf8").catch(() => ""));
    return `${rep}\n@@TREE\n${tree}`;
  };
  const dir = `$d/data/${id}`;
  const sh = `cat "${dir}/report.md"; echo; echo @@TREE; cat "${dir}/plan-tree.json" 2>/dev/null || cat "${dir}/tasks.json" 2>/dev/null; true`;
  const out = await fmExec(a.h, local, sh, 20000, 30000);
  const [text, plan = ""] = out.split(/^@@TREE\n/m);
  const p = fmPlan(plan);
  return { text, tree: p.tree, labels: p.labels ?? null, project: p.project || a.project, at: Date.now() };
}
// One is on screen; the others are read or laid out again when they are opened (task P30.SS2.SH2.T9). `lazy`: it is read level by
// level, and its own rows in the list are not laid out either.
function onScreenIs(a, lazy = false) {
  if (A.shown === a.key) return;
  A.shown = a.key;
  A.shownAt = Date.now();
  for (const k of Object.keys(A.body)) if (k !== a.key || lazy) delete A.body[k];
  for (const x of A.list) if (x.key !== a.key || lazy) { x.letBody?.(); delete x.wholeOf; delete x.wholeText; }
}
function ensureBody(a, cx) {
  onScreenIs(a);
  // A project's plan came with the list: its newest one is drawn at once, never the one of a minute ago.
  if (a.spacedock && a.body) return (A.body[a.key] = a.body);
  const b = A.body[a.key];
  if (b && (b.loading || Date.now() - b.at < EVERY)) return b;
  A.body[a.key] = { ...(b ?? { text: "", tree: [] }), loading: true };
  cx.spawn(async (cx) => {
    const got = await loadBody(a).catch((e) => ({ text: "", tree: [], err: String(e?.message ?? e), at: Date.now() }));
    if (A.shown === a.key) A.body[a.key] = got;
    cx.notify();
  });
  return A.body[a.key];
}
async function convert(a, project) {
  const proj = safe(project), id = safe(a.id);
  if (!proj || !id) throw new Error("no project to convert into");
  if (proj !== String(project)) throw new Error(`the project name "${project}" has characters a plan file name cannot hold; rename it in firstmate's project list (letters, digits, . _ -)`);
  const local = async (d) => {
    await fs.mkdir(`${d}/data/project-tasks`, { recursive: true });
    await fs.writeFile(`${d}/data/project-tasks/${proj}.from`, id);
    return "ok";
  };
  const sh = `mkdir -p "$d/data/project-tasks" && printf %s '${id}' > "$d/data/project-tasks/${proj}.from" && echo ok`;
  await fmExec(a.h, local, sh, 15000);
  fmRefresh();
  A.at = 0;
}

// ------------------------------------------------------------ the branching tree
const LEVEL = { epic: INFO, feature: "#b48ead", sprint: WARN, task: OK, item: "#9aa3ad" }; // each level's colour; its name is the plan's (levelNames)
const STATE_COLOR = { done: OK, doing: OK, review: INFO, blocked: BAD, todo: INFO, backlog: "#9aa3ad" };
// The status words are the ones every page uses (TASK_EN).
const STATE = Object.fromEntries(Object.entries(STATE_COLOR).map(([s, c]) => [s, [TASK_EN[s], c]]));
// A tree row's status word and colour. A parent's status is the rolled one (rollUpStatuses, the same as `fleetctl plan list`).
export const rowStatus = (x) => STATE[x.status] ?? STATE.backlog;
// "1 epic", "2 epics": a count of one takes the singular (task 162).
export const countedLabel = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// The palette's "plan-open:<id>" and "plan-pick:<id>" (task P10.SS1.SH1.T84): the plans page shows the plan that holds
// the item on its Breakdown tab, with only the item's branch open down to it, and the item opened to its children;
// "plan-pick" also shows the item's detail, as a click on its row does. A check drives the real window with them.
export async function planGo(id, pick) {
  if (!A.at) await loadArtifacts();
  const want = String(id ?? "").trim();
  // Task P31.SS1.SH1.T37: of a plan that is read level by level the list knows the unfinished items only. Its summary knows them
  // all: the plan on screen is asked first, then the list, then the plan of the project in view.
  const go = async (a, known = false) => {
    const z = lazyOf(a);
    if (!z) return false;
    if (!known && !z.t.whole()) await z.t.read().catch(() => {});
    if (A.lazy !== z || (!known && !z.t.has(want))) return false;
    const ns = `a:${a.key}`, path = z.t.path(want);
    if (path) { const open = (A.open[ns] = {}); for (const p of path) open[p] = true; openMoved(); } else z.go = { id: want };
    if (pick) A.pick[ns] = want; else delete A.pick[ns];
    A.sel = a.key; A.tab = "tree"; A.wantPlan = false;
    return true;
  };
  const here = A.lazy?.t.has(want) ? A.list.find((x) => x.key === A.lazy.key) : null;
  if (here && (await go(here))) return true;
  const holder = () => A.list.find((x) => (x.has ? x.has(want) : arr(x.body?.tree).some((y) => y.id === want)));
  // "Not in any plan" only once the plans are read whole: while one is here in part it is waited for (task P30.SS2.SH2.T1).
  for (const end = Date.now() + PICK_WAIT_MS; !holder() && !plansWhole() && !A.list.some(lazyCopy) && Date.now() < end; ) { await pause(300); await loadArtifacts(true, 1000); }
  const a = holder();
  if (a && lazyCopy(a)) return go(a, true);
  if (!a) {
    const slug = view()?.slug ?? shared("mp.project"), mine = [onScreen(), A.list.find((x) => x.key === `sd|${slug}`)].filter((x) => x && lazyCopy(x));
    for (const x of new Set(mine)) if (await go(x)) return true;
    return false;
  }
  if (a.size > LARGE && !a.built) await laidOut(a);
  const items = arr(a.body.tree);
  const byId = new Map(items.map((x) => [x.id, x]));
  const ns = `a:${a.key}`;
  const open = (A.open[ns] = {});
  for (const x of items) open[x.id] = false;
  for (let cur = byId.get(want), hops = 0; cur && hops < 64; hops++) { open[cur.id] = true; cur = cur.parent != null ? byId.get(cur.parent) : null; }
  if (pick) A.pick[ns] = want; else delete A.pick[ns];
  A.sel = a.key;
  A.tab = "tree";
  A.wantPlan = false;
  return true;
}

// The panel of the item picked in a tree (`o`: see planeditview.js): its title, status and full details, with Edit and the
// moves (task P30.SS1.SH1.T62). A task or work item adds what was recorded of its run (task P10.SS1.SH1.T84): every field
// of planmodel.detailRows, its value or "not recorded", and where the value came from.
function itemDetailCard(o, t, id, progress) {
  const { ns, view: { byId } } = o;
  const x = byId.get(id);
  if (!x) return gonePanel(o, t);
  const path = [];
  for (let cur = x.parent != null ? byId.get(x.parent) : null, hops = 0; cur && hops < 64; hops++) { path.unshift(cur.title); cur = cur.parent != null ? byId.get(cur.parent) : null; }
  const run = x.level !== "task" && x.level !== "item" ? null : v_flex().gap(T.sp.sm).children(detailRows({ byId }, x).filter((r) => r.key !== "requires" || String(r.value).trim() !== String(x.desc ?? "").trim()).map((r) => v_flex().id(`mp-pt-${ns}-d-${r.key}`).gap(1)
    .child(h_flex().gap(T.sp.sm).items_center()
      .child(div().flex_none().text_size(T.text.xs).font_medium().text_color(t.muted).child(r.label))
      .when(Boolean(r.source), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(T.text.xs).text_color(t.dim).child(r.source))))
    .child(div().text_size(T.text.sm).text_color(r.missing ? t.dim : t.foreground).whitespace_normal().child(cardText(r)))));
  return itemPanel(o, t, x, { path: path.join(" › "), status: rowStatus(x), progress, extra: run });
}
// A description field longer than the card holds is cut at a word, the full text being the item's own (plan detail).
const CARD_TEXT_MAX = 320;
export function cardText(r) {
  const v = String(r?.value ?? "");
  if (!["requires", "why", "problem", "expected"].includes(r?.key) || v.length <= CARD_TEXT_MAX) return v;
  const cut = v.slice(0, CARD_TEXT_MAX);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), CARD_TEXT_MAX - 40))}…`;
}

// Draws items (id, level, parent, title, status) as one tree with branch lines. `ns` keeps each tree's
// open/closed rows apart. Epics start open; with `edit.closed` (Artifacts, task P31.SS1.SH1.T37) it opens with its top level
// only. A click on a row opens the item in its panel and its branch below it; a second click closes the branch. `edit.lazy`:
// the plan is read level by level (plantree.js), so a row of an open level may not be here yet: it is drawn when it is. `edit` ({ host, ctx, why, cx }) says where the plan is written (`ctx`), so its items can be
// changed and moved (task P30.SS1.SH1.T62); without it the tree is read only.
// The Tasks an "n of m done" holds are those the Plan page counts (planmodel.js isCounted); the others are still listed and drawn.
function planObj(items, ns, labels, { host = null, ctx = null, why = "", refresh = null, partial = null } = {}) {
  const sort = planSort();
  const words = levelNames(labels);
  // Laid out once per plan, change and sort, not on every draw: a plan holds thousands of items.
  return { host, ns, ctx, why, sort, partial, view: treeOf(ctx?.key ?? null, items, sort), sel: A.pick[ns] ?? null, names: (l) => words[l] ?? l,
    pick: (id) => { A.pick[ns] = id; }, close: (cx) => { delete A.pick[ns]; cx.notify(); }, refresh: refresh ?? (() => {}) };
}
// The open item's panel: beside the page where the page has room for it (workspace.js takeSide), else handed back to stand in it.
function openPanel(o, t, progress) {
  const panel = o.sel ? itemDetailCard(o, t, o.sel, progress) : null;
  if (!panel || !o.host?.takeSide) return panel;
  o.host.takeSide();
  o.host.side = panel;
  return null;
}
const doneText = (d, n) => `${d} of ${n} ${n === 1 ? "task" : "tasks"} done`;
export function planTree(t, items, ns, labels = null, edit = {}) {
  const part = edit.part ?? null; // the words in place of every count while `items` are a part of the plan (task P30.SS1.SH1.T60)
  const o = planObj(items, ns, labels, edit), { host, ctx } = o;
  seeSplit(o, edit.cx);
  o.blocks = rowBlocks(host, ns, edit.cx); // the rows in views of their own, where the window can (task P30.SS2.SH1.T11)
  items = o.view.items;
  if (ctx && !edit.lazy && !edit.partial && o.sel && o.view.byId.get(o.sel)?.desc === undefined && edit.cx) wantFull(ctx, edit.cx); // a short row, with no details
  const name = o.names;
  const many = (l) => plural(name(l), 2);
  const levelHere = (l) => edit.partial?.totals?.[l] ?? totals[l];
  const counted = (n, l) => countedLabel(n, name(l), many(l));
  // Each machine's name once a draw, not once a row: a row's look through every item was most of a big plan's draw.
  let machines = null;
  const names = new Map();
  const machineName = (m) => {
    machines ??= [...new Set(items.map((i) => i.machine).filter(Boolean))];
    if (!names.has(m)) names.set(m, pageMachine(m, machines));
    return names.get(m);
  };
  const kids = o.view.kids;
  const open = (A.open[ns] ??= {});
  // Under Artifacts (`edit.closed`) nothing is open until it is opened; the Epics page still begins with its epics open.
  const first = edit.closed ? () => false : (x) => x.level === "epic";
  const isOpen = (x) => open[x.id] ?? (open["*"] ? true : first(x));
  const here = edit.lazy ? (x) => x.title !== undefined : () => true;
  const { roll, totals } = tallied(o.view);
  const roots = kids.get("") ?? [];
  const every = [];
  const walk = function walk(x, guides, last, depth) {
    every.push({ x, lead: depth ? `${guides}${last ? "└─ " : "├─ "}` : "", depth });
    if (!isOpen(x)) return;
    if (x.more) { every.push({ x: { id: `${x.id}/reading`, parent: x.id, reading: true }, lead: `${guides}${depth ? "   " : ""}└─ `, depth: depth + 1 }); return; }
    const c = (kids.get(x.id) ?? []).filter(here);
    c.forEach((y, i) => walk(y, depth ? `${guides}${last ? "   " : "│  "}` : "", i === c.length - 1, depth + 1));
  };
  roots.filter(here).forEach((x) => walk(x, "", true, 0));
  edit.partial?.see({ pick: o.sel, open: every.filter((r) => r.x.more && isOpen(r.x)).map((r) => r.x.id), all: Boolean(open["*"]) });
  const most = A.most?.[ns] ?? ROWS, rows = every.slice(0, most);
  const all = roots.reduce((s, x) => ({ n: s.n + (roll.get(x.id)?.n ?? 0), d: s.d + (roll.get(x.id)?.d ?? 0) }), { n: 0, d: 0 });
  const setAll = (v) => (_e, cx) => { for (const x of items) open[x.id] = v; if (v && edit.partial) { for (const k of Object.keys(open)) delete open[k]; open["*"] = true; } else delete open["*"]; openMoved(); cx.notify(); };
  const toLevel = (lv) => (_e, cx) => { const cut = Object.keys(LEVEL).indexOf(lv); for (const x of items) open[x.id] = Object.keys(LEVEL).indexOf(x.level) < cut; delete open["*"]; edit.partial?.readAll(); openMoved(); cx.notify(); };
  const countW = countWide(roots.map((x) => { const r = roll.get(x.id); return r ? `${r.d}/${r.n}` : ""; }), 52);
  const row = ({ item: x, lead, toggle }) => {
    if (x.reading) return h_flex().id(`mp-pt-${ns}-${x.id}`).h(T.h.rowTall).px(T.sp.md).gap(T.sp.sm).items_center().text_size(T.text.xs)
      .child(div().flex_none().font_family("JetBrains Mono").text_size(T.text.sm).text_color(t.dim).child(lead)).child(div().text_color(t.muted).child("Reading…"));
    const c = kids.get(x.id) ?? [];
    const color = LEVEL[x.level] ?? t.dim, label = name(x.level);
    const [stLabel, stColor] = rowStatus(x);
    const r = roll.get(x.id) ?? { n: 0, d: 0 };
    const has = c.length > 0 || Boolean(x.more);
    const mark = rowMark(o, t, x);
    // Only the calls that say something, and the small size of the words once, on the row (task P30.SS2.SH1.T11): 33 rows of 120
    // calls were most of what a draw has.
    const picked = A.pick[ns] === x.id, small = tight(o), counts = has && x.level !== "task";
    let el = h_flex().id(`mp-pt-${ns}-${x.id}`).h(T.h.rowTall).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).text_size(T.text.xs);
    if (picked) el = el.bg(t.selected ?? t.hover);
    el = planRow(o, t, el.hover((s) => s.bg(t.hover)), x, { toggle, open: isOpen(x) });
    if (lead) el = el.child(div().flex_none().font_family("JetBrains Mono").text_size(T.text.sm).text_color(t.dim).child(lead));
    el = el.child(has ? div().id(`mp-pt-${ns}-tw-${x.id}`).flex_none().w(T.icon.row).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation?.(); toggle(o.blocks?.pageCx ?? cx); }).child(iconEl(isOpen(x) ? "chevron-down" : "chevron-right", t.muted, T.icon.row)) : div().flex_none().w(T.icon.row))
      .child(cramped(o) ? div().id(`mp-pt-${ns}-lv-${x.id}`).flex_none().size(T.dot).bg(color).tooltip(label)
        : div().flex_none().px(T.sp.sm).rounded(T.r.chip).bg(`${color}22`).font_medium().text_color(color).child(label));
    let title = rowTitle(`mp-pt-${ns}-title-${x.id}`, x.title);
    if (x.level === "epic") title = title.text_size(T.text.base);
    if (x.level === "epic" || x.level === "feature") title = title.font_medium();
    el = el.child(title.text_color(x.level === "item" ? t.muted : t.foreground));
    if (mark) el = el.child(mark);
    // The machine the Task or work item is assigned to (task P10.SS1.SH1.T83).
    if (x.machine && (x.level === "task" || x.level === "item")) el = el.child(machineChip(t, x.machine, undefined, machineName(x.machine)));
    // With a detail open beside the tree the progress columns give the titles their room (task P10.SS1.SH1.T84).
    if (counts && !small && !part) el = el.child(div().flex_none().w(60).child(meter(t, r.n ? (100 * r.d) / r.n : 0, OK)));
    if (counts) el = el.child(div().flex_none().w(countW).whitespace_nowrap().text_color(t.dim).child(part ? "…" : `${r.d}/${r.n}`));
    // Beside an open panel or in a narrow window the status is its dot, so the titles are not cut.
    let st = h_flex().id(`mp-pt-${ns}-st-${x.id}`).flex_none().gap(T.sp.sm).items_center().text_color(stColor).tooltip(`Status: ${stLabel}`)
      .child(div().size(T.dot).rounded_full().bg(stColor));
    if (!small) st = st.w(92).child(stLabel);
    return el.child(priorityChip(o, t, x)).child(st);
  };
  const sel = o.sel ? o.view.byId.get(o.sel) : null;
  const sum = sel ? roll.get(sel.id) : null;
  const panel = openPanel(o, t, sum?.n && sel.level !== "task" && sel.level !== "item" ? part ?? doneText(sum.d, sum.n) : "");
  return v_flex().gap(T.sp.md)
    .when(Boolean(edit.note || edit.extra), (el) => el.child(h_flex().gap(T.sp.md).items_center()
      .child(div().id(`mp-pt-${ns}-note`).flex_1().min_w(0).text_size(T.text.sm).text_color(t.muted).child(edit.note ?? "")).when(Boolean(edit.extra), (x) => x.child(edit.extra))))
    .when(Boolean(offlineLine(t, o)), (el) => el.child(offlineLine(t, o)))
    .child(h_flex().gap(T.sp.md).items_center().flex_wrap()
      .child(div().max_w_full().whitespace_normal().text_size(T.text.sm).text_color(t.muted).child(part ?? [...Object.keys(LEVEL).filter((l) => levelHere(l)).map((l) => counted(edit.partial?.totals?.[l] ?? totals[l], l)), doneText(all.d, all.n)].join(" · ")))
      .child(div().flex_1())
      .child(sortSwitch(t, ns))
      .children(Object.keys(LEVEL).filter((l) => levelHere(l) && l !== "epic").map((l) => button(t, `mp-pt-${ns}-to-${l}`, `Show ${many(l)}`, toLevel(l), { small: true, ghost: true })))
      .child(button(t, `mp-pt-${ns}-exp`, "Expand all", setAll(true), { small: true, ghost: true }))
      .child(button(t, `mp-pt-${ns}-col`, "Collapse all", setAll(false), { small: true, ghost: true })))
    .child(h_flex().gap(T.sp.md).items_start()
      .child(card(t, `mp-pt-${ns}`).flex_1().min_w(0).py(T.sp.sm).px(T.sp.xs)
        .child(planRows(o, t, rows.map(({ x, depth, lead }) => ({ id: x.id, parent: x.parent, depth, item: x, lead, open: isOpen(x),
          toggle: kids.get(x.id)?.length || x.more ? (cx) => { const now = (A.open[ns] ??= {}); now[x.id] = !isOpen(x); openMoved(); cx.notify(); } : null })), row, T.h.rowTall, ROWS_TOP + (edit.above ?? 0),
          // What a row of this tree shows of its own (planeditview.js rowSign has the rest).
          ({ item: x, lead, open }) => [lead, open, Boolean(kids.get(x.id)?.length || x.more), name(x.level), roll.get(x.id), part, countW]))
        .when(every.length > most, (el) => el.child(moreRows(t, ns, every.length - most, () => { (A.most ??= {})[ns] = most + ROWS; }))))
      .when(Boolean(panel), (el) => el.child(card(t, `mp-pt-${ns}-detail`).w(400).flex_none().p(T.pad.card).child(panel))));
}

// ------------------------------------------------------------ the plan as a map
// A tactical map of a plan, drawn with the pictures from icons/.bar/plan/. Each top-level item is a ringed
// Planet. Its features orbit it as Romulan D'deridex or Jem'Hadar battleships until they are finished, then as
// Space Stations. Every task is a target ship (a Jem'Hadar battlecruiser, a Valdore or a Shalimar) beside its feature:
// untouched while not started, in a dogfight while it is being worked on, on a pulsing magenta ring with "!"
// while blocked, and debris once it is done. Work items held for the owner are smaller raiders (a Romulan bird of
// prey, a D-7, a bird of war, a Galor or a Breen cruiser). Pressing a target lists its Ship's tasks.
const ATTACK = BAD;
const BLK = "#f062b0"; // blocked, waiting on the owner (its own colour; red is "under attack" here)
const PIC = (n) => barPicture(`plan/${n}.png`);
const DEBRIS = PIC("debris");
// Where the done Tasks of a plan stand on its map and what they say, for one width and set of names: kept as long as the plan's view.
const SPOTS = new WeakMap();
function spotsOf(view, sign) {
  let s = SPOTS.get(view);
  if (s?.sign !== sign) SPOTS.set(view, (s = { sign, by: new Map() }));
  return s.by;
}
// What the map counts in a plan, kept with its view too: the Tasks under each Planet and Station, and those of the whole plan.
const MAP_FACTS = new WeakMap();
function mapFacts(view) {
  let f = MAP_FACTS.get(view);
  if (f) return f;
  const under = new Map(), sums = new Map(), all = view.items.filter(isCounted);
  const tasksOf = function tasksOf(x) {
    if (x.level === "task") return [x];
    if (!under.has(x.id)) under.set(x.id, (view.kids.get(x.id) ?? []).flatMap((y) => tasksOf(y)));
    return under.get(x.id);
  };
  const sum = (x) => { if (!sums.has(x.id)) sums.set(x.id, mapSum(x, tasksOf(x).filter(isCounted))); return sums.get(x.id); };
  f = { tasksOf, sum, all, attacked: all.filter((x) => x.status === "doing" || x.status === "review"), done: taskTally(all).done };
  MAP_FACTS.set(view, f);
  return f;
}
// The rows of Planets a short draw (drawpace.js) draws whole; below them it leaves the done Tasks' pictures for the next full one.
const MAP_ROWS_LIGHT = 3;
const SKY_TOP = 200;
// How much of the sky is drawn above and below the screen: a row is 520 high and some 70 pictures, so less than of the lists' rows.
const SKY_MORE = 150;
const HULL = [[44, 33], [48, 36], [52, 39], [56, 42]];
// The same item always gets the same ship.
const pick = (key, n) => [...String(key)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n;
const taskPic = (id) => `task-${pick(id, 3)}`;
const itemPic = (id) => `item-${pick(id, 5)}`;
// A Planet's or Station's counts and state on the map, from its rolled status and the Tasks under it. It is
// secured exactly when its rolled status is done (bug B33): the same word as the tree and `fleetctl plan list`,
// even with no Task under it or with stale Tasks left open when it was closed.
export function mapSum(x, ts) {
  const { done: d, doing, review, blocked: b } = taskTally(ts), a = doing + review;
  const state = x.status === "done" ? "done" : a ? "attack" : b ? "blocked" : d ? "part" : "idle";
  return { n: ts.length, d, a, b, state };
}
/**
 * How much of its size each ring {tx, ty, w, h} may keep (at most 1) so that no two boxes overlap: for two of them, their
 * middles' distance over half their sizes added, along the way where they are farther apart. A pixel is left for rounding.
 */
function ringRooms(rings) {
  const room = rings.map(() => 1);
  for (let i = 0; i < rings.length; i++)
    for (let j = i + 1; j < rings.length; j++) {
      const a = rings[i], b = rings[j];
      const k = Math.max((Math.abs(a.tx - b.tx) - 2) / ((a.w + b.w) / 2), (Math.abs(a.ty - b.ty) - 2) / ((a.h + b.h) / 2), 0);
      if (k < room[i]) room[i] = k;
      if (k < room[j]) room[j] = k;
    }
  return room;
}
/**
 * Where across the sky a station's name stands (its middle): under its station, or, where it would lie over the planet
 * (138 by 96, at cx0, cy0), just beside the planet. No ship moves. Its height is judged from its length.
 */
export function besidePlanet(x, y, title, blocked, cx0, cy0, W) {
  const lines = Math.max(1, Math.ceil((String(title).length * 7.2) / (blocked ? 90 : 155)));
  const top = y - 18, tall = 18 * lines;
  if (top >= cy0 + 48 || top + tall <= cy0 - 48 || Math.abs(x - cx0) >= 69 + 115) return x;
  const off = 69 + 115 + 4;
  const right = x >= cx0 ? cx0 + off + 115 <= W : cx0 - off - 115 < 0;
  return right ? cx0 + off : cx0 - off;
}
/** Where a station's name stands (its middle x, y): above the station when it sits directly above its planet, else under it (cleared of the planet). */
export function stationLabelPos(sx, sy, ring, title, blocked, cx0, cy0, W) {
  const y = sy < cy0 && Math.abs(sx - cx0) < 69 ? sy - ring - 32 : sy + ring + 39;
  return [besidePlanet(sx, y, title, blocked, cx0, cy0, W), y];
}
// A plan's title and what it is of. It keeps its room: the tabs beside it go onto the next line in a narrow window, where
// the title read "samp…" (task P30.SS2.SH3.T5).
export const planHeading = (t, title, sub) => v_flex().flex_1().min_w(220)
  .child(div().text_size(T.text.lg).font_semibold().truncate().child(title))
  .child(div().text_size(T.text.xs).text_color(t.dim).child(sub));
// Every item on it opens in the same panel as on the tree, with Edit, its priority and the moves (`edit` as for planTree).
export function planMap(t, items, ns, labels = null, W = 900, extra = null, edit = {}) {
  const o = planObj(items, ns, labels, edit);
  items = o.view.items;
  const name = o.names, { kids, byId } = o.view;
  // What is drawn and listed under an item; its numbers are those of them that count (isCounted).
  const { tasksOf, sum, all: allTasks, attacked, done } = mapFacts(o.view);
  const hot = (s) => s === "doing" || s === "review";
  const LOOK = { attack: ["Under attack", ATTACK], blocked: ["Blocked", BLK], done: ["Secured", OK], part: ["Partly secured", INFO], idle: ["Not reached", "#9aa3ad"] };
  const sel = o.sel;
  const show = (id) => (_e, cx) => { if (A.pick[ns] === id) { o.close(cx); return; } o.pick(id); resumeEdit(o, id); cx.notify(); };
  const lit = (id, el) => (sel === id ? el.rounded_full().border_1().border_color("#ffffff").bg("#ffffff14") : el);
  if (sel && o.host) o.host.navEsc = () => o.close({ notify() {} });
  const short = (x) => { const m = /(\d+)$/.exec(String(x.id)); return m ? m[1] : ""; };
  const paths = new Map(); // one for the Tasks of a Ship
  const path = (x) => {
    if (paths.has(x.parent)) return paths.get(x.parent);
    const out = [];
    for (let p = byId.get(x.parent); p; p = byId.get(p.parent)) out.unshift(`${name(p.level)} ${short(p)}`);
    paths.set(x.parent, out.join(" \u203a "));
    return paths.get(x.parent);
  };
  const roots = kids.get("") ?? [];
  const selX = sel ? byId.get(sel) : null;
  const selShip = !selX ? null : selX.level === "task" ? byId.get(selX.parent) : tasksOf(selX).length ? selX : null;
  const selTasks = selX && selX.level !== "task" && selX.level !== "item" ? tasksOf(selX).filter(isCounted) : [];
  const panel = openPanel(o, t, selTasks.length ? doneText(taskTally(selTasks).done, selTasks.length) : "");

  // ---- geometry: one cell for each Planet
  // The real width comes from the probe below (sizes arrive in window units: divide by the app zoom).
  const SW = (A.mapW ??= {});
  W = Math.max(360, Math.floor(SW[ns] ?? W * 0.85));
  const cols = W >= 1560 ? 3 : W >= 900 ? 2 : 1;
  const cw = Math.floor(W / cols), ch = 520;
  const H = Math.ceil(roots.length / cols) * ch;
  const rx = Math.min(cw * 0.33, 250), ry = 150;
  const els = [];
  const at = (el, x, y, w, h) => el.absolute().left(Math.round(x - w / 2)).top(Math.round(y - h / 2)).w(w).h(h);

  // One target, whatever level its parent is (a station's task, or a planet's own task in a plan
  // with only epics and tasks). A blocked task is its own object: the hull on a pulsing magenta ring with a "!".
  // `where()` gives its middle. A done one that is not picked is a still picture and nearly all of a plan's: its place and words are
  // kept, and it is two elements. 1,158 of them built anew took 48 ms of each draw, and the Map was cut off (task P30.SS1.SH1.T101).
  const spots = spotsOf(o.view, `${ns}\0${W}\0${LEVELS.map(name).join("\0")}`);
  let later = false; // the row being drawn waits for the full draw: without its done Tasks' pictures
  const blockedRings = [];
  // The sky begins about SKY_TOP down the page, below what the page has over it; an open item's panel over it makes that unknown,
  // and then all is drawn. A row far from the part on screen is not drawn at all: the sky keeps its height, and with 189 Tasks
  // blocked, each of three pictures, the Map took 52 ms and was cut off (task P30.SS2.SH2.T3).
  const part = panel ? null : drawnPart(edit.host, SKY_MORE), skyTop = SKY_TOP + (edit.above ?? 0);
  const far = (row) => Boolean(part) && (skyTop + (row + 1) * ch < part.top || skyTop + row * ch > part.bottom);
  // Of a row that is half on screen, its pictures there: `y` is a picture's middle in the sky.
  const off = (y) => Boolean(part) && (skyTop + y + 40 < part.top || skyTop + y - 40 > part.bottom);
  const target = (x, where, ti) => {
    if (x.status === "done" && sel !== x.id) {
      if (later) return;
      let s = spots.get(x.id);
      if (!s) {
        const [tx, ty] = where(), n = (kids.get(x.id) ?? []).length;
        spots.set(x.id, (s = { id: `mp-pm-${ns}-t-${x.id}`, left: Math.round(tx - 18), top: Math.round(ty - 16),
          tip: `${x.title}\n${STATE.done[0]} \u00b7 ${path(x)}${n ? ` \u00b7 ${n} ${plural(name("item"), n)}` : ""}` }));
      }
      if (off(s.top + 16)) return;
      els.push(div().id(s.id).absolute().left(s.left).top(s.top).cursor_pointer().tooltip(s.tip).on_click(show(x.id)).child(image(DEBRIS).w(36).h(32)));
      return;
    }
    const [tx, ty] = where();
    const n = (kids.get(x.id) ?? []).length;
    const hull = n >= 6 ? 3 : n === 5 ? 2 : n === 4 ? 1 : 0;
    const isDone = x.status === "done", isHot = hot(x.status), isBlk = x.status === "blocked", isSel = sel === x.id;
    const [w, h] = isHot ? [58, 42] : isDone ? [36, 32] : HULL[hull];
    // A ring's place is kept now and it is made at the end, when its neighbours are known (one off screen is a neighbour too).
    const ring = isBlk ? { tx, ty, w: w + 18, h: h + 16, slot: -1 } : null;
    if (ring) blockedRings.push(ring);
    if (off(ty)) return;
    const stl = isHot ? "Under attack" : isBlk ? "Blocked" : (STATE[x.status] ?? STATE.backlog)[0];
    if (ring) ring.slot = els.push(null) - 1; // under the ship
    if (isSel || isHot) els.push(at(div().rounded_full().border_1().border_color(isSel ? "#ffffff" : ATTACK).bg(isHot ? `${ATTACK}26` : "#ffffff14"), tx, ty, w + 12, h + 12));
    els.push(at(div().id(`mp-pm-${ns}-t-${x.id}`).cursor_pointer()
      .tooltip(`${x.title}\n${stl} \u00b7 ${path(x)}${n ? ` \u00b7 ${n} ${plural(name("item"), n)}` : ""}`)
      .on_click(show(x.id))
      .when(!isDone && !isHot && !isBlk, (e) => e.opacity(0.6))
      .child(((pic) => (isHot ? div().absolute().left(0).top(0).w(w).h(h).when(moving(), (e) => e.loop("top", { from: 0, to: -4, period: 1400 + (ti % 3) * 300 })).child(pic) : pic))(
        image(PIC(isHot ? "dogfight" : isDone ? "debris" : taskPic(x.id))).w(w).h(h))), tx, ty, w, h));
    if (ring) ring.mark = els.push(null) - 1;
    // The task's open work items fly beside it as small raiders: up to three, then "+N".
    if (isDone) return;
    const open = (kids.get(x.id) ?? []).filter((y) => y.level === "item" && y.status !== "done");
    open.slice(0, 3).forEach((y, k) => {
      const ix = tx + w / 2 + 10, iy = ty - h / 2 + 4 + k * 15;
      els.push(at(div().id(`mp-pm-${ns}-i-${y.id}`).cursor_pointer().on_click(show(y.id)).tooltip(`${y.title}\n${name("item")} · ${(STATE[y.status] ?? STATE.backlog)[0]} · ${x.title}`)
        .child(image(PIC(itemPic(y.id))).w(20).h(15)), ix, iy, 20, 15));
    });
    if (open.length > 3) els.push(at(div().text_size(T.text.micro).text_color("#c9d3e0").child(`+${open.length - 3}`), tx + w / 2 + 10, ty - h / 2 + 49, 24, 12));
  };
  roots.forEach((p, pi) => {
    const line = Math.floor(pi / cols);
    if (far(line)) return;
    later = !part && Boolean(edit.host?.shortDraw) && line >= MAP_ROWS_LIGHT;
    const cx0 = (pi % cols) * cw + cw / 2, cy0 = Math.floor(pi / cols) * ch + ch / 2 - 6;
    const r = sum(p), [label, color] = LOOK[r.state];
    els.push(at(div().rounded_full().border_1().border_color("#ffffff12"), cx0, cy0, Math.round(rx * 2), ry * 2));
    els.push(at(lit(p.id, div().id(`mp-pm-${ns}-p-${p.id}`)).cursor_pointer().on_click(show(p.id)).tooltip(`${p.title}\n${label}: ${r.d} of ${r.n} tasks done${r.a ? `, ${r.a} being worked on` : ""}${r.b ? `, ${r.b} blocked` : ""}`)
      .child(image(PIC("planet")).w(138).h(96)), cx0, cy0, 138, 96));
    els.push(at(v_flex().items_center()
      .child(div().max_w(cw - 40).truncate().text_size(T.text.sm).font_semibold().text_color("#e8eef7").child(p.title))
      .child(div().text_size(T.text.xs).text_color(color).child(`${label} \u00b7 ${r.d}/${r.n}`))
      .when(r.b > 0, (e) => e.child(div().px(T.sp.sm).rounded(T.r.chip).bg(`${BLK}33`).border_1().border_color(BLK).text_size(T.text.xs).font_medium().text_color("#ffd6ec")
        .child(`! ${r.b} blocked`))), cx0, cy0 + (r.b > 0 ? 80 : 70), cw - 40, r.b > 0 ? 56 : 36));
    const direct = (kids.get(p.id) ?? []).filter((x) => x.level === "task");
    const ringA = (kids.get(p.id) ?? []).some((x) => x.level !== "task") ? 0.6 : 1;
    direct.forEach((x, ti) => {
      target(x, () => {
        const span = ringA < 1 ? 200 : 360, a0d = ringA < 1 ? -190 : -90;
        const ta = ((a0d + ((ti + (ringA < 1 ? 0.5 : 0)) * span) / Math.max(1, direct.length)) * Math.PI) / 180;
        return [cx0 + rx * ringA * Math.cos(ta), cy0 + ry * ringA * Math.sin(ta)];
      }, ti);
    });
    const st = (kids.get(p.id) ?? []).filter((x) => x.level !== "task");
    let a0 = -90;
    const near = (a) => Math.abs((((a - 90) % 360) + 540) % 360 - 180) < 28;
    for (let k = 0; k < 6 && st.some((_s, i) => near(a0 + (i * 360) / st.length)); k++) a0 += 180 / Math.max(2, st.length) / 1.5;
    st.forEach((s, si) => {
      const ang = ((a0 + (si * 360) / st.length) * Math.PI) / 180;
      const sx = cx0 + rx * Math.cos(ang), sy = cy0 + ry * Math.sin(ang);
      const sr = sum(s), [slabel, scolor] = LOOK[sr.state];
      const ts = tasksOf(s);
      const ring = ts.length > 8 ? 66 : 54;
      ts.forEach((x, ti) => {
        target(x, () => {
          const ta = ((-90 + (ti * 360) / ts.length) * Math.PI) / 180;
          return [sx + ring * Math.cos(ta), sy + ring * 0.82 * Math.sin(ta)];
        }, ti);
      });
      const built = sr.state === "done";
      const [fw, fh] = built ? [46, 43] : [64, 48];
      els.push(at(lit(s.id, div().id(`mp-pm-${ns}-s-${s.id}`)).cursor_pointer().on_click(show(s.id)).tooltip(`${s.title}\n${slabel}: ${sr.d} of ${sr.n} tasks done`).child(image(PIC(built ? "station" : `feature-${pick(s.id, 2)}`)).w(fw).h(fh)), sx, sy, fw, fh));
      // The name wraps onto a second line under the station (task P30.SS2.SH3.T3), or above it when the station sits directly above its planet.
      const [lx, ly] = stationLabelPos(sx, sy, ring, s.title, sr.b > 0, cx0, cy0, W);
      // Above the station, its own top Task is just under the name: the label is wide there, so most names stay on one line,
      // and a longer one grows upward (task P36.SS12.SH1.T2: a wrapped name ran down over that Task).
      const above = ly < sy, lw = above ? Math.min(cw - 20, 430) : 230;
      els.push(at(h_flex().justify_center()[above ? "items_end" : "items_start"]().child(h_flex().max_w(lw).px(T.sp.sm).rounded(T.r.chip).bg("#0a1020cc").gap(T.sp.xs).items_center()
        .child(div().flex_none().size(T.dot).rounded_full().bg(scolor))
        .child(div().min_w(0).whitespace_normal().text_size(T.text.xs).text_color("#c9d3e0").child(s.title))
        .child(div().flex_none().text_size(T.text.xs).text_color(scolor).child(`${sr.d}/${sr.n}`))
        .when(sr.b > 0, (e) => e.child(div().flex_none().text_size(T.text.xs).font_medium().text_color(BLK).child(`! ${sr.b} blocked`)))),
        lx, above ? ly - 2 : ly, lw, 36));
    });
  });

  // Rings of Tasks that stand close are drawn smaller, so no two lie over each other (task P30.SS2.SH3.T5).
  const rooms = ringRooms(blockedRings);
  blockedRings.forEach((r, i) => {
    if (r.slot < 0) return;
    const w = Math.floor(r.w * rooms[i]), h = Math.floor(r.h * rooms[i]);
    els[r.slot] = at(div().rounded_full().border_2().border_color(BLK).bg(`${BLK}40`).when(moving(), (e) => e.loop("opacity", { from: 0.5, to: 1, period: 1100 })),
      r.tx, r.ty, w, h);
    // Its "!" sits on the ring's own edge, up and to the right, at the size the ring is drawn.
    const end = Math.min(w, h) / 2, out = end * Math.SQRT1_2;
    els[r.mark] = at(h_flex().rounded_full().items_center().justify_center().bg(BLK).border_1().border_color("#2a0f1f")
      .text_size(T.text.xs).font_semibold().text_color("#ffffff").child("!"), r.tx + w / 2 - end + out, r.ty - h / 2 + end - out, 16, 16);
  });

  // Items firstmate holds for the owner's call that are not in this plan (its work queue): drawn as
  // blocked targets in a strip under the sky, so this map's blocked count is the project's, as on the dashboard.
  const held = arr(extra?.held);
  let HH = 0;
  if (held.length) {
    HH = 150;
    els.push(div().absolute().left(16).top(H + 10).text_size(T.text.xs).font_medium().text_color("#ffd6ec")
      .child(`Held by firstmate for your call \u00b7 not in this plan \u00b7 ${held.length}`));
    const step = Math.max(150, Math.min(240, Math.floor((W - 32) / held.length)));
    held.forEach(({ x, p }, i) => {
      const tx = 16 + step * i + step / 2, ty = H + 70;
      els.push(at(div().rounded_full().border_2().border_color(BLK).bg(`${BLK}40`).when(moving(), (e) => e.loop("opacity", { from: 0.5, to: 1, period: 1100 })), tx, ty, 52, 46));
      els.push(at(div().id(`mp-pm-${ns}-h-${i}`).cursor_pointer().tooltip(`${x.title}\nBlocked: held by firstmate for your call (${p.name})\nClick to open Decisions`)
        .on_click(() => setShared("mp.view", { kind: "decisions", slug: p.slug }))
        .child(image(PIC(itemPic(`${p.slug}:${x.id}`))).w(44).h(33)), tx, ty, 44, 33));
      els.push(at(h_flex().rounded_full().items_center().justify_center().bg(BLK).text_size(T.text.xs).font_semibold().text_color("#ffffff").child("!"), tx + 19, ty - 15, 16, 16));
      els.push(at(h_flex().justify_center().child(div().max_w(step - 12).truncate().px(T.sp.sm).rounded(T.r.chip).bg("#0a1020cc").text_size(T.text.xs).text_color("#ffd6ec").child(x.title)), tx, ty + 36, step - 8, 18));
    });
  }
  const nBlk = taskTally(allTasks).blocked, stuck = [nBlk ? `${nBlk} blocked` : "", held.length ? `${held.length} held for your call` : ""].filter(Boolean).join(" · ");
  const legendItem = (pic, w, h, label) => h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).text_color(t.muted).child(image(PIC(pic)).w(w).h(h)).child(label);
  const legend = h_flex().gap(T.sp.lg).items_center().flex_wrap()
    .child(legendItem("planet", 30, 21, name("epic")))
    .child(legendItem("feature-0", 32, 24, `${name("feature")} not finished`))
    .child(legendItem("station", 22, 21, `${name("feature")} finished`))
    .child(legendItem("task-0", 32, 24, `${name("task")} not finished`))
    .child(legendItem("item-3", 24, 18, `${name("item")} still open`))
    .child(legendItem("dogfight", 34, 25, "Under attack"))
    .child(h_flex().gap(T.sp.sm).items_center().text_size(T.text.xs).text_color(t.muted)
      .child(div().relative().w(30).h(24).child(div().absolute().left(0).top(0).w(30).h(24).rounded_full().border_2().border_color(BLK).bg(`${BLK}40`))
        .child(div().absolute().left(2).top(2).child(image(PIC("task-1")).w(26).h(20))))
      .child("Blocked"))
    .child(legendItem("debris", 24, 21, "Destroyed (done)"));

  const taskRow = (x, withPath) => {
    const [stLabel, stColor] = hot(x.status) ? ["Under attack", ATTACK] : STATE[x.status] ?? STATE.backlog;
    return h_flex().id(`mp-pm-${ns}-r-${x.id}`).min_h(T.h.rowDense).px(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).cursor_pointer()
      .when(sel === x.id, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover))
      .on_click(show(x.id))
      .child(div().flex_none().size(T.dot).rounded_full().bg(stColor))
      .child(div().flex_1().min_w(0).truncate().text_size(T.text.sm).child(x.title))
      .when(withPath, (el) => el.child(div().flex_none().text_size(T.text.xs).text_color(t.dim).child(path(x))))
      .child(div().flex_none().w(96).text_size(T.text.xs).text_color(stColor).child(stLabel));
  };

  return v_flex().gap(T.sp.lg)
    .when(Boolean(panel), (el) => el.child(card(t, `mp-pm-${ns}-detail`).p(T.pad.card).child(panel)))
    .child(h_flex().gap(T.sp.lg).items_center().flex_wrap()
      // Of a breakdown not read, or not read again, no nought and no "nothing" is said (the rule of mailbox.js).
      .child(div().text_size(T.text.sm).text_color(t.muted).child(extra?.unread && !allTasks.length ? "Tasks done: not known" : `${done} of ${allTasks.length} tasks done`))
      .child(div().text_size(T.text.sm).font_medium().text_color(stuck ? BLK : t.dim).child(stuck || (extra?.unread ? "Blocked: not known" : "Nothing blocked")))
      .when(Boolean(extra?.readAt), (e) => e.child(div().text_size(T.text.xs).text_color(t.dim).child(`read ${extra.readAt}${extra.src ? ` \u00b7 ${extra.src}` : ""}`)))
      .child(div().text_size(T.text.sm).font_medium().text_color(attacked.length ? ATTACK : t.dim).child(attacked.length ? `${attacked.length} under attack now` : extra?.unread ? "Under attack: not known" : "Nothing under attack right now"))
      .child(div().flex_1())
      .child(legend))
    .child(div().id(`mp-pm-${ns}-probe`).w_full().h(1).on_size_change((size, cx) => {
      const w = Math.floor(size.width / (settings().zoom || 1));
      if (Math.abs(w - (SW[ns] ?? 0)) > 6) { SW[ns] = w; cx.notify(); }
    }))
    .child(div().id(`mp-pm-${ns}-sky`).relative().flex_none().w(W).h(H + HH).rounded(T.r.panel).overflow_hidden().bg("#060a14").border_1().border_color(t.border).children(els))
    .when(Boolean(selShip), (el) => el.child(card(t, `mp-pm-${ns}-sel`).py(T.sp.sm).px(T.sp.xs)
      // The item the listed tasks are under opens too: a sprint has no picture of its own on the map.
      .child(div().id(`mp-pm-${ns}-up`).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { if (sel !== selShip.id) show(selShip.id)(_e, cx); })
        .px(T.sp.md).py(T.sp.xs).text_size(T.text.xs).font_medium().text_color(t.muted).child(`${name(selShip.level)} ${selShip.id} \u00b7 ${selShip.title}`))
      .children(tasksOf(selShip).map((y) => taskRow(y, false)))))
    .when(attacked.length > 0, (el) => el.child(card(t, `mp-pm-${ns}-now`).py(T.sp.sm).px(T.sp.xs)
      .child(div().px(T.sp.md).py(T.sp.xs).text_size(T.text.xs).font_medium().text_color(ATTACK).child("UNDER ATTACK NOW"))
      .children(attacked.map((y) => taskRow(y, true)))));
}

// ------------------------------------------------------------ the report, as plain reading text
function reportText(t, text) {
  const lines = String(text ?? "").split("\n").slice(0, 1500);
  const out = [];
  for (const [i, raw] of lines.entries()) {
    const l = raw.replace(/\s+$/, "");
    const id = `mp-art-l-${i}`;
    if (!l) { out.push(div().id(id).h(T.sp.sm)); continue; }
    const hd = /^(#{1,4})\s+(.*)$/.exec(l);
    if (hd) { out.push(div().id(id).pt(T.sp.md).text_size(hd[1].length === 1 ? T.text.xl : hd[1].length === 2 ? T.text.lg : T.text.base).font_semibold().whitespace_normal().child(hd[2])); continue; }
    if (/^\s*\|/.test(l)) {
      if (/^\s*\|[\s:|-]+\|\s*$/.test(l)) continue;
      out.push(div().id(id).pl(T.sp.md).font_family("JetBrains Mono").text_size(T.text.xs).text_color(t.muted).whitespace_normal().child(l.replace(/^\s*\|\s*|\s*\|\s*$/g, "").replace(/\s*\|\s*/g, "  ·  ")));
      continue;
    }
    const b = /^(\s*)(?:[-*]|\d+\.)\s+(.*)$/.exec(l);
    const clean = (s) => s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1");
    if (b) { out.push(h_flex().id(id).pl(T.sp.md + Math.min(3, Math.floor(b[1].length / 2)) * T.sp.lg).gap(T.sp.md).items_start()
      .child(div().flex_none().text_size(T.text.sm).text_color(t.dim).child("•")).child(div().flex_1().min_w(0).text_size(T.text.sm).line_height(`${T.lh.base}px`).whitespace_normal().child(clean(b[2])))); continue; }
    out.push(div().id(id).text_size(T.text.sm).line_height(`${T.lh.base}px`).whitespace_normal().child(clean(l)));
  }
  return v_flex().gap(T.sp.xxs).children(out);
}

// Pure helpers for Artifacts selection and map source caption (P1.SS2.SH1.T15).
export function pickArtifactSelection(list, want, currentSel) {
  if (!want || !list?.length) return currentSel ?? null;
  if (typeof want === "string") {
    const [nm, mc] = want.toLowerCase().split("@");
    const of = list.filter((x) => String(x.planOf ?? "").toLowerCase() === nm);
    const hit = of.find((x) => (mc ? String(x.h?.machine ?? "").toLowerCase().includes(mc) : !x.h?.machine)) ?? of[0] ?? null;
    if (hit) return hit.key;
  } else if (currentSel) {
    // Switching tabs (Breakdown / Map) without naming a plan keeps the selected plan when it already has a breakdown.
    const cur = list.find((x) => x.key === currentSel);
    if (cur && (cur.planOf || cur.hasTree || cur.hasTasks)) return cur.key;
  }
  const fallback = list.find((x) => x.planOf) ?? list.find((x) => x.hasTree);
  return fallback ? fallback.key : currentSel ?? null;
}
export function artifactSourceLabel(a, project, own) {
  if (own) return `${project}'s plan, as the dashboard counts it`;
  if (a?.spacedock) return `${project || a.id}'s plan (fleetctl)`;
  return "this report's breakdown file";
}

// Whether there is no plan to show: only once the plans were read.
export const plansNone = () => plansState().is === "empty";
/** How far the list of plans is read. */
export const plansState = () => readState({ done: Boolean(A.at) && !A.unread && everyPageRead() && !(A.err && !A.list.length), n: A.list.length, err: A.err });
const PLANS = { what: "the plans", none: "No plans yet: no spacedock has a plan (`fleetctl task add`) and no worker has written a report." };
/** How long a pick waits for the plans that are here in part. */
const PICK_WAIT_MS = 6000;
const plansWhole = () => Boolean(A.at) && !A.unread && !A.list.some((x) => x.part);
/** How far the breakdown of `a` is read, of which `n` rows are here. */
const breakdownState = (a, body, n, part) => readState({ done: !part && !(body.loading && !body.at) && !body.err && !a.err, n, err: body.err ?? a.err ?? (a.left ? A.err : null) });

// ------------------------------------------------------------ view
export function artifactsView(ws, t, cx) {
  if (!A.at && !A.busy) cx.spawn(async (cx) => { await loadArtifacts(); cx.notify(); });
  const v = view();
  if (v.tab && v.at !== A.vat) { A.tab = v.tab; A.vat = v.at; A.wantPlan = v.plan ? String(v.plan) : v.tab !== "plan"; }
  const list = A.list;
  if (!list.length) return stateLine(t, plansState(), PLANS);
  if (A.wantPlan) {
    const want = A.wantPlan; A.wantPlan = false;
    const next = pickArtifactSelection(list, want, A.sel);
    const to = next && next !== A.sel ? list.find((x) => x.key === next) : null;
    if (to) choose(to, cx);
  }
  const a = list.find((x) => x.key === A.sel) ?? list[0];
  // A project's plan in a window that reads the live store is read level by level (task P31.SS1.SH1.T37); any other whole.
  const lz = lazyPlan(a, cx);
  if (lz) onScreenIs(a, true);
  const body = lz ? { text: a.title, textOf: lz.textOf, tree: lz.tree, labels: lz.labels, project: a.project, at: lz.at, loading: !lz.t.whole() && !lz.t.err() } : ensureBody(a, cx);
  // An open item's panel takes its room first; where that leaves too little for the list of plans too, the list waits.
  const picked = (A.tab === "tree" && Boolean(A.pick[`a:${a.key}`])) || (A.tab === "map" && Boolean(A.pick[`m:${a.key}`]));
  if (picked) ws.takeSide?.();
  readDrafts(cx);
  const wide = ws.contentW() >= 900;
  const pick = (x) => (_e, cx) => { choose(x, cx, () => { A.tab = "plan"; }); cx.notify(); };
  // A machine's own name makes the second line longer than the list: cut at its end, it is whole on hover.
  const about = (x) => [x.project || null, where(x.h), String(x.mtime).slice(0, 10),
    x.planOf ? `plan of ${x.planOf}` : x.hasTree || x.hasTasks ? "has a breakdown" : x.err ? null : "no breakdown", x.err ? "could not be read" : null].filter(Boolean).join(" · ");
  const item = (x) => v_flex().id(`mp-art-i-${x.key.replace(/[^A-Za-z0-9]/g, "-")}`).px(T.sp.md).py(T.sp.sm).gap(T.sp.xxs).rounded(T.r.ctrl).cursor_pointer()
    .when(x.key === a.key, (el) => el.bg(t.hover)).hover((s) => s.bg(t.hover)).on_click(pick(x)).tooltip(`${x.title}\n${about(x)}`)
    .child(div().text_size(T.text.sm).font_medium().truncate().child(x.title))
    .child(div().text_size(T.text.xs).text_color(t.dim).truncate().child(about(x)));
  const project = body.project || a.project;
  if (!demo() && Date.now() - (A.fmpAt ?? 0) > 3000) { A.fmpAt = Date.now(); cx.spawn(async (cx) => { try { A.fmp = await fmProjects(); A.fmpRead = Date.now(); } catch {} cx.notify(); }); }
  const base = (p) => String(p?.dir ?? "").split("/").pop();
  const projs = project ? arr(A.fmp).filter((p) => p.fm && base(p) === project) : [];
  const own = !a.spacedock && a.planOf === project ? projs.find((p) => (p.fmMachine ?? null) === (a.h.machine ?? null) && arr(p.tree).length) : null;
  // A project the page has only the short rows of (no details, no work items) is read whole from its plan file (P30.SS1.SH1.T62).
  // Never one that is read level by level: its file is not read at all, and what changes comes with its summary (lazyPlan).
  const short = !lz && Boolean(a.ctx) && (Boolean(a.part) || isShort(arr(body.tree)));
  // Not while this machine's own copy of it is being loaded: that has all of it, and the file would be a second one in memory.
  if (short && !planComing(a, cx)) wantFull(a.ctx, cx);
  const file = short ? fullPlan(a.ctx.key) : null;
  const tree = lz ? lz.tree : own ? own.tree : followAuthorized(a.gone ? null : a.ctx, file?.items ?? arr(body.tree), body.at, cx);
  // While only a part of the plan is here nothing is counted, and its text says so (task P30.SS1.SH1.T60).
  const part = lz ? lz.part : a.part && !file?.items ? (file?.err ? `The whole plan could not be read: ${file.err}` : planStopped() && !file?.loading ? `${planPartText(tree.length)}.` : PART) : null;
  // The Map shows every Task: its rows are all asked for (lazyPlan), and it is drawn once they are in.
  const rowsIn = !lz || lz.t.ready();
  // Its text only for the Plan tab, the one that shows it.
  if (A.tab === "plan" && a.part && file?.items && a.wholeOf !== file.items) { a.wholeOf = file.items; a.wholeText = a.whole(file.items); }
  // In a narrow page (the LCARS look's always is) the list of plans stands over the plan, not beside it: the rows and the Map
  // begin below it, as high as it was last drawn (before that: about a line and a half of text for each).
  const above = wide || picked ? 0 : A.sideH ?? list.length * 46;
  const edit = { host: ws, part, above, closed: true, lazy: lz?.t ?? null, note: lz?.note ?? undefined, ctx: a.ctx ?? null, why: a.ctx ? "" : "This breakdown belongs to a report, so it cannot be changed here. Open the project's own plan in the list to edit it.",
    refresh: (cx) => { planSaved(a.ctx, cx); if (A.lazy) A.lazy.due = true; A.at = 0; ws.reload?.(cx); } };
  const hms = (ms) => { const d = new Date(ms); return isNaN(d.getTime()) ? "" : [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, "0")).join(":"); };
  const n = tree.length, st = breakdownState(a, body, n, part);
  const extra = { held: projs.length ? taskSets(projs).held : [], unread: Boolean(A.err) || (st.is !== "here" && st.is !== "empty"),
    readAt: own ? hms(A.fmpRead) : hms(body.at), src: artifactSourceLabel(a, project, own) };
  const busy = A.converting === a.key;
  const doConvert = (_e, cx) => {
    if (busy) return;
    A.converting = a.key; cx.notify();
    cx.spawn(async (cx) => {
      try { await convert(a, project); a.planOf = project; toast("Converted", `${project} now uses this plan's breakdown. Its Tasks and Epics pages update within a minute.`, "success"); }
      catch (e) { toast("Could not convert", String(e?.message ?? e), "error"); }
      A.converting = null; cx.notify();
    });
  };
  const go = (key, cx) => {
    A.tab = key; A.vat = Date.now();
    setShared("mp.view", { ...view(), tab: key, at: A.vat }); // a restart keeps the view: the page opened on Plan again
    cx.notify();
  };
  const tab = (key, label) => div().id(`mp-art-tab-${key}`).px(T.sp.md).h(T.h.btnSm).rounded(T.r.ctrl).cursor_pointer().text_size(T.text.sm).font_medium()
    .when(A.tab === key, (el) => el.bg(t.hover).text_color(t.foreground)).when(A.tab !== key, (el) => el.text_color(t.muted))
    .child(h_flex().h_full().items_center().child(label)).on_click((_e, cx) => go(key, cx));
  const words = labelsFor(a.ctx, edit.cx) ?? own?.labels ?? body.labels; // the plan's own names for its levels
  // A project's proposal that is not its plan yet is drawn on Breakdown and Map in the plan's place (proposalview.js).
  const pv = proposalFor(ws, t, cx, a, tree, () => { A.at = 0; }), prop = pv?.items ?? null;
  const mapW = wide ? ws.contentW() - 344 : ws.contentW();
  const propEdit = { host: ws, above, closed: true, ctx: null, why: pv?.why };
  const propExtra = { held: [], readAt: "", src: "" };
  const count = prop ? prop.length : n && !part ? n : 0;
  const detail = v_flex().flex_1().min_w(0).gap(T.sp.lg)
    .child(h_flex().gap(T.sp.md).items_center().flex_wrap()
      .child(planHeading(t, a.title, [project ? `Project ${project}` : "No project named", where(a.h), a.id].join(" · ")))
      .child(tab("plan", "Plan"))
      .child(tab("tree", count ? `Breakdown · ${count}` : "Breakdown"))
      .child(tab("map", "Map"))
      .when(Boolean(pv?.waits), (el) => el.child(pv.button()))
      .when(!pv?.waits && n > 0 && Boolean(project), (el) => el.child(a.planOf === project
        ? h_flex().gap(T.sp.sm).items_center().text_size(T.text.sm).text_color(OK).child(iconEl("check-circle", OK, T.icon.row)).child(`This is ${project}'s plan`)
        : button(t, "mp-art-convert", busy ? "Converting…" : body.labels?.epic ? `Convert to ${body.labels.epic.toLowerCase()}s and tasks` : "Convert to epics and tasks", doConvert, { primary: true, small: true }))))
    .when(Boolean(pv), (el) => el.children(pv.lines(A.tab, go)))
    .when(Boolean(a.gone), (el) => el.child(div().id("mp-art-gone").text_size(T.text.sm).text_color(WARN).whitespace_normal().child(GONE)))
    .when(Boolean(A.err) && !a.left, (el) => el.child(empty(t, `The plans could not be read again: ${String(A.err?.message ?? A.err)}. These are the last ones read.`)))
    .when(st.is === "failed" || (st.is === "reading" && !part), (el) => el.child(stateLine(t, st, { what: st.is === "failed" ? "this plan" : "this report" })))
    .when(!body.err && A.tab === "plan" && Boolean(body.text), (el) => el.child(card(t, "mp-art-text").p(T.pad.cardRoomy).child(reportText(t, !lz && a.part && !part ? a.wholeText(levelNames(words)) : (body.textOf?.(levelNames(words)) ?? body.text).replace(PART, () => part ?? PART)))))
    .when(!a.spacedock && st.is === "empty", (el) => el.child(h_flex().px(T.pad.card).py(T.sp.md).gap(T.sp.sm).items_center().rounded(T.r.ctrl).bg(`${WARN}1f`).border_1().border_color(WARN)
      .child(iconEl("alert", WARN, T.icon.row)).child(div().text_size(T.text.sm).child(`This report has no breakdown (no plan-tree.json or tasks.json in data/${a.id} on ${where(a.h)}), so it has no tree and no map.`))))
    .when(A.tab === "map" && Boolean(prop), (el) => el.child(planMap(t, prop, `m:${a.key}`, words, mapW, propExtra, propEdit)))
    .when(A.tab === "tree" && Boolean(prop), (el) => el.child(planTree(t, prop, `a:${a.key}`, words, propEdit)))
    .when(!prop && !body.err && A.tab === "map" && Boolean(part), (el) => el.child(empty(t, part)))
    .when(!prop && !body.err && A.tab === "map" && n > 0 && !part && !rowsIn, (el) => el.child(empty(t, "Reading the rows of the plan…")))
    .when(!prop && !body.err && A.tab === "map" && n > 0 && !part && rowsIn, (el) => el.child(planMap(t, tree, `m:${a.key}`, words, mapW, extra, edit)))
    .when(!prop && !body.err && A.tab === "map" && n === 0 && !part && extra.held.length > 0, (el) => el.child(planMap(t, [], `m:${a.key}`, null, mapW, extra)))
    .when(!prop && A.tab === "tree" && n > 0, (el) => el.child(planTree(t, tree, `a:${a.key}`, words, edit)))
    .when(!prop && A.tab === "tree" && !n && Boolean(part), (el) => el.child(empty(t, part)))
    .when(!pv && A.tab === "tree" && st.is === "empty", (el) => el.child(empty(t, "This one has no breakdown yet. Ask firstmate to break it into epics, features, sprints, tasks and work items.")))
    .when(!pv && A.tab === "map" && Boolean(a.spacedock) && st.is === "empty" && !extra.held.length, (el) => el.child(empty(t, "This plan has no items yet, so there is no map.")));
  const side = v_flex().flex_none().w(wide ? 300 : ws.contentW()).gap(T.sp.xxs).children(arr(list).map(item))
    .when(!wide, (el) => el.on_size_change((size, cx) => {
      const h = Math.round(size.height / (settings().zoom || 1)), moved = Math.abs(h - (A.sideH ?? 0)) > 100;
      A.sideH = h;
      if (moved) cx.notify();
    }));
  if (picked && !wide) return detail;
  return wide ? h_flex().gap(T.sp.xl).items_start().child(side).child(detail) : v_flex().gap(T.sp.xl).child(side).child(detail);
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./artifacts.js";
import { registerMod } from "./modreg.js";
registerMod("artifacts", SELF_MOD);
