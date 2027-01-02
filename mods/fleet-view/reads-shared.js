// What the reads-<page>.js files are written with (task P39.SS2.SH1.T2). Pure: no store, no file, no window.
//
// Each page, and each tab of a project, names its reads in a file of its own: `reads(c)` gives a list of { bucket, filter } or
// { bucket, name, keys } (pagereads.js says what they are). `c`: { project (its name) or null, machine (whose copy of it) or
// null, recent (keys of the newest answered decisions) }. A page that reads less than the whole project is drawn from the
// project's summary and the rows that are here (livepages.js pageValues); nothing else has to be told.
import { token } from "./livestore-read.js";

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

/** One copy of the project, the one the page shows (`machine`); the other machines' copies are in their summaries. */
export const ofProject = (c, ...buckets) =>
  (c.project ? buckets.map((bucket) => ({ bucket, filter: `${c.machine ? token(c.machine) : "*"}.${token(c.project)}.>` })) : []);

/** All of the project in view: what every tab of a project reads until it says what it shows. */
export const wholeProject = (c) => ofProject(c, "tasks", "agents", "decisions", "bugs");
/**
 * A plan of this many items or fewer is read whole: it costs what its parts would, and it stays in the page's cache, so the
 * page opened again has all of it in its first draw.
 */
export const SMALL_PLAN = 200;
/** The Planets and Space Stations alone (keys of one or two parts); a small plan, or a project with no machine known, is read whole. */
export const topReads = (c) => (c.project && c.machine && !c.small
  ? ["*", "*.*"].map((f) => ({ bucket: "tasks", filter: `${token(c.machine)}.${token(c.project)}.${f}` }))
  : wholeProject(c));
/** Whether a read takes every key one project has in its bucket. */
export const isWhole = (r) => !r.keys && /^[^.>]+\.[^.>]+\.>$/.test(String(r.filter ?? ""));

/** The key of one item of a project's plan: `<machine>.<project>.<id>` (src/livestore-keys.ts idToken). */
export const itemKey = (c, id) => `${token(c.machine)}.${token(c.project)}.${String(id ?? "").replace(/[^A-Za-z0-9_.=/-]/g, "_")}`;

/**
 * Some of a project's plan alone: the items `ids` by their keys, all that stands below the item `branch`, the children of the
 * item `kids` (with `targets`, their children too), or `all` of it. What the shared call reads (lib.js liveReadNow), and the
 * side panel. `agents`: the ids of tasks whose agent's record is wanted too. With `everyAgent`, every agent of that copy:
 * the summary lists only those that run, wait or sleep (the Map's "Past ships").
 */
export function pickReads(c, { ids = [], branch = null, agents = [], everyAgent = false, kids = null, targets = false, all = false, rows = false } = {}) {
  if (!c?.project || !c.machine) return [];
  const keysOf = (list) => [...new Set(list.filter((x) => x != null && x !== "").map((id) => itemKey(c, id)))].sort();
  const keys = keysOf(ids), of = keysOf(agents);
  return [
    ...(of.length ? [{ bucket: "agents", name: of.join(" "), keys: of }] : []),
    // A list is named by its keys: another list is another read, so what is here is not sent again for one item more.
    ...(keys.length ? [{ bucket: "tasks", name: keys.join(" "), keys }] : []),
    ...(branch ? [{ bucket: "tasks", filter: `${itemKey(c, branch)}.>` }] : []),
    ...(everyAgent ? ofProject(c, "agents") : []),
    ...(kids ? (targets ? ["*", "*.*"] : ["*"]).map((f) => ({ bucket: "tasks", filter: `${itemKey(c, kids)}.${f}` })) : []),
    ...(all ? [{ bucket: "tasks", filter: `${token(c.machine)}.${token(c.project)}.>` }] : []),
    // The summary's task rows of this project, which a board draws its cards from.
    ...(rows ? [{ bucket: "spacedocks", filter: `${token(c.machine)}.${token(c.project)}.rows` }] : []),
  ];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./reads-shared.js";
import { registerMod } from "./modreg.js";
registerMod("reads-shared", SELF_MOD);
