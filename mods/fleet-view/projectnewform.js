// The New project form (spec part 4.2; task P35.SS4.SH1.T1), declared as "project-new" in the place of the two-field form
// of that name. It only calls `fleetctl project new` on the chosen machine and says before Submit why a name cannot be
// used; the command checks the same again before it makes anything.
import { setShared } from "herdr";
import { fleetChoices } from "./fleetsel.js";
import { declareForm } from "./form.js";
import { clearSpacedockCache, fleetctlFor, fleetctlNow, freeTask, isLocalFleet, liveFleetListingNow, liveHere, liveUsable, pause, readFileOn, toast } from "./lib.js";
import { modOf } from "./modreg.js";

/** How long the dialog stays open for a refusal; a run that takes longer goes on with the dialog closed. */
export const SUBMIT_WAIT_MS = 2500;
// The GitHub step alone may push for ten minutes (src/github-create.ts).
const RUN_MS = 15 * 60_000;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/; // the command's rule (src/project-new.ts)

const fleetOf = (v) => (isLocalFleet(v) ? "local" : String(v));
const text = (v) => String(v ?? "").trim();
// Something was read that the open dialog shows: a shared value that changes draws it again.
const redraw = () => { try { setShared("mp.projectNewRead", Date.now()); } catch {} };

/** The machine's projects folder: { root } (null when none is set), or { unknown } when it did not answer. Read once. */
function rootOf(data, fleet) {
  const roots = (data.roots ??= new Map());
  let r = roots.get(fleet);
  if (!r) {
    r = { pending: null };
    roots.set(fleet, r);
    r.pending = freeTask(() => fleetctlNow(fleet, ["fleet", "root"], { json: true }, 20000))
      .then((a) => { if (a?.ok && a.json) r.root = a.json.root ?? null; else r.unknown = true; })
      .catch(() => { r.unknown = true; })
      .then(redraw);
  }
  return r;
}

/**
 * Whether the projects folder of this machine holds something of this name. herdr-core is asked, not the window's own
 * files: the window may not look into a projects folder. A file or a folder is there unless it says there is none.
 */
function folderOf(data, fleet, root, name) {
  const folders = (data.folders ??= new Map());
  const path = `${root}/${name}`;
  const key = `${fleet} ${path}`;
  let f = folders.get(key);
  if (!f) {
    f = { there: false, pending: null };
    folders.set(key, f);
    f.pending = freeTask(() => readFileOn(fleet === "local" ? null : fleet, path))
      .then((r) => { f.there = r.ok || /not a regular file/.test(r.err); })
      .catch(() => {}) // not known: the command still refuses
      .then(redraw);
  }
  return f;
}

const NO_FOLDER = "This machine has no projects folder set. Set it there with: fleetctl fleet root <folder>";
const noFolder = (data, values) => rootOf(data, fleetOf(values.fleet)).root === null;

/**
 * The machines to offer, as [value, name]. With the live store the fleet-wide answer names none (data.fleets holds this
 * machine alone), so every connected machine is read from the live values, as the fleet selector does.
 */
function machinesOf(data) {
  if (!liveUsable()) {
    const fleets = data.fleets?.length ? data.fleets : [{ name: "local", label: "This fleet" }];
    return fleets.map((f) => [f.name, f.label ?? f.name]);
  }
  const here = { members: [{ how: "this_machine", name: liveHere() }] };
  return fleetChoices(liveFleetListingNow(), here).filter((c) => !c.all && c.reachable).map((c) => [c.value, c.label]);
}

/** Why `project new` would refuse this name on this machine, as far as is read by now; "" when nothing says so. */
export function nameProblem(data, values) {
  const fleet = fleetOf(values.fleet);
  const name = text(values.name);
  const { root } = rootOf(data, fleet);
  if (!name) return "";
  if (!NAME.test(name)) return 'Use only letters, digits, ".", "_" and "-", and start with a letter or a digit.';
  const lower = name.toLowerCase();
  if ((data.projects ?? []).some((p) => !p.loose && fleetOf(p.fleet) === fleet && String(p.name).toLowerCase() === lower))
    return `A project named ${name} exists.`;
  if (root && folderOf(data, fleet, root, name).there) return `A folder named ${name} is there already in ${root}.`;
  return "";
}

