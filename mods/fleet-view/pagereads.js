// What each page reads from the live store (task P30.SS1.SH1.T13; the owner's order of 23 Dec 12:16): a page loads only its
// own data, only when it is opened, only for the project in view. Pure: no store, no file, no window.
//
// A read is { bucket, filter } (a pattern over the bucket's keys `<machine>.<spacedock>.<id>`: `*` is one word, `>` the
// rest) or { bucket, keys } (exact keys). The client (livestore.js pollOne) fetches a read whole once and after that only
// what changed since. What every page shares (the machine and project lists and each project's summary numbers) is BASE:
// a few hundred small values, read for the sidebar, the badges and the status bar.
import { token } from "./livestore-read.js";

/** The machines, the projects' listings, and each project's summary numbers: what is on screen whatever page is open. */
export const BASE = [
  { bucket: "fleet", filter: ">" },
  { bucket: "spacedocks", filter: "*.*.listing" },
  { bucket: "spacedocks", filter: "*.*.summary" },
];

const ofProject = (project, ...buckets) =>
  (project ? buckets.map((bucket) => ({ bucket, filter: `*.${token(project)}.>` })) : []);

/** Each page's own reads. `c`: { project (its name) or null, openDecisions (keys) or null when no summary says }. */
const OWN = {
  dashboard: () => [{ bucket: "spacedocks", filter: "*.*.activity" }, { bucket: "spend", filter: ">" }],
  "tasks-page": (c) => ofProject(c.project, "tasks", "agents"),
  project: (c) => ofProject(c.project, "tasks", "agents", "decisions", "bugs"),
  decisions: (c) => [
    // The open ones by key. Where no machine has put a summary yet (an older watcher), every decision: a decision that
    // waits must never be missing from this page.
    c.openDecisions ? { bucket: "decisions", keys: c.openDecisions } : { bucket: "decisions", filter: "*.*.>" },
    { bucket: "spacedocks", filter: "*.*.dock" },
    { bucket: "assimilations", filter: ">" },
  ],
  mailbox: (c) => [c.openDecisions ? { bucket: "decisions", keys: c.openDecisions } : { bucket: "decisions", filter: "*.*.>" }],
  map: (c) => [...ofProject(c.project, "tasks", "agents"), { bucket: "assimilations", filter: ">" }],
  "projects-page": (c) => ofProject(c.project, "tasks", "agents"),
  topology: () => [{ bucket: "agents", filter: ">" }],
  machines: () => [{ bucket: "agents", filter: ">" }],
  vm: () => [{ bucket: "agents", filter: ">" }],
  spend: () => [{ bucket: "spend", filter: ">" }],
  shipslog: () => [{ bucket: "log", tail: true }],
  bugs: (c) => [{ bucket: "bugs", filter: ">" }, ...ofProject(c.project, "tasks")],
  assimilations: () => [{ bucket: "assimilations", filter: ">" }],
};

/** The pages that read the store. Any other (Settings, Secrets, Clipboard, ...) reads only BASE. */
export const PAGES = Object.keys(OWN);

/** The page's own reads for `view` (shared "mp.view"); BASE is read beside them. */
export function readsOf(view, c = {}) {
  const f = OWN[view?.kind];
  return f ? f({ project: c.project ?? null, openDecisions: Array.isArray(c.openDecisions) ? c.openDecisions : null }) : [];
}

// The pages whose data is one project's: their cache is per project.
const PER_PROJECT = new Set(["tasks-page", "project", "map", "projects-page", "bugs"]);

/** The name of the file the page's data is kept in on this machine: one per page, and per project where it shows one. */
export function cacheName(view, c = {}) {
  const kind = token(view?.kind ?? "dashboard");
  return PER_PROJECT.has(view?.kind) && c.project ? `${kind}--${token(c.project)}` : kind;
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
  reads.some((r) => r.bucket === bucket && (r.tail || (r.keys ? r.keys.includes(key) : keyMatches(r.filter, key))));

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./pagereads.js";
import { registerMod } from "./modreg.js";
registerMod("pagereads", SELF_MOD);
