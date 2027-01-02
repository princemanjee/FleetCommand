// What the reads-<page>.js files are written with (task P39.SS2.SH1.T2). Pure: no store, no file, no window.
//
// Each page, and each tab of a project, names its reads in a file of its own: `reads(c)` gives a list of { bucket, filter } or
// { bucket, name, keys } (pagereads.js says what they are). `c`: { project (its name) or null, machine (whose copy of it) or
// null, recent (keys of the newest answered decisions) }. A page that reads less than the whole project is drawn from the
// project's summary and the rows that are here (livepages.js pageValues); nothing else has to be told.
import { token } from "./livestore-read.js";

/** One copy of the project, the one the page shows (`machine`); the other machines' copies are in their summaries. */
export const ofProject = (c, ...buckets) =>
  (c.project ? buckets.map((bucket) => ({ bucket, filter: `${c.machine ? token(c.machine) : "*"}.${token(c.project)}.>` })) : []);

/** All of the project in view: what every tab of a project reads until it says what it shows. */
export const wholeProject = (c) => ofProject(c, "tasks", "agents", "decisions", "bugs");
/** Whether a read takes every key one project has in its bucket. */
export const isWhole = (r) => !r.keys && /^[^.>]+\.[^.>]+\.>$/.test(String(r.filter ?? ""));

/** The key of one item of a project's plan: `<machine>.<project>.<id>` (src/livestore-keys.ts idToken). */
export const itemKey = (c, id) => `${token(c.machine)}.${token(c.project)}.${String(id ?? "").replace(/[^A-Za-z0-9_.=/-]/g, "_")}`;

/**
 * Some of a project's plan alone: the items `ids` by their keys, and all that stands below the item `branch`. What the shared
 * call reads (lib.js liveReadNow), and the side panel. `agents`: the ids of tasks whose agent's record is wanted too.
 * With `everyAgent`, every agent of that copy: the summary lists only those that run, wait or sleep (the Map's
 * "Past ships").
 */
export function pickReads(c, { ids = [], branch = null, agents = [], everyAgent = false } = {}) {
  if (!c?.project || !c.machine) return [];
  const keysOf = (list) => [...new Set(list.filter((x) => x != null && x !== "").map((id) => itemKey(c, id)))].sort();
  const keys = keysOf(ids), of = keysOf(agents);
  return [
    ...(of.length ? [{ bucket: "agents", name: of.join(" "), keys: of }] : []),
    // A list is named by its keys: another list is another read, so what is here is not sent again for one item more.
    ...(keys.length ? [{ bucket: "tasks", name: keys.join(" "), keys }] : []),
    ...(branch ? [{ bucket: "tasks", filter: `${itemKey(c, branch)}.>` }] : []),
    ...(everyAgent ? ofProject(c, "agents") : []),
  ];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-shared.js";
import { registerMod } from "./modreg.js";
registerMod("reads-shared", SELF_MOD);
