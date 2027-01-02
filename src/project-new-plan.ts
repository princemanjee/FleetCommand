// Gate 1 to gate 2 of spec part 5.4 for a new project (part 7, ticket 17): the tickets written from the approved
// spec become a proposal, not work. `proposeTickets` is what `fleetctl plan tickets` does for a new project's Intake,
// and `completeApproval` gives the approved Missions what a proposal entry has no room for.
import {
  ASK_KEYS,
  detailText,
  parseTickets,
  type RecordOptions,
  TICKETS_EVENT,
  type Ticket,
  withTickets,
} from "./ask.ts";
import { getFleetHome } from "./fleet-home.ts";
import { appendEvent } from "./ledger.ts";
import { approvedSpec } from "./plan-gate.ts";
import {
  nextId,
  type Plan,
  PlanError,
  type PlanItem,
  type PlanOptions,
  type Priority,
  readPlan,
  TRY_CHECKED_KEY,
  updatePlan,
} from "./plan-store.ts";
import { NEW_PROJECT_AGENT } from "./project-new-ask.ts";
import type { ProposalArea, ProposalEntry } from "./project-proposal.ts";
import { writeProposal } from "./project-proposal-store.ts";
import { enqueueWake, wakeQueuePaths } from "./wake-queue.ts";

/** On the Intake Task: what each ticket holds beyond its title, until its Mission is approved. */
const PROPOSED_KEY = "ask_proposed";
/** On the Intake Task: set until the proposal wake is queued, so a failed queue is tried again once. */
const PROPOSAL_WAKE_KEY = "ask_proposal_wake";

interface Kept {
  desc: string;
  after: number[];
  priority: Priority;
  items: string[];
  ship?: string;
}

/** A ticket's source in the proposal. It stays with the entry through every rename and move. */
const sourceOf = (folder: string, n: number) => `${folder}/tickets.json#${n}`;

const proposalLine = (
  project: string,
  count: number | undefined,
  intakeId: string,
) =>
  `the proposal for ${project} (${count === undefined ? "" : `${count} ticket${count === 1 ? "" : "s"} `}from ${intakeId}) is ready: read it with fleetctl project proposal show ${project} and approve it with fleetctl project proposal approve ${project}`;

/** Read the tickets kept on an Intake Task; a damaged text is named and skipped. */
function readKept(
  intake: PlanItem,
  warn?: (line: string) => void,
): Kept[] | undefined {
  const raw = detailText(intake, PROPOSED_KEY);
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    warn?.(
      `${intake.id}: damaged ${PROPOSED_KEY} (${e instanceof Error ? e.message : String(e)}); going on without it`,
    );
    return undefined;
  }
  if (
    !Array.isArray(parsed) ||
    parsed.some((k) => typeof k !== "object" || k === null || Array.isArray(k))
  ) {
    warn?.(
      `${intake.id}: damaged ${PROPOSED_KEY} (expected an array of tickets); going on without it`,
    );
    return undefined;
  }
  return parsed as Kept[];
}

async function sendProposalWake(
  root: string,
  intakeId: string,
  count: number | undefined,
  at: string,
  o: RecordOptions,
): Promise<boolean> {
  let queued: boolean;
  try {
    queued = enqueueWake(wakeQueuePaths(o.fleetHome ?? getFleetHome()), {
      id: `proposal-${o.project}-${intakeId}`,
      ts: at,
      spacedock: o.project,
      state: "proposal",
      line: proposalLine(o.project, count, intakeId),
      reason: "terminal-verb",
    });
  } catch (e) {
    o.err?.(
      `fleetctl plan tickets: the owner was not told: ${e instanceof Error ? e.message : String(e)}`,
    );
    return false;
  }
  await updatePlan(root, o, (stored) => {
    const plan = stored as Plan;
    const item = plan.items.find((i) => i.id === intakeId);
    if (item?.detail === undefined || !(PROPOSAL_WAKE_KEY in item.detail))
      return { plan: undefined, result: null };
    const nextDetail = { ...item.detail };
    delete nextDetail[PROPOSAL_WAKE_KEY];
    return {
      plan: {
        ...plan,
        items: plan.items.map((i) =>
          i.id === intakeId ? { ...i, detail: nextDetail } : i,
        ),
      },
      result: null,
    };
  });
  return queued;
}

/** Queue any proposal wake that failed on an earlier run; returns how many were newly queued. */
export async function retryProposalWakes(
  root: string,
  o: RecordOptions,
): Promise<number> {
  const plan = readPlan(root, o);
  const owed =
    plan?.items.filter((i) => detailText(i, PROPOSAL_WAKE_KEY) !== undefined) ??
    [];
  let sent = 0;
  for (const intake of owed) {
    const kept = readKept(intake, o.err);
    const at =
      detailText(intake, ASK_KEYS.tickets) ??
      (o.now?.() ?? new Date()).toISOString();
    if (await sendProposalWake(root, intake.id, kept?.length, at, o)) sent++;
  }
  return sent;
}

/**
 * Keep a new project's tickets as its proposal and say what was done. Undefined when `id` is no new project's Intake:
 * its tickets go into the plan as any ask's do.
 */
