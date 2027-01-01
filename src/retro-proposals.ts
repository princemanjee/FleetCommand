// Follow-up work a retro proposes (task P29.SS3.SH1.T6). A retro never adds a Task: what it finds stands in its record,
// numbered, until the First Mate makes it a Task (`fleetctl retro make`) or turns it down (`fleetctl retro drop`).
//
//   - A new retro replaces the proposals that wait. One that was made a Task or turned down stays, so the same words
//     are not proposed again. A number is never used twice, so an old message cannot name another finding.
//   - In other words it is recognised by the retro's own call, which is given the decided findings with numbers
//     ({@link decidedFindings}) and says which one a fix repeats. A defect is never settled that way.
//   - The First Mate has one message for each Task. While its proposals wait undecided a new retro sends no second one;
//     a message not delivered yet is replaced.
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { sameLesson } from "./lesson-scan.ts";
import { spacedockNameOf } from "./memory-filing.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import { openAfter } from "./planet-closed.ts";
import {
  epicRetroOf,
  isDecided,
  openProposals,
  type Proposal,
  type Proposals,
  retroOf,
} from "./retro-record.ts";
import {
  enqueueWake,
  listPending,
  type WakeEntry,
  wakeQueuePaths,
  withdrawWakes,
} from "./wake-queue.ts";

export const PROPOSALS_REASON = "retro-proposals";

const proposalsOf = (item: PlanItem): Proposals | undefined =>
  (epicRetroOf(item) ?? retroOf(item))?.proposals;

const sameFinding = (a: string, b: string): boolean =>
  a === b || sameLesson(a, b);

/** `id` and every item above it. */
function lineOf(plan: Plan, id: string): Set<string> {
  const line = new Set<string>();
  let at: string | null | undefined = id;
  while (at != null && !line.has(at)) {
    line.add(at);
    const now: string = at;
    at = plan.items.find((i) => i.id === now)?.parent;
  }
  return line;
}

/**
 * The Ship a proposal's Task goes to, from the one the retro would give it: that one, or under a closed Planet the
 * first open Ship of the Planet it names as next, with words that say so. `problem` when that Planet has none. Pure.
 */
export function proposalShip(
  plan: Plan,
  ship: string,
): { ship: string; sent?: string } | { problem: string } {
  const planetOf = (id: string) =>
    plan.items.find((i) => i.level === "epic" && lineOf(plan, id).has(i.id))
      ?.id;
  const from = planetOf(ship);
  const next = from === undefined ? undefined : openAfter(plan, from);
  if (next === undefined) return { ship };
  const to = plan.items.find(
    (i) =>
      i.level === "sprint" && i.status !== "done" && planetOf(i.id) === next,
  )?.id;
  const closed = `${from} is closed for new Tasks`;
  return to === undefined
    ? {
        problem: `${closed}, and the next Planet ${next} has no open Ship; add one there, then make it again`,
      }
    : { ship: to, sent: `${closed}, so it went to ${next}` };
}

/** The description of a Task made of a proposal; the Tasks a retro once added by itself have the same. */
export const madeDesc = (item: string, text: string): string =>
  `From the retro of ${item}: ${text}`;

/**
 * The Tasks of the plan that came from this finding: by the retro of `id`, or by the epic retro above or an agent
 * retro below it, which read the same words. Open ones come first. Pure.
 */
export function tasksFrom(plan: Plan, id: string, text: string): PlanItem[] {
  const above = lineOf(plan, id);
  const near = (other: string) =>
    above.has(other) || lineOf(plan, other).has(id);
  const recorded = new Set(
    plan.items.flatMap((i) =>
      (proposalsOf(i)?.list ?? []).flatMap((p) =>
        p.task !== undefined &&
        p.like === undefined &&
        sameFinding(p.text, text) &&
        near(i.id)
          ? [p.task]
          : [],
      ),
    ),
  );
  return plan.items
    .filter((i) => {
      if (i.level !== "task") return false;
      if (recorded.has(i.id)) return true;
      const m = /^From the retro of (\S+): (.+)/.exec(i.desc);
      return (
        m !== null && sameFinding(m[2] as string, text) && near(m[1] as string)
      );
    })
    .sort((a, b) => Number(a.status === "done") - Number(b.status === "done"));
}

