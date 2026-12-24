// Landing a Ship (plan task 63): advance the default branch to the Ship's integration branch after
// the Fleet Admiral's recorded sign-off. When the default branch has moved, it is merged into the
// Ship's branch first, with no checkout (`git merge-tree` and `git commit-tree`), so the landing is
// a fast-forward. The default branch then moves by `git merge --ff-only` on the Planetary Surface
// when it is checked out there (git refuses, changing nothing, if an uncommitted edit would be
// overwritten) and by `git update-ref` with its old value checked when it is not checked out
// anywhere. Nothing is ever reset, stashed, checked out or moved behind a working tree.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { defaultBase } from "./berth.ts";
import { type BridgeLog, readBridgeLog } from "./bridge-log.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import { readMergeTree } from "./merge-tree.ts";
import type { Platform } from "./paths.ts";
import { findRepoRoot, moveItem, type PlanOptions } from "./plan-store.ts";
import { ShipError } from "./ship.ts";

export const SHIP_SIGNOFF_EVENT = "ship.signoff";
export const SHIP_LAND_EVENT = "ship.land";

interface G {
  ok: boolean;
  out: string;
  err: string;
}

function git(cwd: string, args: string[]): G {
  const r = spawnSync("git", ["-c", "core.longpaths=true", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error) return { ok: false, out: "", err: r.error.message };
  return { ok: r.status === 0, out: r.stdout.trim(), err: r.stderr.trim() };
}

function must(cwd: string, args: string[], what: string): string {
  const r = git(cwd, args);
  if (!r.ok) throw new ShipError(`${what}: ${r.err || r.out}`);
  return r.out;
}

function requireBridgeLog(
  root: string,
  sprint: string,
  o: PlanOptions,
): BridgeLog {
  const log = readBridgeLog(root, sprint, o);
  if (log === undefined) throw new ShipError(`Ship ${sprint} is not launched`);
  return log;
}

/** Record the Fleet Admiral's merge word for a Ship's branch as it stands now. */
export async function signOffShip(
  repo: string,
  sprint: string,
  words: string,
  o: PlanOptions = {},
): Promise<{ head: string }> {
  if (words.trim() === "" || /[\r\n]/.test(words))
    throw new ShipError(
      "the sign-off needs the Fleet Admiral's words on one line",
    );
  const root = findRepoRoot(repo, o);
  const log = requireBridgeLog(root, sprint, o);
  const head = must(
    root,
    ["rev-parse", "--verify", `refs/heads/${log.branch}^{commit}`],
    `cannot read ${log.branch}`,
  );
  await appendEvent(
    root,
    {
      kind: SHIP_SIGNOFF_EVENT,
      actor: "fleetctl",
      data: { ship: sprint, branch: log.branch, head, words: words.trim() },
    },
    o,
  );
  return { head };
}

/** The worktree that has `branch` checked out, if any. */
function checkedOutAt(root: string, branch: string): string | undefined {
  const r = git(root, ["worktree", "list", "--porcelain"]);
  if (!r.ok) return undefined;
  let path: string | undefined;
  for (const line of r.out.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) path = line.slice(9);
    else if (line === `branch refs/heads/${branch}`) return path;
  }
  return undefined;
}

export interface Landed {
  branch: string;
  into: string;
  from: string;
  to: string;
  /** How the default branch moved. */
  how: "already-landed" | "fast-forward" | "ref-update";
  /** Where it was fast-forwarded, when it is checked out. */
  surface?: string;
  /** Set when the default branch was merged into the Ship first. */
  merged?: string;
}

