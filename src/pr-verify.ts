// Pull request verification on the two machines and approved merge (plan tasks 62 and 98).
// Nothing runs on GitHub and nothing is read from it: the watcher runs the check command
// from the charter (`verify.check`) on the pull request's head commit on Windows and on macOS
// with the two-Sector runner (src/verify-sectors.ts) and writes one `pr.verify` record for
// each machine to the ledger (`pass`, `fail` or `not-run`; a machine that cannot be reached
// is never a pass). `fleetctl pr approve` submits the Fleet Admiral's approving review through
// the forge's review interface (`gh pr review --approve`) and records `pr.approve`.
// `fleetctl pr merge` merges only when the ledger holds a pass on both machines for the head
// commit and an approval for the pull request, then records `pr.merge` and wakes the First Mate.
// Standard library only; every path goes through ./paths.ts. No model is used anywhere here.
import { spawnSync } from "node:child_process";
import { readRefQuick } from "./git-refs.ts";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { BERTH_BRANCH_PREFIX, SHIP_BRANCH_PREFIX } from "./berth.ts";
import { CharterError, loadCharter, type MergePolicy } from "./charter.ts";
import { getFleetHome } from "./fleet-home.ts";
import { approvePullRequest, ForgeError, runGh } from "./forge.ts";
import { appendEvent, ledgerPath, readLedger } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import {
  article,
  findItem,
  findRepoRoot,
  type PlanItem,
  PlanError,
  requirePlan,
  readPlan,
  type TaskVerification,
  updatePlan,
  VERIFICATION_STATES,
} from "./plan-store.ts";
import {
  type Config,
  type ConfigSource,
  configFor,
  type Exec,
  loadConfigSource,
  type RunResult,
  type Sector,
  remoteArgv,
  runLocal,
} from "./verify-sectors.ts";
import { readFleetSettings } from "./fleet-home.ts";
import {
  DEFAULT_PAIRED_SECTORS,
  isSectorName,
  localSectorName,
  pairedSectors,
} from "./sector-names.ts";
import { enqueueWake, wakeQueuePaths } from "./wake-queue.ts";

export const VERIFY_KIND = "pr.verify";
export const APPROVE_KIND = "pr.approve";
export const MERGE_KIND = "pr.merge";
/** The default paired Sectors (ADR 0003); `guardSectors` gives the fleet's own list. */
export const SECTORS: Sector[] = [...DEFAULT_PAIRED_SECTORS];

/** This fleet's settings, or null when its home has none or cannot be read. */
function settingsOf(o: PrOptions & { fleetHome?: string }) {
  try {
    return readFleetSettings(
      o.fleetHome ?? getFleetHome({ platform: o.platform, home: o.home }),
    );
  } catch {
    return null;
  }
}

/** The Sectors the merge guard needs a pass from: the fleet setting `paired_sectors` (ADR 0003). */
export function guardSectors(
  o: PrOptions & { fleetHome?: string } = {},
): Sector[] {
  return pairedSectors(settingsOf(o));
}

/** This machine's Sector name (ADR 0003). */
export function hereSector(o: PrOptions & { fleetHome?: string } = {}): Sector {
  return localSectorName({
    platform: o.platform ?? process.platform,
    settings: settingsOf(o),
  });
}

export type Verdict = "pass" | "fail" | "not-run" | "running";

function isVerdict(v: unknown): v is Verdict {
  return (
    typeof v === "string" &&
    (VERIFICATION_STATES as readonly string[]).includes(v)
  );
}

export class PrVerifyError extends Error {}

export interface PrOptions {
  platform?: Platform;
  home?: string;
  /** Run programs (git, the check steps, `hc`); tests pass a stub. Default: spawn. */
  exec?: Exec;
  /** The GitHub command line, as for `fleetctl pr create`. */
  gh?: string;
}

/** The branch a plan item's pull request comes from. */
export function branchOf(item: PlanItem): string {
  if (item.level === "task") return `${BERTH_BRANCH_PREFIX}${item.id}`;
  if (item.level === "sprint") return `${SHIP_BRANCH_PREFIX}${item.id}`;
  throw new PrVerifyError(
    `${item.id} is ${article(item.level)} ${item.level}, not a task or Ship`,
  );
}

