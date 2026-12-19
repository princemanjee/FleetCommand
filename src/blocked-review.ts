// The Director reviews blocked Tasks every pass (task P10.SS1.SH1.T172; owner, 19 Dec 15:14: "tell director to review
// blocked items and update some of them shjould not be blocked anymore"). On 19 Dec four Tasks sat blocked with every
// dependency done and no reason recorded, and the First Mate cleared them by hand.
//
// Every block records what it waits on, as one line in the Task's `blocked_reason`:
//
//   decision <id>            an open decision (answered: the reason is gone)
//   after <task>             a dependency (done: gone)
//   login <machine> <class>  a class signed out on a machine (the login book says signed in: gone)
//   machine <name>           a machine (connected and not degraded: gone)
//   owner <key>              an owner action (a `resolved` report with that key from the Task's berth: gone)
//   report <key>             the worker's own blocked or paused report (resolved with that key: gone)
//
// Each may carry words after a colon (`owner dns: the owner adds the record`). Other words are a stated reason the
// pass cannot check, left to whoever stated it. A block made with no reason records the one the plan shows (an
// open decision on the Task, a dependency not done, the worker's open report); one with none at all is raised to
// the First Mate once. Pure: the Director (src/director.ts) gives the checks and writes the plan.
import type { Plan, PlanItem } from "./plan-store.ts";

export type BlockReason =
  | { kind: "decision"; id: string; words?: string }
  | { kind: "after"; task: string; words?: string }
  | { kind: "login"; machine: string; class: string; words?: string }
  | { kind: "machine"; machine: string; words?: string }
  | { kind: "owner"; key: string; words?: string }
  | { kind: "report"; key: string; words?: string };

export const BLOCK_REASON_KINDS = [
  "decision",
  "after",
  "login",
  "machine",
  "owner",
  "report",
] as const;

/** How the reasons are written, for usage lines and errors. */
export const BLOCK_REASON_FORMS =
  "decision <id> | after <task> | login <machine> <class> | machine <name> | owner <key> | report <key>, each with optional ': <words>'";

const WORD = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** The reason a `blocked_reason` line names, or undefined when it is free words. */
export function parseBlockReason(text: string): BlockReason | undefined {
  const line = text.trim();
  const colon = line.indexOf(":");
  const head = (colon < 0 ? line : line.slice(0, colon)).trim();
  const words = colon < 0 ? "" : line.slice(colon + 1).trim();
  const parts = head.split(/\s+/);
  const kind = parts[0]?.toLowerCase();
  const args = parts.slice(1);
  if (!args.every((a) => WORD.test(a))) return undefined;
  const w = words === "" ? {} : { words };
  switch (kind) {
    case "decision":
      return args.length === 1 ? { kind, id: args[0] as string, ...w } : undefined;
    case "after":
      return args.length === 1
        ? { kind, task: args[0] as string, ...w }
        : undefined;
    case "login":
      return args.length === 2
        ? {
            kind,
            machine: args[0] as string,
            class: args[1] as string,
            ...w,
          }
        : undefined;
    case "machine":
      return args.length === 1
        ? { kind, machine: args[0] as string, ...w }
        : undefined;
    case "owner":
    case "report":
      return args.length === 1 ? { kind, key: args[0] as string, ...w } : undefined;
    default:
      return undefined;
  }
}

/** The `blocked_reason` line for a reason. */
export function formatBlockReason(r: BlockReason): string {
  const head =
    r.kind === "decision"
      ? `decision ${r.id}`
      : r.kind === "after"
        ? `after ${r.task}`
        : r.kind === "login"
          ? `login ${r.machine} ${r.class}`
          : r.kind === "machine"
            ? `machine ${r.machine}`
            : `${r.kind} ${r.key}`;
  return r.words === undefined ? head : `${head}: ${r.words}`;
}

