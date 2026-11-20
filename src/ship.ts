// Launching a Ship (plan task 104): make its integration branch `fleet/ship/sprint-<id>` from
// the default branch without checking it out, write the bridge log (src/bridge-log.ts), move
// the Ship to doing in the plan store and record `ship.launch` in the ledger. Berths for the
// Ship's Tasks then start from the branch (src/berth.ts). Nothing in the working tree changes,
// so `git status --porcelain` on the Planetary Surface stays empty.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  type BridgeLog,
  bridgeLogPath,
  listLoggedShips,
  readBridgeLog,
  removeBridgeLog,
  shipBranchOf,
  writeBridgeLog,
} from "./bridge-log.ts";
import { BerthError, checkTaskName, defaultBase } from "./berth.ts";
import {
  CharterError,
  loadCharter,
  SHIP_CLASSES,
  type ShipClass,
} from "./charter.ts";
import { SILO_DIR } from "./commission.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import { heldShipIn } from "./route-hold.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  childrenOf,
  findItem,
  findRepoRoot,
  moveItem,
  type PlanItem,
  PlanError,
  type PlanOptions,
  requirePlan,
} from "./plan-store.ts";

export const SHIP_LAUNCH_EVENT = "ship.launch";

export class ShipError extends Error {}

export interface LaunchOptions extends PlanOptions {
  /** Ship Class; default is the charter's `ship.default_class`. */
  shipClass?: string;
  /** Budget shield in dollars; default is the charter's `ship.default_budget_usd`, if any. */
  budgetUsd?: number;
  /** Give the Ship a Captain although it has fewer Tasks than the charter's big-Ship size. */
  captain?: boolean;
}

export interface Launched {
  log: BridgeLog;
  file: string;
  mirrorError?: string;
  /** The ledger record's id. */
  event: string;
  ledgerError?: string;
}

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return {
    ok: r.status === 0,
    out: r.status === 0 ? r.stdout.trim() : (r.stderr || r.stdout).trim(),
  };
}

/**
 * Refuse a branch name that sits beneath or above a branch that exists (git keeps branches as
 * files, so `a` and `a/b` cannot both exist). Returns the first clash, or undefined.
 */
export function branchClash(
  existing: string[],
  name: string,
): string | undefined {
  return existing.find(
    (e) => e === name || e.startsWith(`${name}/`) || name.startsWith(`${e}/`),
  );
}