function git(cwd: string, args: string[]) {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  return {
    ok: r.status === 0,
    out: (r.stdout ?? "").trim(),
    err: (r.stderr ?? "").trim() || (r.error?.message ?? ""),
  };
}

/** The commit the item's branch is at: the pull request's head commit. */
export function headCommit(root: string, item: PlanItem): string {
  const branch = branchOf(item);
  // Read from the ref files: this runs for every task on each verification sync.
  const quick = readRefQuick(root, `refs/heads/${branch}`);
  if (typeof quick === "string") return quick;
  if (quick === undefined)
    throw new PrVerifyError(`the branch ${branch} does not exist`);
  const r = git(root, [
    "rev-parse",
    "--verify",
    `refs/heads/${branch}^{commit}`,
  ]);
  if (!r.ok) throw new PrVerifyError(`the branch ${branch} does not exist`);
  return r.out;
}

// ---------------------------------------------------------------------------
// What the ledger holds

export interface VerifyFacts {
  /** The latest verdict for each machine for one head commit. */
  verdicts: Partial<Record<Sector, Verdict>>;
  approved: boolean;
  /** True once a `pr.merge` record exists for this pull request. */
  merged?: boolean;
}

/** Latest `pr.verify` verdicts for a pull request's head commit and whether it is approved. */
export function readFacts(
  root: string,
  pr: string,
  head: string,
  o: PrOptions = {},
): VerifyFacts {
  const facts: VerifyFacts = { verdicts: {}, approved: false, merged: false };
  const file = ledgerPath(root, o);
  if (!existsSync(file)) return facts;
  for (const rec of readLedger(file).records) {
    const d = rec.data;
    if (d === undefined || d.pr !== pr) continue;
    if (rec.kind === APPROVE_KIND) facts.approved = true;
    else if (rec.kind === MERGE_KIND) facts.merged = true;
    else if (
      rec.kind === VERIFY_KIND &&
      d.head === head &&
      isSectorName(d.sector) &&
      isVerdict(d.result)
    )
      facts.verdicts[d.sector] = d.result;
  }
  return facts;
}

/**
 * Latest verification result per task (and Ship) from the watcher's ledger records.
 * Nothing is read from GitHub: only `.fleet/ledger/events.jsonl` and the local branch tips.
 */
export function readTaskVerifications(
  root: string,
  o: PrOptions = {},
): Map<string, TaskVerification> {
  const out = new Map<string, TaskVerification>();
  const plan = readPlan(root, o);
  if (plan === undefined) return out;
  const file = ledgerPath(root, o);
  if (!existsSync(file)) return out;
  const byId = new Map<string, PlanItem>();
  const branchHeads = new Map<string, string | undefined>();
  for (const item of plan.items) {
    if (item.level !== "task" && item.level !== "sprint") continue;
    byId.set(item.id, item);
    try {
      branchHeads.set(item.id, headCommit(root, item));
    } catch {
      branchHeads.set(item.id, undefined);
    }
  }
  for (const rec of readLedger(file).records) {
    if (rec.kind !== VERIFY_KIND) continue;
    const d = rec.data;
    if (
      d === undefined ||
      typeof d.item !== "string" ||
      !isSectorName(d.sector) ||
      !isVerdict(d.result)
    )
      continue;
    const item = byId.get(d.item);
    if (item === undefined) continue;
    const currentHead = branchHeads.get(item.id);
    const recHead =
      typeof d.head === "string" && d.head !== "" ? d.head : undefined;
    if (currentHead !== undefined && recHead !== currentHead) continue;
    let cur = out.get(item.id);
    if (
      currentHead === undefined &&
      cur !== undefined &&
      recHead !== undefined &&
      cur.head !== undefined &&
      cur.head !== recHead
    ) {
      cur = { head: recHead };
    }
    const next: TaskVerification = {
      ...(cur ?? {}),
      ...(recHead !== undefined ? { head: recHead } : {}),
      [d.sector]: d.result,
      updated_at: rec.ts,
    };
    out.set(item.id, next);
  }
  return out;
}

