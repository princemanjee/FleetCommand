// One home per project (plan task P8.SS1.SH1.T29). A project's home on this machine is
// `<projects folder>/<name>` (the folder `fleetctl fleet root` sets, e.g. W:\Code\Github), so
// FleetCommand is worked from W:\Code\Github\FleetCommand and never from a copy kept in some
// other tool's `projects` folder. `fleetctl consolidate` moves each registered spacedock that
// lives elsewhere to its home: it brings the home's branches level with the old copy, copies
// the old copy's `.fleet/` (plan, ledger, inbox, reports, charter) and its fleet-home mirror,
// and points the registry at the home. It only adds: no folder, branch or file is ever deleted,
// and the old copy is left as it was for the owner to remove by hand. Every path goes through
// ./paths.ts.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, statSync } from "node:fs";
import { remoteOf } from "./clones.ts";
import { commission, SILO_DIR } from "./commission.ts";
import {
  assertRegistryReadable,
  getFleetHome,
  listSpacedocks,
  readSpacedockRegistry,
  spacedockMirrorDir,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { joinPath, normalizePath, type Platform } from "./paths.ts";
import { projectsRoot } from "./portable-path.ts";

export const CONSOLIDATE_USAGE =
  "Usage: fleetctl consolidate [--apply] [--json]\n  Without --apply it only says what it would do. Set the projects folder first: fleetctl fleet root <folder>";

export interface ConsolidateOptions {
  platform?: Platform;
  home?: string;
  fleetHome?: string;
  env?: Record<string, string | undefined>;
  /** The projects folder; default: the fleet's `projects_root` setting. */
  root?: string | null;
}

export interface BranchMove {
  branch: string;
  /** create: the home lacks it; fast-forward: the home's is behind; same / home-ahead: nothing to do; diverged: both moved on. */
  kind: "create" | "fast-forward" | "same" | "home-ahead" | "diverged";
}

export interface SpacedockConsolidation {
  name: string;
  from: string;
  home: string;
  /** home: already there; move: can be moved; blocked: cannot until the blockers are cleared. */
  state: "home" | "move" | "blocked";
  blockers: string[];
  /** Clone the old copy into the home first (no clone there yet). */
  clone: boolean;
  branches: BranchMove[];
  /** Copy the old copy's `.fleet/` into the home. */
  silo: boolean;
}

export interface ConsolidationPlan {
  root: string | null;
  spacedocks: SpacedockConsolidation[];
}

function git(
  cwd: string,
  args: string[],
): { ok: boolean; out: string; err: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    ok: r.status === 0 && r.error === undefined,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? r.error?.message ?? "").trim(),
  };
}

const NL = String.fromCharCode(10);

function same(a: string, b: string, platform: Platform): boolean {
  const n = (s: string): string => {
    const t = s.replace(/\\/g, "/").replace(/\/+$/, "");
    return platform === "linux" ? t : t.toLowerCase();
  };
  return n(a) === n(b);
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isCloneRoot(dir: string, platform: Platform): boolean {
  return isDir(joinPath({ platform }, dir, ".git"));
}

/** The home of the project named `name` on this machine, or null when no projects folder is set. */
export function projectHome(
  name: string,
  o: ConsolidateOptions = {},
): string | null {
  const platform = o.platform ?? (process.platform as Platform);
  const root = projectsRoot({
    platform,
    home: o.home,
    root: o.root,
    fleetHome: o.fleetHome ?? getFleetHome({ home: o.home, env: o.env }),
  });
  return root === null ? null : joinPath({ platform }, root, name);
}

/** Local branches of the repository at `dir`, name to commit. */
function branchesOf(dir: string): Map<string, string> {
  const r = git(dir, [
    "for-each-ref",
    "--format=%(refname:short) %(objectname)",
    "refs/heads",
  ]);
  const m = new Map<string, string>();
  if (!r.ok) return m;
  for (const line of r.out.split(NL)) {
    const i = line.lastIndexOf(" ");
    if (i > 0) m.set(line.slice(0, i), line.slice(i + 1));
  }
  return m;
}

const has = (dir: string, sha: string): boolean =>
  git(dir, ["cat-file", "-e", `${sha}^{commit}`]).ok;
const ancestor = (dir: string, a: string, b: string): boolean =>
  git(dir, ["merge-base", "--is-ancestor", a, b]).ok;

/** How each of the old copy's branches compares with the home's. Reads only. */
export function compareBranches(from: string, home: string): BranchMove[] {
  const mine = branchesOf(from);
  const theirs = branchesOf(home);
  const moves: BranchMove[] = [];
  for (const [branch, sha] of mine) {
    const h = theirs.get(branch);
    let kind: BranchMove["kind"];
    if (h === undefined) kind = "create";
    else if (h === sha) kind = "same";
    else if (has(home, sha) && ancestor(home, sha, h)) kind = "home-ahead";
    else if (has(from, h) && ancestor(from, h, sha)) kind = "fast-forward";
    else kind = "diverged";
    moves.push({ branch, kind });
  }
  return moves;
}

/** Berths (linked worktrees) of the repository at `dir` whose folder is still there. */
export function openBerths(dir: string, platform: Platform): string[] {
  const r = git(dir, ["worktree", "list", "--porcelain"]);
  if (!r.ok) return [];
  const paths = r.out
    .split(NL)
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice("worktree ".length).trim());
  return paths.filter((p) => !same(p, dir, platform) && isDir(p));
}

