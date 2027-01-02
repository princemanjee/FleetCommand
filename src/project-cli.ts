// `fleetctl spacedock ls|show|set` (alias `project`) and `fleetctl source add|set|ls|show|rm`
// (plan task 66): the project commands over the spacedock registry, and the registry of the
// sources (repositories and paths) a spacedock's Tasks may work in, mapped to the
// spacedock's own repository and its berths. Standard library only.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { flagString, parseArgs } from "./args.ts";
import { type Berth, listBerths } from "./berth.ts";
import { DecommissionError, removeMissingSpacedock } from "./decommission.ts";
import {
  getFleetHome,
  listSpacedocks,
  type ProjectState,
  readSpacedockRegistry,
  type SpacedockRecord,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { runProjectCandidates } from "./project-candidates.ts";
import { runProjectDeregister } from "./project-deregister.ts";
import { runProjectIntake } from "./project-intake.ts";
import { runProjectNew } from "./project-new.ts";
import { runProjectProposal } from "./project-proposal-cli.ts";
import { runProjectRegister } from "./project-register.ts";
import { runProjectRuns } from "./project-runs-cli.ts";
import { runProjectScan } from "./project-scan.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const PROJECT_USAGE = `Usage: fleetctl spacedock ls [--json]
       fleetctl spacedock show <name> [--json]
       fleetctl spacedock set <name> [--name NEW] [--desc TEXT] [--status active|paused]
       fleetctl spacedock rm [--force] <name|path>   (a spacedock whose folder is gone; --force also one in the temporary folder)
       fleetctl spacedock attach <sector> [--spacedock NAME]
       fleetctl spacedock detach <sector> [--spacedock NAME]
(<name> may be the spacedock's path when two share a name)
       fleetctl project new --name N --desc D --feature "<title>[: note]" ... [--machine M] [--no-github]
       fleetctl project candidates [--github] [--json]
       fleetctl project register <folder or GitHub address> [--machine M] [--keep-plan | --scan quick|deep]
       fleetctl project scan <name> [--quick | --deep] [--estimate]
       fleetctl project proposal show|set|approve <name>
       fleetctl project intake <name> [--json]
       fleetctl project deregister <name> --check | --confirm <name>
       fleetctl project runs [--json]
       fleetctl project go-on <run> [--without-github]`;

export const SOURCE_USAGE = `Usage: fleetctl source add <name> [--kind K] [--url U] [--branch B] [--secret S] [--local PATH] [--vm MACHINE:/PATH] [--spacedock NAME]
       fleetctl source set <name> [same options]
       fleetctl source ls [--spacedock NAME] [--json]
       fleetctl source show <name> [--spacedock NAME] [--json]
       fleetctl source rm <name> [--spacedock NAME]`;

const here = { platform: process.platform as Platform };

export interface ProjectIo {
  out: (l: string) => void;
  err: (l: string) => void;
  /** Where the command runs, for finding the spacedock; default the process folder. */
  cwd?: string;
  /** The user's home folder. */
  home?: string;
}

class ProjectError extends Error {}

const SECTOR_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The spacedocks with this name, else the one at this exact path. */
function matches(name: string): SpacedockRecord[] {
  const all = listSpacedocks();
  const byName = all.filter((x) => x.name === name);
  if (byName.length > 0) return byName;
  const path = normalizePath(name, here);
  return all.filter((x) => x.path === path);
}

/** The one spacedock named; several with one name are an error naming each path. */
function find(name: string): SpacedockRecord {
  const hits = matches(name);
  if (hits.length > 1)
    throw new ProjectError(
      [
        `${name} is ambiguous: name one by its path`,
        ...hits.map((h) => `  ${h.path}`),
      ].join("\n"),
    );
  const s = hits[0];
  if (!s) throw new ProjectError(`no spacedock named ${name}`);
  return s;
}

/** The spacedock named, else the one holding the folder, else the only one registered. */
function resolveSpacedock(
  name: string | undefined,
  cwd: string,
): SpacedockRecord {
  if (name !== undefined) return find(name);
  const all = listSpacedocks();
  const here0 = normalizePath(cwd, here);
  const inside = all
    .filter(
      (s) =>
        here0 === s.path ||
        here0.startsWith(`${s.path}/`) ||
        here0.startsWith(`${s.path}\\`),
    )
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (inside) return inside;
  if (all.length === 1) return all[0] as SpacedockRecord;
  throw new ProjectError(
    all.length === 0
      ? "no spacedocks registered"
      : "several spacedocks are registered: name one with --spacedock",
  );
}

export interface ProjectShow extends SpacedockRecord {
  status: ProjectState;
  berths: Berth[];
  sources: SourceRecord[];
}

function showOf(s: SpacedockRecord): ProjectShow {
  let berths: Berth[] = [];
  if (s.exists) {
    try {
      berths = listBerths(s.path);
    } catch {
      berths = [];
    }
  }
  return {
    ...s,
    status: s.status ?? "active",
    berths,
    sources: readSources().filter((x) => x.spacedock === s.name),
  };
}

export function runProjectCommand(
  args: string[],
  io: ProjectIo,
): number | Promise<number> {
  const { out, err } = io;
  const sub = args[0];
  // The project workflows read their own flags, so they go before the parse below.
  const rest = args.slice(1);
  if (sub === "new") return runProjectNew(rest, io);
  if (sub === "candidates") return runProjectCandidates(rest, io);
  if (sub === "register") return runProjectRegister(rest, io);
  if (sub === "scan") return runProjectScan(rest, io);
  if (sub === "proposal") return runProjectProposal(rest, io);
  if (sub === "intake") return runProjectIntake(rest, io);
  if (sub === "deregister") return runProjectDeregister(rest, io);
  if (sub === "runs" || sub === "go-on") return runProjectRuns(sub, rest, io);
  const p = parseArgs(
    args.slice(1),
    ["name", "desc", "status", "spacedock"],
    ["json", "force"],
  );
  if (p.error) {
    err(`fleetctl spacedock: ${p.error}`);
    return 1;
  }
  const json = p.flags.has("json");
  try {
    if (sub === "ls" || sub === "list") {
      const list = listSpacedocks();
      if (json) out(JSON.stringify(list, null, 2));
      else if (list.length === 0) out("no spacedocks registered");
      else
        for (const s of list)
          out(
            `${s.name.padEnd(20)} ${s.path}${s.exists ? "" : " (missing)"}${s.status && s.status !== "active" ? ` (${s.status})` : ""}`,
          );
      return 0;
    }
    if (sub === "show") {
      const name = p.positional[0];
      if (name === undefined) throw new ProjectError("a name is needed");
      const s = showOf(find(name));
      if (json) out(JSON.stringify(s, null, 2));
      else {
        out(`${s.name}: ${s.path}${s.exists ? "" : " (missing)"}`);
        out(`status: ${s.status}${s.desc ? ` | ${s.desc}` : ""}`);
        out(`berths: ${s.berths.length}, sources: ${s.sources.length}`);
      }
      return 0;
    }
    if (sub === "rm" || sub === "remove") {
      const name = p.positional[0];
      if (name === undefined) throw new ProjectError("a name is needed");
      try {
        const r = removeMissingSpacedock(name, { force: p.flags.has("force") });
        if (r === null) throw new ProjectError(`no spacedock ${name}`);
        for (const l of r.removed) out(l);
      } catch (e) {
        if (e instanceof DecommissionError) throw new ProjectError(e.message);
        throw e;
      }
      return 0;
    }
    if (sub === "set") {
      const name = p.positional[0];
      if (name === undefined) throw new ProjectError("a name is needed");
      const status = flagString(p.flags, "status");
      if (status !== undefined && status !== "active" && status !== "paused")
        throw new ProjectError(
          `--status takes active or paused, got ${status}`,
        );
      const next = flagString(p.flags, "name");
      const home = getFleetHome();
      const entries = readSpacedockRegistry(home);
      const target = find(name);
      const entry = entries.find(
        (e) =>
          e.name === target.name && normalizePath(e.path, here) === target.path,
      );
      if (!entry) throw new ProjectError(`no spacedock named ${name}`);
      if (next !== undefined && next !== target.name) {
        if (entries.some((e) => e.name === next))
          throw new ProjectError(`a spacedock named ${next} exists`);
        // Sources follow the rename.
        const srcs = readSources();
        for (const x of srcs)
          if (x.spacedock === target.name) x.spacedock = next;
        writeSources(srcs);
        entry.name = next;
      }
      const desc = flagString(p.flags, "desc");
      if (desc !== undefined) entry.desc = desc;
      if (status !== undefined) entry.status = status;
      writeSpacedockRegistry(home, entries);
      out("ok");
      return 0;
    }
    if (sub === "attach" || sub === "detach") {
      // The record of which sectors a spacedock's agents may work on. It names a sector; it
      // does not add a machine to the core, open a connection or store a credential.
      const sector = p.positional[0];
      if (sector === undefined || p.positional.length !== 1)
        throw new ProjectError("one sector name is needed");
      if (!SECTOR_NAME.test(sector))
        throw new ProjectError(
          `"${sector}" is not a sector name: use letters, digits, ".", "_" and "-"`,
        );
      const target = resolveSpacedock(
        flagString(p.flags, "spacedock"),
        io.cwd ?? ".",
      );
      const home = getFleetHome();
      const entries = readSpacedockRegistry(home);
      const entry = entries.find(
        (e) =>
          e.name === target.name && normalizePath(e.path, here) === target.path,
      );
      if (!entry) throw new ProjectError(`no spacedock named ${target.name}`);
      const have = Array.isArray(entry.machines) ? entry.machines : [];
      const on = have.includes(sector);
      if (sub === "attach") {
        if (on) {
          out(`already attached ${sector}`);
          return 0;
        }
        entry.machines = [...have, sector];
      } else {
        if (!on) {
          out(`${sector} was not attached`);
          return 0;
        }
        entry.machines = have.filter((m) => m !== sector);
        if (entry.machines.length === 0) delete entry.machines;
      }
      writeSpacedockRegistry(home, entries);
      out(`${sub === "attach" ? "attached" : "detached"} ${sector}`);
      return 0;
    }
  } catch (e) {
    if (e instanceof ProjectError) {
      err(`fleetctl spacedock ${sub}: ${e.message}`);
      return 1;
    }
    throw e;
  }
  err(PROJECT_USAGE);
  return 1;
}

// ---- sources ----

export interface SourceRecord {
  name: string;
  spacedock: string;
  kind: string;
  url: string | null;
  branch: string | null;
  secret: string | null;
  local: string | null;
  vm: string | null;
}

function sourcesFile(): string {
  return joinPath(here, getFleetHome(), "sources.json");
}

export function readSources(): SourceRecord[] {
  const f = sourcesFile();
  if (!existsSync(f)) return [];
  try {
    const parsed = JSON.parse(readFileSync(f, "utf8"));
    return Array.isArray(parsed) ? (parsed as SourceRecord[]) : [];
  } catch {
    return [];
  }
}

function writeSources(list: SourceRecord[]): void {
  mkdirSync(getFleetHome(), { recursive: true });
  refuseRealWrite(sourcesFile(), "the real fleet home");
  writeFileSync(sourcesFile(), `${JSON.stringify(list, null, 2)}\n`);
}

const OPTIONS = ["kind", "url", "branch", "secret", "local", "vm", "spacedock"];

export const SOURCE_KINDS = [
  "git",
  "github",
  "gitlab",
  "bitbucket",
  "other-remote",
  "local",
  "local-path",
  "vm",
  "vm-path",
] as const;

const SOURCE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function runSourceCommand(args: string[], io: ProjectIo): number {
  const { out, err } = io;
  const sub = args[0];
  const p = parseArgs(args.slice(1), OPTIONS, ["json"]);
  if (p.error) {
    err(`fleetctl source: ${p.error}`);
    return 1;
  }
  const json = p.flags.has("json");
  const name = p.positional[0];
  const f = (k: string) => flagString(p.flags, k);
  try {
    const dock = () =>
      resolveSpacedock(f("spacedock"), io.cwd ?? process.cwd());
    if (sub === "ls" || sub === "list") {
      const d = dock();
      // The spacedock's own repository and its berths are always a source, the default one.
      const own = showOf(d);
      const rows = readSources().filter((x) => x.spacedock === d.name);
      if (json)
        out(
          JSON.stringify(
            {
              spacedock: d.name,
              repository: d.path,
              berths: own.berths,
              sources: rows,
            },
            null,
            2,
          ),
        );
      else {
        out(`(spacedock) ${d.path} berths=${own.berths.length}`);
        for (const r of rows)
          out(
            `${r.name.padEnd(16)} ${r.kind.padEnd(8)} ${r.url ?? r.local ?? r.vm ?? "-"}`,
          );
      }
      return 0;
    }
    if (name === undefined || p.positional.length !== 1)
      throw new ProjectError("a name is needed");
    if (sub === "show") {
      const d = dock();
      const r = readSources().find(
        (x) => x.name === name && x.spacedock === d.name,
      );
      if (!r) throw new ProjectError(`no source named ${name}`);
      out(
        json
          ? JSON.stringify(r, null, 2)
          : `${r.name}: ${r.kind} ${r.url ?? r.local ?? r.vm ?? "-"}`,
      );
      return 0;
    }
    if (sub === "rm" || sub === "remove") {
      const d = dock();
      const all = readSources();
      if (!all.some((x) => x.name === name && x.spacedock === d.name))
        throw new ProjectError(`no source named ${name}`);
      writeSources(
        all.filter((x) => !(x.name === name && x.spacedock === d.name)),
      );
      out(`removed ${name}`);
      return 0;
    }
    if (sub === "add" || sub === "set") {
      if (!SOURCE_NAME.test(name))
        throw new ProjectError(`invalid source name: ${name}`);
      const kind = f("kind");
      if (
        kind !== undefined &&
        !(SOURCE_KINDS as readonly string[]).includes(kind)
      )
        throw new ProjectError(
          `unknown source kind ${kind} (--kind takes ${SOURCE_KINDS.join(", ")})`,
        );
      const vm = f("vm");
      if (vm !== undefined && !/^[^:/\\]+:.+/.test(vm))
        throw new ProjectError("--vm takes <machine:/path>");
      const d = dock();
      const all = readSources();
      let r = all.find((x) => x.name === name && x.spacedock === d.name);
      if (sub === "add") {
        if (r) throw new ProjectError(`source ${name} exists`);
        r = {
          name,
          spacedock: d.name,
          kind: "git",
          url: null,
          branch: null,
          secret: null,
          local: null,
          vm: null,
        };
        all.push(r);
      } else if (!r) throw new ProjectError(`no source named ${name}`);
      for (const k of [
        "kind",
        "url",
        "branch",
        "secret",
        "local",
        "vm",
      ] as const) {
        const v = f(k);
        if (v !== undefined) r[k] = v;
      }
      writeSources(all);
      out(json ? JSON.stringify(r, null, 2) : "ok");
      return 0;
    }
  } catch (e) {
    if (e instanceof ProjectError) {
      err(`fleetctl source ${sub}: ${e.message}`);
      return 1;
    }
    throw e;
  }
  err(SOURCE_USAGE);
  return 1;
}