/**
 * Store the latest verification result from the ledger onto each task (and Ship) in `plan.json`.
 * Returns the ids whose stored `verification` changed; writes nothing when up to date.
 */
export async function syncTaskVerifications(
  root: string,
  o: PrOptions = {},
): Promise<string[]> {
  if (readPlan(root, o) === undefined) return [];
  const latest = readTaskVerifications(root, o);
  return updatePlan(root, o, (current) => {
    if (current === undefined) return { plan: undefined, result: [] };
    const changed: string[] = [];
    const items = current.items.map((item) => {
      const v = latest.get(item.id);
      if (v !== undefined) {
        if (JSON.stringify(item.verification) === JSON.stringify(v))
          return item;
        changed.push(item.id);
        return { ...item, verification: v };
      }
      if (
        item.verification !== undefined &&
        (item.level === "task" || item.level === "sprint") &&
        item.verification.head !== undefined
      ) {
        let currentHead: string | undefined;
        try {
          currentHead = headCommit(root, item);
        } catch {
          currentHead = undefined;
        }
        if (
          currentHead !== undefined &&
          item.verification.head !== currentHead
        ) {
          changed.push(item.id);
          const { verification: _drop, ...rest } = item;
          return rest;
        }
      }
      return item;
    });
    return {
      plan: changed.length === 0 ? undefined : { ...current, items },
      result: changed,
    };
  });
}

/** Why a merge is refused, or undefined when the ledger allows it. */
export function mergeRefusal(
  facts: VerifyFacts,
  sectors: Sector[] = SECTORS,
): string | undefined {
  if (facts.merged === true) return "this pull request is already merged";
  const missing = sectors.filter((s) => facts.verdicts[s] !== "pass");
  if (missing.length > 0)
    return `no recorded pass for the head commit on ${missing
      .map((s) => `${s} (${facts.verdicts[s] ?? "no result"})`)
      .join(" and ")}`;
  if (!facts.approved) return "no approval is recorded for this pull request";
  return undefined;
}

// ---------------------------------------------------------------------------
// Verification

const realExec: Exec = (cmd, args, opts) =>
  new Promise((done) => {
    const r = spawnSync(cmd, args, {
      cwd: opts?.cwd,
      encoding: "utf8",
      windowsHide: true,
    });
    if (r.error) done({ code: 127, output: `${r.error.message}\n` });
    else
      done({
        code: r.status ?? 1,
        output: `${r.stdout ?? ""}${r.stderr ?? ""}`,
      });
  });

/** The steps of the charter's check command, or the runner's own when the charter has none. */
export function checkSteps(
  root: string,
  o: PrOptions = {},
): string[] | undefined {
  const { charter } = loadCharter(root, { platform: o.platform, home: o.home });
  const check = charter.verify.check;
  return check === undefined
    ? undefined
    : check.split("&&").map((s) => s.trim());
}

export interface SectorOutcome {
  sector: Sector;
  result: Verdict;
  detail: string;
}

const tail = (s: string): string =>
  s.trim().split(/\r?\n/).slice(-5).join("\n").slice(-600);

/**
 * Run the check on `head` on every paired Sector (ADR 0003): here when this machine is one of
 * them, through herdr-core on each other one. Never throws for a failed machine. The outcomes
 * come in the order of the fleet's `paired_sectors`.
 */