export async function landShip(
  repo: string,
  sprint: string,
  o: PlanOptions = {},
): Promise<Landed> {
  const root = findRepoRoot(repo, o);
  const log = requireBridgeLog(root, sprint, o);
  const ship = log.branch;
  const popts = {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };

  const target = defaultBase(root);
  if (target.startsWith("origin/"))
    throw new ShipError(
      `the default branch ${target.slice(7)} has no local branch to advance; nothing was changed`,
    );
  const rev = (ref: string) =>
    must(
      root,
      ["rev-parse", "--verify", `${ref}^{commit}`],
      `cannot read ${ref}`,
    );
  const shipHead = rev(`refs/heads/${ship}`);
  const oldDef = rev(`refs/heads/${target}`);
  let defHead = oldDef;

  // The recorded sign-off must be for this branch, and the branch must hold what was signed.
  const signed = readLedger(ledgerPath(root, popts)).records.filter(
    (r) => r.kind === SHIP_SIGNOFF_EVENT && r.data?.ship === sprint,
  );
  const last = signed[signed.length - 1];
  if (last === undefined)
    throw new ShipError(
      `Ship ${sprint} has no recorded sign-off; run fleetctl ship signoff ${sprint} "<the Fleet Admiral's words>" first`,
    );
  const signedHead = String(last.data?.head ?? "");
  if (
    signedHead === "" ||
    !git(root, ["merge-base", "--is-ancestor", signedHead, shipHead]).ok
  )
    throw new ShipError(
      `${ship} has changed since the sign-off; it needs a new sign-off`,
    );

  if (git(root, ["merge-base", "--is-ancestor", shipHead, defHead]).ok)
    return {
      branch: ship,
      into: target,
      from: defHead,
      to: defHead,
      how: "already-landed",
    };

  // --- Bring the Ship up to date, with no checkout.
  let merged: string | undefined;
  let tip = shipHead;
  if (!git(root, ["merge-base", "--is-ancestor", defHead, shipHead]).ok) {
    if (checkedOutAt(root, ship) !== undefined)
      throw new ShipError(
        `${ship} is checked out in ${checkedOutAt(root, ship)}; it is not moved behind a working tree, so nothing was changed`,
      );
    const mt = git(root, [
      "merge-tree",
      "--write-tree",
      "--name-only",
      shipHead,
      defHead,
    ]);
    if (!mt.ok) {
      let files: string[] = [];
      try {
        files = readMergeTree(mt.out).rest.filter((l) => !l.includes(" "));
      } catch {
        // no tree: the merge itself failed, and git's own words below say why
      }
      throw new ShipError(
        `merging ${target} into ${ship} conflicts${files.length ? ` in: ${files.join(", ")}` : `: ${mt.err || mt.out}`}; nothing was changed`,
      );
    }
    let tree: string;
    try {
      tree = readMergeTree(mt.out).tree;
    } catch (e) {
      throw new ShipError(`${(e as Error).message}; nothing was changed`);
    }
    const c = git(root, [
      "commit-tree",
      tree,
      "-p",
      shipHead,
      "-p",
      defHead,
      "-m",
      `Merge ${target} into ${ship}`,
    ]);
    if (!c.ok)
      throw new ShipError(`cannot make the merge commit: ${c.err || c.out}`);
    const u = git(root, [
      "update-ref",
      "-m",
      `fleetctl ship land ${sprint}`,
      `refs/heads/${ship}`,
      c.out,
      shipHead,
    ]);
    if (!u.ok) throw new ShipError(`cannot move ${ship}: ${u.err || u.out}`);
    tip = c.out;
    merged = defHead;
  }

  // --- Advance the default branch.
  const surface = checkedOutAt(root, target);
  let how: Landed["how"];
  if (surface !== undefined) {
    const r = git(surface, ["merge", "--ff-only", ship]);
    if (!r.ok) {
      if (merged !== undefined)
        git(root, ["update-ref", `refs/heads/${ship}`, shipHead, tip]);
      throw new ShipError(
        `git refused to fast-forward ${target} to ${ship}; nothing in ${target} was changed:\n${r.err || r.out}`,
      );
    }
    how = "fast-forward";
  } else {
    const r = git(root, [
      "update-ref",
      "-m",
      `fleetctl ship land ${sprint}`,
      `refs/heads/${target}`,
      tip,
      defHead,
    ]);
    if (!r.ok) throw new ShipError(`cannot move ${target}: ${r.err || r.out}`);
    how = "ref-update";
  }
  defHead = rev(`refs/heads/${target}`);
  if (defHead !== tip)
    throw new ShipError(
      `${target} is at ${defHead}, not at ${tip} as expected`,
    );

  await appendEvent(
    root,
    {
      kind: SHIP_LAND_EVENT,
      actor: "fleetctl",
      data: {
        ship: sprint,
        branch: ship,
        into: target,
        to: tip,
        how,
        ...(merged ? { merged } : {}),
      },
    },
    popts,
  );
  try {
    await moveItem(root, sprint, "done", popts);
  } catch {
    // The plan may not hold the Ship; the landing itself has happened.
  }
  return {
    branch: ship,
    into: target,
    from: oldDef,
    to: tip,
    how,
    ...(surface === undefined ? {} : { surface: resolve(surface) }),
    ...(merged ? { merged } : {}),
  };
}
