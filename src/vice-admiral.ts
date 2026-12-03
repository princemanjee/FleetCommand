// The Vice Admiral monitors (plan task 106): watcher rules, run with no model, that act as the
// Vice Admiral of every Planet and Space Station. They roll readiness up from the Ships, read the
// results of verification on the two machines, and find drift: a Ship branch that has fallen
// behind or would conflict with the default branch, and a task whose dependency went back from
// done. Each change is one ledger record (`vice.ready` for readiness, `vice.finding` for drift
// and gates); the same pass writes nothing when nothing changed. A finding carries a status
// line that the wake rules (src/wake.ts) classify, so only one that needs the Fleet Admiral
// becomes a wake (see `wakeFromRecord`); the rest is recorded and absorbed. Standard library only.
import { defaultBase } from "./berth.ts";
import { branchCommitQuick, defaultBaseQuick } from "./git-refs.ts";
import { runGitHidden } from "./git-run.ts";
import { SHIP_BRANCH_PREFIX } from "./bridge-log.ts";
import {
  appendEvent,
  type LedgerOptions,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { type PlanItem, readPlan, rolledStatus } from "./plan-store.ts";
import { guardSectors, VERIFY_KIND, type Verdict } from "./pr-verify.ts";
import { isSectorName } from "./sector-names.ts";

export const VICE_READY_KIND = "vice.ready";
export const VICE_FINDING_KIND = "vice.finding";
export const VICE_ACTOR = "vice-admiral";

export type GateResult = Verdict | "no-result";

export interface ShipDrift {
  /** The default branch the Ship is compared with. */
  base: string;
  /** Commits on the default branch that the Ship branch lacks. */
  behind: number;
  /** A tree merge of the default branch into the Ship branch would conflict. */
  conflicts: boolean;
}

export interface HealthItem {
  id: string;
  level: "epic" | "feature" | "sprint";
  /** Planet, Space Station or Ship. */
  rank: "planet" | "space-station" | "ship";
  title: string;
  status: string;
  /** A Ship is ready once landed (done); a Space Station once all its Ships are; a Planet once all its Space Stations are. */
  ready: boolean;
  /** Ships only: the latest verification result of each machine for the branch head. */
  gate?: Record<string, GateResult>;
  /** Ships only, for a launched Ship that has not landed. */
  drift?: ShipDrift;
}

export interface Finding {
  /** Stable across passes; the same problem is recorded once. */
  key: string;
  item: string;
  kind: "conflict" | "behind" | "verify-failed" | "dependency-regressed";
  /** The status line the wake rules classify. */
  state: "needs-decision" | "working" | "note";
  line: string;
}

export interface Health {
  items: HealthItem[];
  findings: Finding[];
  /** Every Target in the plan and how many of them the plan store says are done. */
  targets: { total: number; done: number };
}

export interface ViceOptions extends LedgerOptions {}

const git = runGitHidden;

/** The commit a branch name is at: read from disk, with git only when the files cannot say. */
function commitOf(root: string, branch: string): string | undefined {
  const quick = branchCommitQuick(root, branch);
  if (quick !== null) return quick;
  const r = git(root, ["rev-parse", "--verify", `${branch}^{commit}`]);
  return r.code === 0 ? r.out : undefined;
}

/** Drift is a function of the two commits, so it is worked out again only when one moves. */
const driftCache = new Map<
  string,
  { head: string; def: string; drift: ShipDrift }
>();

const rankOf = (l: string): HealthItem["rank"] =>
  l === "epic" ? "planet" : l === "feature" ? "space-station" : "ship";

/** The latest verdict of each machine for the head commit of one Ship's branch. */
function gateOf(
  root: string,
  ship: string,
  head: string | undefined,
  o: ViceOptions,
): Record<string, GateResult> {
  const gate: Record<string, GateResult> = {};
  for (const s of guardSectors(o)) gate[s] = "no-result";
  if (head === undefined) return gate;
  for (const rec of readLedger(ledgerPath(root, o)).records) {
    const d = rec.data;
    if (rec.kind !== VERIFY_KIND || d?.item !== ship || d.head !== head)
      continue;
    if (
      isSectorName(d.sector) &&
      d.sector in gate &&
      (d.result === "pass" ||
        d.result === "fail" ||
        d.result === "not-run" ||
        d.result === "running")
    )
      gate[d.sector] = d.result;
  }
  return gate;
}

function driftOf(root: string, branch: string): ShipDrift | undefined {
  let base: string;
  try {
    base = defaultBaseQuick(root) ?? defaultBase(root);
  } catch {
    return undefined;
  }
  const head = commitOf(root, branch);
  const def = commitOf(root, base);
  if (head === undefined || def === undefined) return undefined;
  const key = `${root}|${branch}`;
  const known = driftCache.get(key);
  if (known !== undefined && known.head === head && known.def === def)
    return known.drift;
  const behind = git(root, ["rev-list", "--count", `${head}..${def}`]);
  const merge = git(root, [
    "merge-tree",
    "--write-tree",
    "--name-only",
    head,
    def,
  ]);
  const drift: ShipDrift = {
    base,
    behind: Number(behind.out) || 0,
    // Exit 1 is a conflict; any other failure is not evidence of one.
    conflicts: merge.code === 1,
  };
  driftCache.set(key, { head, def, drift });
  return drift;
}

/** Readiness, gate state, drift and findings for every Planet, Space Station and Ship. Reads only. */
export function computeHealth(root: string, o: ViceOptions = {}): Health {
  const plan = readPlan(root, o);
  if (plan === undefined)
    return { items: [], findings: [], targets: { total: 0, done: 0 } };
  const kids = (id: string): PlanItem[] =>
    plan.items.filter((i) => i.parent === id);
  const readyMemo = new Map<string, boolean>();
  const readyOf = (i: PlanItem): boolean => {
    const known = readyMemo.get(i.id);
    if (known !== undefined) return known;
    const c = kids(i.id).filter((k) =>
      i.level === "epic" ? k.level === "feature" : k.level === "sprint",
    );
    const r =
      i.level === "sprint"
        ? i.status === "done"
        : c.length > 0 && c.every(readyOf);
    readyMemo.set(i.id, r);
    return r;
  };
  const items: HealthItem[] = [];
  const findings: Finding[] = [];
  for (const i of plan.items) {
    if (i.level !== "epic" && i.level !== "feature" && i.level !== "sprint")
      continue;
    const h: HealthItem = {
      id: i.id,
      level: i.level,
      rank: rankOf(i.level),
      title: i.title,
      status: rolledStatus(plan, i),
      ready: readyOf(i),
    };
    if (i.level === "sprint") {
      const branch = `${SHIP_BRANCH_PREFIX}${i.id}`;
      const head = commitOf(root, branch);
      if (head !== undefined) {
        h.gate = gateOf(root, i.id, head, o);
        if (i.status !== "done") {
          const d = driftOf(root, branch);
          if (d !== undefined) {
            h.drift = d;
            if (d.conflicts)
              findings.push({
                key: `conflict:${i.id}`,
                item: i.id,
                kind: "conflict",
                state: "needs-decision",
                line: `Ship ${i.id} would conflict with ${d.base}; it needs a call on how to resolve it`,
              });
            else if (d.behind > 0)
              findings.push({
                key: `behind:${i.id}`,
                item: i.id,
                kind: "behind",
                state: "working",
                line: `Ship ${i.id} is ${d.behind} commit(s) behind ${d.base}`,
              });
          }
          for (const s of Object.keys(h.gate))
            if (h.gate[s] === "fail")
              findings.push({
                key: `verify-failed:${i.id}:${s}`,
                item: i.id,
                kind: "verify-failed",
                state: "note",
                line: `Ship ${i.id} failed verification on ${s}`,
              });
        }
      }
    }
    items.push(h);
  }
  const done = new Set(
    plan.items.filter((i) => i.status === "done").map((i) => i.id),
  );
  for (const t of plan.items) {
    if (t.level !== "task") continue;
    if (t.status !== "doing" && t.status !== "review" && t.status !== "done")
      continue;
    for (const dep of t.after ?? [])
      if (!done.has(dep))
        findings.push({
          key: `dependency-regressed:${t.id}:${dep}`,
          item: t.id,
          kind: "dependency-regressed",
          state: "needs-decision",
          line: `Task ${t.id} is ${t.status} but its dependency ${dep} is no longer done`,
        });
  }
  const targets = plan.items.filter((i) => i.level === "item");
  return {
    items,
    findings,
    targets: {
      total: targets.length,
      done: targets.filter((i) => i.status === "done").length,
    },
  };
}

export interface MonitorResult {
  ready: { id: string; ready: boolean }[];
  opened: Finding[];
  cleared: string[];
}

/**
 * One monitoring pass over a spacedock: compute the health and write only what changed since the
 * last pass, so a pass over an unchanged fleet appends nothing.
 */
export async function monitorSpacedock(
  root: string,
  o: ViceOptions = {},
): Promise<MonitorResult> {
  const health = computeHealth(root, o);
  const result: MonitorResult = { ready: [], opened: [], cleared: [] };
  const file = ledgerPath(root, o);
  const lastReady = new Map<string, boolean>();
  const openFindings = new Set<string>();
  for (const r of readLedger(file).records) {
    if (r.kind === VICE_READY_KIND && typeof r.data?.id === "string")
      lastReady.set(r.data.id, r.data.ready === true);
    else if (r.kind === VICE_FINDING_KIND && typeof r.data?.key === "string") {
      if (r.data.status === "open") openFindings.add(r.data.key);
      else openFindings.delete(r.data.key);
    }
  }
  for (const h of health.items) {
    // A first sight of a not-ready item is the default; only a change is written.
    if ((lastReady.get(h.id) ?? false) === h.ready) continue;
    await appendEvent(
      root,
      {
        kind: VICE_READY_KIND,
        actor: VICE_ACTOR,
        data: { id: h.id, rank: h.rank, ready: h.ready },
      },
      o,
    );
    result.ready.push({ id: h.id, ready: h.ready });
  }
  const current = new Set(health.findings.map((f) => f.key));
  for (const f of health.findings) {
    if (openFindings.has(f.key)) continue;
    await appendEvent(
      root,
      {
        kind: VICE_FINDING_KIND,
        actor: VICE_ACTOR,
        data: {
          key: f.key,
          item: f.item,
          finding: f.kind,
          state: f.state,
          line: f.line,
          status: "open",
        },
      },
      o,
    );
    result.opened.push(f);
  }
  for (const key of openFindings) {
    if (current.has(key)) continue;
    await appendEvent(
      root,
      {
        kind: VICE_FINDING_KIND,
        actor: VICE_ACTOR,
        data: {
          key,
          state: "resolved",
          line: `${key} no longer applies`,
          status: "resolved",
        },
      },
      o,
    );
    result.cleared.push(key);
  }
  return result;
}