export async function runBothSectors(
  root: string,
  head: string,
  steps: string[],
  o: PrOptions & {
    fleetHome?: string;
    config?: ConfigSource | null;
    onStart?: (sector: Sector) => void | Promise<void>;
  } = {},
): Promise<SectorOutcome[]> {
  const exec = o.exec ?? realExec;
  const platform = o.platform ?? (process.platform as Platform);
  const sectors = guardSectors(o);
  const local = hereSector(o);
  const remotes = sectors.filter((s) => s !== local);

  let source: ConfigSource | null = o.config ?? null;
  let sourceError = "";
  if (o.config === undefined) {
    try {
      source = loadConfigSource([], (p) => {
        const f = joinPath({ platform }, root, p);
        return existsSync(f) ? readFileSync(f, "utf8") : null;
      });
    } catch (e) {
      source = null;
      sourceError = (e as Error).message;
    }
  }

  const localRun = async (): Promise<SectorOutcome> => {
    const dir = joinPath(
      { platform },
      o.fleetHome ?? getFleetHome({ platform, home: o.home }),
      "verify",
      `${head.slice(0, 12)}`,
    );
    try {
      mkdirSync(joinPath({ platform }, dir, ".."), { recursive: true });
      const add = await exec(
        "git",
        ["worktree", "add", "--detach", dir, head],
        {
          cwd: root,
        },
      );
      if (add.code !== 0)
        return { sector: local, result: "not-run", detail: tail(add.output) };
      let r: RunResult;
      try {
        await o.onStart?.(local);
        r = await runLocal(exec, dir, steps);
      } finally {
        await exec("git", ["worktree", "remove", "--force", dir], {
          cwd: root,
        });
        rmSync(dir, { recursive: true, force: true });
        await exec("git", ["worktree", "prune"], { cwd: root });
      }
      return {
        sector: local,
        result: r.code === 0 ? "pass" : "fail",
        detail: tail(r.output),
      };
    } catch (e) {
      return { sector: local, result: "not-run", detail: (e as Error).message };
    }
  };

  const remoteRun = async (remote: Sector): Promise<SectorOutcome> => {
    let c: Config;
    try {
      if (source === null) throw new Error(sourceError);
      c = configFor(source, remote, remotes);
    } catch (e) {
      return {
        sector: remote,
        result: "not-run",
        detail: (e as Error).message,
      };
    }
    // A probe first: a machine that cannot be reached is "not run", not a failed check.
    const probe = await exec("hc", [
      "exec",
      "--on",
      c.machine,
      "--timeout",
      "60",
      "--",
      "git",
      "--version",
    ]);
    if (probe.code !== 0)
      return {
        sector: remote,
        result: "not-run",
        detail: `the ${remote} machine could not be reached: ${tail(probe.output)}`,
      };
    const { cmd, args } = remoteArgv(remote, c, [
      "git fetch --quiet origin",
      `git checkout --quiet --detach ${head}`,
      ...steps,
    ]);
    await o.onStart?.(remote);
    const r = await exec(cmd, args);
    if (r.code === 127 || r.code === 124)
      return { sector: remote, result: "not-run", detail: tail(r.output) };
    return {
      sector: remote,
      result: r.code === 0 ? "pass" : "fail",
      detail: tail(r.output),
    };
  };

  return Promise.all(
    sectors.map((s) => (s === local ? localRun() : remoteRun(s))),
  );
}

export interface VerifyResult {
  item: string;
  pr: string;
  head: string;
  outcomes: SectorOutcome[];
  skipped?: string;
}

/**
 * Verify one item's pull request on its head commit and write one record for each machine.
 * A machine that already holds a pass or fail for this head is left alone; one that was
 * not run is tried again, and a repeated "not run" is not written twice.
 */
export async function verifyItem(
  root: string,
  item: PlanItem,
  o: PrOptions & {
    fleetHome?: string;
    config?: ConfigSource | null;
    steps?: string[];
  } = {},
): Promise<VerifyResult> {
  const pr = item.pr;
  if (pr === undefined)
    throw new PrVerifyError(
      `${item.id} has no pull request; run fleetctl pr create first`,
    );
  const head = headCommit(root, item);
  const steps = o.steps ?? checkSteps(root, o);
  if (steps === undefined)
    return {
      item: item.id,
      pr,
      head,
      outcomes: [],
      skipped: "the charter has no verify.check",
    };
  const before = readFacts(root, pr, head, o);
  if (
    guardSectors(o).every(
      (s) => before.verdicts[s] === "pass" || before.verdicts[s] === "fail",
    )
  ) {
    await syncTaskVerifications(root, o);
    return {
      item: item.id,
      pr,
      head,
      outcomes: [],
      skipped: "already verified",
    };
  }
  const started = new Set<Sector>();
  const outcomes = await runBothSectors(root, head, steps, {
    ...o,
    onStart: async (sector) => {
      const prev = before.verdicts[sector];
      if (prev === "pass" || prev === "fail") return;
      started.add(sector);
      await appendEvent(
        root,
        {
          kind: VERIFY_KIND,
          actor: "watcher",
          data: {
            pr,
            item: item.id,
            head,
            sector,
            result: "running",
            detail: "",
          },
        },
        { platform: o.platform, home: o.home },
      );
      await syncTaskVerifications(root, o);
    },
  });
  for (const out of outcomes) {
    const prev = before.verdicts[out.sector];
    if (prev === "pass" || prev === "fail") continue;
    if (
      prev === "not-run" &&
      out.result === "not-run" &&
      !started.has(out.sector)
    )
      continue;
    await appendEvent(
      root,
      {
        kind: VERIFY_KIND,
        actor: "watcher",
        data: {
          pr,
          item: item.id,
          head,
          sector: out.sector,
          result: out.result,
          detail: out.detail,
        },
      },
      { platform: o.platform, home: o.home },
    );
  }
  await syncTaskVerifications(root, o);
  return { item: item.id, pr, head, outcomes };
}

