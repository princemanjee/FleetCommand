// A build Task is done on neither a test that never failed nor its builder's own try (task P32.SS1.SH2.T53). Two rules,
// held for a Task dispatched with `proof_rules` (src/dispatch.ts); one dispatched before is judged as it was.
//
//   * Every test the branch adds fails on the default branch without the work (`newTestsOnMain`, src/proof.ts).
//     `report done` and `task accept` refuse while one passes there too.
//   * Every try-it step has a pass on the head commit by an agent other than the Task's builder, or that agent's reason
//     why it cannot be tried on real data: `fleetctl proof tried`. `task accept` refuses without it.
//
// No flag passes them over; the owner's own override does. A try is kept in this machine's ledger, and on the Task in
// the plan, which travels to the machine that accepts.

import { agentCaller, type CallerIo, leadCaller } from "./agent-guard.ts";
import { BERTH_BRANCH_PREFIX, BERTH_PREFIX, fetchBase } from "./berth.ts";
import { branchHead } from "./branch-head.ts";
import { COMMANDER_ENV } from "./command-guard-hook.ts";
import { lastDispatch } from "./empty-done.ts";
import { appendEvent, type LedgerRecord } from "./ledger.ts";
import { planHolder, type RightsIo } from "./plan-rights.ts";
import {
  findItem,
  type Plan,
  type PlanItem,
  readPlan,
  updatePlan,
} from "./plan-store.ts";
import { judgedSteps, ProofError } from "./proof.ts";
import { proofRecordOf } from "./proof-record.ts";
import { resolveSpacedock } from "./report.ts";
import { redactSecrets } from "./secrets-check.ts";

export const TRIED_EVENT = "task.tried";
/** `detail` of a Task: what other agents saw when they tried its steps, on the commit tried last. */
const TRIED_KEY = "tried";
const MAX_SEEN = 200;

export const TRIED_USAGE =
  'Usage: fleetctl proof tried <task> --step <n> --result pass|fail|cannot --on <machine> "<what was seen, or why it cannot be tried on real data>"';

const RESULTS = ["pass", "fail", "cannot"] as const;

interface Try {
  at: string;
  step: number;
  result: (typeof RESULTS)[number];
  by: string;
  on: string;
  commit: string;
  seen: string;
  /** The builder's own, which counts for nothing. */
  builder?: true;
}

export interface TriedIo extends RightsIo, CallerIo {
  out: (line: string) => void;
}

/** Whether the Task is held to the two rules: its own dispatch says so, or that of the Task whose merge carries it. */
export function underRules(
  records: readonly LedgerRecord[],
  plan: Plan | undefined,
  task: string,
): boolean {
  const carrier = plan?.items.find((i) => i.id === task)?.lands_with;
  return [task, carrier].some(
    (id) =>
      id !== undefined &&
      lastDispatch(records, id)?.data?.proof_rules !== undefined,
  );
}

function triesOnPlan(item: PlanItem | undefined): Try[] {
  try {
    const v = JSON.parse(String(item?.detail?.[TRIED_KEY] ?? "[]")) as unknown;
    return Array.isArray(v) ? (v as Try[]) : [];
  } catch {
    return [];
  }
}

/** What the tries of a Task leave wanting on `head`, and what an accept says of the steps nobody could try. */
export function triedFaults(
  records: readonly LedgerRecord[],
  item: PlanItem,
  head: string,
): { missing: number[]; notes: string[] } {
  const all = [
    ...triesOnPlan(item),
    ...records
      .filter((r) => r.kind === TRIED_EVENT && r.data?.task === item.id)
      .map((r) => r.data as unknown as Try),
  ]
    .filter((t) => t.commit === head && t.builder !== true)
    .sort((a, b) => a.at.localeCompare(b.at));
  const missing: number[] = [];
  const notes: string[] = [];
  for (const { step } of judgedSteps(item)) {
    const last = all.filter((t) => t.step === step).at(-1);
    if (last === undefined || last.result === "fail") missing.push(step);
    else if (last.result === "cannot")
      notes.push(
        `step ${step} was not tried on real data, says the ${last.by}: ${last.seen}`,
      );
  }
  return { missing, notes };
}

