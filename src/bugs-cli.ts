// `fleetctl bug ...` (plan task P8.SS1.SH1.T71): the commands the Bugs view and the First Mate share.
// The model is src/bugs.ts.
//   add --project <name> --title <t> --happens <t> --should <t> [--steps <t>] [--severity <s>]
//       [--screenshot <path>] [--json]
//   list [--project <name>] [--state open|fixing|closed] [--json]
//   show <id> [--project <name>] [--json]
import {
  addBug,
  allBugs,
  BUG_STATES,
  BugError,
  type BugState,
  type BugView,
  findProject,
  type ProjectRoot,
  projectBugs,
  projectRoots,
  SEVERITIES,
  type Severity,
} from "./bugs.ts";
import { PlanError } from "./plan-store.ts";

export const BUG_USAGE = [
  "Usage: fleetctl bug add --project <name> --title <text> --happens <text> --should <text> [--steps <text>] [--severity critical|high|normal|low] [--screenshot <path>] [--json]",
  "       fleetctl bug list [--project <name>] [--state open|fixing|closed] [--json]",
  "       fleetctl bug show <id> [--project <name>] [--json]",
];

export interface BugIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** This machine's name, put on each bug in --json output. */
  here: string;
  /** The projects to read and write; default: this fleet's registered projects. Tests pass their own. */
  roots?: () => ProjectRoot[];
}

interface Parsed {
  values: Map<string, string>;
  flags: Set<string>;
  positional: string[];
}

function parse(args: string[], valued: string[], flags: string[]): Parsed {
  const p: Parsed = { values: new Map(), flags: new Set(), positional: [] };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (flags.includes(k)) p.flags.add(k);
      else if (valued.includes(k)) {
        const v = args[++i];
        if (v === undefined) throw new BugError(`option ${a} needs a value`);
        if (p.values.has(k)) throw new BugError(`${a} is given more than once`);
        p.values.set(k, v);
      } else throw new BugError(`unknown option ${a}`);
    } else p.positional.push(a);
  }
  return p;
}

const withMachine = (b: BugView, here: string) => ({ ...b, machine: here });

function line(b: BugView): string {
  return `${b.id}  ${b.state}  ${b.severity}  ${b.project}  ${b.task} (${b.task_status})  ${b.title}`;
}

async function runAdd(args: string[], io: BugIo): Promise<number> {
  const p = parse(
    args,
    [
      "project",
      "title",
      "happens",
      "should",
      "steps",
      "severity",
      "screenshot",
    ],
    ["json"],
  );
  if (p.positional.length > 0)
    throw new BugError(`unexpected ${p.positional.join(" ")}`);
  const name = p.values.get("project");
  if (name === undefined) throw new BugError("--project <name> is needed");
  for (const k of ["title", "happens", "should"])
    if (p.values.get(k) === undefined) throw new BugError(`--${k} is needed`);
  const sev = p.values.get("severity");
  if (sev !== undefined && !SEVERITIES.includes(sev as Severity))
    throw new BugError(
      `--severity must be one of ${SEVERITIES.join(", ")}, got "${sev}"`,
    );
  const root = findProject((io.roots ?? projectRoots)(), name);
  const rec = await addBug(
    {
      root: root.path,
      project: root.name,
      title: p.values.get("title") as string,
      happens: p.values.get("happens") as string,
      should: p.values.get("should") as string,
      steps: p.values.get("steps"),
      severity: sev as Severity | undefined,
      screenshot: p.values.get("screenshot"),
    },
    undefined,
    io.err,
  );
  const view = projectBugs(root.path).find((b) => b.id === rec.id);
  if (p.flags.has("json"))
    io.out(JSON.stringify(withMachine(view as BugView, io.here)));
  else
    io.out(
      `reported ${rec.id} in ${rec.project}: Space Station ${rec.station} under the Bugs Planet, with Intake Task ${rec.task}`,
    );
  return 0;
}

function runList(args: string[], io: BugIo): number {
  const p = parse(args, ["project", "state"], ["json"]);
  if (p.positional.length > 0)
    throw new BugError(`unexpected ${p.positional.join(" ")}`);
  const state = p.values.get("state");
  if (state !== undefined && !BUG_STATES.includes(state as BugState))
    throw new BugError(
      `--state must be one of ${BUG_STATES.join(", ")}, got "${state}"`,
    );
  const list = allBugs((io.roots ?? projectRoots)(), {
    project: p.values.get("project"),
    state: state as BugState | undefined,
  });
  if (p.flags.has("json")) {
    io.out(
      JSON.stringify({
        machine: io.here,
        bugs: list.map((b) => withMachine(b, io.here)),
      }),
    );
    return 0;
  }
  if (list.length === 0) io.out("no bugs");
  for (const b of list) io.out(line(b));
  return 0;
}

function runShow(args: string[], io: BugIo): number {
  const p = parse(args, ["project"], ["json"]);
  const id = p.positional[0];
  if (id === undefined || p.positional.length > 1)
    throw new BugError("show needs one bug id");
  const project = p.values.get("project");
  const hits = allBugs((io.roots ?? projectRoots)(), { project }).filter(
    (b) => b.id === id,
  );
  if (hits.length === 0)
    throw new BugError(
      `no bug ${id}${project ? ` in ${project}` : ""} (list them with fleetctl bug list)`,
    );
  if (hits.length > 1)
    throw new BugError(
      `${id} is a bug in ${hits.map((b) => b.project).join(" and ")}: name one with --project`,
    );
  const b = hits[0] as BugView;
  if (p.flags.has("json")) {
    io.out(JSON.stringify(withMachine(b, io.here)));
    return 0;
  }
  io.out(`${b.id}  ${b.title}`);
  io.out(`project: ${b.project}`);
  io.out(`state: ${b.state}${b.closed ? ` (closed ${b.closed})` : ""}`);
  io.out(`severity: ${b.severity}`);
  io.out(`Task: ${b.task} (${b.task_status}) in Ship ${b.ship}`);
  io.out(`reported: ${b.created}`);
  io.out(`what happens: ${b.happens}`);
  io.out(`what should happen: ${b.should}`);
  if (b.steps) io.out(`steps: ${b.steps}`);
  if (b.screenshot) io.out(`screenshot: ${b.screenshot}`);
  return 0;
}

export async function runBugCommand(
  args: string[],
  io: BugIo,
): Promise<number> {
  const sub = args[0];
  try {
    if (sub === "add") return await runAdd(args.slice(1), io);
    if (sub === "list" || sub === "ls") return runList(args.slice(1), io);
    if (sub === "show") return runShow(args.slice(1), io);
    for (const l of BUG_USAGE) io.err(l);
    return sub === undefined || sub === "--help" || sub === "help" ? 0 : 2;
  } catch (e) {
    if (e instanceof BugError || e instanceof PlanError) {
      io.err(`fleetctl bug: ${e.message}`);
      if (e instanceof PlanError) for (const l of e.problems) io.err(`  ${l}`);
      return 1;
    }
    throw e;
  }
}
