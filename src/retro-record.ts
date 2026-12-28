// What a retro leaves on its Task (task P29.SS3.SH1.T2), and the accept's rule read from it. The ledger does not
// travel between machines, the plan does: so the mark that a retro is due and the retro's short record are two keys of
// the Task's `detail`, and every machine refuses an accept the same way. Nothing of a retro is ever committed or
// pushed. This file reads and writes plan items only: no git, no ledger, no model.
import type { Plan, PlanItem } from "./plan-store.ts";

/** `detail` of a Task: the report that owes a retro, as [time, commit or "", state]. */
export const RETRO_DUE_KEY = "retro_due";
/** `detail` of a Task: its retro, as JSON ({@link RetroRecord}), at most {@link MAX_RECORD} bytes. */
export const RETRO_KEY = "retro";
export const MAX_RECORD = 6 * 1024;

export interface Due {
  report: string;
  commit: string;
  state: string;
}

export interface RetroFix {
  tag: "lesson" | "template" | "task";
  text: string;
  /** What was done about it. */
  done?: string;
  /** The retro's call said this is a finding decided before: what was decided, and where. */
  decided?: string;
  /** A lesson that needs no offer any more: it was offered, or never will be. */
  offered?: true;
}

/** Follow-up work a retro proposes; the First Mate makes it a Task or turns it down (src/retro-proposals.ts). */
export interface Proposal {
  n: number;
  text: string;
  /** Of an epic retro: the first item whose retro names it; its Task goes to that item's Ship. */
  from?: string;
  task?: string;
  dropped?: true;
  /** The commit that had repaired it already, when the retro's call said it repeats a settled defect. */
  fixed?: string;
  /**
   * The retro's call said this is a finding decided elsewhere. Beside `task`, `dropped` or `fixed` it names where;
   * on one that waits it is only a hint, with what was decided there.
   */
  like?: string;
}

export interface Proposals {
  /** The highest number given so far. */
  last: number;
  list: Proposal[];
  /** The First Mate has the message about those that wait. */
  told?: true;
}

export const isDecided = (x: Proposal): boolean =>
  x.task !== undefined || x.dropped === true || x.fixed !== undefined;

/** Those that wait for the First Mate. */
export const openProposals = (p: Proposals | undefined): Proposal[] =>
  (p?.list ?? []).filter((x) => !isDecided(x));

export interface RetroDefect {
  text: string;
  fix?: string;
  followUp?: string;
  /** The number of the proposal that repairs it. */
  proposal?: number;
}

export interface RetroRecord {
  state: "written" | "failed" | "passed";
  at: string;
  report?: string;
  commit?: string;
  /** Why the call failed, or why the retro was passed over. */
  why?: string;
  /** What this machine could not read when it made the retro. */
  unread?: string[];
  wrong: string[];
  causes: string[];
  fixes: RetroFix[];
  defects: RetroDefect[];
  proposals?: Proposals;
}

export function dueOf(item: PlanItem): Due | undefined {
  const v = item.detail?.[RETRO_DUE_KEY];
  if (!Array.isArray(v)) return undefined;
  const [report, commit = "", state = "done"] = v;
  return report === undefined ? undefined : { report, commit, state };
}

export function retroOf(item: PlanItem): RetroRecord | undefined {
  const v = item.detail?.[RETRO_KEY];
  if (typeof v !== "string") return undefined;
  try {
    const r = JSON.parse(v) as Partial<RetroRecord>;
    return {
      state: r.state ?? "failed",
      at: r.at ?? "",
      ...r,
      wrong: r.wrong ?? [],
      causes: r.causes ?? [],
      fixes: r.fixes ?? [],
      defects: r.defects ?? [],
    };
  } catch {
    return undefined;
  }
}

function withKey(
  item: PlanItem,
  key: string,
  value: string | string[],
): PlanItem {
  return {
    ...item,
    detail: { ...(item.detail ?? {}), [key]: value },
    detail_sources: { ...(item.detail_sources ?? {}), [key]: "recorded" },
  };
}

export const withDue = (item: PlanItem, due: Due): PlanItem =>
  withKey(item, RETRO_DUE_KEY, [due.report, due.commit, due.state]);

const bytes = (r: RetroRecord) => Buffer.byteLength(JSON.stringify(r));

/** Proposals that wait are never dropped; of the decided ones the oldest go first. */
function cutDecided(p: Proposals | undefined, tooBig: () => boolean): void {
  while (p !== undefined && tooBig()) {
    const i = p.list.findIndex(isDecided);
    if (i < 0) return;
    p.list.splice(i, 1);
  }
}

/**
 * The record cut to its limit: texts get shorter first, then what went wrong, why and the fixes go, last first.
 * A defect is never dropped, since it blocks the accept.
 */
