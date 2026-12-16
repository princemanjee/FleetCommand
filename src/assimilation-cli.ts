// `fleetctl assimilation ...` (plan task P8.SS1.SH1.T63): the commands the New Assimilation screen,
// the Decisions page and the First Mate share. The model is src/assimilation.ts.
//   new --species <path>@<sector> (repeatable) --understand <text> [--outcome <text>]
//       (--project <name> | --new-project <name>) [--json]
//   list [--json]
//   show <id> [--json]
//   scan-choice <id> <species> continue|retry|drop [--model <m>]
//   build <id>
//   stop <id>
//   rea <id> <species> [--analysis <a>] [--json]   (task P10.SS1.SH1.T89)
//   rea-run <path> [--analysis <a>] [--json]
// No filter, refusal or confirmation on the owner's words (docs/adr/0001).
import {
  AssimilationError,
  allAssimilations,
  allScansDone,
  applyScanChoice,
  createAssimilation,
  createProject,
  defaultProjectsFolder,
  dispatchGrillWorker,
  driveAssimilation,
  type ListItem,
  listItemOf,
  locate,
  parseSpecies,
  reaSpecies,
  recordReaRun,
  releaseBuild,
  SCAN_CHOICES,
  type ScanChoice,
  showOf,
  stopAssimilation,
  syncGrillingHolds,
} from "./assimilation.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { PlanError } from "./plan-store.ts";
import {
  isReaRunResult,
  ReaRunError,
  type ReaRunResult,
  runReaAnalysis,
  type Spawn,
} from "./rea-run.ts";
import {
  classifyArtifact,
  findReaTool,
  type ReaTool,
  reaAnalysesFor,
  reaToolLines,
} from "./rea-tool.ts";

export const ASSIMILATION_USAGE = [
  "Usage: fleetctl assimilation new --species <path>@<sector> [--species ...] --understand <text> [--outcome <text>] (--project <name> | --new-project <name>) [--json]",
  "       fleetctl assimilation list [--json]",
  "       fleetctl assimilation show <id> [--json]",
  "       fleetctl assimilation scan-choice <id> <species> continue|retry|drop [--model <model>]",
  "       fleetctl assimilation build <id>",
  "       fleetctl assimilation stop <id>",
  "       fleetctl assimilation tools [--json] [<path>...]",
  "       fleetctl assimilation rea <id> <species> [--analysis <analysis>] [--json]",
  "       fleetctl assimilation rea-run <path> [--analysis <analysis>] [--json]",
];

export interface StartResult {
  ok: boolean;
  message: string;
}

export interface AssimilationIo {
  out: (line: string) => void;
  err: (line: string) => void;
  /** This machine's Sector name. */
  here: string;
  /** The other Sectors of the fleet; null when they cannot be listed. */
  sectors?: () => Promise<string[] | null>;
  /** Starts a Scan's worker on this machine (the dispatch). Tests pass a fake. */
  dispatch?: (
    task: string,
    root: string,
    model?: string,
  ) => Promise<StartResult>;
  /** Where a new project is made; default: the fleet's projects folder (fleetctl fleet root). */
  projectsFolder?: string | null;
  /** Runs fleetctl on another Sector (herdr-core); a REA run goes to the machine the Species is on. */
  remote?: (
    sector: string,
    args: string[],
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
  /** The rea-tool clone on this machine; default findReaTool(). Tests pass one. */
  reaTool?: () => ReaTool | null;
  /** How REA is started; default the real one. Tests pass a fake REA. */
  reaSpawn?: Spawn;
}

interface Parsed {
  values: Map<string, string[]>;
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
        if (v === undefined)
          throw new AssimilationError(`option ${a} needs a value`);
        p.values.set(k, [...(p.values.get(k) ?? []), v]);
      } else throw new AssimilationError(`unknown option ${a}`);
    } else p.positional.push(a);
  }
  return p;
}

