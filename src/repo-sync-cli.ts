// `fleetctl reposync ...` (task P22.SS3.SH1.T2, ticket 27): listed repos follow their main through
// the land queue and the merge guard.
//   reposync add <repo> [--branch NAME] [--root DIR]   list a repo under [[repo_sync]] in the ops settings
//   reposync ls [--root DIR] [--json]                  the listed repos and the last run of each
//   reposync rm <repo> [--root DIR]                    take a repo off the list (nothing is undone)
//   reposync run [<repo>] [--root DIR]                 commit each listed repo's changes on its sync
//                                                      branch and land them through the queue
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadCharter } from "./charter.ts";
import { type FleetHomeOptions, spacedockMirrorDir } from "./fleet-home.ts";
import { enqueueLanding, type LandOptions, runLandQueue } from "./land.ts";
import { findRepoRoot } from "./plan-store.ts";
import {
  addRepoSync,
  commitSyncBranch,
  listRepoSync,
  RepoSyncError,
  type RepoSyncRun,
  recordRun,
  removeRepoSync,
  repoSyncStatus,
  syncBranchOf,
  syncTask,
} from "./repo-sync.ts";

export const REPOSYNC_USAGE = `Usage: fleetctl reposync add <repo> [--branch NAME] [--root DIR]
       fleetctl reposync ls [--root DIR] [--json]
       fleetctl reposync rm <repo> [--root DIR]
       fleetctl reposync run [<repo>] [--root DIR]`;

export interface RepoSyncCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  home?: string;
  fleetHome?: string;
  /** The landing steps; tests pass stand-ins. */
  land?: LandOptions;
}

interface Parsed {
  positional: string[];
  json: boolean;
  root?: string;
  branch?: string;
}

function parse(args: string[]): Parsed | string {
  const out: Parsed = { positional: [], json: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a === "--json") out.json = true;
    else if (a === "--root" || a === "--repo-root" || a === "--branch") {
      const v = args[++i];
      if (v === undefined) return `option ${a} needs a value`;
      if (a === "--branch") out.branch = v;
      else out.root = v;
    } else if (a.startsWith("--root=")) out.root = a.slice(7);
    else if (a.startsWith("--branch=")) out.branch = a.slice(9);
    else if (a.startsWith("--")) return `unknown option ${a}`;
    else out.positional.push(a);
  }
  return out;
}

/**
 * Commit and land one listed repo (or each when `only` is undefined). Resolves with one result per
 * repo; each is recorded as `reposync.run`. A change the merge guard refuses is not landed: its
 * outcome is `refused` with the guard's words.
 */
export async function runRepoSync(
  root: string,
  only: string | undefined,
  lo: LandOptions,
): Promise<RepoSyncRun[]> {
  const opts = { home: lo.home, platform: lo.platform };
  const entries = listRepoSync(root, opts).filter(
    (e) =>
      only === undefined ||
      e.repo === only ||
      syncTask(e.repo) === `reposync:${only}`,
  );
  const results: RepoSyncRun[] = [];
  for (const e of entries) {
    const base = { repo: e.repo, branch: e.branch };
    let res: RepoSyncRun;
    try {
      const c = commitSyncBranch(e);
      if (c.kind === "nothing")
        res = { ...base, outcome: "nothing", reason: c.reason };
      else {
        await enqueueLanding(root, syncTask(e.repo), lo);
        const r = await runLandQueue(root, lo);
        const task = syncTask(e.repo);
        const stuck = r.stuck.find((s) => s.task === task);
        if (r.landed.includes(task))
          res = {
            ...base,
            outcome: "landed",
            commit: c.commit,
            files: c.files.length,
          };
        else if (stuck !== undefined)
          res = {
            ...base,
            outcome: "refused",
            commit: c.commit,
            files: c.files.length,
            reason: `${stuck.step}: ${stuck.reason}`,
          };
        else
          res = {
            ...base,
            outcome: "waiting",
            commit: c.commit,
            files: c.files.length,
            reason: r.elsewhere
              ? `another machine lands: ${r.elsewhere}`
              : r.busy
                ? "another landing is running here and lands it next"
                : "queued; the land queue has not landed it yet",
          };
      }
    } catch (x) {
      res = { ...base, outcome: "error", reason: (x as Error).message };
    }
    await recordRun(root, res, opts);
    results.push(res);
  }
  return results;
}

