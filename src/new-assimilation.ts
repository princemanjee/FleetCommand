// The "New Assimilation" box (REA ticket 06), clicked open from the map's Borg sector.
//   fleetctl screen new-assimilation [--here] [--json]   what the box draws: the fleet's machines, each
//       with its REA state from doctor, and the fleet's projects (plus "none", the standing REA project)
//   fleetctl assimilate --program P --feature F [--machine M] [--project NAME] [--title T] [--here] [--json]
//       what the box submits: the same path as `task add --kind rea`, then the worker is started
// There is no confirmation step, filter or refusal check on the owner's words (docs/adr/0001). The only
// things not accepted are a machine or project that is not in the fleet, because there is nothing to run.
import { basename } from "node:path";
import type { Captured } from "./assimilations.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { runPlanCommand } from "./plan-command.ts";
import {
  makeRunner,
  type ReaStatus,
  reaStartProblems,
  reaStatus,
  type Runner,
} from "./rea.ts";
import { reaProjectPath } from "./rea-project.ts";

export type Others = () => Promise<{
  names: string[];
  run: (fleet: string, args: string[]) => Promise<Captured>;
} | null>;

export interface MachineChoice {
  name: string;
  fleet: string;
  local: boolean;
  rea: {
    state: "ready" | "not ready" | "unreachable";
    installed: string | null;
    pinned: string;
    problems: string[];
    programs: { name: string; present: boolean; cost: string }[];
  };
}
export interface ProjectChoice {
  name: string;
  fleet: string;
}

export interface DispatchResult {
  ok: boolean;
  message: string;
}

export interface NewAssimilationIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** This machine's fleet name. */
  fleet?: string;
  /** How REA's programs are run; tests pass fakes. */
  rea?: Runner;
  others?: Others;
  /** Starts the worker for a task in a project (the dispatch). Tests pass a fake. */
  dispatch?: (task: string, root: string) => Promise<DispatchResult>;
}

export const NONE_LABEL = "None (the standing REA project)";

export const NEW_ASSIMILATION_USAGE =
  "Usage: fleetctl screen new-assimilation [--here] [--json]";
export const ASSIMILATE_USAGE =
  "Usage: fleetctl assimilate --program <program> --feature <what to understand> [--machine <machine>] [--project <project>] [--title <title>] [--here] [--json]";

function machineHere(fleet: string, st: ReaStatus): MachineChoice {
  const problems = reaStartProblems(st);
  return {
    name: fleet,
    fleet,
    local: true,
    rea: {
      state: problems.length === 0 ? "ready" : "not ready",
      installed: st.installed,
      pinned: st.pinned,
      problems,
      programs: st.programs.map((p) => ({
        name: p.name,
        present: p.present,
        cost: p.cost,
      })),
    },
  };
}

interface Gathered {
  machines: MachineChoice[];
  projects: ProjectChoice[];
  unreachable: { fleet: string; err: string }[];
}

async function gather(io: NewAssimilationIo, here: boolean): Promise<Gathered> {
  const fleet = io.fleet ?? "local";
  const g: Gathered = {
    machines: [machineHere(fleet, reaStatus(io.rea ?? makeRunner()))],
    projects: listSpacedocks().map((sd) => ({ name: sd.name, fleet })),
    unreachable: [],
  };
  if (here || !io.others) return g;
  const o = await io.others();
  if (!o) return g;
  for (const name of o.names) {
    try {
      const r = await o.run(name, [
        "screen",
        "new-assimilation",
        "--here",
        "--json",
      ]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "fleetctl failed");
      const j = JSON.parse(r.stdout) as Partial<Gathered>;
      g.machines.push(
        ...(j.machines ?? []).map((m) => ({
          ...m,
          name: !m.name || m.name === "local" ? name : m.name,
          fleet: !m.fleet || m.fleet === "local" ? name : m.fleet,
          local: false,
        })),
      );
      g.projects.push(
        ...(j.projects ?? []).map((p) => ({
          ...p,
          fleet: !p.fleet || p.fleet === "local" ? name : p.fleet,
        })),
      );
    } catch (e) {
      g.unreachable.push({
        fleet: name,
        err: e instanceof Error ? e.message : String(e),
      });
      g.machines.push({
        name,
        fleet: name,
        local: false,
        rea: {
          state: "unreachable",
          installed: null,
          pinned: "",
          problems: ["this machine could not be reached"],
          programs: [],
        },
      });
    }
  }
  return g;
}