const one = (p: Parsed, k: string): string | undefined => {
  const v = p.values.get(k);
  if (v !== undefined && v.length > 1)
    throw new AssimilationError(`--${k} is given more than once`);
  return v?.[0];
};

const isHere = (sector: string, here: string): boolean =>
  sector === here || sector === "local" || sector === "here";

function runLines(r: ReaRunResult): string[] {
  return [
    `REA ${r.analysis} on ${r.path} (${r.sector}): ${r.ok ? "Evidence returned" : `failed, exit ${r.exit ?? "none"}`} in ${r.ms} ms`,
    `  through ${r.runner}`,
    ...(r.ok || r.stderr === "" ? [] : [`  ${r.stderr.split(/\r?\n/)[0]}`]),
  ];
}

/** Run REA on one Species where it lives and put the run into its Scan. */
async function runRea(args: string[], io: AssimilationIo): Promise<number> {
  const p = parse(args, ["analysis"], ["json"]);
  const [id, name] = p.positional;
  if (p.positional.length !== 2 || id === undefined || name === undefined)
    throw new AssimilationError("rea needs <id> <species>");
  const analysis = one(p, "analysis");
  const loc = locate(id);
  const sp = reaSpecies(loc, name);
  let run: ReaRunResult;
  if (isHere(sp.sector, io.here)) {
    try {
      run = runReaAnalysis({
        path: sp.path,
        ...(analysis === undefined ? {} : { analysis }),
        tool: (io.reaTool ?? findReaTool)(),
        sector: io.here,
        ...(io.reaSpawn === undefined ? {} : { spawn: io.reaSpawn }),
      });
    } catch (e) {
      if (e instanceof ReaRunError) throw new AssimilationError(e.message);
      throw e;
    }
  } else {
    if (io.remote === undefined)
      throw new AssimilationError(
        `${sp.name} is on ${sp.sector} and this fleetctl cannot reach other machines`,
      );
    const r = await io.remote(sp.sector, [
      "assimilation",
      "rea-run",
      sp.path,
      ...(analysis === undefined ? [] : ["--analysis", analysis]),
      "--json",
    ]);
    let v: unknown = null;
    try {
      v = JSON.parse(r.stdout.trim());
    } catch {
      v = null;
    }
    if (!isReaRunResult(v))
      throw new AssimilationError(
        `REA did not run on ${sp.sector}: ${(r.stderr || r.stdout).trim().split(/\r?\n/)[0] || `exit ${r.code}`}`,
      );
    run = v;
  }
  const rec = await recordReaRun(loc, sp.name, run);
  if (p.flags.has("json")) io.out(JSON.stringify({ ...rec, ms: run.ms }));
  else {
    for (const l of runLines(run)) io.out(l);
    io.out(
      `  put into the Scan of ${sp.name}: ${rec.report}${rec.evidence === null ? "" : `, ${rec.evidence}`}`,
    );
  }
  return run.ok ? 0 : 1;
}

function listLine(i: ListItem): string {
  return `${i.id}  ${i.stage}  ${i.project}  ${i.title}`;
}

