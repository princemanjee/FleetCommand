// `fleetctl project candidates` (spec part 4.3). Wired in by src/project-cli.ts.
//
// List 1 of 4.3: every git repository directly in each reachable machine's projects folder
// (`fleetctl fleet root`). This machine reads its own disk; each other machine is asked for its
// own list (`fleetctl --fleet <machine> project candidates --here --json`), all at once, each
// with a time limit. A machine that is off is named and asked nothing.
//
// List 2 (`--github`, src/github-repos.ts): the account's repositories, each marked with the
// machines that hold a clone of it. `--kept` gives the last list at once, without asking GitHub.
// `--here --clone <address>` is what a machine chosen to clone into is asked.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isCloneRoot, sameFolder } from "./clones.ts";
import { runProgram } from "./director.ts";
import { listSpacedocks } from "./fleet-home.ts";
import type { FleetListing } from "./fleets.ts";
import {
  cloneRepository,
  type GitHubList,
  type GitHubOptions,
  githubOrigin,
  githubRepositories,
  LIST_LIMIT,
} from "./github-repos.ts";
import { projectsRoot } from "./portable-path.ts";
import type { ProjectIo } from "./project-cli.ts";
import { hereMachine } from "./sector.ts";
import { selfCommand } from "./self-command.ts";

/** What a de-registration leaves in a project's folder; its presence means "was registered". */
export const DEREGISTRATION_RECORD = ".fleet/deregistered.json";

/** How long the list of machines, and then each machine, may take to answer. */
const ANSWER_MS = 60_000;

const USAGE = "Usage: fleetctl project candidates [--github [--kept]] [--json]";

export interface CandidatesOptions extends GitHubOptions {
  /** The command that runs this program, to ask about other machines; tests pass a stand-in. */
  self?: string[];
  timeoutMs?: number;
}

interface Repository {
  machine: string;
  folder: string;
  registered: boolean;
  wasRegistered: boolean;
}

interface Machine {
  machine: string;
  state: "read" | "off" | "not read";
  reason?: string;
}

/** A folder that holds a clone of a GitHub repository; listed only for `--github`. */
interface Clone {
  machine: string;
  folder: string;
  slug: string;
}

interface Candidates {
  repositories: Repository[];
  machines: Machine[];
  clones?: Clone[];
  /** Why the other machines were not read at all: `fleet ls` failed, so none has a name here. */
  others?: { state: "not read"; reason: string };
}

function here(github: boolean): Candidates {
  const machine = hereMachine().name;
  const registered = listSpacedocks();
  // A registered project holds a clone too, wherever its folder is.
  const clonesIn = (listed: string[]): Clone[] => {
    const folders = [...listed];
    for (const s of registered)
      if (!folders.some((f) => sameFolder(f, s.path))) folders.push(s.path);
    return folders.flatMap((folder) => {
      const slug = githubOrigin(folder);
      return slug === undefined ? [] : [{ machine, folder, slug }];
    });
  };
  const notRead = (reason: string): Candidates => ({
    repositories: [],
    machines: [{ machine, state: "not read", reason }],
    ...(github ? { clones: clonesIn([]) } : {}),
  });
  const root = projectsRoot();
  if (root === null)
    return notRead("no projects folder set (fleetctl fleet root <folder>)");
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch (e) {
    return notRead(e instanceof Error ? e.message : String(e));
  }
  const repositories = names
    .map((name) => join(root, name))
    .filter((folder) => isCloneRoot(folder))
    .map((folder) => {
      const on = registered.some((s) => sameFolder(s.path, folder));
      return {
        machine,
        folder,
        registered: on,
        wasRegistered: !on && existsSync(join(folder, DEREGISTRATION_RECORD)),
      };
    });
  const found: Candidates = {
    repositories,
    machines: [{ machine, state: "read" }],
  };
  if (github) found.clones = clonesIn(repositories.map((r) => r.folder));
  return found;
}