/** `fleetctl screen new-assimilation ...` */
export async function runScreenNewAssimilation(
  args: string[],
  io: NewAssimilationIo,
): Promise<number> {
  let here = false;
  for (const a of args) {
    if (a === "--json") continue;
    if (a === "--here") here = true;
    else {
      io.err(NEW_ASSIMILATION_USAGE);
      return 1;
    }
  }
  const g = await gather(io, here);
  io.out(
    JSON.stringify({
      title: "New Assimilation",
      none: { label: NONE_LABEL },
      machines: g.machines,
      projects: g.projects,
      unreachable: g.unreachable,
    }),
  );
  return 0;
}

const VALUE_FLAGS = new Set([
  "program",
  "feature",
  "machine",
  "project",
  "title",
]);

/** `fleetctl assimilate ...` */
export async function runAssimilate(
  args: string[],
  io: NewAssimilationIo,
): Promise<number> {
  const v = new Map<string, string>();
  let here = false;
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    const key = a.slice(2);
    if (a === "--here") here = true;
    else if (a === "--json") json = true;
    else if (a.startsWith("--") && VALUE_FLAGS.has(key)) {
      const val = args[++i];
      if (val === undefined) {
        io.err(`option ${a} needs a value`);
        return 1;
      }
      v.set(key, val);
    } else {
      io.err(ASSIMILATE_USAGE);
      return 1;
    }
  }
  const program = v.get("program");
  const feature = v.get("feature");
  if (!program || !feature) {
    io.err(ASSIMILATE_USAGE);
    return 1;
  }
  const fleet = io.fleet ?? "local";
  const machine = v.get("machine") ?? fleet;
  const fail = (m: string): number => {
    io.err(`fleetctl assimilate: ${m}`);
    return 1;
  };

  if (!here && machine !== fleet) {
    const g = await gather(io, false);
    const known = g.machines.map((m) => m.name);
    if (!known.includes(machine))
      return fail(
        `machine "${machine}" is not in the fleet (machines: ${known.join(", ")})`,
      );
    const o = io.others ? await io.others() : null;
    if (!o) return fail(`machine "${machine}" could not be reached`);
    const r = await o.run(machine, [
      "assimilate",
      "--here",
      ...args.filter((a) => a !== "--here"),
    ]);
    if (r.stdout.trim() !== "") io.out(r.stdout.trim());
    if (r.code !== 0 && r.stderr.trim() !== "") io.err(r.stderr.trim());
    return r.code === 0 ? 0 : 1;
  }

  // On this machine: the project must be one of this fleet's, or none (the standing REA project).
  const project = v.get("project");
  let root: string | undefined;
  if (project !== undefined && project !== "") {
    const docks = listSpacedocks();
    const sd = docks.find((s) => s.name === project);
    if (!sd)
      return fail(
        `project "${project}" is not in the fleet (projects: ${docks.map((s) => s.name).join(", ") || "none"})`,
      );
    root = sd.path;
  }
  const title =
    v.get("title") ?? `${basename(program)}: ${feature}`.slice(0, 70).trim();
  const lines: string[] = [];
  const code = await runPlanCommand(
    "task",
    [
      "add",
      "--kind",
      "rea",
      "--program",
      program,
      "--feature",
      feature,
      "--machine",
      machine,
      ...(root ? ["--root", root] : []),
      title,
    ],
    { out: (l) => lines.push(l), err: (l) => io.err(l) },
  );
  const id = /added (\S+)/.exec(lines.join("\n"))?.[1];
  if (code !== 0 || id === undefined) return code === 0 ? 1 : code;
  const where = root ?? reaProjectPath();
  const started = io.dispatch
    ? await io.dispatch(id, where)
    : { ok: false, message: "no way to start a worker here" };
  if (json)
    io.out(
      JSON.stringify({
        id,
        machine,
        project: project || null,
        root: where,
        started: started.ok,
        message: started.message,
      }),
    );
  else
    io.out(
      started.ok
        ? `assimilation ${id} started on ${machine}`
        : `assimilation ${id} made on ${machine}`,
    );
  if (!started.ok) {
    io.err(`the worker did not start: ${started.message}`);
    return 1;
  }
  return 0;
}
