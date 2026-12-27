// Reading origin for the Tasks in review, away from `fleetctl bearings` (task P30.SS1.SH1.T67). The sweep that
// closes merged Tasks (`settleReviews`) once fetched every Task branch itself in one fetch with a 10 s limit: a
// first fetch of 350 branches is about 99 MB, a fetch that is cut off keeps nothing, so on a slow link it
// started over each time, no Task was ever closed and bearings waited 10 s per repository. Now
//
//   * the watcher reads origin (`readOrigin`): one `git ls-remote` says where origin's default branch and the
//     branches of the Tasks in review stand; only branches that differ from what is here are fetched, a few at
//     a time, and each finished group is kept and written down, so a pass that is cut off goes on from there;
//   * what was read is written to `.fleet/ledger/origin-read.json`, with when;
//   * the sweep reads that file and what is in the repository (`originFresh`), not the network, and says
//     how old the reading is. A reading older than `ORIGIN_READ_MAX_AGE_MS`, or none, is "cannot know";
//   * only the Tasks the sweep is about to close are read once more, all in one pass (task P30.SS1.SH1.T89): a
//     commit pushed after the merge and after the watcher's reading is not in that reading.
//
// Standard library only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BERTH_BRANCH_PREFIX } from "./berth.ts";
import { runGitFree } from "./git-run.ts";
import { defaultBranchName } from "./merged-proof.ts";
import { readPlan } from "./plan-store.ts";

/** What this machine last read from origin. */
export interface OriginRead {
  /** When origin's default branch was last brought here, ISO. */
  main?: string;
  /** Per Task in review: when its branch was last read, and its tip on origin then (`gone` when origin had none). */
  tasks: Record<string, { at: string; tip: string }>;
}

/** How often the watcher reads origin. */
export const ORIGIN_READ_EVERY_MS = 60_000;

/** A reading older than this is not gone by. */
export const ORIGIN_READ_MAX_AGE_MS = 10 * 60_000;

const file = (root: string) =>
  join(root, ".fleet", "ledger", "origin-read.json");

/** What was last read from origin at `root`; nothing when it never was. Never throws. */
export function readOriginRead(root: string): OriginRead {
  try {
    const v = JSON.parse(readFileSync(file(root), "utf8")) as OriginRead;
    if (v !== null && typeof v === "object" && typeof v.tasks === "object")
      return {
        ...(typeof v.main === "string" ? { main: v.main } : {}),
        tasks: v.tasks ?? {},
      };
  } catch {
    // never read, or not readable: nothing is known
  }
  return { tasks: {} };
}

function write(root: string, read: OriginRead): void {
  mkdirSync(join(root, ".fleet", "ledger"), { recursive: true });
  writeFileSync(file(root), `${JSON.stringify(read, null, 1)}\n`);
}

/** "40 s", "3 min", "2 h": how long ago `ms` is. */
export function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return `${s} s`;
  if (s < 90 * 60) return `${Math.round(s / 60)} min`;
  return `${Math.round(s / 3600)} h`;
}

/**
 * What the sweep may go by for `task` (`MergedProofInput.fresh` and `unreached`): fresh when origin's default
 * branch and the Task's branch were both read within `ORIGIN_READ_MAX_AGE_MS`; else not, with why.
 */
export function originFresh(
  read: OriginRead,
  task: string,
  now = Date.now(),
): { fresh: boolean; unreached?: string } {
  const main = Date.parse(read.main ?? "");
  const mine = Date.parse(read.tasks[task]?.at ?? "");
  if (Number.isNaN(main) || Number.isNaN(mine))
    return {
      fresh: false,
      unreached:
        "origin has not been read for it on this machine yet (the watcher reads it)",
    };
  const age = now - Math.min(main, mine);
  if (age > ORIGIN_READ_MAX_AGE_MS)
    return {
      fresh: false,
      unreached: `origin was last read for it ${ago(age)} ago on this machine (the watcher reads it)`,
    };
  return { fresh: true };
}

export interface ReadOriginOptions {
  /** The Tasks to read; the plan's Tasks in review when left out. */
  tasks?: readonly string[];
  /** How many branches one fetch brings. */
  group?: number;
  /** How long one git call may take. */
  timeoutMs?: number;
  /** How long the whole pass may take; what is left waits for the next pass. */
  budgetMs?: number;
  /**
   * False: bring the branches here and write nothing down. The reading a sweep makes just before it closes
   * Tasks (task P30.SS1.SH1.T89) covers those Tasks alone, and the record is the watcher's.
   */
  record?: boolean;
}