/** True when the home already holds a plan or a ledger of its own. */
function homeHasSilo(home: string, platform: Platform): boolean {
  const p = { platform };
  return ["plan.json", "events.jsonl"].some((f) =>
    existsSync(joinPath(p, home, SILO_DIR, "ledger", f)),
  );
}

/** What `fleetctl consolidate` would do for every registered spacedock. Reads only. */
export function planConsolidation(
  o: ConsolidateOptions = {},
): ConsolidationPlan {
  const platform = o.platform ?? (process.platform as Platform);
  const fleetHome = o.fleetHome ?? getFleetHome({ home: o.home, env: o.env });
  const root = projectsRoot({
    platform,
    home: o.home,
    root: o.root,
    fleetHome,
  });
  if (root === null) return { root: null, spacedocks: [] };
  const spacedocks: SpacedockConsolidation[] = [];
  for (const s of listSpacedocks({ home: o.home, env: o.env, fleetHome })) {
    const home = joinPath({ platform }, root, s.name);
    const entry: SpacedockConsolidation = {
      name: s.name,
      from: s.path,
      home,
      state: "move",
      blockers: [],
      clone: false,
      branches: [],
      silo: false,
    };
    spacedocks.push(entry);
    if (same(s.path, home, platform)) {
      entry.state = "home";
      continue;
    }
    if (!s.exists) {
      entry.blockers.push(`the registered folder is missing: ${s.path}`);
      entry.state = "blocked";
      continue;
    }
    const remote = remoteOf(s.path);
    if (!isDir(home)) entry.clone = true;
    else if (!isCloneRoot(home, platform))
      entry.blockers.push(`${home} is there but is not a git clone`);
    else {
      const homeRemote = remoteOf(home);
      if (homeRemote !== remote)
        entry.blockers.push(
          `${home} is a clone of ${homeRemote || "no remote"}, not of ${remote || "no remote"}`,
        );
      else {
        const dirty = git(home, ["status", "--porcelain"]);
        if (!dirty.ok || dirty.out !== "")
          entry.blockers.push(
            `${home} has uncommitted changes; commit or put them aside first`,
          );
        entry.branches = compareBranches(s.path, home);
        const diverged = entry.branches
          .filter((b) => b.kind === "diverged")
          .map((b) => b.branch);
        if (diverged.length > 0)
          entry.blockers.push(
            `these branches moved on in both copies: ${diverged.join(", ")}`,
          );
        if (homeHasSilo(home, platform))
          entry.blockers.push(
            `${home} already has a plan or ledger of its own (${SILO_DIR}/ledger)`,
          );
      }
    }
    const berths = openBerths(s.path, platform);
    if (berths.length > 0)
      entry.blockers.push(
        `${berths.length} linked worktree${berths.length === 1 ? "" : "s"} (berths, or another tool's) still use this copy: ${berths.join(", ")}; land the work and remove ${berths.length === 1 ? "it" : "them"} first`,
      );
    entry.silo = isDir(joinPath({ platform }, s.path, SILO_DIR));
    if (entry.blockers.length > 0) entry.state = "blocked";
  }
  return { root, spacedocks };
}

