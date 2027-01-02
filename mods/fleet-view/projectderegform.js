// The De-register dialog (spec part 4.6): what `fleetctl project deregister <name> --check` found, what happens in
// what order, what stays, and the project's name to type. Confirm runs `--confirm <name>`. Open it with
// openForm("project-deregister", { project: <slug> }). form.js imports this file; the dialog is declared here.
import { declareForm } from "./form.js";
import { clearSpacedockCache, demo, fleetctlFor, listProjects, parseSpacedockSlug, toast } from "./lib.js";

const SECTIONS = { "agents at work": "agents", "Missions in progress": "missions", "finished branches not on main": "branches" };

/**
 * The lines of `--check`: { repository, agents, missions, branches }. A list is an array of its lines, or a string
 * saying why it is not known. Null when the text is not a check's.
 */
export function parseCheck(text) {
  const found = {};
  let list = null;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (line.startsWith("  ")) {
      list?.push(line.trim().split(/ {2,}/).join(" · "));
      continue;
    }
    list = null;
    const [, title, rest] = /^([^:]+): (.*)$/.exec(line) ?? [];
    if (title === "repository") found.repository = rest;
    const key = SECTIONS[title];
    if (!key) continue;
    if (/^\d+$/.test(rest)) list = found[key] = [];
    else found[key] = rest.replace(/^not known \((.*)\)$/, "not known: $1");
  }
  return found.repository && found.agents && found.missions && found.branches ? found : null;
}

function foundText(c) {
  const part = (title, list) =>
    typeof list === "string" ? `${title}: ${list}` : [`${title}: ${list.length || "none"}`, ...list.map((l) => `  • ${l}`)].join("\n");
  return [
    part("Agents at work", c.agents),
    part("Tasks in progress", c.missions),
    // `--check` lists a branch with the Task in its name: the name alone says both.
    part("Finished branches not on main", typeof c.branches === "string" ? c.branches : c.branches.map((l) => l.split(" · ")[0])),
  ].join("\n");
}

function repositoryText(repository) {
  if (repository === "private") return "This repository is private. The chat archive is committed on main and pushed.";
  const head = repository === "public" ? "This repository is PUBLIC." : `This repository is ${repository}.`;
  return `${head} The chat archive will NOT be pushed without your answer: it stays out of git, and a question goes to the Decisions page.`;
}

const STEPS = [
  "1. The project is paused, so nothing new starts.",
  "2. Each agent is told to commit and stop. What it leaves is committed for it.",
  "3. A retrospective of the project is written.",
  "4. Every branch is pushed and accepted work is merged. A branch that cannot be merged is kept and noted.",
  "5. The chats are archived.",
  "6. The project leaves every machine's list.",
].join("\n");

const KEPT = "The repository, every branch, the plan and the chats stay on disk. The project leaves this window completely: no card, no list, no menu entry.";

const note = (key, label, text) => ({ key, label, type: "note", optional: true, text });

function spec(p) {
  const c = p.check;
  const name = c?.name ?? parseSpacedockSlug(p.project).name.replace(/@.*$/, "");
  const found = !c
    ? [note("found", "What was found", "Checking the project…")]
    : c.error
      ? [note("found", "The check failed, so nothing can be started", c.error)]
      : [
          note("repo", `Repository: ${/^(public|private)$/.test(c.repository) ? c.repository : "not known to be private"}`, repositoryText(c.repository)),
          note("found", "What was found", foundText(c)),
        ];
  return {
    title: `De-register ${name}`,
    submit: "De-register",
    fields: [
      ...found,
      note("steps", "What happens, in this order", STEPS),
      note("kept", "Nothing is deleted", KEPT),
      // A type of its own: a typed confirmation is never kept as a draft, which would fill it in the next time.
      { key: "name", label: `Type ${name} to confirm`, type: "confirm-name", ph: "Project name" },
    ],
    ready: (values) => Boolean(c && !c.error) && values.name === c.name,
  };
}

/** The project's entry and its check: { name, target, fleet, repository, agents, missions, branches } or { error }. */
async function readCheck(slug) {
  try {
    const sd = (await listProjects()).find((x) => x.slug === slug);
    if (!sd) return { error: "This project is not on the list any more." };
    // A name the fleet holds twice is named by its folder; the typed name stays the name.
    const target = sd.label ? sd.path : sd.name;
    const r = await fleetctlFor(sd.fleet, ["project", "deregister", target, "--check"], {}, 60000);
    if (!r.ok) return { error: r.err };
    const found = parseCheck(r.out);
    return found ? { ...found, name: sd.name, target, fleet: sd.fleet } : { error: `fleetctl answered something else:\n${r.out}` };
  } catch (e) {
    return { error: String(e?.message ?? e) };
  }
}

function load(form, cx, redraw) {
  cx.spawn(async () => {
    form.p.check = await readCheck(form.p.project);
    redraw();
  });
}

async function save(form) {
  const c = form.p.check;
  if (demo()) { toast("Demo mode", "Nothing was changed.", "info"); return null; }
  const r = await fleetctlFor(c.fleet, ["project", "deregister", c.target, "--confirm", c.name], {}, 120000);
  // The run is recorded even when no agent could be started: a second Confirm would be refused, so the dialog closes.
  const started = /is de-registering; run \S+ is recorded/.test(r.out ?? "");
  if (!r.ok && !started) return r.err;
  clearSpacedockCache();
  if (r.ok) toast(`${c.name} is de-registering`, "The run has started.", "success");
  else toast(`${c.name}: no agent was started`, String(r.out).split(/\r?\n/).slice(1).join("\n"), "error");
  return null;
}

declareForm("project-deregister", { spec, load, save, width: 560, tall: true });

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./projectderegform.js";
import { registerMod } from "./modreg.js";
registerMod("projectderegform", SELF_MOD);
