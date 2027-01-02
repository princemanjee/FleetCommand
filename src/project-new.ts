// `fleetctl project new` (spec part 4.2). Wired in by src/project-cli.ts. The four steps are one
// recorded run (src/project-runs.ts); each looks first at what is already so, so that
// `fleetctl project go-on` can run it again. What cannot be done is said before anything is made.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { flagString, parseArgs } from "./args.ts";
import { commission } from "./commission.ts";
import {
  assertRegistryReadable,
  getFleetHome,
  listSpacedocks,
  type ProjectState,
  readSpacedockRegistry,
  registryKey,
  thisSector,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { createGithubRepository } from "./github-create.ts";
import { joinPath, type Platform } from "./paths.ts";
import { projectsRoot } from "./portable-path.ts";
import type { ProjectIo } from "./project-cli.ts";
import { keepFirstAsk } from "./project-new-ask.ts";
import {
  defineWorkflow,
  listRuns,
  type ProjectRun,
  runState,
  startRun,
} from "./project-runs.ts";
import { refuseRealWrite } from "./test-guard.ts";

const WORKFLOW = "new";
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const here = { platform: process.platform as Platform };

function git(cwd: string, args: string[]): void {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0)
    throw new Error(
      `git ${args.join(" ")} failed in ${cwd}: ${r.error?.message ?? r.stderr.trim()}`,
    );
}

const hasCommit = (dir: string): boolean =>
  spawnSync("git", ["rev-parse", "--verify", "-q", "HEAD"], {
    cwd: dir,
    windowsHide: true,
  }).status === 0;

/** The run's project folder; `runProjectNew` always records one. */
function folderOf(run: ProjectRun): string {
  if (run.projectPath === null) throw new Error("the run names no folder");
  return run.projectPath;
}

function makeFolder(run: ProjectRun): string {
  const dir = folderOf(run);
  refuseRealWrite(dir, "a real project");
  mkdirSync(dir, { recursive: true });
  // Its own `.git`, not one of a repository around it.
  if (!existsSync(joinPath(here, dir, ".git")))
    git(dir, ["init", "-q", "-b", "main"]);
  if (hasCommit(dir)) return `${dir} has its first commit`;
  const readme = joinPath(here, dir, "README.md");
  if (!existsSync(readme))
    writeFileSync(readme, `# ${run.project}\n\n${String(run.input.desc)}\n`);
  git(dir, ["add", "README.md"]);
  git(dir, [
    "-c",
    "user.name=FleetCommand",
    "-c",
    "user.email=fleetcommand@localhost.invalid",
    "commit",
    "-q",
    "-m",
    `Start ${run.project}`,
  ]);
  return `made ${dir} with its first commit`;
}

/** Changes this project's entry on the list; false when it has none. */
function setEntry(
  dir: string,
  change: { desc?: string; status: ProjectState },
): boolean {
  const homeDir = getFleetHome();
  const entries = readSpacedockRegistry(homeDir);
  const want = registryKey(dir, here);
  const entry = entries.find((e) => registryKey(e.path, here) === want);
  if (!entry) return false;
  Object.assign(entry, change);
  writeSpacedockRegistry(homeDir, entries);
  return true;
}

function register(run: ProjectRun): string {
  const { root } = commission(folderOf(run));
  const listed = setEntry(root, {
    desc: String(run.input.desc),
    status: "new",
  });
  if (!listed) throw new Error(`${root} could not be put on the list`);
  return `registered ${run.project}`;
}

defineWorkflow(WORKFLOW, [
  { name: "folder", run: makeFolder },
  {
    name: "github",
    run: (run) =>
      run.input.github === false
        ? { passedOver: "--no-github was given" }
        : createGithubRepository(run),
  },
  { name: "register", run: register },
  {
    name: "ask",
    run: async (run) => {
      const outcome = await keepFirstAsk(run);
      // The last step: the project is no longer being made.
      setEntry(folderOf(run), { status: "active" });
      return outcome;
    },
  },
]);

interface Request {
  name: string;
  desc: string;
  features: string[];
  github: boolean;
  dir: string;
}

/** What was asked for, or why it cannot be done. Reads only. */
function check(args: string[]): Request | string {
  // `--feature` repeats, which parseArgs does not keep, so it is taken out first.
  const features: string[] = [];
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--feature") features.push(args[++i] ?? "");
    else if (a.startsWith("--feature="))
      features.push(a.slice("--feature=".length));
    else rest.push(a);
  }
  const p = parseArgs(rest, ["name", "desc", "machine"], ["no-github"]);
  if (p.error) return p.error;
  if (p.positional.length > 0) return `unexpected ${p.positional[0]}`;

  const name = flagString(p.flags, "name");
  const desc = flagString(p.flags, "desc");
  if (!name) return "--name is needed";
  if (!desc?.trim()) return "--desc is needed";
  if (features.length === 0 || features.some((f) => !f.trim()))
    return "--feature is needed, each with a title";
  if (!NAME.test(name))
    return `"${name}" is not a project name: use letters, digits, ".", "_" and "-"`;

  const machine = flagString(p.flags, "machine");
  const mine = thisSector();
  if (machine !== undefined && machine.toLowerCase() !== mine.toLowerCase())
    return `this command makes a project on this machine (${mine}) only: run it on ${machine}`;

  try {
    assertRegistryReadable(getFleetHome());
  } catch (e) {
    return (e as Error).message;
  }
  if (listSpacedocks().some((s) => s.name.toLowerCase() === name.toLowerCase()))
    return `a project named ${name} exists${howToGoOn(name)}`;
  const folder = projectsRoot();
  if (folder === null)
    return "no projects folder is set; set it with fleetctl fleet root <folder>";
  const dir = joinPath(here, folder, name);
  if (existsSync(dir)) return `${dir} is there already${howToGoOn(name)}`;

  return { name, desc, features, github: !p.flags.has("no-github"), dir };
}

/** For a name taken by a run of this command that did not finish: how to finish it. */
function howToGoOn(name: string): string {
  const left = listRuns().runs.find(
    (r) =>
      r.workflow === WORKFLOW && r.project === name && runState(r) !== "done",
  );
  return left ? `; go on with: fleetctl project go-on ${left.id}` : "";
}

export function runProjectNew(
  args: string[],
  io: ProjectIo,
): number | Promise<number> {
  const fail = (why: string): number => {
    io.err(`fleetctl project new: ${why}`);
    return 1;
  };
  const asked = check(args);
  if (typeof asked === "string") return fail(asked);
  const { name, desc, features, github, dir } = asked;
  return startRun({
    workflow: WORKFLOW,
    project: name,
    projectPath: dir,
    input: { desc, features, github },
  }).then((run) => {
    for (const s of run.steps)
      if (s.state === "done" || s.state === "passed over")
        io.out(`${s.name}: ${s.result ?? s.state}`);
    const stopped = run.steps.find((s) => s.state === "stopped");
    if (!stopped) return 0;
    return fail(
      `the ${stopped.name} step stopped: ${stopped.result}; go on with: fleetctl project go-on ${run.id}`,
    );
  });
}
