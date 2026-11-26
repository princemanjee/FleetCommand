// The "New Assimilation" box (REA ticket 06). Pure: no gpui import, so it loads in tests on every platform.
// The choices come from `fleetctl screen new-assimilation --json` (only the fleet's machines, each with its REA
// state, and the fleet's projects); the submit is `fleetctl assimilate ...`, the same path as `task add --kind rea`
// followed by the worker start. There is no confirmation step and no refusal check on the owner's words (ADR 0001).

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