function spec(p, data) {
  let why = "";
  return {
    title: "New project",
    submit: "Create project",
    icon: "plus",
    // No folder to make the project in: the button is grey until the chosen machine has one.
    ready: (v) => !noFolder(data, v),
    fields: [
      { key: "name", label: "Name", ph: "my-project" },
      // A line of its own under the name, only while there is something to say.
      { key: "nameWhy", type: "note", label: "This name cannot be used", optional: true, show: (v) => Boolean((why = nameProblem(data, v))), get text() { return why; } },
      { key: "desc", label: "Description", type: "textarea", rows: 3, ph: "What the project is for" },
      { key: "fleet", label: "Machine", type: "choice", value: p.fleet ?? "local", get choices() { return machinesOf(data); } },
      // The folder is the chosen machine's fault, not the name's: it stands under Machine.
      { key: "folderWhy", type: "note", label: "No projects folder", optional: true, show: (v) => noFolder(data, v), text: NO_FOLDER },
      {
        key: "features", label: "Features", type: "rows", add: "Add feature",
        columns: [{ key: "title", ph: "Feature" }, { key: "note", ph: "Note (optional)", optional: true }],
      },
      { key: "github", label: "Also make a private GitHub repository", type: "switch", value: true },
    ],
  };
}

/** The `fleetctl project new` arguments; the machine is the fleet the call is sent to. */
export function newProjectArgs(v) {
  const features = (v.features ?? []).flatMap((f) => ["--feature", f.note ? `${f.title}: ${f.note}` : f.title]);
  return ["project", "new", "--name", text(v.name), "--desc", text(v.desc), ...features, ...(v.github === false ? ["--no-github"] : [])];
}

// A step that stopped leaves a run behind, and its card has Go on: the form must not be submitted a second time.
const stopped = (r) => /step stopped/.test(String(r?.err ?? ""));

// The Projects page and its run lines read again at their next draw, not at their next turn.
function readAgain() {
  for (const kept of [globalThis.__fvProjectsPage, globalThis.__fvProjectRuns]) if (kept) kept.at = 0;
}

function finished(name, r) {
  clearSpacedockCache();
  readAgain();
  if (r.ok) toast(`Project ${name} made`, "", "success");
  else toast(`Project ${name}: not finished`, r.err, "error");
  redraw();
}

async function showProjects() {
  readAgain();
  (await modOf("projectsview", () => import("./projectsview.js"))).openProjectsPage();
}

async function save(form) {
  const v = form.values, data = form.data, fleet = fleetOf(v.fleet);
  // Submit waits for what the name is checked against.
  await rootOf(data, fleet).pending;
  if (noFolder(data, v)) return NO_FOLDER;
  nameProblem(data, v);
  await Promise.all([...(data.folders?.values() ?? [])].map((f) => f.pending));
  const why = nameProblem(data, v);
  if (why) return why;
  const name = text(v.name);
  // Free work: it goes on when the dialog has closed.
  const call = freeTask(() => fleetctlFor(fleet, newProjectArgs(v), {}, RUN_MS))
    .catch((e) => ({ ok: false, err: String(e?.message ?? e) }));
  const r = await Promise.race([call, pause(SUBMIT_WAIT_MS).then(() => null)]);
  // Refused before anything was made: the words stay in the dialog.
  if (r && !r.ok && !stopped(r)) return r.err || "The project was not made.";
  if (r) finished(name, r);
  else freeTask(async () => finished(name, await call));
  await showProjects();
  return null;
}

declareForm("project-new", { tall: true, width: 560, spec, save });

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectnewform.js";
import { registerMod } from "./modreg.js";
registerMod("projectnewform", SELF_MOD);
