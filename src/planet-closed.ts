// A Planet closed for new Tasks (task P32.SS1.SH2.T6): the switch is the Planet's `detail.closed_next`, the id of the
// Planet new finds go to. Only the switch sets it. A crash, a lost message and an approval given in the owner's name
// still go into a closed Planet, said with `task add --exception`.
import type { Plan, PlanItem } from "./plan-store.ts";

export const CLOSED_KEY = "closed_next";
/** The `detail` key of a Task that went into a closed Planet all the same: which of the three it is, or "split" (src/task-split.ts). */
export const EXCEPTION_KEY = "closed_exception";
export const CLOSED_EXCEPTIONS = [
  "crash",
  "lost-message",
  "owner-approval",
] as const;
export type ClosedException = (typeof CLOSED_EXCEPTIONS)[number];
/** {@link EXCEPTION_KEY} of a Task another machine put there, kept when the two plans are put together. */
export const OTHER_MACHINE = "other-machine";

/** The next Planet a closed one names; none while it is open. */
export function closedNext(item: PlanItem): string | undefined {
  const next = item.detail?.[CLOSED_KEY];
  return item.level === "epic" && typeof next === "string" ? next : undefined;
}

/** `item` with the switch set to `next`, or taken off with "". `problem` says why it cannot be. */
export function setClosed(
  plan: Plan,
  item: PlanItem,
  next: string,
): { item: PlanItem } | { problem: string } {
  if (item.level !== "epic")
    return { problem: `${item.id}: only a Planet can be closed for new Tasks` };
  const detail = { ...item.detail };
  const sources = { ...item.detail_sources };
  if (next === "") {
    delete detail[CLOSED_KEY];
    delete sources[CLOSED_KEY];
  } else {
    const to = plan.items.find((i) => i.id === next);
    if (to === undefined) return { problem: `no such item ${next}` };
    if (to.level !== "epic") return { problem: `${next} is not a Planet` };
    if (to.id === item.id)
      return { problem: "the next Planet must be another Planet" };
    if (closedNext(to) !== undefined)
      return { problem: `${next} is closed itself; name an open Planet` };
    detail[CLOSED_KEY] = next;
    sources[CLOSED_KEY] = "recorded";
  }
  const out: PlanItem = { ...item, detail, detail_sources: sources };
  if (Object.keys(detail).length === 0) delete out.detail;
  if (Object.keys(sources).length === 0) delete out.detail_sources;
  return { item: out };
}

/** The Planet that new work for `planet` goes to; undefined when it is not closed. */
export function openAfter(plan: Plan, planet: string): string | undefined {
  const nextOf = (id: string) => {
    const item = plan.items.find((i) => i.id === id);
    return item && closedNext(item);
  };
  let next = nextOf(planet);
  if (next === undefined) return undefined;
  // The next one may have been closed since: follow on to the open one.
  const seen = new Set([planet]);
  while (!seen.has(next)) {
    seen.add(next);
    const further = nextOf(next);
    if (further === undefined) break;
    next = further;
  }
  return next;
}

/** Why `planet` takes no new work, with the open Planet it goes to; undefined when it is not closed. */
export function closedWords(plan: Plan, planet: string): string | undefined {
  const next = openAfter(plan, planet);
  if (next === undefined) return undefined;
  const to = plan.items.find((i) => i.id === next);
  return `${planet} is closed for new Tasks: add it under ${next}${to ? ` (${to.title})` : ""} instead`;
}

/**
 * Why `task`, new to the plan `before`, is one a closed Planet does not take; undefined when it may go in. `now` holds
 * the items it stands among.
 */
export function closedFor(
  before: Plan,
  now: ReadonlyMap<string, PlanItem>,
  task: PlanItem,
): string | undefined {
  if (task.level !== "task" || task.hold !== undefined) return undefined;
  if (task.detail?.[EXCEPTION_KEY] !== undefined) return undefined;
  let top: PlanItem = task;
  while (top.parent != null) {
    const parent = now.get(top.parent);
    if (parent === undefined) break;
    top = parent;
  }
  // A Planet that came in with the Task was never closed here.
  return before.items.some((i) => i.id === top.id)
    ? closedWords(before, top.id)
    : undefined;
}

/**
 * Why the change from `before` to `after` may not be saved: it makes a new Task under a Planet that was closed. A
 * decision held for the owner is a question, not a find, and goes in.
 */
export function closedRefusal(before: Plan, after: Plan): string | undefined {
  if (!before.items.some((i) => closedNext(i) !== undefined)) return undefined;
  const was = new Map(before.items.map((i) => [i.id, i]));
  const now = new Map(after.items.map((i) => [i.id, i]));
  for (const task of after.items) {
    if (was.has(task.id)) continue;
    const words = closedFor(before, now, task);
    if (words === undefined) continue;
    return `${words}. A crash, a lost message or an approval given in the owner's name still goes in, with --exception ${CLOSED_EXCEPTIONS.join("|")}`;
  }
  return undefined;
}
