// Approve: the whole proposal goes into the plan in one save, or nothing of it (task P36.SS7.SH1.T1, gate 2 of spec
// part 5.4).
//
// An area becomes a Planet, a feature a Space Station, done work Missions marked done with their dates, left work
// Missions in backlog that wait for the owner's go. Over an older plan the proposal is merged in: an area, a feature
// or a piece of work the plan has under the same title in the same place is that item, which stays as it is, and only
// what it lacks is added. Nothing is removed, renamed or moved.
import { createHash } from "node:crypto";
import { repoName } from "./fleet-home.ts";
import { appendEvent } from "./ledger.ts";
import type { Platform } from "./paths.ts";
import { emptyPlan } from "./plan-command.ts";
import { GATE_KEYS } from "./plan-gate.ts";
import {
  approvingProposal,
  goOver,
  type Level,
  nextId,
  type Plan,
  type PlanItem,
  settleStatuses,
  updatePlan,
  withdrawingTask,
  withdrawn,
} from "./plan-store.ts";
import { closedNext } from "./planet-closed.ts";
import { proposedShipOf } from "./project-new-plan.ts";
import type {
  Proposal,
  ProposalEntry,
  ProposalFeature,
} from "./project-proposal.ts";
import { ChangeError, readProposal } from "./project-proposal-store.ts";

export const APPROVED_EVENT = "proposal.approved";
/** The `detail` key of a Planet that says which proposal it was last approved from. It travels with the plan. */
const APPROVED_KEY = "proposal_approved";
const DONE_SHIP = "Done before registering";
const LEFT_SHIP = "Left to do";

export interface Approval {
  /** False when this very proposal is in the plan already: nothing was written. */
  changed: boolean;
  /** How many items were added, by level. */
  added: Record<Level, number>;
  /** Missions the plan already had in another state than the proposal says; each was left as it is. */
  differ: { id: string; title: string; plan: "done" | "open" }[];
}

const digest = (p: Proposal): string =>
  createHash("sha256").update(JSON.stringify(p)).digest("hex").slice(0, 16);

const norm = (title: string): string =>
  title.trim().replace(/\s+/g, " ").toLowerCase();

/** Where an entry was read from, and why the scan was not sure. */
const source = (e: ProposalEntry): string =>
  [
    `Read from: ${e.from.join(", ")}.`,
    ...(e.sure ? [] : [`Not sure: ${e.why}`]),
  ].join("\n");

// Noon, so the day reads the same in nearly every time zone.
const dayTime = (day: string): string => `${day}T12:00:00.000Z`;

/** A plan being added to: the older items first, each able to stand for one entry of the proposal. */
function merger(plan: Plan, at: string) {
  const items = [...plan.items];
  const byId = new Map(items.map((i) => [i.id, i]));
  // Two entries of one title are two pieces of work, so an older item is taken once.
  const used = new Set<string>();
  const made = new Set<string>();
  const added = { epic: 0, feature: 0, sprint: 0, task: 0, item: 0 };
  let ref = Math.max(0, ...items.map((i) => i.ref ?? 0));
  return {
    at,
    items,
    byId,
    made,
    added,
    /** The older items under `parent` that no entry has taken yet. */
    free: (level: Level, parent: string | null): PlanItem[] =>
      plan.items.filter(
        (i) => i.level === level && i.parent === parent && !used.has(i.id),
      ),
    take: (i: PlanItem): PlanItem => {
      used.add(i.id);
      return i;
    },
    replace: (i: PlanItem): void => {
      items[items.findIndex((x) => x.id === i.id)] = i;
      byId.set(i.id, i);
    },
    add: (
      level: Level,
      parent: string | null,
      title: string,
      more: Partial<PlanItem>,
    ): PlanItem => {
      const item: PlanItem = {
        id: nextId({ ...plan, items }, level, parent),
        level,
        parent,
        title,
        status: "backlog",
        desc: "",
        created: at,
        ...(level === "task"
          ? { ref: ++ref, after: [], priority: "normal" as const }
          : {}),
        ...more,
      };
      items.push(item);
      byId.set(item.id, item);
      made.add(item.id);
      added[level]++;
      return item;
    },
  };
}

type Merger = ReturnType<typeof merger>;

/** The older Planet or Space Station of this title under `parent`, else a new one. */
function place(
  m: Merger,
  level: "epic" | "feature",
  parent: string | null,
  e: ProposalEntry,
  note = "",
): PlanItem {
  const older = m.free(level, parent).find(
    (i) =>
      norm(i.title) === norm(e.title) &&
      // A closed Planet takes no new Mission.
      closedNext(i) === undefined,
  );
  return older === undefined
    ? m.add(level, parent, e.title, { desc: `${note}${source(e)}` })
    : m.take(older);
}