function localBranches(root: string): string[] {
  const r = git(root, ["for-each-ref", "--format=%(refname)", "refs/heads"]);
  if (!r.ok) throw new ShipError(`cannot list branches: ${r.out}`);
  return r.out === ""
    ? []
    : r.out.split(/\r?\n/).map((n) => n.replace(/^refs\/heads\//, ""));
}

function cost(v: number | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (!Number.isFinite(v) || v <= 0)
    throw new ShipError("the budget must be a number of dollars above 0");
  return v;
}

/** Launch the Ship `sprint` of the repository containing `repo`. */
export async function launchShip(
  repo: string,
  sprint: string,
  o: LaunchOptions = {},
): Promise<Launched> {
  const platform = o.platform ?? (process.platform as Platform);
  const popts = { platform, home: o.home };
  try {
    checkTaskName(sprint);
  } catch {
    throw new ShipError(
      `invalid Ship id "${sprint}": use letters, digits, "-", "_" and "." (up to 64 characters)`,
    );
  }
  const budget = cost(o.budgetUsd);

  // --- Read: nothing changes until all of this has succeeded.
  let root: string;
  let ship: PlanItem;
  let tasks: PlanItem[];
  let charterClass: ShipClass;
  let charterBudget: number | undefined;
  let threshold: number;
  try {
    root = findRepoRoot(repo, popts);
    if (!existsSync(joinPath(popts, root, SILO_DIR)))
      throw new ShipError(
        `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
      );
    const plan = requirePlan(root, popts);
    ship = findItem(plan, sprint);
    tasks = childrenOf(plan, sprint).filter((i) => i.level === "task");
    const { charter } = loadCharter(root, popts);
    charterClass = charter.ship.default_class;
    charterBudget = charter.ship.default_budget_usd;
    threshold = charter.ship.big_task_threshold;
  } catch (e) {
    if (e instanceof CharterError) throw new ShipError(e.problems.join("; "));
    if (e instanceof PlanError) throw new ShipError(e.message);
    throw e;
  }
  if (ship.level !== "sprint")
    throw new ShipError(`${sprint} is a ${ship.level}, not a Ship (sprint)`);
  if (ship.status === "done")
    throw new ShipError(`${sprint} is already done; it cannot be launched`);
  const shipClass = o.shipClass ?? charterClass;
  if (!(SHIP_CLASSES as readonly string[]).includes(shipClass))
    throw new ShipError(
      `unknown Ship Class "${shipClass}" (use ${SHIP_CLASSES.join(" or ")})`,
    );

  const branch = shipBranchOf(sprint);
  const file = bridgeLogPath(root, sprint, popts);
  if (existsSync(file))
    throw new ShipError(`Ship ${sprint} is already launched (${file})`);
  if (git(root, ["check-ref-format", `refs/heads/${branch}`]).ok === false)
    throw new ShipError(`${branch} is not a valid branch name`);
  const clash = branchClash(localBranches(root), branch);
  if (clash === branch)
    throw new ShipError(
      `branch ${branch} already exists but Ship ${sprint} has no bridge log; remove the branch (git branch -d ${branch}) or choose another Ship`,
    );
  if (clash !== undefined)
    throw new ShipError(
      `branch ${branch} sits ${clash.startsWith(`${branch}/`) ? "above" : "beneath"} the existing branch ${clash}; git cannot hold both, so Ship ${sprint} is not launched`,
    );

  let base: string;
  try {
    base = defaultBase(root);
  } catch (e) {
    if (e instanceof BerthError) throw new ShipError(e.message);
    throw e;
  }
  const head = git(root, ["rev-parse", "--verify", `${base}^{commit}`]);
  if (!head.ok) throw new ShipError(`cannot read ${base}: ${head.out}`);
  const at = head.out;

  // --- Act: the branch (no checkout), the log, the plan, the ledger; a failure is undone.
  const made = git(root, ["branch", "--no-track", branch, at]);
  if (!made.ok) throw new ShipError(`cannot make ${branch}: ${made.out}`);
  const undoBranch = () => git(root, ["branch", "-D", branch]);

  const small = tasks.length < threshold && o.captain !== true;
  const first = [...tasks].sort((a, b) => (a.ref ?? 0) - (b.ref ?? 0))[0];
  const log: BridgeLog = {
    schema_version: 1,
    sprint,
    branch,
    base: at,
    ship_class: shipClass as ShipClass,
    launched_at: new Date().toISOString(),
    commanding_officer: small
      ? {
          rank: "commander",
          ...(first === undefined ? {} : { task: first.id }),
        }
      : { rank: "captain" },
    active_commanders: [],
    ...((budget ?? charterBudget) === undefined
      ? {}
      : { budget: { shield_usd: (budget ?? charterBudget) as number } }),
  };
  let mirrorError: string | undefined;
  try {
    ({ mirrorError } = writeBridgeLog(root, log, popts));
  } catch (e) {
    removeBridgeLog(root, sprint, popts);
    undoBranch();
    throw new ShipError(`cannot write the bridge log: ${(e as Error).message}`);
  }
  try {
    await moveItem(root, sprint, "start", popts);
  } catch (e) {
    removeBridgeLog(root, sprint, popts);
    undoBranch();
    throw new ShipError(
      `cannot move ${sprint} to doing: ${(e as Error).message}; nothing was launched`,
    );
  }
  const lopts: LedgerOptions = popts;
  try {
    const r = await appendEvent(
      root,
      {
        kind: SHIP_LAUNCH_EVENT,
        actor: "fleetctl",
        data: {
          ship: sprint,
          branch,
          base: at,
          class: shipClass,
          officer: log.commanding_officer.rank,
          ...(o.captain === true ? { captain_flag: true } : {}),
          ...(log.budget === undefined
            ? {}
            : { budget_usd: log.budget.shield_usd }),
        },
      },
      lopts,
    );
    return { log, file, mirrorError, event: r.record.id };
  } catch (e) {
    throw new ShipError(
      `Ship ${sprint} is launched (branch ${branch}, ${file}) but the ledger record was not written: ${(e as Error).message}`,
    );
  }
}

export interface ShipSummary extends BridgeLog {
  /** The Ship's status in the plan, when the plan has it. */
  status?: string;
  /** The branch's commit now, when the branch exists. */
  head?: string;
  /** Set while the Ship is held because StarFleet Command is unreachable (src/route-watch.ts). */
  held?: { since: string; cause: string };
}

function heldFor(root: string, ship: string): Pick<ShipSummary, "held"> {
  const h = heldShipIn(root, ship);
  return h === undefined ? {} : { held: { since: h.since, cause: h.cause } };
}

/** Every launched Ship of the repository containing `repo`, with its plan status and branch head. */
export function listShips(
  repo: string,
  o: PlanOptions = {},
): { ships: ShipSummary[]; problems: string[] } {
  const popts = { platform: o.platform, home: o.home };
  const root = findRepoRoot(repo, o);
  let plan: ReturnType<typeof requirePlan> | undefined;
  try {
    plan = requirePlan(root, o);
  } catch {
    plan = undefined;
  }
  const ships: ShipSummary[] = [];
  const problems: string[] = [];
  for (const id of listLoggedShips(root, popts)) {
    try {
      const log = readBridgeLog(root, id, popts) as BridgeLog;
      const head = git(root, [
        "rev-parse",
        "--verify",
        `refs/heads/${log.branch}`,
      ]);
      ships.push({
        ...log,
        ...(plan?.items.find((i) => i.id === id) === undefined
          ? {}
          : { status: plan.items.find((i) => i.id === id)?.status }),
        ...(head.ok ? { head: head.out } : {}),
        ...heldFor(root, id),
      });
    } catch (e) {
      const m = e as { message: string; problems?: string[] };
      problems.push(
        `${m.message}${m.problems?.length ? `: ${m.problems.join("; ")}` : ""}`,
      );
    }
  }
  return { ships, problems };
}
