// Follow-up work a retro proposes (task P29.SS3.SH1.T6). A retro never adds a Task: what it finds stands in its record,
// numbered, until the First Mate makes it a Task (`fleetctl retro make`) or turns it down (`fleetctl retro drop`).
//
//   - A new retro replaces the proposals that wait. One that was made a Task or turned down stays, so the same words
//     are not proposed again. A number is never used twice, so an old message cannot name another finding.
//   - The First Mate has one message for each Task. While its proposals wait undecided a new retro sends no second one;
//     a message not delivered yet is replaced.
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { sameLesson } from "./lesson-scan.ts";
import { spacedockNameOf } from "./memory-filing.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import {
  epicRetroOf,
  openProposals,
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
        p.task !== undefined && sameFinding(p.text, text) && near(i.id)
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

/** What became of one finding: its number, and the Task it is or that it was turned down. */
export interface Proposed {
  n: number;
  task?: string;
  dropped?: true;
}

/** The proposals of `id` after a new retro found `found`, and what each of those is now. Pure. */
export function propose(
  plan: Plan,
  id: string,
  had: Proposals | undefined,
  found: readonly { text: string; from?: string }[],
): { proposals?: Proposals; each: Proposed[] } {
  const before = had?.list ?? [];
  const list = before.filter((p) => p.task !== undefined || p.dropped);
  let last = had?.last ?? 0;
  const each = found.map((f) => {
    let p = list.find((x) => sameFinding(x.text, f.text));
    if (p === undefined) {
      const task = tasksFrom(plan, id, f.text)[0]?.id;
      p = before.find((x) => sameFinding(x.text, f.text)) ?? {
        n: ++last,
        ...f,
      };
      if (task !== undefined) p = { ...p, task };
      list.push(p);
    }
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

export const proposedText = (p: Proposed): string =>
  p.task !== undefined
    ? `Task ${p.task}`
    : p.dropped
      ? `proposal ${p.n}, turned down`
      : `proposal ${p.n}`;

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
      ...open.map((p) => `${p.n}. ${p.text.replace(/[.\s]+$/, "")}.`),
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