/** The feature's Space Station under `planet`, with the work it lacks. */
function placeFeature(
  m: Merger,
  planet: string,
  f: ProposalFeature,
  differ: Approval["differ"],
  shipOf: (entry: ProposalEntry) => string | undefined,
): void {
  const note = f.state === "gone" ? "No longer there.\n" : "";
  const { id } = place(m, "feature", planet, f, note);
  const ships = m.items.filter((i) => i.level === "sprint" && i.parent === id);
  const older = ships.flatMap((s) => m.free("task", s.id));
  const taken = new Set<string>();

  /** The entries the plan does not have; one it has in another state is said. */
  const lacking = <W extends ProposalEntry>(work: W[], isDone: boolean): W[] =>
    work.filter((w) => {
      const same = older.filter(
        (i) =>
          i.hold === undefined &&
          !taken.has(i.id) &&
          norm(i.title) === norm(w.title),
      );
      const found =
        same.find((i) => (i.status === "done") === isDone) ?? same[0];
      if (found === undefined) return true;
      taken.add(found.id);
      if ((found.status === "done") !== isDone)
        differ.push({
          id: found.id,
          title: found.title,
          plan: isDone ? "open" : "done",
        });
      return false;
    });
  const ship = (title: string): PlanItem => {
    const found = ships.find((i) => i.title === title);
    if (found !== undefined) return found;
    const made = m.add("sprint", id, title, {});
    ships.push(made);
    return made;
  };

  const finished = lacking(f.done, true);
  if (finished.length > 0) {
    const into = ship(DONE_SHIP);
    for (const w of finished)
      m.add("task", into.id, w.title, {
        status: "done",
        completed: dayTime(w.date),
        desc: source(w),
      });
  }
  const open = lacking(f.left, false);
  for (const w of open) {
    const into = ship(shipOf(w) ?? LEFT_SHIP);
    // A standing press of Start work above would start it unseen, so it carries a take back until he presses again.
    const pressed = goOver(m.byId, into);
    const waits =
      pressed === undefined || pressed.off === true
        ? {}
        : { authorized: { at: m.at, off: true as const } };
    m.add("task", into.id, w.title, {
      desc: source(w),
      detail: { [GATE_KEYS.fromAsk]: "the approved proposal" },
      detail_sources: { [GATE_KEYS.fromAsk]: "recorded" },
      ...waits,
    });
  }
}

/** A new Planet, Space Station or Ship that is done was finished the day its last Mission was, not today. */
function withFinishDays(plan: Plan, made: ReadonlySet<string>): Plan {
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const last = new Map<string, string>();
  for (const t of plan.items) {
    if (t.level !== "task" || t.completed === undefined) continue;
    for (let p = byId.get(t.parent ?? ""); p; p = byId.get(p.parent ?? ""))
      if (t.completed > (last.get(p.id) ?? "")) last.set(p.id, t.completed);
  }
  const items = plan.items.map((i) => {
    const day = last.get(i.id);
    return made.has(i.id) && i.status === "done" && day !== undefined
      ? { ...i, completed: day }
      : i;
  });
  return { ...plan, items };
}

/** `plan` with the proposal merged in. */
function withProposal(
  plan: Plan,
  proposal: Proposal,
  at: string,
): { plan: Plan; result: Approval } {
  const mark = digest(proposal);
  const m = merger(plan, at);
  const differ: Approval["differ"] = [];
  if (plan.items.some((i) => i.detail?.[APPROVED_KEY] === mark))
    return { plan, result: { changed: false, added: m.added, differ } };
  const shipOf = proposedShipOf(plan);
  for (const area of proposal.areas) {
    const planet = place(m, "epic", null, area);
    m.replace({
      ...planet,
      detail: { ...planet.detail, [APPROVED_KEY]: mark },
      detail_sources: { ...planet.detail_sources, [APPROVED_KEY]: "recorded" },
    });
    for (const f of area.features)
      placeFeature(m, planet.id, f, differ, shipOf);
  }
  // The new items and everything above them; the rest of an older plan is not touched.
  const settle = new Set<string>();
  for (const id of m.made)
    for (let i = m.byId.get(id); i; i = m.byId.get(i.parent ?? ""))
      settle.add(i.id);
  const settled = settleStatuses({ ...plan, items: m.items }, at, settle).plan;
  return {
    plan: withFinishDays(settled, m.made),
    result: { changed: true, added: m.added, differ },
  };
}

/** Ids of scan Missions under "Registering" still sitting in review. */
function openScanMissionIds(items: readonly PlanItem[]): string[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const underRegistering = (i: PlanItem): boolean => {
    for (let p = byId.get(i.parent ?? ""); p; p = byId.get(p.parent ?? ""))
      if (p.level === "epic") return p.title === "Registering";
    return false;
  };
  return items
    .filter(
      (i) =>
        i.level === "task" &&
        i.status === "review" &&
        i.title.startsWith("Scan ") &&
        underRegistering(i),
    )
    .map((i) => i.id);
}

/** Write the project's proposal into its plan, in one save: the only write that adds Missions as done.Throws, with nothing written, when any part is refused. */
export async function approveProposal(
  root: string,
  o: { actor: string },
): Promise<Approval> {
  const at = new Date().toISOString();
  const result = await updatePlan(
    root,
    withdrawingTask(approvingProposal({})),
    (stored) => {
      // Read under the plan's lock, so what is approved is what stands now.
      const proposal = readProposal(root)?.proposal;
      if (proposal === undefined) throw new ChangeError("there is no proposal");
      const before =
        stored ?? emptyPlan(repoName(root, process.platform as Platform));
      const next = withProposal(before, proposal, at);
      if (!next.result.changed) return { plan: undefined, result: next.result };
      const scanIds = openScanMissionIds(next.plan.items);
      if (scanIds.length === 0) return { plan: next.plan, result: next.result };
      const close = new Set(scanIds);
      const items = next.plan.items.map((i) =>
        close.has(i.id) && i.status !== "done"
          ? withdrawn(i, "proposal approved", at)
          : i,
      );
      const byId = new Map(items.map((i) => [i.id, i]));
      const settle = new Set<string>();
      for (const id of close)
        for (let p = byId.get(id); p; p = byId.get(p.parent ?? ""))
          settle.add(p.id);
      return {
        plan: settleStatuses({ ...next.plan, items }, at, settle).plan,
        result: next.result,
      };
    },
  );
  if (result.changed)
    await appendEvent(root, {
      kind: APPROVED_EVENT,
      actor: o.actor,
      data: { added: result.added, differ: result.differ.map((d) => d.id) },
    });
  return result;
}
