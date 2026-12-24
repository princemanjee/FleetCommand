// The "New Assimilation" box (REA ticket 06). Pure: no gpui import, so it loads in tests on every platform.
// The choices come from `fleetctl screen new-assimilation --json` (only the fleet's machines, each with its REA
// state, and the fleet's projects); the submit is `fleetctl assimilate ...`, the same path as `task add --kind rea`
// followed by the worker start. There is no confirmation step and no refusal check on the owner's words (ADR 0001).

import { NEW_PROJECT } from "./assimilationmodel.js";

const arr = (x) => (Array.isArray(x) ? x : []);

// One short phrase per machine: its name and what its REA can do now.
export function machineLabel(m) {
  const st = m?.rea?.state ?? "unreachable";
  const why = st === "ready" ? "" : arr(m?.rea?.problems)[0] ? `: ${m.rea.problems[0]}` : "";
  return `${m.name} · REA ${st}${why}`;
}

// The box's fields, in order: what to understand, which program, which machine, which project ("" = the REA project).
export function assimilationFields(readout) {
  const machines = arr(readout?.machines);
  const projects = arr(readout?.projects);
  const first = machines.find((m) => m.local) ?? machines[0];
  return [
    { key: "feature", label: "What to understand", type: "textarea", rows: 3, ph: "How does this program save a draft?" },
    { key: "program", label: "Program", ph: "/Applications/Notes.app" },
    { key: "machine", label: "Machine", type: "choice", value: first?.name ?? "", choices: machines.map((m) => [m.name, machineLabel(m), m.name]) },
    { key: "project", label: "Project", type: "choice", value: "", choices: [["", readout?.none?.label ?? "None (the standing REA project)", "None"], ...projects.map((p) => [p.name, `${p.name} · ${p.fleet}`, p.name])] },
  ];
}

// The fleetctl arguments the box submits.
export function assimilateArgs(v) {
  const a = ["assimilate", "--program", String(v.program ?? "").trim(), "--feature", String(v.feature ?? "").trim()];
  if (v.machine) a.push("--machine", String(v.machine));
  if (v.project) a.push("--project", String(v.project));
  return a;
}

// ------------------------------------------------------------ New Assimilation (task P8.SS1.SH1.T65)
// The form the Assimilations view opens: Species rows (a program's path and the Sector holding it, rows added and
// removed), What to understand, Desired outcome (blank = stop after the findings) and the project, an existing one
// or a new name (created and commissioned under the repos folder). It submits `fleetctl assimilation new ...`
// (assimilationmodel.js newAssimilationArgs). The fields above (one program, `fleetctl assimilate`) stay for that command.

// The Sector choices: this machine by its Sector name (`fleetctl sector here`), the others by theirs.
export function sectorChoices(readout, here) {
  const out = [];
  for (const m of arr(readout?.machines)) {
    const name = m.local ? String(here?.name ?? m.name) : String(m.name);
    if (!name || out.some(([n]) => n === name)) continue;
    out.push([name, m.local ? `${name} · this computer` : name]);
  }
  if (!out.length && here?.name) out.push([String(here.name), `${here.name} · this computer`]);
  return out;
}

export function newAssimilationFields(readout, here) {
  const names = [...new Set(arr(readout?.projects).map((p) => String(p.name)).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return [
    { key: "species", label: "Species", type: "species", sectors: sectorChoices(readout, here) },
    { key: "understand", label: "What to understand", type: "textarea", rows: 3, ph: "How does each program save a draft while you type?" },
    { key: "outcome", label: "Desired outcome (optional: blank stops after the findings)", type: "textarea", rows: 2, optional: true, ph: "Our app saves every draft as you type, with no Save button." },
    { key: "project", label: "Project", type: "choice", dropdown: true, value: names[0] ?? NEW_PROJECT, choices: [...names.map((n) => [n, n, n]), [NEW_PROJECT, "New project…", "New project…"]] },
    { key: "newProject", label: "New project's name (created and commissioned under the repos folder)", ph: "DraftSaver", show: (v) => v.project === NEW_PROJECT },
  ];
}

// The module registry (modreg.js): a run-time import of a module already loaded gets this copy, never a new one.
import * as SELF_MOD from "./assimilationbox.js";
import { registerMod } from "./modreg.js";
registerMod("assimilationbox", SELF_MOD);