async function runNew(args: string[], io: AssimilationIo): Promise<number> {
  const p = parse(
    args,
    ["species", "understand", "outcome", "project", "new-project"],
    ["json"],
  );
  if (p.positional.length > 0)
    throw new AssimilationError(`unexpected ${p.positional.join(" ")}`);
  const understand = one(p, "understand");
  if (understand === undefined || understand.trim() === "")
    throw new AssimilationError("--understand is needed");
  const species = (p.values.get("species") ?? []).map(parseSpecies);
  if (species.length === 0)
    throw new AssimilationError(
      "at least one --species <path>@<sector> is needed",
    );
  const project = one(p, "project");
  const fresh = one(p, "new-project");
  if ((project === undefined) === (fresh === undefined))
    throw new AssimilationError(
      "give one of --project <name> or --new-project <name>",
    );

  // Every Species' Sector must be in the fleet: there is nothing to run anywhere else.
  const others = (await io.sectors?.()) ?? [];
  const known = [io.here, ...others];
  for (const s of species) {
    if (isHere(s.sector, io.here)) s.sector = io.here;
    else if (!known.includes(s.sector))
      throw new AssimilationError(
        `Sector "${s.sector}" is not in the fleet (Sectors: ${known.join(", ")})`,
      );
  }

  let root: string;
  let name: string;
  if (project !== undefined) {
    const docks = listSpacedocks().filter((d) => d.exists);
    const sd = docks.find((d) => d.name === project);
    if (sd === undefined)
      throw new AssimilationError(
        `project "${project}" is not in the fleet (projects: ${docks.map((d) => d.name).join(", ") || "none"}); use --new-project to make one`,
      );
    root = sd.path;
    name = sd.name;
  } else {
    name = fresh as string;
    root = createProject(
      name,
      io.projectsFolder !== undefined
        ? io.projectsFolder
        : defaultProjectsFolder(),
    );
  }

  const record = await createAssimilation({
    species,
    understand,
    outcome: one(p, "outcome"),
    root,
    project: name,
  });

  // The Scans on this Sector start now; a Scan on another Sector is started there.
  const started: {
    species: string;
    task: string;
    started: boolean;
    message: string;
  }[] = [];
  let failed = false;
  for (const s of record.species) {
    if (s.sector !== io.here) {
      started.push({
        species: s.name,
        task: s.task,
        started: false,
        message: `the Scan runs on ${s.sector}; start it there with fleetctl dispatch ${s.task}`,
      });
      continue;
    }
    const r = io.dispatch
      ? await io.dispatch(s.task, root)
      : { ok: false, message: "no way to start a worker here" };
    if (!r.ok) failed = true;
    started.push({
      species: s.name,
      task: s.task,
      started: r.ok,
      message: r.message,
    });
  }

  const shown = showOf({ root, project: name, record });
  if (p.flags.has("json")) io.out(JSON.stringify({ ...shown, root, started }));
  else {
    io.out(
      `assimilation ${record.id} made in ${name} (Planet ${record.planet}): ${record.species.length} Scan${record.species.length === 1 ? "" : "s"}, stage ${shown.stage}`,
    );
    for (const s of started)
      io.out(
        `  ${s.species}: ${s.task} ${s.started ? "started" : "not started"}`,
      );
  }
  for (const s of started)
    if (!s.started && s.message !== "") io.err(`${s.species}: ${s.message}`);
  return failed ? 1 : 0;
}