export function fitRecord(record: RetroRecord): RetroRecord {
  const r = structuredClone(record);
  const cut = (t: string, max: number) =>
    t.length > max ? `${t.slice(0, max - 1)}…` : t;
  for (const max of [200, 120, 80]) {
    if (bytes(r) <= MAX_RECORD) return r;
    r.wrong = r.wrong.map((t) => cut(t, max));
    r.causes = r.causes.map((t) => cut(t, max));
    for (const x of [...r.fixes, ...r.defects]) x.text = cut(x.text, max);
    for (const f of r.fixes) if (f.done) f.done = cut(f.done, max);
    if (r.why) r.why = cut(r.why, max);
  }
  for (const list of [r.wrong, r.causes, r.fixes])
    while (bytes(r) > MAX_RECORD && list.length > 0) list.pop();
  cutDecided(r.proposals, () => bytes(r) > MAX_RECORD);
  return r;
}

export const withRetro = (item: PlanItem, record: RetroRecord): PlanItem =>
  withKey(item, RETRO_KEY, JSON.stringify(fitRecord(record)));

/** Whether the retro was made for the report that is due, or for the same commit. */
export function covers(record: RetroRecord, due: Due): boolean {
  if (record.report === due.report) return true;
  return (
    record.state !== "failed" &&
    due.commit !== "" &&
    record.commit === due.commit
  );
}

/** Why a defect still blocks, or undefined when a fix commit or a follow-up Task of the plan stands under it. */
function unsettled(plan: Plan, task: string, d: RetroDefect): boolean {
  if (d.fix !== undefined) return false;
  return !plan.items.some(
    (i) => i.id === d.followUp && i.level === "task" && i.id !== task,
  );
}

/** What the refusal says about the proposal that repairs a defect. */
function repairOf(
  task: string,
  all: Proposals | undefined,
  d: RetroDefect,
): string[] {
  const p = all?.list.find((x) => x.n === d.proposal);
  if (p === undefined) return [];
  const make = `fleetctl retro make ${task} ${p.n}`;
  if (!isDecided(p)) return [`make its proposed fix a Task with: ${make}`];
  if (p.task !== undefined)
    return [
      `its fix looks like Task ${p.task}: if that repairs it, fleetctl retro settle ${task} <number> --follow-up ${p.task}`,
    ];
  if (p.fixed !== undefined)
    return [
      `its fix looks like one made by commit ${p.fixed} already; the defect is named again, so check it`,
    ];
  return [];
}

/** Why `task` may not be accepted yet, in lines, or undefined. A Task that never owed a retro is never held. */
export function retroRefusal(
  plan: Plan | undefined,
  task: string,
): string[] | undefined {
  const item = plan?.items.find((i) => i.id === task);
  if (plan === undefined || item === undefined) return undefined;
  const due = dueOf(item);
  const retro = retroOf(item);
  const run = `fleetctl retro run ${task}`;
  if (due !== undefined && !(retro && covers(retro, due)))
    return [
      `${task} has no retro of its last report yet; the watcher of the machine that ran it makes it, or run ${run}`,
    ];
  if (retro === undefined || retro.state === "passed") return undefined;
  if (retro.state === "failed")
    return [
      `${task} has no retro: the call failed (${retro.why ?? "no reason kept"}); run ${run}`,
    ];
  const open = retro.defects.flatMap((d, i) =>
    unsettled(plan, task, d)
      ? [
          `the retro of ${task} names a defect, ${i + 1}: ${d.text}`,
          ...repairOf(task, retro.proposals, d),
        ]
      : [],
  );
  if (open.length === 0) return undefined;
  return [
    ...open,
    `settle each with: fleetctl retro settle ${task} <number> --fix <commit> | --follow-up <task>`,
  ];
}

function renderProposals(id: string, p: Proposals | undefined): string[] {
  if (p === undefined || p.list.length === 0) return [];
  return [
    "## Proposed follow-up work",
    ...p.list.flatMap((x) => [
      `${x.n}. ${x.text}`,
      isDecided(x)
        ? `   ${x.task !== undefined ? `Task ${x.task}` : x.dropped ? "turned down" : `fixed by commit ${x.fixed}`}${x.like ? `, the same as ${x.like}` : ""}`
        : `   waits for the First Mate: fleetctl retro make ${id} ${x.n}, or fleetctl retro drop ${id} ${x.n}${x.like ? ` (looks like ${x.like})` : ""}`,
    ]),
    "",
  ];
}