/** The JSON object in a program's output, which may have warnings around it. */
function parsed<T>(out: string): T | undefined {
  try {
    return JSON.parse(
      out.slice(out.indexOf("{"), out.lastIndexOf("}") + 1),
    ) as T;
  } catch {
    return undefined;
  }
}

const lastLine = (s: string): string => s.trim().split(/\r?\n/).pop() ?? "";

async function ask(
  name: string,
  self: string[],
  timeoutMs: number,
  github: boolean,
): Promise<Candidates> {
  const command = [...self, "--fleet", name, "project", "candidates", "--here"];
  let r = await runProgram(
    [...command, ...(github ? ["--github"] : []), "--json"],
    timeoutMs,
  );
  // A fleetctl from before `--github` refuses it: its list is still wanted, without its clones.
  // Any other failure is said as it is, and the machine is not asked again.
  const refused =
    /--github: not built yet|Usage: fleetctl project candidates/.test(r.out);
  if (github && r.code === 1 && refused)
    r = await runProgram([...command, "--json"], timeoutMs);
  const got = r.code === 0 ? parsed<Candidates>(r.out) : undefined;
  const own = got?.machines?.[0];
  if (Array.isArray(got?.repositories) && own !== undefined)
    return {
      // Named as this fleet knows it, which is the name `--fleet` takes.
      repositories: got.repositories.map((x) => ({ ...x, machine: name })),
      machines: [{ ...own, machine: name }],
      clones: got.clones?.map((x) => ({ ...x, machine: name })),
    };
  // It answered, but not with a list this fleetctl can read.
  const unreadable = r.code === 0;
  const silent =
    !unreadable &&
    (r.code === null ||
      r.code === 124 ||
      /not reachable|timed out/.test(r.out));
  return {
    repositories: [],
    machines: [
      {
        machine: name,
        state: silent ? "off" : "not read",
        reason: unreadable
          ? "its answer had no list of repositories"
          : r.code === null
            ? `no answer in ${timeoutMs / 1000} s`
            : lastLine(r.out),
      },
    ],
  };
}

async function others(
  o: CandidatesOptions,
  github: boolean,
): Promise<(Candidates & { noClones: string[] }) | { error: string }> {
  const self = o.self ?? selfCommand();
  const timeoutMs = o.timeoutMs ?? ANSWER_MS;
  const r = await runProgram([...self, "fleet", "ls", "--json"], timeoutMs);
  const listing = r.code === 0 ? parsed<FleetListing>(r.out) : undefined;
  if (listing === undefined)
    return {
      error:
        r.code === null
          ? `fleet ls gave no answer in ${timeoutMs / 1000} s`
          : // With `--json`, `fleet ls` says why it failed as `{"error":{"message":...}}`.
            (parsed<{ error?: { message?: string } }>(r.out)?.error?.message ??
            lastLine(r.out)),
    };
  const answers = await Promise.all(
    listing.fleets
      .filter((f) => !f.local)
      .map((f) => ask(f.name, self, timeoutMs, github)),
  );
  return {
    repositories: answers.flatMap((a) => a.repositories),
    clones: answers.flatMap((a) => a.clones ?? []),
    // Answered without saying what it holds: a fleetctl from before `--github`.
    noClones: answers.flatMap((a) =>
      a.clones === undefined ? a.machines.map((m) => m.machine) : [],
    ),
    machines: [
      ...answers.flatMap((a) => a.machines),
      ...listing.unreachable.map((u) => ({
        machine: u.name,
        state: "off" as const,
        reason: u.reason,
      })),
    ],
  };
}

/**
 * A GitHub repository with the folders, on any machine, that hold a clone of it. With none
 * known, `notKnownOn` names the machines that could not say.
 */
