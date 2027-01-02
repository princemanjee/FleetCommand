// What each page reads from the live store (task P30.SS1.SH1.T13; the owner's order of 23 Dec 12:16): a page loads only its
// own data, only when it is opened, only for the project in view. Pure: no store, no file, no window.
//
// A read is { bucket, filter } (a pattern over the bucket's keys `<machine>.<spacedock>.<id>`: `*` is one word, `>` the
// rest) or { bucket, keys } (exact keys). The client (livestore.js pollOne) fetches a read whole once and after that only
// what changed since. What every page shares (the machine and project lists and each project's summary numbers) is BASE:
// a few hundred small values, read for the sidebar, the badges and the status bar.
//
// Each page, and each tab of a project, names its own reads in a file of its own, reads-<name>.js (task P39.SS2.SH1.T2). This
// file puts them together with what every page shares.
import { token } from "./livestore-read.js";
import { isWhole, itemKey, pickReads, wholeProject } from "./reads-shared.js";
import { chatReads, CHAT_LINES } from "./reads-chat.js";
import { ticketReads } from "./reads-ticket.js";
import { reads as dashboard } from "./reads-dashboard.js";
import { reads as tasksPage } from "./reads-tasks-page.js";
import { reads as decisions } from "./reads-decisions.js";
import { reads as map } from "./reads-map.js";
import { reads as projects } from "./reads-projects.js";
import { reads as shipslog } from "./reads-shipslog.js";
import { reads as bugs } from "./reads-bugs.js";
import { reads as assimilations } from "./reads-assimilations.js";
import { reads as overview } from "./reads-overview.js";
import { reads as activity } from "./reads-activity.js";
import { reads as board } from "./reads-board.js";
import { reads as plan } from "./reads-plan.js";
import { reads as epics } from "./reads-epics.js";
import { reads as tasksTab } from "./reads-tasks-tab.js";
import { reads as agents } from "./reads-agents.js";

export { chatReads, CHAT_LINES, isWhole, itemKey, pickReads, ticketReads };

// The spend values: what each machine's watcher printed for panel, usage, history and waste. A waste report too big for one
// value has its totals on its head; its list (over a megabyte on the PC) is read only when the list is opened.
const SPEND = [
  { bucket: "spend", filter: "*._.*" },
  ...["panel", "usage", "history"].map((k) => ({ bucket: "spend", filter: `*._.${k}.part.*` })),
];

/**
 * The machines, the projects' listings, each project's summary numbers, and the money: what is on screen whatever page is open.
 * The money is on the bars of every page and on Machines; read only for the Dashboard and Spend, it said "reading" for as long
 * as a window stood on any other page (task P30.SS1.SH1.T19).
 */
export const BASE = [
  { bucket: "fleet", filter: ">" },
  { bucket: "spacedocks", filter: "*.*.listing" },
  { bucket: "spacedocks", filter: "*.*.head" },
  ...SPEND,
];

// A summary is put under three keys (task P39.SS2.SH1.T3, src/livestore-summary.ts): `head`, which every page reads, with
// the counts and only the rows every page draws; `rows`, every row, read by the pages that draw them; and `summary`, all of
// it in one, which a machine with an older watcher puts alone.
const PARTS = /\.(head|summary)$/;
/** "<machine>.<spacedock>" of every copy that has a summary, head or whole. */
export function summedCopies(values) {
  const out = new Set();
  for (const k of values.keys("spacedocks")) if (PARTS.test(k)) out.add(k.replace(PARTS, ""));
  return out;
}
/** What a summary of the copy `at` says beside its rows (counts, agents, decisions), or undefined. */
export const headOf = (values, at) => values.get("spacedocks", `${at}.head`) ?? values.get("spacedocks", `${at}.summary`);
/** Whether the copy `at` has a head here and not its rows: only the few every page draws. */
export const lacksRows = (values, at) => values.has("spacedocks", `${at}.head`) && !values.has("spacedocks", `${at}.rows`);
/**
 * The summary of the copy `at` with the rows that are here: `.rows` under the head, which is read on every page and so has
 * the last word on each row it names, and on the status of every Task it tells of (`settled`).
 */
