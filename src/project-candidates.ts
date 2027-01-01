// `fleetctl project candidates` (spec part 4.3). Wired in by src/project-cli.ts.
//
// List 1 of 4.3: every git repository directly in each reachable machine's projects folder
// (`fleetctl fleet root`). This machine reads its own disk; each other machine is asked for its
// own list (`fleetctl --fleet <machine> project candidates --here --json`), all at once, each
// with a time limit. A machine that is off is named and asked nothing.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isCloneRoot, sameFolder } from "./clones.ts";
import { runProgram } from "./director.ts";
import { listSpacedocks } from "./fleet-home.ts";
import type { FleetListing } from "./fleets.ts";
import { projectsRoot } from "./portable-path.ts";
import type { ProjectIo } from "./project-cli.ts";
import { hereMachine } from "./sector.ts";
import { selfCommand } from "./self-command.ts";

/** What a de-registration leaves in a project's folder; its presence means "was registered". */
export const DEREGISTRATION_RECORD = ".fleet/deregistered.json";

/** How long the list of machines, and then each machine, may take to answer. */
const ANSWER_MS = 60_000;

const USAGE = "Usage: fleetctl project candidates [--json]";

export interface CandidatesOptions {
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

interface Candidates {
  repositories: Repository[];
  machines: Machine[];
}

function here(): Candidates {
  const machine = hereMachine().name;
  const notRead = (reason: string): Candidates => ({
    repositories: [],
    machines: [{ machine, state: "not read", reason }],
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
  const registered = listSpacedocks();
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
  return { repositories, machines: [{ machine, state: "read" }] };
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
): Promise<Candidates> {
  const r = await runProgram(
    [...self, "--fleet", name, "project", "candidates", "--here", "--json"],
    timeoutMs,
  );
  const got = r.code === 0 ? parsed<Candidates>(r.out) : undefined;
  const own = got?.machines?.[0];
  if (Array.isArray(got?.repositories) && own !== undefined)
    return {
      // Named as this fleet knows it, which is the name `--fleet` takes.
      repositories: got.repositories.map((x) => ({ ...x, machine: name })),
      machines: [{ ...own, machine: name }],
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
): Promise<Candidates | { error: string }> {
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
      .map((f) => ask(f.name, self, timeoutMs)),
  );
  return {
    repositories: answers.flatMap((a) => a.repositories),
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

export async function runProjectCandidates(
  args: string[],
  io: ProjectIo,
  o: CandidatesOptions = {},
): Promise<number> {
  if (args.includes("--github")) {
    io.err("fleetctl project candidates --github: not built yet");
    return 1;
  }
  if (args.some((a) => a !== "--json" && a !== "--here")) {
    io.err(USAGE);
    return 1;
  }
  const all = here();
  // `--here`: what another machine is asked, so that it asks no further.
  if (!args.includes("--here")) {
    const rest = await others(o);
    if ("error" in rest)
      io.err(
        `fleetctl project candidates: other machines not read: ${rest.error}`,
      );
    else {
      all.repositories.push(...rest.repositories);
      all.machines.push(...rest.machines);
    }
  }
  if (args.includes("--json")) {
    io.out(JSON.stringify(all));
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
  return 0;
}