function withClones(list: GitHubList, clones: Clone[], unknown: string[]) {
  return {
    ...list,
    repositories: list.repositories.map((r) => {
      const held = clones
        .filter((c) => c.slug.toLowerCase() === r.name.toLowerCase())
        .map(({ machine, folder }) => ({ machine, folder }));
      return {
        ...r,
        clones: held,
        ...(held.length === 0 && unknown.length > 0
          ? { notKnownOn: unknown }
          : {}),
      };
    }),
  };
}

function age(seconds: number): string {
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86_400)} days ago`;
}

function printGitHub(g: ReturnType<typeof withClones>, io: ProjectIo): void {
  if (g.problem !== undefined) io.out(`github  ${g.problem}`);
  if (g.ageSeconds === null) return;
  io.out(`github  list read ${age(g.ageSeconds)}`);
  for (const r of g.repositories) {
    const held = r.clones
      .map((c) => `cloned on ${c.machine}: ${c.folder}`)
      .join(", ");
    const none = r.notKnownOn
      ? `not known on ${r.notKnownOn.join(", ")}`
      : "no clone";
    io.out(`github  ${r.name}  ${r.visibility}  ${held || none}`);
  }
  if (g.cutShort)
    io.out(`github  the list may be cut short at ${LIST_LIMIT} repositories`);
  if (g.repositories.length === 0) io.out("github  no repositories");
}

export async function runProjectCandidates(
  args: string[],
  io: ProjectIo,
  o: CandidatesOptions = {},
): Promise<number> {
  const clone = args.indexOf("--clone");
  if (clone >= 0) {
    const address = args[clone + 1];
    if (!args.includes("--here") || address === undefined) {
      io.err(USAGE);
      return 1;
    }
    const done = await cloneRepository(address, o);
    if (args.includes("--json")) io.out(JSON.stringify(done));
    else if ("error" in done) io.err(done.error);
    else io.out(done.folder);
    return "error" in done ? 1 : 0;
  }
  const flags = ["--json", "--here", "--github", "--kept"];
  if (args.some((a) => !flags.includes(a))) {
    io.err(USAGE);
    return 1;
  }
  const github = args.includes("--github");
  // Asked while the machines are read; another machine (`--here`) never asks GitHub.
  const list =
    github && !args.includes("--here")
      ? githubRepositories({ ...o, keptOnly: args.includes("--kept") })
      : undefined;
  const all = here(github);
  // Machines that gave no list of clones, besides those not read.
  const noClones: string[] = [];
  // `--here`: what another machine is asked, so that it asks no further.
  if (!args.includes("--here")) {
    const rest = await others(o, github);
    if ("error" in rest) {
      all.others = { state: "not read", reason: rest.error };
      noClones.push("other machines");
      io.err(
        `fleetctl project candidates: other machines not read: ${rest.error}`,
      );
    } else {
      all.repositories.push(...rest.repositories);
      all.machines.push(...rest.machines);
      all.clones?.push(...(rest.clones ?? []));
      noClones.push(...rest.noClones);
    }
  }
  const unread = all.machines
    .filter((m) => m.state !== "read")
    .map((m) => m.machine);
  const account =
    list === undefined
      ? undefined
      : withClones(await list, all.clones ?? [], [
          ...new Set([...unread, ...noClones]),
        ]);
  if (args.includes("--json")) {
    const { clones: _clones, ...local } = all;
    io.out(
      JSON.stringify(
        account === undefined ? all : { ...local, github: account },
      ),
    );
    return 0;
  }
  for (const m of all.machines) {
    const rows = all.repositories.filter((r) => r.machine === m.machine);
    for (const r of rows)
      io.out(
        `${r.machine}  ${r.folder}  ${r.registered ? "registered" : "not registered"}${r.wasRegistered ? ", was registered" : ""}`,
      );
    if (m.state !== "read") io.out(`${m.machine}  ${m.state}: ${m.reason}`);
    else if (rows.length === 0) io.out(`${m.machine}  no git repositories`);
  }
  if (account !== undefined) printGitHub(account, io);
  return 0;
}