export function summaryOf(values, at) {
  const head = values.get("spacedocks", `${at}.head`);
  if (!head) return values.get("spacedocks", `${at}.summary`);
  const rows = values.get("spacedocks", `${at}.rows`)?.tasks;
  if (!rows) return head;
  const now = new Map((head.tasks ?? []).map((r) => [r.id, r]));
  const tasks = [];
  for (const r of rows) {
    const named = now.get(r.id);
    if (named) { now.delete(r.id); tasks.push(named); continue; }
    const said = settledOf(head, r);
    // Blocked, in review or asked by its row, and no longer by the head: it has moved on since the rows were read.
    if (said === undefined) { if (!["blocked", "review"].includes(r.status) && r.held !== "open") tasks.push(r); continue; }
    tasks.push(typeof said === "string" && said !== r.status ? { ...r, status: said } : typeof said === "number" && r.status !== "done" ? { ...r, status: "done", completed: new Date(said * 1000).toISOString() } : r);
  }
  return { ...head, tasks: [...tasks, ...now.values()] };
}
/** What a head says of a Task's state: its status, the second it was finished in, or undefined. */
export function settledOf(head, row) {
  const id = String(row.id), parent = String(row.parent ?? "");
  const under = parent !== "" && id.startsWith(`${parent}.`);
  return head?.settled?.[under ? parent : ""]?.[under ? id.slice(parent.length + 1) : id];
}
/** The whole summaries of the machines that list a project and put no head: an older watcher's. */
export function olderSummaryReads(values) {
  const listed = new Set(), headed = new Set();
  for (const k of values.keys("spacedocks")) {
    if (k.endsWith(".listing")) listed.add(k.split(".")[0]);
    else if (k.endsWith(".head")) headed.add(k.split(".")[0]);
  }
  return [...listed].filter((m) => !headed.has(m)).sort().map((m) => ({ bucket: "spacedocks", filter: `${m}.*.summary` }));
}

/** Every row of every summary: for the pages that draw other projects' Tasks. */
export const ROWS = { bucket: "spacedocks", filter: "*.*.rows" };
// Besides a page that names them: something on screen that looks through every project's Tasks (the search box).
let rowsWanted = false;
export const wantRows = (on) => { rowsWanted = Boolean(on); };
const ROW_PAGES = new Set(["dashboard", "tasks-page", "map", "projects-page", "mailbox", "decisions"]);
const ROW_TABS = new Set(["overview", "agents", "agent"]);
const drawsRows = (view) => (view?.kind === "project" ? ROW_TABS.has(view.tab ?? "overview") : ROW_PAGES.has(view?.kind));

/**
 * The first day of a build whose watcher keeps the summaries (src/livestore-summary.ts). An older one puts none, but `livestore
 * rebuild` may have left one there, which then never moves: on 24 Dec the PC's hid two open decisions and showed two ended agents
 * at work (task P30.SS1.SH1.T27).
 */
export const SUMMARIES_SINCE = "2026-12-24";
/** Whether machine `m`'s watcher keeps its summaries, by the build its own value names ("0.10.3 (e384aa41 2026-12-23)"). */
export function keepsSummaries(values, m) {
  const day = /\(\S+ (\d{4}-\d\d-\d\d)\)/.exec(String(values.get("fleet", `${m}._.machine`)?.version ?? ""))?.[1];
  return !day || day >= SUMMARIES_SINCE;
}

/**
 * The plan of the project in view, read first (task P10.SS1.SH1.T230): the Planets (keys with one token after the project),
 * then all of it in large pages. Without a machine the project is read whole, as before. The reads carry `plan` and
 * `machine`, so a page can tell how far its plan has come (values.progress). Task P30.SS1.SH1.T60: one read per Planet was 31
 * requests for FleetCommand's plan, and each waits 80 ms or more for its turn in the window's runtime. A Planet the owner
 * opens is read ahead by a read of its own (planetReadsOf), between two pages of this one.
 */
export function planReadsOf(c) {
  if (!c.project) return [];
  const plan = { plan: c.project, machine: c.machine ?? null };
  if (!c.machine) return [{ bucket: "tasks", filter: `*.${token(c.project)}.>`, ...plan }];
  const base = `${token(c.machine)}.${token(c.project)}`;
  return [
    { bucket: "tasks", filter: `${base}.*`, ...plan },
    { bucket: "tasks", filter: `${base}.>`, ...plan },
  ];
}
// One Planet's own tasks (its Space Stations, Ships and their tasks), read ahead of the rest when the owner opens it
// (task P10.SS1.SH1.T230: "a Planet he opens has its tasks within 3 s, even while the rest is read").
export function planetReadsOf(c, id) {
  if (!c.project || !id) return [];
  const plan = { plan: c.project, machine: c.machine ?? null };
  const base = c.machine ? `${token(c.machine)}.${token(c.project)}` : `*.${token(c.project)}`;
  return [{ bucket: "tasks", filter: `${base}.${id}.>`, ...plan }];
}

/** A project's tabs. One that is not named here (Pull requests, Machines, Settings) reads the whole project. */
const TABS = { overview, activity, board, plan, epics, tasks: tasksTab, agents, agent: agents };
const tabReads = (view) => TABS[view?.tab ?? "overview"] ?? wholeProject;
const none = () => [];
/**
 * Each page's own reads (`c`: reads-shared.js). What the other projects' tasks and agents come to is in their summaries, in
 * BASE, so the Dashboard, Mailbox, Topology and Machines ask for no task and no agent.
 */