/** The readable copy, made from the plan's record. */
export function renderRetro(task: string, r: RetroRecord): string {
  const list = (lines: string[]) =>
    lines.length === 0 ? ["- none"] : lines.map((l) => `- ${l}`);
  const head =
    r.state === "failed"
      ? [`The call failed: ${r.why ?? ""}`, ""]
      : r.state === "passed"
        ? [`Passed over: ${r.why ?? ""}`, ""]
        : [];
  return [
    `# Retro: ${task}`,
    "",
    ...head,
    ...(r.unread?.length ? [`Not read: ${r.unread.join(", ")}.`, ""] : []),
    "## What went wrong",
    ...list(r.wrong),
    "",
    "## Why",
    ...list(r.causes),
    "",
    "## Fix",
    ...list(
      r.fixes.map((f) => `[${f.tag}] ${f.text}${f.done ? ` (${f.done})` : ""}`),
    ),
    "",
    "## Defects",
    ...(r.defects.length === 0
      ? ["- none"]
      : r.defects.flatMap((d, i) => [
          `${i + 1}. ${d.text}`,
          ...(d.fix ? [`   fix: ${d.fix}`] : []),
          ...(d.followUp ? [`   follow-up: ${d.followUp}`] : []),
          ...(d.proposal && !d.fix && !d.followUp
            ? [`   proposal: ${d.proposal}`]
            : []),
        ])),
    "",
    ...renderProposals(task, r.proposals),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// The epic retro of a Planet (task P29.SS3.SH1.T3). It sits under the same key on the Planet's item, so it travels
// and merges as a Task's retro does.

/** A mistake that more than one agent retro of a Planet names: one fix tag, the same words. */
export interface EpicMistake {
  tag: RetroFix["tag"];
  text: string;
  /** How many agent retros name it. */
  count: number;
  items: string[];
  /** What was done about it inside the fleet. */
  done?: string;
  /** A proposed change to the owner's rules: "waiting" for its turn, else the decision that asked it. */
  rule?: string;
}

export interface EpicRecord {
  at: string;
  epic: true;
  /** How many agent retros were read. */
  retros: number;
  mistakes: EpicMistake[];
  /** Mistakes left out to stay within {@link MAX_RECORD}. */
  more?: number;
  proposals?: Proposals;
}

export function epicRetroOf(item: PlanItem): EpicRecord | undefined {
  const v = item.detail?.[RETRO_KEY];
  if (typeof v !== "string") return undefined;
  try {
    const r = JSON.parse(v) as Partial<EpicRecord>;
    return r.epic === true && Array.isArray(r.mistakes)
      ? (r as EpicRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Cut to the limit: texts get shorter first, then mistakes go, last first, and are counted. */
export function fitEpicRecord(record: EpicRecord): EpicRecord {
  const r = structuredClone(record);
  const size = () => Buffer.byteLength(JSON.stringify(r));
  const cut = (t: string, max: number) =>
    t.length > max ? `${t.slice(0, max - 1)}…` : t;
  for (const max of [200, 120, 80]) {
    if (size() <= MAX_RECORD) return r;
    for (const m of r.mistakes) {
      m.text = cut(m.text, max);
      if (m.done) m.done = cut(m.done, max);
      m.items = m.items.slice(0, 6);
    }
  }
  while (size() > MAX_RECORD && r.mistakes.length > 0) {
    r.mistakes.pop();
    r.more = (r.more ?? 0) + 1;
  }
  cutDecided(r.proposals, () => size() > MAX_RECORD);
  return r;
}

export const withEpicRetro = (item: PlanItem, record: EpicRecord): PlanItem =>
  withKey(item, RETRO_KEY, JSON.stringify(fitEpicRecord(record)));

const PROPOSED: Record<RetroFix["tag"], string> = {
  lesson: "a rule",
  template: "a line in the agent's brief",
  task: "a follow-up Task",
};

export function renderEpicRetro(planet: string, r: EpicRecord): string {
  return [
    `# Epic retro: ${planet}`,
    "",
    `Agent retros read: ${r.retros}.`,
    "",
    "## Repeated mistakes",
    ...(r.mistakes.length === 0 ? ["- none"] : []),
    ...r.mistakes.flatMap((m, i) => [
      `${i + 1}. ${m.text}`,
      `   times: ${m.count} (${m.items.join(", ")})`,
      `   proposed fix: ${PROPOSED[m.tag]} [${m.tag}]`,
      ...(m.done ? [`   done: ${m.done}`] : []),
      ...(m.rule === undefined
        ? []
        : [
            m.rule === "waiting"
              ? "   change to the owner's rules: proposed, waits its turn on the Decisions page"
              : `   change to the owner's rules: asked in ${m.rule}`,
          ]),
    ]),
    ...(r.more ? [`And ${r.more} more, not kept.`] : []),
    "",
    ...renderProposals(planet, r.proposals),
  ].join("\n");
}