const MAX_DECIDED = 40;

/** A finding that was decided before, as the retro's call is told of it. */
export interface Decided {
  finding: string;
  /** "Task <id>", "turned down" or "fixed by commit <commit>". */
  decision: string;
  by: Pick<Proposal, "task" | "dropped" | "fixed">;
  /** Where it was decided, in words. */
  where: string;
  /** The proposal's number, when the retro's own item holds it. */
  own?: number;
  /** Of the item or one above it. Another Task's decision is only a hint: the finding is proposed all the same. */
  line: boolean;
}

/**
 * What was decided already for the retro of `id`: by itself, above it, and then elsewhere in its Planet, so the epic
 * retro knows of a decision in other words. Proposals made a Task or turned down, settled defects, and the Tasks the
 * plan holds from a retro. Pure.
 */
export function decidedFindings(plan: Plan, id: string): Decided[] {
  const line = lineOf(plan, id);
  const planet = plan.items.find(
    (i) => i.level === "epic" && line.has(i.id),
  )?.id;
  const inPlanet = (other: string) =>
    planet !== undefined && lineOf(plan, other).has(planet);
  const found: Decided[] = [];
  const add = (
    at: string,
    finding: string,
    by: Decided["by"],
    where: string,
    own?: number,
  ) => {
    if (!line.has(at) && !inPlanet(at)) return;
    const decision =
      by.task !== undefined
        ? `Task ${by.task}`
        : by.fixed !== undefined
          ? `fixed by commit ${by.fixed}`
          : "turned down";
    if (found.some((d) => d.finding === finding && d.decision === decision))
      return;
    found.push({
      finding,
      decision,
      by,
      where,
      ...(own === undefined ? {} : { own }),
      line: line.has(at),
    });
  };
  for (const i of plan.items) {
    for (const p of proposalsOf(i)?.list ?? []) {
      // One closed by likeness only repeats another's words, unless it was a defect's, which a later run forgets.
      if (!isDecided(p) || (p.like && !p.like.startsWith("defect "))) continue;
      const by = p.dropped
        ? { dropped: true as const }
        : p.task !== undefined
          ? { task: p.task }
          : { fixed: p.fixed };
      add(
        i.id,
        p.text,
        by,
        p.like ?? `proposal ${p.n} of ${i.id}`,
        i.id === id ? p.n : undefined,
      );
    }
    for (const [at, d] of (retroOf(i)?.defects ?? []).entries()) {
      const by =
        d.fix !== undefined
          ? { fixed: d.fix }
          : d.followUp !== undefined
            ? { task: d.followUp }
            : undefined;
      if (by) add(i.id, d.text, by, `defect ${at + 1} of ${i.id}`);
    }
    const m = /^From the retro of (\S+): (.+)/.exec(i.desc);
    if (i.level === "task" && m !== null)
      add(m[1] as string, m[2] as string, { task: i.id }, `Task ${i.id}`);
  }
  return found
    .sort(
      (a, b) =>
        Number(b.own !== undefined) - Number(a.own !== undefined) ||
        Number(b.line) - Number(a.line),
    )
    .slice(0, MAX_DECIDED);
}

/** What became of one finding: its number, and the Task it is or that it was turned down. */
export type Proposed = Pick<
  Proposal,
  "n" | "text" | "task" | "dropped" | "fixed" | "like"
>;

