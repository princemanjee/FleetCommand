// What each page reads from the live store (task P30.SS1.SH1.T13; the owner's order of 23 Dec 12:16): a page loads only its
// own data, only when it is opened, only for the project in view. Pure: no store, no file, no window.
//
// A read is { bucket, filter } (a pattern over the bucket's keys `<machine>.<spacedock>.<id>`: `*` is one word, `>` the
// rest) or { bucket, keys } (exact keys). The client (livestore.js pollOne) fetches a read whole once and after that only
// what changed since. What every page shares (the machine and project lists and each project's summary numbers) is BASE:
// a few hundred small values, read for the sidebar, the badges and the status bar.
import { token } from "./livestore-read.js";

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
  { bucket: "spacedocks", filter: "*.*.summary" },
  ...SPEND,
];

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

// One copy of the project, the one the page shows (`machine`); the other machines' copies are in their summaries.
const ofProject = (c, ...buckets) =>
  (c.project ? buckets.map((bucket) => ({ bucket, filter: `${c.machine ? token(c.machine) : "*"}.${token(c.project)}.>` })) : []);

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

/**
 * Each page's own reads. `c`: { project (its name) or null, machine (whose copy of it), recent (keys of the newest answered decisions) }. What the other
 * projects' tasks and agents come to is in their summaries, in BASE, so the Dashboard, Mailbox, Topology and Machines ask
 * for no task and no agent.
 */
const OWN = {
  dashboard: () => [{ bucket: "spacedocks", filter: "*.*.activity" }, { bucket: "spacedocks", filter: "*.*.dock" }],
  "tasks-page": (c) => ofProject(c, "tasks", "agents"),
  project: (c) => ofProject(c, "tasks", "agents", "decisions", "bugs"),
  decisions: (c) => [
    { bucket: "decisions", name: "recent", keys: c.recent ?? [] },
    { bucket: "spacedocks", filter: "*.*.dock" },
    { bucket: "assimilations", filter: ">" },
  ],
  mailbox: () => [],
  map: (c) => [...ofProject(c, "tasks", "agents"), { bucket: "assimilations", filter: ">" }],
  "projects-page": (c) => [...ofProject(c, "tasks", "agents"), { bucket: "spacedocks", filter: "*.*.dock" }],
  topology: () => [],
  machines: () => [],
  vm: () => [],
  spend: () => [],
  shipslog: () => [{ bucket: "log", tail: true }],
  bugs: (c) => [{ bucket: "bugs", filter: ">" }, ...ofProject(c, "tasks")],
  assimilations: () => [{ bucket: "assimilations", filter: ">" }],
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

/** The newest lines of one project's log the chat and its Activity page hold, over every machine's copy of it. */
export const CHAT_LINES = 400;
/** What the chat beside every page reads: the project in view's messages, reports and approvals, on every machine. */
// Task P30.SS1.SH1.T96: and each other machine's (`machines`) by itself. A busy machine's reports filled the newest 400 of all of
// them, and no line written on the other two was among them. `main`: the owner's, First Mate's and Director's lines beyond the 400.
export const chatReads = (c = {}) => (c.project ? ["*", ...(c.machines ?? []).map(token)].map((m) => ({ bucket: "log", filter: `${m}.${token(c.project)}.>`, last: CHAT_LINES, ...(m === "*" ? {} : { main: true }) })) : []);
/** The name of that read's own cache: the same on every page, so a page change reads nothing again. */
export const chatCache = (c = {}) => (c.project ? `chat--${token(c.project)}`.slice(0, 120) : null);

/** The list of the waste report, read when it is opened (never kept in a page's cache: it is over a megabyte). */
export const WASTE_LIST = { bucket: "spend", filter: "*._.waste.part.*", kept: false };

/** The pages that read the store. Any other (Settings, Secrets, Clipboard, ...) reads only BASE. */
export const PAGES = Object.keys(OWN);

/** The page's own reads for `view` (shared "mp.view"); BASE is read beside them. */
export function readsOf(view, c = {}) {
  const f = OWN[view?.kind];
  return [...(f ? f({ project: c.project ?? null, machine: c.machine ?? null, recent: c.recent ?? [] }) : []), ...(c.wasteList ? [WASTE_LIST] : [])];
}

/** Whether `view` reads the tasks and agents of the project in view; every other page draws that project from its summary. */
export function readsProject(view, c) {
  // By the page's kind alone, once: the Dashboard and the Map ask it for every project, several times a draw (task P30.SS1.SH1.T101).
  const kind = view?.kind, k = `${kind}|${c?.project ? 1 : 0}`;
  if (!READS_PROJECT.has(k)) READS_PROJECT.set(k, ["tasks", "agents"].every((b) => readsOf({ kind }, { project: c?.project ? "x" : null }).some((r) => r.bucket === b)));
  return READS_PROJECT.get(k);
}
const READS_PROJECT = new Map();

// The pages whose data is one project's: their cache is per project.
const PER_PROJECT = new Set(["tasks-page", "project", "map", "projects-page", "bugs"]);

/** The name of the file the page's data is kept in on this machine: one per page, and per project where it shows one. */
export function cacheName(view, c = {}) {
  const kind = token(view?.kind ?? "dashboard");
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
