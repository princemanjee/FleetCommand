// `fleetctl project register` (spec parts 4.3 and 4.4; task P36.SS11.SH1.T1). Wired in by src/project-cli.ts.
//
// One run of four recorded steps (src/project-runs.ts): clone (a GitHub address only), prepare (`commission`, and the
// project is "registering"), scan (src/project-scan.ts) and proposal waits. What `commission` would refuse is refused
// here first, so that a refusal makes nothing: the run's record is itself written into the project.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { flagString, parseArgs } from "./args.ts";
import { homeElsewhere, sameFolder } from "./clones.ts";
import { commission } from "./commission.ts";
import { runProgram } from "./director.ts";
import {
  assertRegistryReadable,
  getFleetHome,
  listSpacedocks,
  type ProjectState,
  readSpacedockRegistry,
  repoName,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { runGitHidden } from "./git-run.ts";
import { cloneRepository } from "./github-repos.ts";
import { projectsRoot } from "./portable-path.ts";
import type { ProjectIo } from "./project-cli.ts";
import { readProposal } from "./project-proposal-store.ts";
import {
  defineWorkflow,
  listRuns,
  type ProjectRun,
  runState,
  startRun,
} from "./project-runs.ts";
import { runProjectScan } from "./project-scan.ts";
import { githubSlug } from "./repo-visibility.ts";
import { enclosingRepo } from "./scratch.ts";
import { hereMachine } from "./sector.ts";
import { selfCommand } from "./self-command.ts";

const USAGE =
  "Usage: fleetctl project register <folder or GitHub address> [--machine M] [--keep-plan | --scan quick|deep]";
const WORKFLOW = "register";
/** A deep scan may take an hour (src/project-scan.ts); a clone, ten minutes. */
const ELSEWHERE_MS = 80 * 60_000;

/** The commands that ask another machine and GitHub; tests pass stand-ins. */
export const registerStandIns: { self?: string[]; gh?: string[] } = {};

class Refused extends Error {}

/** What the scan of a run that has just ended had to say. */
const said = new WeakMap<ProjectRun, string[]>();

const entryOf = (root: string) =>
  listSpacedocks().find((s) => sameFolder(s.path, root));

/** The card's state; no state is an active project. */
function setState(root: string, state: ProjectState | undefined): void {
  const home = getFleetHome();
  const entries = readSpacedockRegistry(home);
  const entry = entries.find((e) => sameFolder(String(e.path), root));
  if (!entry) throw new Error(`${root} is not on the list of projects`);
  if (state === undefined) delete entry.status;
  else entry.status = state;
  writeSpacedockRegistry(home, entries);
}

const folderOf = (run: ProjectRun): string => run.projectPath as string;

defineWorkflow(WORKFLOW, [
  {
    name: "clone",
    run: async (run) => {
      const address = run.input.address;
      if (typeof address !== "string")
        return { passedOver: "the folder is on this machine" };
      const got = await cloneRepository(address, { gh: registerStandIns.gh });
      if ("error" in got) throw new Error(got.error);
      return got.cloned ? `cloned into ${got.folder}` : "cloned already";
    },
  },
  {
    name: "prepare",
    run: (run) => {
      const { root } = commission(folderOf(run));
      if (!entryOf(root))
        throw new Error(
          `${root} was not put on the list of projects: a repository under the temporary folder never is`,
        );
      setState(root, "registering");
      return "on the list of projects, registering";
    },
  },
  {
    name: "scan",
    run: async (run) => {
      const root = folderOf(run);
      // A run that ended after its scan did does not pay for a second one.
      if (scannedSince(root, run.createdAt)) return "scanned already";
      const out: string[] = [];
      const err: string[] = [];
      const code = await runProjectScan(
        [root, run.input.depth === "deep" ? "--deep" : "--quick"],
        { out: (l) => out.push(l), err: (l) => err.push(l) },
      );
      if (code !== 0)
        throw new Error(
          err.join(" ").replace(/^fleetctl project scan: /, "") ||
            "the scan stopped",
        );
      said.set(run, out);
      return out[0];
    },
  },
  {
    name: "proposal waits",
    run: (run) => {
      const root = folderOf(run);
      if (!readProposal(root)) throw new Error("no proposal is kept");
      setState(root, undefined);
      return `fleetctl project proposal show ${run.project}`;
    },
  },
]);

function scannedSince(root: string, since: string): boolean {
  try {
    const scan = JSON.parse(
      readFileSync(join(root, ".fleet", "scan", "scan.json"), "utf8"),
    ) as { at?: string };
    return (scan.at ?? "") >= since && readProposal(root) !== undefined;
  } catch {
    return false;
  }
}

/** The repository's top folder, when `commission` would take it and it is not registered yet. */
function acceptable(folder: string): string {
  const top = runGitHidden(folder, ["rev-parse", "--show-toplevel"]);
  if (top.code !== 0 || top.out.trim() === "")
    throw new Refused(`not inside a git repository: ${folder}`);
  const root = resolve(top.out.trim());
  refuseIfGoing(root);
  const entry = entryOf(root);
  if (entry) {
    const stopped = unfinished(root);
    throw new Refused(
      entry.status === "registering" && stopped
        ? `${root} is being registered and its run stopped: fleetctl project go-on ${stopped.id}`
        : `${root} is already registered, as ${entry.name}`,
    );
  }
  const parent = enclosingRepo(dirname(root));
  if (parent !== null && !existsSync(join(root, ".fleet", "ops.toml")))
    throw new Refused(
      `${root} sits inside the repository ${parent}, whose contract an agent here would load; move it out to its own folder (not inside any repository) and register it there`,
    );
  const home = homeElsewhere(root, repoName(root));
  if (home !== null)
    throw new Refused(
      `${root} is a copy of ${repoName(root)}, whose home is ${home}; register the home instead`,
    );
  if (runGitHidden(root, ["rev-parse", "--verify", "-q", "HEAD"]).code !== 0)
    throw new Refused(`${root} has no commit yet, so there is nothing to scan`);
  return root;
}

/** The newest register run of this folder that is not done. */
const unfinished = (root: string): ProjectRun | undefined =>
  listRuns()
    .runs.filter(
      (r) =>
        r.workflow === WORKFLOW &&
        r.projectPath !== null &&
        sameFolder(r.projectPath, root) &&
        runState(r) !== "done",
    )
    .at(-1);

function refuseIfGoing(root: string): void {
  const run = unfinished(root);
  if (run && runState(run) !== "stopped")
    throw new Refused(`${run.id} is going already`);
}

interface Start {
  root: string;
  address?: string;
}

/** Where a GitHub address is cloned to, and everything that can be refused before it is. */
function cloneTarget(address: string): Start {
  const slug = githubSlug(address);
  if (slug === undefined)
    throw new Refused(`not a folder or a GitHub address: ${address}`);
  const projects = projectsRoot();
  if (projects === null)
    throw new Refused("no projects folder set (fleetctl fleet root <folder>)");
  const root = join(projects, slug.slice(slug.indexOf("/") + 1));
  // A clone left there by an earlier try is registered as the folder it is.
  if (existsSync(root)) return { root: acceptable(root), address };
  const parent = enclosingRepo(projects);
  if (parent !== null)
    throw new Refused(
      `the projects folder ${projects} sits inside the repository ${parent}; a project cannot be cloned there`,
    );
  refuseIfGoing(root);
  return { root, address };
}

async function register(
  target: string,
  depth: "quick" | "deep",
  io: ProjectIo,
): Promise<number> {
  assertRegistryReadable(getFleetHome());
  const folder = resolve(io.cwd ?? process.cwd(), target);
  const { root, address } = statSync(folder, {
    throwIfNoEntry: false,
  })?.isDirectory()
    ? { root: acceptable(folder), address: undefined }
    : cloneTarget(target);
  const run = await startRun({
    workflow: WORKFLOW,
    project: repoName(root),
    projectPath: root,
    input: { depth, ...(address === undefined ? {} : { address }) },
  });
  for (const line of said.get(run) ?? []) io.out(line);
  const stopped = run.steps.find((s) => s.state === "stopped");
  if (stopped) {
    io.err(
      `fleetctl project register: stopped at ${stopped.name}: ${stopped.result}\ngo on with: fleetctl project go-on ${run.id}`,
    );
    return 1;
  }
  io.out(`proposal waits: fleetctl project proposal show ${run.project}`);
  return 0;
}

/** The whole command, on the machine that holds or is to hold the folder. */
async function elsewhere(
  machine: string,
  args: string[],
  io: ProjectIo,
): Promise<number> {
  const r = await runProgram(
    [
      ...(registerStandIns.self ?? selfCommand()),
      "--fleet",
      machine,
      "project",
      "register",
      ...args,
    ],
    ELSEWHERE_MS,
  );
  if (r.out.trim() !== "") io.out(r.out.trimEnd());
  if (r.code === null) io.err(`${machine}: no answer in time`);
  return r.code ?? 1;
}

export function runProjectRegister(
  args: string[],
  io: ProjectIo,
): number | Promise<number> {
  const fail = (why: string): number => {
    io.err(`fleetctl project register: ${why}`);
    return 1;
  };
  const p = parseArgs(args, ["machine", "scan"], ["keep-plan"]);
  const [target, ...more] = p.positional;
  const scan = flagString(p.flags, "scan") ?? "quick";
  if (p.error !== undefined) return fail(`${p.error}\n${USAGE}`);
  if (
    target === undefined ||
    more.length > 0 ||
    (scan !== "quick" && scan !== "deep")
  )
    return fail(USAGE);
  if (p.flags.has("keep-plan")) return fail("--keep-plan: not built yet");
  const machine = flagString(p.flags, "machine");
  if (machine !== undefined && machine !== hereMachine().name)
    return elsewhere(machine, [target, "--scan", scan], io);
  return register(target, scan, io).catch((e: Error) => fail(e.message));
}