/** Who runs this, from the terminal it runs in, and the item that agent holds. */
async function caller(o: TriedIo): Promise<{ name: string; item?: string }> {
  const h = await planHolder(o);
  if (h?.item !== undefined)
    return { name: `${h.rank} of ${h.item}`, item: h.item };
  const lead = h === undefined ? await leadCaller(o) : undefined;
  if (lead !== undefined && lead !== "unknown") return { name: lead };
  const agent = await agentCaller(o);
  throw new ProofError(
    `a try is recorded under the name of the agent that made it, and this terminal does not name one${agent === undefined ? "" : ` (${agent.why})`}`,
  );
}

/** `fleetctl proof tried ...`: keep what one step showed on the head of the Task's branch. */
export async function recordTried(args: string[], o: TriedIo): Promise<number> {
  const flags = new Map<string, string>();
  const words: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const m = /^--(step|result|on)(?:=([\s\S]*))?$/.exec(args[i] as string);
    if (m !== null) flags.set(m[1] as string, m[2] ?? args[++i] ?? "");
    else if ((args[i] as string).startsWith("--"))
      throw new ProofError(TRIED_USAGE);
    else words.push(args[i] as string);
  }
  const [task, seen] = words;
  const step = Number(flags.get("step"));
  const result = RESULTS.find((r) => r === flags.get("result"));
  const on = flags.get("on")?.trim() ?? "";
  if (
    words.length !== 2 ||
    task === undefined ||
    seen === undefined ||
    seen.trim() === "" ||
    !Number.isInteger(step) ||
    result === undefined ||
    on === ""
  )
    throw new ProofError(TRIED_USAGE);

  const { root, berth } = resolveSpacedock(o.cwd ?? ".", o.platform, o.home);
  const popts = { platform: o.platform, home: o.home };
  const plan = readPlan(root, popts);
  if (plan === undefined) throw new ProofError("there is no plan here");
  const item = findItem(plan, task);
  const steps = judgedSteps(item).map((s) => s.step);
  if (!steps.includes(step))
    throw new ProofError(
      `${task} has no try-it step ${step}; its steps are ${steps.join(", ") || "none"}`,
    );

  const who = await caller(o);
  const held = who.item?.toLowerCase() ?? "";
  const own = task.toLowerCase();
  const builder =
    held === own ||
    held.startsWith(`${own}.`) ||
    (o.env ?? process.env)[COMMANDER_ENV]?.toLowerCase() === own ||
    berth?.toLowerCase() === `${BERTH_PREFIX}${own}`.toLowerCase();

  const branches = [task, item.lands_with].filter((t) => t !== undefined);
  const headHere = () =>
    branches.map((t) => branchHead(root, t)).find((h) => h !== undefined);
  let commit = headHere();
  if (commit === undefined) {
    for (const t of branches)
      fetchBase(root, `${BERTH_BRANCH_PREFIX}${t}`, 60_000);
    commit = headHere();
  }
  // Landed and its branch deleted: the commit that was reported done is the one that is tried.
  commit ??= branches
    .map((t) => proofRecordOf(plan.items.find((i) => i.id === t))?.commit)
    .find((c) => c !== undefined && c !== "");
  if (commit === undefined)
    throw new ProofError(`the branch of ${task} is not here nor on origin`);

  const made: Try = {
    at: new Date().toISOString(),
    step,
    result,
    by: who.name,
    on,
    commit,
    seen: redactSecrets(seen.trim()),
    ...(builder ? { builder: true } : {}),
  };
  await appendEvent(
    root,
    { kind: TRIED_EVENT, actor: who.name, data: { task, ...made } },
    popts,
  );
  if (!builder)
    await updatePlan(root, popts, (current) => {
      const now = current?.items.find((i) => i.id === task);
      if (current === undefined || now === undefined)
        return { plan: undefined, result: undefined };
      // One entry a step: the latest, on the latest commit.
      const kept = [
        ...triesOnPlan(now).filter(
          (t) => t.commit === commit && t.step !== step,
        ),
        { ...made, seen: made.seen.slice(0, MAX_SEEN) },
      ];
      const next: PlanItem = {
        ...now,
        detail: { ...now.detail, [TRIED_KEY]: JSON.stringify(kept) },
        detail_sources: { ...now.detail_sources, [TRIED_KEY]: "recorded" },
      };
      return {
        plan: {
          ...current,
          items: current.items.map((i) => (i.id === task ? next : i)),
        },
        result: undefined,
      };
    });
  o.out(
    `recorded: step ${step} of ${task}, ${result} on ${commit.slice(0, 7)}, by the ${who.name} on ${on}${
      builder ? ". It is the builder's own, so no accept counts it" : ""
    }`,
  );
  return 0;
}