/** The proposals of `id` after a new retro found `found`, and what each of those is now. Pure. */
export function propose(
  plan: Plan,
  id: string,
  had: Proposals | undefined,
  found: readonly { text: string; from?: string; repeats?: Decided }[],
): { proposals?: Proposals; each: Proposed[] } {
  const before = had?.list ?? [];
  const list = before.filter(isDecided);
  let last = had?.last ?? 0;
  const each = found.map(({ repeats, ...f }) => {
    let p = list.find((x) => sameFinding(x.text, f.text));
    if (p !== undefined) return p;
    const task = tasksFrom(plan, id, f.text)[0]?.id;
    const like = task === undefined ? repeats : undefined;
    if (like?.line) {
      const own = list.find((x) => x.n === like.own);
      if (own !== undefined) return own;
      p = { n: ++last, ...f, ...like.by, like: like.where };
    } else {
      p = before.find((x) => sameFinding(x.text, f.text)) ?? {
        n: ++last,
        ...f,
      };
      if (task !== undefined) p = { ...p, task };
      if (like) p = { ...p, like: `${like.where}, ${like.decision}` };
    }
    list.push(p);
    return p;
  });
  if (last === 0) return { each };
  list.sort((a, b) => a.n - b.n);
  const told =
    had?.told === true &&
    openProposals(had).length > 0 &&
    openProposals({ last, list }).length > 0;
  return { proposals: { last, list, ...(told ? { told } : {}) }, each };
}

export function proposedText(p: Proposed): string {
  const same = p.like ? `, the same as ${p.like}` : "";
  if (p.task !== undefined) return `Task ${p.task}${same}`;
  if (p.dropped) return `proposal ${p.n}, turned down${same}`;
  if (p.fixed !== undefined)
    return `proposal ${p.n}, fixed by commit ${p.fixed}${same}`;
  return `proposal ${p.n}${p.like ? `, looks like ${p.like}` : ""}`;
}

/**
 * Tell the First Mate what the retro of `item` proposes, the way it is told a retro's lessons: a wake. True when one
 * was queued, so the record is to be marked told.
 */
export function tellProposals(
  root: string,
  item: PlanItem,
  o: { home?: string; fleetHome?: string },
): boolean {
  const fleetHome = o.fleetHome ?? getFleetHome();
  const name =
    listSpacedocks({ fleetHome }).find((s) => s.path === root)?.name ??
    spacedockNameOf(root, { fleetHome, home: o.home });
  const queue = wakeQueuePaths(fleetHome);
  const all = proposalsOf(item);
  const open = openProposals(all);
  const id = `${PROPOSALS_REASON}-${name}-${item.id}-${open.map((p) => p.n).join("-")}`;
  // A wake another machine handed over is that machine's to take back.
  const old = (e: WakeEntry) =>
    e.reason === PROPOSALS_REASON &&
    e.from === undefined &&
    e.spacedock === name &&
    e.key === item.id &&
    e.id !== id;
  const replaces = listPending(queue).some(old);
  withdrawWakes(queue, old);
  if (open.length === 0 || (all?.told === true && !replaces)) return false;
  const at = /\s/.test(root) ? `"${root}"` : root;
  const made = (all?.list ?? []).flatMap((p) => p.task ?? []);
  enqueueWake(queue, {
    id,
    ts: new Date().toISOString(),
    spacedock: name,
    actor: item.id,
    state: "proposals",
    line: [
      `the retro of ${item.id} in ${name} proposes follow-up work; none of it is in the plan.`,
      ...open.map(
        (p) =>
          `${p.n}. ${p.text.replace(/[.\s]+$/, "")}${p.like ? ` (looks like ${p.like})` : ""}.`,
      ),
      ...(made.length === 0
        ? []
        : [`Made Tasks from it before: ${made.join(", ")}.`]),
      `Make one a Task with fleetctl retro make ${item.id} <number> --root ${at}, or turn it down with fleetctl retro drop ${item.id} <number> --root ${at}.`,
    ].join(" "),
    reason: PROPOSALS_REASON,
    key: item.id,
  });
  return true;
}
