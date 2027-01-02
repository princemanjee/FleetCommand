// `fleetctl project runs` and `fleetctl project go-on <run>`: every run and its steps. Wired in by
// src/project-cli.ts, which loads every workflow's module, so their steps are known here.
import { parseArgs } from "./args.ts";
import type { ProjectIo } from "./project-cli.ts";
import {
  goOn,
  listRuns,
  type ProjectRun,
  RunError,
  runState,
} from "./project-runs.ts";

/** What a listing says of a run, plain or as JSON. */
function facts(run: ProjectRun) {
  const { input: _input, ...rest } = run;
  return { ...rest, state: runState(run) };
}

function print(run: ProjectRun, out: ProjectIo["out"]): void {
  const r = facts(run);
  out(
    `${r.id}  ${r.workflow}  ${r.project}  ${r.state}  asked by ${r.askedBy} at ${r.createdAt}${r.projectPath === null ? "" : `  ${r.projectPath}`}`,
  );
  const width = Math.max(...r.steps.map((s) => s.name.length));
  r.steps.forEach((s, i) => {
    const times = s.startedAt
      ? `  ${s.startedAt}${s.endedAt ? ` to ${s.endedAt}` : ""}`
      : "";
    out(
      `  ${i + 1}. ${s.name.padEnd(width)}  ${s.state.padEnd(11)}${times}${s.result ? `  ${s.result}` : ""}`.trimEnd(),
    );
  });
}

/** Marks the run so that its GitHub step passes itself over (src/github-create.ts). */
function withoutGithub(run: ProjectRun): void {
  const left = run.steps.some(
    (s) =>
      s.name === "github" && s.state !== "done" && s.state !== "passed over",
  );
  if (!left)
    throw new RunError(`${run.id} has no GitHub step left to pass over`);
  run.input.withoutGithub = true;
}

export function runProjectRuns(
  verb: "runs" | "go-on",
  args: string[],
  io: ProjectIo,
): number | Promise<number> {
  const fail = (why: string): number => {
    io.err(`fleetctl project ${verb}: ${why}`);
    return 1;
  };
  const p = parseArgs(
    args,
    [],
    verb === "runs" ? ["json"] : ["without-github"],
  );
  if (p.error) return fail(p.error);

  if (verb === "runs") {
    if (p.positional.length > 0) return fail("takes no name");
    const { runs, unreadable } = listRuns();
    if (p.flags.has("json"))
      io.out(JSON.stringify({ runs: runs.map(facts), unreadable }, null, 2));
    else {
      if (runs.length === 0 && unreadable.length === 0)
        io.out("no project runs");
      for (const run of runs) print(run, io.out);
      for (const u of unreadable) io.out(`cannot read ${u.file}: ${u.why}`);
    }
    return 0;
  }

  const id = p.positional[0];
  if (id === undefined || p.positional.length !== 1)
    return fail("one run is needed (fleetctl project runs lists them)");
  const change = p.flags.has("without-github") ? withoutGithub : undefined;
  return goOn(id, change).then(
    (run) => {
      print(run, io.out);
      return runState(run) === "done" ? 0 : 1;
    },
    (e) => {
      if (e instanceof RunError) return fail(e.message);
      throw e;
    },
  );
}