export interface ReadOriginResult {
  /** False when origin did not answer at all: nothing was written. */
  ok: boolean;
  /** Tasks whose branch is now as origin has it (fetched, already here, or gone from origin). */
  read: string[];
  /** Tasks whose branch could not be brought in this pass. */
  left: string[];
}

/**
 * One pass of reading origin for the repository at `root` (see the head of this file). Holds nobody up: every
 * git call runs free of this process's loop. Never throws.
 */
export async function readOrigin(
  root: string,
  o: ReadOriginOptions = {},
): Promise<ReadOriginResult> {
  const out: ReadOriginResult = { ok: true, read: [], left: [] };
  const limit = o.timeoutMs ?? 60_000;
  const until = Date.now() + (o.budgetMs ?? 5 * 60_000);
  const git = (args: string[]) =>
    runGitFree(root, args, limit, { GIT_TERMINAL_PROMPT: "0" });
  try {
    if ((await git(["remote", "get-url", "origin"])).code !== 0) return out;
    const name = defaultBranchName(root);
    if (name === undefined) return out;
    const tasks =
      o.tasks ??
      (readPlan(root)?.items ?? [])
        .filter((i) => i.level === "task" && i.status === "review")
        .map((i) => i.id);
    if (tasks.length === 0) return out;
    const branch = (t: string) => `${BERTH_BRANCH_PREFIX}${t}`;
    const ls = await git([
      "ls-remote",
      "origin",
      `refs/heads/${name}`,
      ...tasks.map((t) => `refs/heads/${branch(t)}`),
    ]);
    if (ls.code !== 0) return { ...out, ok: false, left: [...tasks] };
    const there = new Map<string, string>();
    for (const l of ls.out.split("\n")) {
      const [sha, ref] = l.trim().split(/\s+/);
      if (sha !== undefined && ref !== undefined) there.set(ref, sha);
    }
    const here = async (ref: string) => {
      const r = await git([
        "rev-parse",
        "--verify",
        "--quiet",
        `${ref}^{commit}`,
      ]);
      return r.code === 0 && r.out !== "" ? r.out : undefined;
    };
    const spec = (b: string) => `+refs/heads/${b}:refs/remotes/origin/${b}`;
    const fetch = (branches: string[]) =>
      git(["fetch", "--quiet", "--no-tags", "origin", ...branches.map(spec)]);

    const before = readOriginRead(root);
    const state: OriginRead = { tasks: {} };
    if (before.main !== undefined) state.main = before.main;
    for (const t of tasks) {
      const was = before.tasks[t];
      if (was !== undefined) state.tasks[t] = was;
    }
    const now = () => new Date().toISOString();

    // Origin's default branch first: nothing is "not on main" against an old one.
    const main = there.get(`refs/heads/${name}`);
    if (main === undefined) return { ...out, ok: false, left: [...tasks] };
    if ((await here(`refs/remotes/origin/${name}`)) !== main) {
      if ((await fetch([name])).code !== 0)
        return { ...out, ok: false, left: [...tasks] };
    }
    state.main = now();

    const need: string[] = [];
    for (const t of tasks) {
      const tip = there.get(`refs/heads/${branch(t)}`);
      const ref = `refs/remotes/origin/${branch(t)}`;
      if (tip === undefined) {
        // Origin has no such branch: the name left here from an earlier fetch says nothing any more.
        if ((await here(ref)) !== undefined)
          await git(["update-ref", "-d", ref]);
        state.tasks[t] = { at: now(), tip: "gone" };
        out.read.push(t);
      } else if ((await here(ref)) === tip) {
        state.tasks[t] = { at: now(), tip };
        out.read.push(t);
      } else need.push(t);
    }
    if (o.record !== false) write(root, state);

    // The rest a few at a time: each group that arrives is kept and written down.
    const size = Math.max(1, o.group ?? 5);
    for (let i = 0; i < need.length; i += size) {
      const group = need.slice(i, i + size);
      if (Date.now() >= until) {
        out.left.push(...need.slice(i));
        break;
      }
      const r = await fetch(group.map(branch));
      if (r.code !== 0) {
        out.left.push(...group);
        continue;
      }
      for (const t of group) {
        state.tasks[t] = {
          at: now(),
          tip: there.get(`refs/heads/${branch(t)}`) as string,
        };
        out.read.push(t);
      }
      if (o.record !== false) write(root, state);
    }
    return out;
  } catch {
    return { ...out, ok: false };
  }
}