export async function proposeTickets(
  root: string,
  id: string,
  raw: string,
  o: RecordOptions,
): Promise<string[] | undefined> {
  const plan = readPlan(root, o);
  const intake = plan?.items.find(
    (i) => i.id.toLowerCase() === id.toLowerCase(),
  );
  if (plan === undefined || intake?.agent !== NEW_PROJECT_AGENT)
    return undefined;
  if (detailText(intake, PROPOSAL_WAKE_KEY) !== undefined)
    await retryProposalWakes(root, o);
  const stations = parseTickets(raw);
  const at = (o.now?.() ?? new Date()).toISOString();
  // Every refusal a ticket would meet in the plan it meets now; the plan this makes is thrown away.
  const trial = withTickets(plan, intake.id, stations, at);
  const spec = approvedSpec(root, plan);
  if (spec === undefined)
    throw new PlanError(
      "the spec is not approved yet: ask for its approval (fleetctl hold, naming the spec file and its commit), then run this again",
    );

  const byId = new Map(plan.items.map((i) => [i.id, i]));
  let planet: PlanItem = intake;
  while (planet.parent !== null) planet = byId.get(planet.parent) as PlanItem;

  const folder = detailText(intake, ASK_KEYS.folder) ?? "";
  const made = new Map(trial.plan.items.map((i) => [i.id, i]));
  const kept: Kept[] = [];
  const fromSpec = { from: [spec.file], sure: true };
  const area: ProposalArea = {
    title: planet.title,
    ...fromSpec,
    features: stations.map((s) => ({
      title: s.title,
      ...fromSpec,
      state: "new",
      done: [],
      left: s.ships.flatMap((h) =>
        h.tickets.map((t: Ticket) => {
          const task = made.get(
            trial.result.tasks[kept.length] as string,
          ) as PlanItem;
          kept.push({
            desc: task.desc,
            after: t.after,
            priority: t.priority,
            items: t.items,
            ship: h.title,
          });
          return {
            title: t.title,
            from: [sourceOf(folder, kept.length)],
            sure: true,
          };
        }),
      ),
    })),
  };
  await writeProposal(root, { areas: [area] });
  await updatePlan(root, o, (stored) => ({
    plan: {
      ...(stored as Plan),
      items: (stored as Plan).items.map((i) =>
        i.id === intake.id
          ? {
              ...i,
              detail: {
                ...i.detail,
                [ASK_KEYS.tickets]: at,
                [PROPOSED_KEY]: JSON.stringify(kept),
                [PROPOSAL_WAKE_KEY]: "pending",
              },
            }
          : i,
      ),
    },
    result: null,
  }));
  await appendEvent(
    root,
    {
      kind: TICKETS_EVENT,
      actor: o.actor ?? "agent",
      data: { intake: intake.id, proposed: kept.length },
    },
    o,
  );
  await sendProposalWake(root, intake.id, kept.length, at, o);
  return [
    `${kept.length} ticket${kept.length === 1 ? "" : "s"} of ${intake.id} ${kept.length === 1 ? "is" : "are"} a proposal, not yet in the plan`,
    `the owner reads it with fleetctl project proposal show ${o.project} and approves it with fleetctl project proposal approve ${o.project}`,
  ];
}

/** Look up the Ship title kept for a proposal entry on any Intake Task in `plan`. */
export function proposedShipOf(
  plan: Plan,
  warn?: (line: string) => void,
): (entry: ProposalEntry) => string | undefined {
  const bySource = new Map<string, string>();
  for (const intake of plan.items) {
    const kept = readKept(intake, warn);
    if (kept === undefined) continue;
    const folder = detailText(intake, ASK_KEYS.folder) ?? "";
    kept.forEach((k, i) => {
      if (typeof k.ship === "string" && k.ship.trim() !== "")
        bySource.set(sourceOf(folder, i + 1), k.ship);
    });
  }
  return (entry) => {
    for (const src of entry.from) {
      const ship = bySource.get(src);
      if (ship !== undefined) return ship;
    }
    return undefined;
  };
}

/**
 * After `proposal approve`: each Mission that came from a ticket gets its description and Try it steps, its order,
 * priority and work items. A Mission that has them is left alone, so running it again is safe.
 */
export async function completeApproval(
  root: string,
  o: PlanOptions & { err?: (line: string) => void } = {},
): Promise<void> {
  await updatePlan(root, o, (stored) => {
    const plan = stored as Plan;
    let items = plan.items;
    for (const intake of plan.items) {
      const kept = readKept(intake, o.err);
      if (kept === undefined) continue;
      const folder = detailText(intake, ASK_KEYS.folder) ?? "";
      const numbersOf = (i: PlanItem): number[] =>
        kept.flatMap((_, k) => {
          const source = sourceOf(folder, k + 1);
          // The source line ends a name with a comma or a full stop, so #1 is not read out of #12.
          return i.desc.includes(`${source},`) || i.desc.includes(`${source}.`)
            ? [k]
            : [];
        });
      const missions = items.filter(
        (i) => i.level === "task" && numbersOf(i).length > 0,
      );
      const missionOf = new Map(
        missions.flatMap((i) => numbersOf(i).map((k) => [k + 1, i.id])),
      );
      for (const m of missions) {
        if (m.detail?.[TRY_CHECKED_KEY] !== undefined) continue;
        const own = numbersOf(m).map((k) => kept[k] as Kept);
        const after = own.flatMap((t) =>
          t.after.flatMap((n) => missionOf.get(n) ?? []),
        );
        items = items.map((i) =>
          i.id === m.id
            ? {
                ...i,
                desc: [...own.map((t) => t.desc), i.desc].join("\n\n"),
                after: [...new Set([intake.id, ...after])].filter(
                  (a) => a !== i.id,
                ),
                priority: (own[0] as Kept).priority,
                detail: { ...i.detail, [TRY_CHECKED_KEY]: "checked" },
              }
            : i,
        );
        for (const title of new Set(own.flatMap((t) => t.items)))
          items = [
            ...items,
            {
              id: nextId({ ...plan, items }, "item", m.id),
              level: "item",
              parent: m.id,
              title,
              status: "todo",
              desc: "",
              created: m.created as string,
            },
          ];
      }
    }
    return {
      plan: items === plan.items ? undefined : { ...plan, items },
      result: null,
    };
  });
}