class ConsolidateError extends Error {}

function must(cwd: string, args: string[]): string {
  const r = git(cwd, args);
  if (!r.ok)
    throw new ConsolidateError(
      `git ${args.join(" ")} failed in ${cwd}: ${r.err || "no output"}`,
    );
  return r.out;
}

const TEMP_NS = "refs/fleet-consolidate";

/** Bring the home's branches level with the old copy's: creates and fast-forwards only. */
function levelBranches(
  from: string,
  home: string,
  moves: BranchMove[],
): string[] {
  const todo = moves.filter(
    (m) => m.kind === "create" || m.kind === "fast-forward",
  );
  if (todo.length === 0) return [];
  must(home, ["fetch", "--quiet", from, `+refs/heads/*:${TEMP_NS}/*`]);
  const current = git(home, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const done: string[] = [];
  try {
    for (const m of todo) {
      const src = `${TEMP_NS}/${m.branch}`;
      if (current.ok && current.out === m.branch)
        must(home, ["merge", "--ff-only", "--quiet", src]);
      else if (m.kind === "create")
        must(home, ["branch", "--quiet", m.branch, src]);
      else must(home, ["update-ref", `refs/heads/${m.branch}`, src]);
      done.push(
        `${m.branch}: ${m.kind === "create" ? "created" : "fast-forwarded"}`,
      );
    }
  } finally {
    // The fetched copies were only a way in; the real branches now hold them.
    const left = git(home, ["for-each-ref", "--format=%(refname)", TEMP_NS]);
    for (const ref of left.ok ? left.out.split(NL) : [])
      if (ref.trim() !== "") git(home, ["update-ref", "-d", ref.trim()]);
  }
  return done;
}

/** Copy `src` into `dst`, never replacing a file already there. */
function copyMissing(
  src: string,
  dst: string,
  skip: (path: string) => boolean = () => false,
): void {
  cpSync(src, dst, {
    recursive: true,
    force: false,
    errorOnExist: false,
    filter: (path) => !skip(path),
  });
}

/** Move one spacedock to its home. Returns what was done; throws on the first step that fails. */
export function applyOne(
  c: SpacedockConsolidation,
  o: ConsolidateOptions = {},
): string[] {
  if (c.state !== "move")
    throw new ConsolidateError(
      `${c.name} cannot be moved: ${c.blockers.join("; ") || "already home"}`,
    );
  const platform = o.platform ?? (process.platform as Platform);
  const p = { platform };
  const fleetHome = o.fleetHome ?? getFleetHome({ home: o.home, env: o.env });
  // Before anything is cloned or copied.
  assertRegistryReadable(fleetHome);
  const lines: string[] = [];
  if (c.clone) {
    const origin = git(c.from, ["config", "--get", "remote.origin.url"]);
    must(joinPath(p, c.home, ".."), ["clone", "--quiet", c.from, c.home]);
    if (origin.ok && origin.out !== "")
      must(c.home, ["remote", "set-url", "origin", origin.out]);
    lines.push(`cloned ${c.from} to ${c.home}`);
    // The clone has the checked-out branch; bring every other branch across too.
    c.branches = compareBranches(c.from, c.home);
  }
  for (const l of levelBranches(c.from, c.home, c.branches))
    lines.push(`branch ${l}`);
  if (c.silo) {
    const fromSilo = joinPath(p, c.from, SILO_DIR);
    const berthDir = joinPath(p, fromSilo, "spacedock");
    copyMissing(fromSilo, joinPath(p, c.home, SILO_DIR), (path) => {
      const n = normalizePath(path, p);
      return n !== berthDir && same(joinPath(p, n, ".."), berthDir, platform);
    });
    lines.push(
      `copied ${SILO_DIR}/ (plan, ledger, inbox, reports, charter) to ${c.home}`,
    );
  }
  const oldMirror = spacedockMirrorDir(c.from, { platform, fleetHome });
  const newMirror = spacedockMirrorDir(c.home, { platform, fleetHome });
  if (isDir(oldMirror)) {
    copyMissing(oldMirror, newMirror);
    lines.push(`copied the fleet-home mirror to ${newMirror}`);
  }
  // The registry entry keeps its name, description, status and machines; only the path moves.
  const entries = readSpacedockRegistry(fleetHome);
  const at = entries.findIndex((e) => same(String(e.path), c.from, platform));
  if (at >= 0) {
    entries[at] = {
      ...(entries[at] as (typeof entries)[number]),
      path: c.home,
    };
    writeSpacedockRegistry(fleetHome, entries);
  }
  lines.push(`the registry now names ${c.home} for ${c.name}`);
  commission(c.home, { platform, home: o.home, fleetHome, env: o.env });
  lines.push(
    `${c.from} was left as it was; it is no longer used, and removing it needs the owner's word`,
  );
  return lines;
}

function describe(c: SpacedockConsolidation): string[] {
  if (c.state === "home") return [`${c.name}: already at its home ${c.home}`];
  const head = `${c.name}: ${c.from} -> ${c.home}`;
  if (c.state === "blocked")
    return [`${head} (blocked)`, ...c.blockers.map((b) => `  ${b}`)];
  const lines = [head];
  if (c.clone) lines.push(`  clone the old copy into ${c.home}`);
  const create = c.branches.filter((b) => b.kind === "create").length;
  const ff = c.branches.filter((b) => b.kind === "fast-forward");
  if (create > 0)
    lines.push(`  bring across ${create} branch${create === 1 ? "" : "es"}`);
  for (const b of ff) lines.push(`  fast-forward ${b.branch}`);
  if (c.silo)
    lines.push(`  copy ${SILO_DIR}/ (plan, ledger, inbox, reports, charter)`);
  lines.push("  point the registry at the home");
  return lines;
}

/** `fleetctl consolidate [--apply] [--json]`. */
export function runConsolidateCommand(
  args: string[],
  io: { out: (l: string) => void; err: (l: string) => void },
  o: ConsolidateOptions = {},
): number {
  const apply = args.includes("--apply");
  const json = args.includes("--json");
  if (args.some((a) => a !== "--apply" && a !== "--json")) {
    io.err(CONSOLIDATE_USAGE);
    return 1;
  }
  const plan = planConsolidation(o);
  if (plan.root === null) {
    io.err(
      "fleetctl consolidate: no projects folder is set; set it with fleetctl fleet root <folder> (for example W:\\Code\\Github)",
    );
    return 1;
  }
  if (!apply) {
    if (json) io.out(JSON.stringify(plan, null, 2));
    else {
      io.out(`projects folder: ${plan.root}`);
      for (const c of plan.spacedocks) for (const l of describe(c)) io.out(l);
      if (plan.spacedocks.some((c) => c.state === "move"))
        io.out("nothing was changed; run fleetctl consolidate --apply to move");
    }
    return plan.spacedocks.some((c) => c.state === "blocked") ? 2 : 0;
  }
  let failed = false;
  const results: { name: string; done: string[]; error?: string }[] = [];
  for (const c of plan.spacedocks) {
    if (c.state !== "move") {
      if (!json) for (const l of describe(c)) io.out(l);
      continue;
    }
    try {
      const done = applyOne(c, o);
      results.push({ name: c.name, done });
      if (!json) {
        io.out(`${c.name}: moved to ${c.home}`);
        for (const l of done) io.out(`  ${l}`);
      }
    } catch (e) {
      failed = true;
      const error = e instanceof Error ? e.message : String(e);
      results.push({ name: c.name, done: [], error });
      if (!json) io.err(`${c.name}: ${error}`);
    }
  }
  if (json) io.out(JSON.stringify({ ...plan, results }, null, 2));
  if (failed) return 1;
  return plan.spacedocks.some((c) => c.state === "blocked") ? 2 : 0;
}