/** The items with an open pull request: a task or Ship with a `pr` that is not done. */
export function itemsWithPullRequests(
  root: string,
  o: PrOptions = {},
): PlanItem[] {
  const plan = readPlan(root, o);
  if (plan === undefined) return [];
  return plan.items.filter(
    (i) =>
      i.pr !== undefined &&
      i.status !== "done" &&
      (i.level === "task" || i.level === "sprint"),
  );
}

/** Verify every open pull request of one spacedock. Does nothing without a charter check command. */
export async function verifySpacedock(
  root: string,
  o: PrOptions & { fleetHome?: string; log?: (line: string) => void } = {},
): Promise<VerifyResult[]> {
  let steps: string[] | undefined;
  try {
    steps = checkSteps(root, o);
  } catch {
    return [];
  }
  if (steps === undefined) return [];
  const results: VerifyResult[] = [];
  for (const item of itemsWithPullRequests(root, o)) {
    try {
      const r = await verifyItem(root, item, { ...o, steps });
      if (r.skipped === undefined) results.push(r);
    } catch (e) {
      o.log?.(`pull request ${item.id}: ${(e as Error).message}`);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Approval and merge

function resolveItem(
  root: string,
  t: { task?: string; ship?: string },
  o: PrOptions,
): PlanItem {
  if ((t.task === undefined) === (t.ship === undefined))
    throw new PrVerifyError("give exactly one of --task <id> and --ship <id>");
  const item = findItem(requirePlan(root, o), (t.task ?? t.ship) as string);
  if (t.task !== undefined && item.level !== "task")
    throw new PrVerifyError(
      `${item.id} is ${article(item.level)} ${item.level}, not a task`,
    );
  if (t.ship !== undefined && item.level !== "sprint")
    throw new PrVerifyError(
      `${item.id} is ${article(item.level)} ${item.level}, not a Ship`,
    );
  if (item.pr === undefined)
    throw new PrVerifyError(
      `${item.id} has no pull request; run fleetctl pr create first`,
    );
  return item;
}

/**
 * Submit the Fleet Admiral's approving review through the forge's review interface and record
 * `pr.approve` in the ledger.
 */
export async function approveItem(
  t: { task?: string; ship?: string; root?: string; body?: string },
  o: PrOptions = {},
): Promise<{ item: string; pr: string; head: string | null }> {
  const root = findRepoRoot(t.root ?? ".", o);
  const item = resolveItem(root, t, o);
  const pr = item.pr as string;
  let head: string | null = null;
  try {
    head = headCommit(root, item);
  } catch {
    head = null;
  }
  approvePullRequest({
    root,
    pr,
    body: t.body,
    platform: o.platform,
    gh: o.gh,
  });
  const body = t.body?.trim();
  await appendEvent(
    root,
    {
      kind: APPROVE_KIND,
      actor: "fleet-admiral",
      data: {
        pr,
        item: item.id,
        ...(head === null ? {} : { head }),
        ...(body !== undefined && body !== "" ? { body } : {}),
      },
    },
    { platform: o.platform, home: o.home },
  );
  return { item: item.id, pr, head };
}

const MERGE_FLAG: Record<MergePolicy, string> = {
  "fast-forward": "--rebase",
  squash: "--squash",
  "merge-commit": "--merge",
  "pull-request": "--merge",
};

/** Merge an item's pull request when the ledger allows it; record the result and wake the First Mate. */
export async function mergeItem(
  t: { task?: string; ship?: string; root?: string },
  o: PrOptions = {},
): Promise<{ item: string; pr: string; head: string }> {
  const root = findRepoRoot(t.root ?? ".", o);
  const item = resolveItem(root, t, o);
  const pr = item.pr as string;
  const head = headCommit(root, item);
  const refusal = mergeRefusal(readFacts(root, pr, head, o), guardSectors(o));
  if (refusal !== undefined)
    throw new PrVerifyError(`refusing to merge ${pr}: ${refusal}`);
  const { charter } = loadCharter(root, { platform: o.platform, home: o.home });
  const r = runGh(
    root,
    [
      "pr",
      "merge",
      pr,
      MERGE_FLAG[charter.merge.policy],
      "--match-head-commit",
      head,
    ],
    { platform: o.platform, gh: o.gh },
  );
  if (r.status !== 0)
    throw new PrVerifyError(
      `gh pr merge failed: ${r.text || `exit ${r.status}`}`,
    );
  const { record } = await appendEvent(
    root,
    { kind: MERGE_KIND, actor: "fleetctl", data: { pr, item: item.id, head } },
    { platform: o.platform, home: o.home },
  );
  enqueueWake(
    wakeQueuePaths(getFleetHome({ platform: o.platform, home: o.home })),
    {
      id: record.id,
      ts: record.ts,
      spacedock: root,
      actor: "fleetctl",
      state: "done",
      line: `merged the pull request for ${item.id}: ${pr}`,
      reason: "terminal-verb",
    },
  );
  return { item: item.id, pr, head };
}

export const PR_VERIFY_USAGE = `Usage: fleetctl pr verify (--task <id> | --ship <id>) [--root <path>]
       fleetctl pr approve (--task <id> | --ship <id>) [--body <text>] [--root <path>]
       fleetctl pr merge (--task <id> | --ship <id>) [--root <path>]`;

function parseTarget(rest: string[]): {
  task?: string;
  ship?: string;
  root?: string;
  body?: string;
} {
  const t: Record<string, string> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (!a.startsWith("--") || !["task", "ship", "root", "body"].includes(name))
      throw new PrVerifyError(`unexpected argument ${a}`);
    let value: string;
    if (eq !== -1) value = a.slice(eq + 1);
    else {
      const next = rest[i + 1];
      if (next === undefined)
        throw new PrVerifyError(`--${name} needs a value`);
      value = next;
      i++;
    }
    if (name in t) throw new PrVerifyError(`--${name} given twice`);
    t[name] = value;
  }
  return t;
}

/** `pr verify`, `pr approve` and `pr merge`; returns the exit code. */
export async function runPrVerifyCommand(
  sub: string,
  args: string[],
  o: PrOptions & { out: (line: string) => void; err: (line: string) => void },
): Promise<number> {
  try {
    const t = parseTarget(args);
    if (t.body !== undefined && sub !== "approve")
      throw new PrVerifyError("unexpected argument --body");
    if (sub === "approve") {
      const r = await approveItem(t, o);
      o.out(`approved ${r.pr}`);
    } else if (sub === "merge") {
      const r = await mergeItem(t, o);
      o.out(`merged ${r.pr} at ${r.head}`);
    } else {
      const root = findRepoRoot(t.root ?? ".", o);
      const item = resolveItem(root, t, o);
      const r = await verifyItem(root, item, o);
      if (r.skipped !== undefined) o.out(`${r.pr}: ${r.skipped}`);
      for (const x of r.outcomes) o.out(`${x.sector}: ${x.result}`);
    }
    return 0;
  } catch (e) {
    if (
      e instanceof PrVerifyError ||
      e instanceof CharterError ||
      e instanceof ForgeError ||
      e instanceof PlanError
    ) {
      o.err(`fleetctl pr ${sub}: ${e.message}`);
      return 1;
    }
    throw e;
  }
}