/** `fleetctl assimilation ...` */
export async function runAssimilationCommand(
  args: string[],
  io: AssimilationIo,
): Promise<number> {
  const verb = args[0];
  const rest = args.slice(1);
  try {
    switch (verb) {
      case "new":
        return await runNew(rest, io);
      case "list": {
        const p = parse(rest, [], ["json"]);
        if (p.positional.length > 0)
          throw new AssimilationError("list takes no words");
        const items = allAssimilations().map(listItemOf);
        if (p.flags.has("json")) io.out(JSON.stringify(items));
        else if (items.length === 0) io.out("no Assimilations");
        else for (const i of items) io.out(listLine(i));
        return 0;
      }
      case "tools": {
        const p = parse(rest, [], ["json"]);
        const tool = findReaTool();
        const offers = p.positional.map((path) => ({
          path,
          kind: classifyArtifact(path),
          analyses: reaAnalysesFor(path),
        }));
        if (p.flags.has("json")) {
          io.out(JSON.stringify({ tool, offers }));
          return 0;
        }
        for (const l of reaToolLines(tool)) io.out(l);
        for (const o of offers) {
          io.out(`${o.path}  (${o.kind})`);
          for (const a of o.analyses)
            io.out(`  ${a.id}: ${a.what}\n    ${a.command}`);
        }
        return 0;
      }
      case "rea":
        return await runRea(rest, io);
      case "rea-run": {
        // One REA analysis on a path on this machine; `rea` runs it here, or on the Species' machine.
        const p = parse(rest, ["analysis"], ["json"]);
        if (p.positional.length !== 1)
          throw new AssimilationError("rea-run needs one path");
        const analysis = one(p, "analysis");
        let r: ReaRunResult;
        try {
          r = runReaAnalysis({
            path: p.positional[0] as string,
            ...(analysis === undefined ? {} : { analysis }),
            tool: (io.reaTool ?? findReaTool)(),
            sector: io.here,
            ...(io.reaSpawn === undefined ? {} : { spawn: io.reaSpawn }),
          });
        } catch (e) {
          if (e instanceof ReaRunError) throw new AssimilationError(e.message);
          throw e;
        }
        if (p.flags.has("json")) io.out(JSON.stringify(r));
        else for (const l of runLines(r)) io.out(l);
        // --json always exits 0 once REA ran, so the caller reads the result rather than a bare failure.
        return r.ok || p.flags.has("json") ? 0 : 1;
      }
      case "show": {
        const p = parse(rest, [], ["json"]);
        if (p.positional.length !== 1)
          throw new AssimilationError("show needs one Assimilation id");
        const loc = locate(p.positional[0] as string);
        await syncGrillingHolds(loc);
        const s = showOf(loc);
        if (p.flags.has("json")) {
          io.out(JSON.stringify(s));
          return 0;
        }
        io.out(listLine(s));
        io.out(`understand: ${s.understand}`);
        io.out(`outcome: ${s.outcome ?? "none (stop after the findings)"}`);
        for (const sp of s.species) {
          io.out(
            `  ${sp.name}  ${sp.path}@${sp.sector}  ${sp.scan.task} ${sp.scan.state}`,
          );
          const rea = s.rea[sp.name];
          if (rea !== undefined)
            io.out(
              `    REA ${rea.analysis} ${rea.ok ? "ran" : "failed"} on ${rea.sector} ${rea.at} (${rea.via}): ${rea.report}`,
            );
        }
        for (const x of s.paused)
          io.out(
            `  paused ${x.species}: ${x.reason} (choose: fleetctl assimilation scan-choice ${s.id} ${x.species} ${SCAN_CHOICES.map((c) => c.key).join("|")})`,
          );
        if (s.spec !== null) io.out(`spec: ${s.spec}`);
        for (const t of s.tickets)
          io.out(`  ticket ${t.task} ${t.state}  ${t.title}`);
        return 0;
      }
      case "scan-choice": {
        const p = parse(rest, ["model"], []);
        const [id, species, choice] = p.positional;
        if (
          p.positional.length !== 3 ||
          id === undefined ||
          species === undefined
        )
          throw new AssimilationError(
            "scan-choice needs <id> <species> continue|retry|drop",
          );
        if (!SCAN_CHOICES.some((c) => c.key === choice))
          throw new AssimilationError(
            `choice "${choice}": expected continue, retry or drop`,
          );
        const model = one(p, "model");
        if (model !== undefined && choice !== "retry")
          throw new AssimilationError("--model goes with retry only");
        const loc = locate(id);
        const r = await applyScanChoice(
          loc,
          species,
          choice as ScanChoice,
          model,
        );
        if (r.retry === undefined) {
          io.out(
            choice === "drop"
              ? `dropped ${species} from ${id}`
              : `${id} goes on without ${species}`,
          );
          // If every other Scan is done, dispatch the grilling worker
          const refreshed = locate(id);
          if (allScansDone(refreshed)) {
            const dr = await dispatchGrillWorker(refreshed, io);
            if (dr.ok) {
              io.out(
                `every Scan is done; grilling worker ${refreshed.record.grillTask} started`,
              );
            }
          }
          return 0;
        }
        if (r.retry.sector !== io.here) {
          io.out(`${species} set to run again on ${r.retry.model}`);
          io.err(
            `the Scan runs on ${r.retry.sector}; start it there with fleetctl dispatch ${r.retry.task} --model ${r.retry.model}`,
          );
          return 0;
        }
        const s = io.dispatch
          ? await io.dispatch(r.retry.task, loc.root, r.retry.model)
          : { ok: false, message: "no way to start a worker here" };
        io.out(
          `${species} runs again on ${r.retry.model}: ${r.retry.task} ${s.ok ? "started" : "not started"}`,
        );
        if (!s.ok) {
          io.err(`the worker did not start: ${s.message}`);
          return 1;
        }
        return 0;
      }
      case "build": {
        const p = parse(rest, [], ["json"]);
        if (p.positional.length !== 1)
          throw new AssimilationError("build needs one Assimilation id");
        const loc = locate(p.positional[0] as string);
        const r = await releaseBuild(loc);
        const started: {
          task: string;
          sector: string | null;
          started: boolean;
          message: string;
        }[] = [];
        let failed = false;
        for (const t of r.tickets ?? []) {
          if (t.sector && !isHere(t.sector, io.here)) {
            started.push({
              task: t.task,
              sector: t.sector,
              started: false,
              message: `the ticket runs on ${t.sector}; start it there with fleetctl dispatch ${t.task}`,
            });
            continue;
          }
          const s = io.dispatch
            ? await io.dispatch(t.task, loc.root)
            : { ok: false, message: "no way to start a worker here" };
          if (!s.ok) failed = true;
          started.push({
            task: t.task,
            sector: t.sector ?? io.here,
            started: s.ok,
            message: s.message,
          });
        }
        if (p.flags.has("json")) {
          io.out(
            JSON.stringify({
              ...showOf(locate(r.id)),
              released: true,
              started,
            }),
          );
        } else {
          io.out(
            `${r.id}: the build Ship ${r.ships.build} is released (${(r.tickets ?? []).length} Tasks)`,
          );
          for (const s of started) {
            if (s.sector && !isHere(s.sector, io.here)) {
              io.out(
                `  ticket ${s.task} runs on ${s.sector}; start it there with fleetctl dispatch ${s.task}`,
              );
            } else {
              io.out(
                `  ticket ${s.task} ${s.started ? "started" : "not started"}`,
              );
            }
          }
        }
        for (const s of started)
          if (!s.started && s.message !== "") io.err(`${s.task}: ${s.message}`);
        return failed ? 1 : 0;
      }
      case "drive": {
        const p = parse(rest, [], ["json"]);
        if (p.positional.length !== 1)
          throw new AssimilationError("drive needs one Assimilation id");
        const loc = locate(p.positional[0] as string);
        const dr = await driveAssimilation(loc, io);
        if (p.flags.has("json")) io.out(JSON.stringify(dr));
        else {
          io.out(`${loc.record.id}: stage ${dr.stage}`);
          for (const a of dr.actions) io.out(`  ${a}`);
        }
        return 0;
      }
      case "stop": {
        const p = parse(rest, [], []);
        if (p.positional.length !== 1)
          throw new AssimilationError("stop needs one Assimilation id");
        const r = await stopAssimilation(locate(p.positional[0] as string));
        io.out(
          `${r.record.id} stopped; blocked ${r.blocked.length === 0 ? "no Tasks" : r.blocked.join(", ")}`,
        );
        return 0;
      }
      default:
        for (const l of ASSIMILATION_USAGE) io.err(l);
        return 1;
    }
  } catch (e) {
    if (e instanceof AssimilationError || e instanceof PlanError) {
      io.err(`fleetctl assimilation ${verb}: ${e.message}`);
      if (e instanceof PlanError) for (const l of e.problems) io.err(`  ${l}`);
      return 1;
    }
    throw e;
  }
}