/** What the plan alone cannot say: the logins, the machines and the worker's reports. */
export interface BlockChecks {
  /** Whether `cls` is signed in on `machine` by its last real check; undefined when not known. */
  signedIn: (machine: string, cls: string) => boolean | undefined;
  /** Whether `machine` is connected and not degraded; undefined when the Director does not know it. */
  machineUp: (machine: string) => boolean | undefined;
  /** Whether the latest report with `key` from `task`'s berth is `resolved`. */
  reportResolved: (task: string, key: string) => boolean;
  /** The key of the worker's open blocked or paused report, when it has one. */
  openReportKey: (task: string) => string | undefined;
}

/** Why the reason is gone (one plain line), or undefined while it stands. */
export function reasonGone(
  plan: Plan,
  _task: PlanItem,
  r: BlockReason,
  c: BlockChecks,
): string | undefined {
  switch (r.kind) {
    case "decision": {
      const d = plan.items.find((i) => i.id === r.id);
      if (d === undefined) return undefined;
      return d.hold?.state === "answered" || d.status === "done"
        ? `${r.id} was answered${d.hold?.answer?.option ? ` (${d.hold.answer.option})` : ""}`
        : undefined;
    }
    case "after": {
      const d = plan.items.find((i) => i.id === r.task);
      return d?.status === "done" ? `${r.task} is done` : undefined;
    }
    case "login":
      return c.signedIn(r.machine, r.class) === true
        ? `${r.class} is signed in on ${r.machine}`
        : undefined;
    case "machine":
      return c.machineUp(r.machine) === true
        ? `${r.machine} is connected`
        : undefined;
    case "owner":
    case "report":
      return c.reportResolved(_task.id, r.key)
        ? `${r.key} was resolved`
        : undefined;
  }
}

/** The reason the plan shows for a block that records none: an open decision, a dependency, an open report. */
export function impliedReason(
  plan: Plan,
  task: PlanItem,
  c: BlockChecks,
): BlockReason | undefined {
  const hold = plan.items.find(
    (i) =>
      i.hold !== undefined &&
      i.hold.origin === task.id &&
      i.hold.state !== "answered",
  );
  if (hold !== undefined) return { kind: "decision", id: hold.id };
  const dep = (task.after ?? []).find((d) => {
    const t = plan.items.find((i) => i.id === d);
    return t !== undefined && t.status !== "done";
  });
  if (dep !== undefined) return { kind: "after", task: dep };
  const key = c.openReportKey(task.id);
  if (key !== undefined && WORD.test(key)) return { kind: "report", key };
  return undefined;
}

export interface Review {
  /** Tasks whose reason is gone: set to todo. */
  unblock: { task: string; reason: string; why: string }[];
  /** Tasks blocked with no reason whose reason the plan shows: record it. */
  record: { task: string; reason: string }[];
  /** Tasks blocked with no reason at all: the First Mate's. */
  unrecorded: string[];
}

/** Every blocked Task (not a decision itself) of the plan, checked once. */
export function reviewBlocked(plan: Plan, c: BlockChecks): Review {
  const out: Review = { unblock: [], record: [], unrecorded: [] };
  for (const t of plan.items) {
    if (t.level !== "task" || t.status !== "blocked" || t.hold !== undefined)
      continue;
    const stated = (t.blocked_reason ?? "").trim();
    if (stated === "") {
      const implied = impliedReason(plan, t, c);
      if (implied === undefined) out.unrecorded.push(t.id);
      else out.record.push({ task: t.id, reason: formatBlockReason(implied) });
      continue;
    }
    const r = parseBlockReason(stated);
    if (r === undefined) continue;
    const gone = reasonGone(plan, t, r, c);
    if (gone !== undefined)
      out.unblock.push({
        task: t.id,
        reason: stated,
        why: `it waited on ${formatBlockReason({ ...r, words: undefined } as BlockReason)} and ${gone}`,
      });
  }
  return out;
}