const OWN = {
  dashboard, "tasks-page": tasksPage, project: (c, view) => tabReads(view)(c), decisions, mailbox: none, map, "projects-page": projects,
  topology: none, machines: none, vm: none, spend: none, shipslog, bugs, assimilations,
};

/**
 * The decisions every page needs (the sidebar's badge counts them): the open ones the summaries name, by key; and every
 * decision of a machine that puts no summary (an older watcher), since one that waits must never be missing.
 * Such a machine that left an old summary (`leftover`) has its agents read too, or an ended one would stay at work.
 * `d`: { open: [keys], without: [machines], leftover: [machines] }.
 */
export const openReads = (d) => [{ bucket: "decisions", name: "open", keys: d?.open ?? [] }, ...olderReads(d)];
/** Of those, the ones for the machines whose watcher keeps no summaries: every decision, and every agent. */
export const olderReads = (d) => [
  ...(d?.without ?? []).map((m) => ({ bucket: "decisions", filter: `${m}.>` })),
  ...(d?.leftover ?? []).map((m) => ({ bucket: "agents", filter: `${m}.>` })),
];
/** Whether one of those values is over (an answered decision): no page needs it for its first draw. */
export const isOver = (bucket, v) => bucket === "decisions" && (Boolean(v?.answer) || v?.state === "answered");

/** The name of the chat's own cache (reads-chat.js): the same on every page, so a page change reads nothing again. */
export const chatCache = (c = {}) => (c.project ? `chat--${token(c.project)}`.slice(0, 120) : null);

/** The list of the waste report, read when it is opened (never kept in a page's cache: it is over a megabyte). */
export const WASTE_LIST = { bucket: "spend", filter: "*._.waste.part.*", kept: false };

/** The pages that read the store. Any other (Settings, Secrets, Clipboard, ...) reads only BASE. */
export const PAGES = Object.keys(OWN);

/** The page's own reads for `view` (shared "mp.view"); BASE is read beside them. */
export function readsOf(view, c = {}) {
  const f = OWN[view?.kind];
  return [...(f ? f({ project: c.project ?? null, machine: c.machine ?? null, recent: c.recent ?? [] }, view) : []), ...(drawsRows(view) || rowsWanted ? [ROWS] : []), ...(c.wasteList ? [WASTE_LIST] : [])];
}

/** Whether these reads take the whole plan of a project: only then is there a plan to wait for, and to count. */
export const readsPlan = (reads) => reads.some((r) => r.bucket === "tasks" && isWhole(r));

/**
 * Whether `view` reads all the tasks and agents of the project in view; every other page draws that project from its summary and
 * the rows that are here.
 */
export function readsProject(view, c) {
  // By the page and its tab alone, once: the Dashboard and the Map ask it for every project, several times a draw (task P30.SS1.SH1.T101).
  const kind = view?.kind, tab = kind === "project" ? view.tab : undefined, k = `${kind}|${tab ?? ""}|${c?.project ? 1 : 0}`;
  if (!READS_PROJECT.has(k)) READS_PROJECT.set(k, ["tasks", "agents"].every((b) => readsOf({ kind, tab }, { project: c?.project ? "x" : null }).some((r) => r.bucket === b && isWhole(r))));
  return READS_PROJECT.get(k);
}
const READS_PROJECT = new Map();

// The pages whose data is one project's: their cache is per project.
const PER_PROJECT = new Set(["tasks-page", "project", "map", "projects-page", "bugs"]);

const readText = (f) => JSON.stringify(f({ project: "x", machine: "m", recent: [] }));
/**
 * The name of the file the page's data is kept in on this machine: one per page, and per project where it shows one. The tabs of a
 * project that read all of it share one; a tab with reads of its own keeps its own.
 */
export function cacheName(view, c = {}) {
  const own = view?.kind === "project" && tabReads(view) !== wholeProject && readText(tabReads(view)) !== readText(wholeProject);
  const kind = `${token(view?.kind ?? "dashboard")}${own ? `-${token(view.tab ?? "overview")}` : ""}`;
  return PER_PROJECT.has(view?.kind) && c.project ? `${kind}--${token(c.project)}${c.machine ? `--${token(c.machine)}` : ""}`.slice(0, 120) : kind;
}

/** Whether `key` is one of the pattern's keys. */
export function keyMatches(filter, key) {
  const f = String(filter).split("."), k = String(key).split(".");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === ">") return k.length > i;
    if (k[i] === undefined || (f[i] !== "*" && f[i] !== k[i])) return false;
  }
  return f.length === k.length;
}

/** Whether a value is one a page's reads bring: what goes into that page's cache. */
export const inReads = (reads, bucket, key) =>
  reads.some((r) => r.bucket === bucket && r.kept !== false && (r.tail || (r.keys ? r.keys.includes(key) : keyMatches(r.filter, key))));

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./pagereads.js";
import { registerMod } from "./modreg.js";
registerMod("pagereads", SELF_MOD);