/** Run `fleetctl reposync ...`; returns the exit code. */
export async function runRepoSyncCommand(
  args: string[],
  o: RepoSyncCommandOptions,
): Promise<number> {
  const verb = args[0];
  const p = parse(args.slice(1));
  if (typeof p === "string") {
    o.err(p);
    o.err(REPOSYNC_USAGE);
    return 1;
  }
  const lo: LandOptions = {
    home: o.home,
    log: (l) => o.out(`landing: ${l}`),
    ...o.land,
  };
  try {
    const root = findRepoRoot(p.root ?? ".", { home: o.home });
    if (verb === "add" && p.positional.length === 1) {
      const r = addRepoSync(root, p.positional[0] as string, p.branch, {
        home: o.home,
      });
      mirror(root, r.file, o);
      o.out(`listed ${r.entry.repo} (branch ${r.entry.branch}) in ${r.file}`);
      return 0;
    }
    if (verb === "rm" && p.positional.length === 1) {
      const r = removeRepoSync(root, p.positional[0] as string, {
        home: o.home,
      });
      mirror(root, r.file, o);
      o.out(`took ${r.entry.repo} off the list; nothing was undone`);
      return 0;
    }
    if (verb === "ls" && p.positional.length === 0) {
      const rows = repoSyncStatus(root, { home: o.home });
      if (p.json) {
        o.out(JSON.stringify({ repos: rows }, null, 2));
        return 0;
      }
      if (rows.length === 0)
        o.out("no repos listed; fleetctl reposync add <repo>");
      for (const r of rows)
        o.out(
          `${r.repo}  ${r.branch}  ${
            r.last === undefined
              ? "never run"
              : `last run ${r.last.at}: ${r.last.outcome}${r.last.reason ? ` (${r.last.reason})` : ""}`
          }`,
        );
      return 0;
    }
    if (verb === "run" && p.positional.length <= 1) {
      loadCharter(root, { home: o.home });
      const results = await runRepoSync(root, p.positional[0], lo);
      if (results.length === 0) {
        o.err(
          p.positional[0] === undefined
            ? "no repos listed; fleetctl reposync add <repo>"
            : `${p.positional[0]} is not listed`,
        );
        return 1;
      }
      let code = 0;
      for (const r of results) {
        const files =
          r.files === undefined
            ? ""
            : ` (${r.files} file${r.files === 1 ? "" : "s"})`;
        if (r.outcome === "landed")
          o.out(
            `${r.repo}: landed on ${r.branch}${files}; see fleetctl land status --root ${root}`,
          );
        else if (r.outcome === "nothing") o.out(`${r.repo}: nothing to sync`);
        else if (r.outcome === "waiting") o.out(`${r.repo}: ${r.reason}`);
        else {
          o.err(
            `${r.repo}: NOT landed${files}: ${r.reason}${r.outcome === "refused" ? `; the changes are kept on ${syncBranchOf(r.repo)}` : ""}`,
          );
          code = 1;
        }
      }
      return code;
    }
    o.err(REPOSYNC_USAGE);
    return 1;
  } catch (e) {
    o.err(
      `fleetctl reposync ${verb ?? ""}: ${e instanceof RepoSyncError ? e.message : (e as Error).message}`,
    );
    return 1;
  }
}

/** The fleet home's copy of the charter follows, so `doctor --fix` does not bring the old list back. */
function mirror(root: string, file: string, o: RepoSyncCommandOptions): void {
  const fo: FleetHomeOptions = { home: o.home, fleetHome: o.fleetHome };
  try {
    const m = join(spacedockMirrorDir(root, fo), "ops.toml");
    if (existsSync(m)) writeFileSync(m, readFileSync(file));
  } catch {
    // no mirror here
  }
}
