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
  /** A lesson that needs no offer any more: it was offered, or never will be. */
  offered?: true;
}

export interface RetroDefect {
  text: string;
  fix?: string;
  followUp?: string;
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
      ? [`the retro of ${task} names a defect, ${i + 1}: ${d.text}`]
      : [],
  );
  if (open.length === 0) return undefined;
  return [
    ...open,
    `settle each with: fleetctl retro settle ${task} <number> --fix <commit> | --follow-up <task>`,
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
        ])),
    "",
  ].join("\n");
}
