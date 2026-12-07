// The recommended route is approved without the owner (task P2.SS1.SH1.T75; the owner's order of
// 7 Dec 07:45: "When this is the recommended route, just approve on that decision and carry on
// working"). A decision that offers only the generic fallback options, or recommends "Unblock it",
// and a blocked task with no decision on record, are answered here; the task opens again and its
// worker is told, or started again. A task its Commander finished goes to the First Mate's review
// queue (a wake), never to the owner.
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  fallbackOptions,
  normalizeOptions,
  type StoredOption,
} from "./decision-options.ts";
import { answerHold, CUSTOM_OPTION, holdTask } from "./hold.ts";
import { sendInbox } from "./inbox.ts";
import {
  openHoldsFor,
  type Plan,
  type PlanItem,
  type PlanOptions,
  readPlan,
} from "./plan-store.ts";
import type { WakeEntry } from "./wake-queue.ts";

export const AUTO_WORDS =
  "auto-approved: recommended route, owner order 7 Dec 07:45";
/** A task blocked again after this many automatic approvals goes to the First Mate instead. */
export const MAX_AUTO = 3;
/** The most workers one pass starts again; the rest wait for the next pass. */
export const MAX_REDISPATCH = 2;

const [UNBLOCK, KEEP_BLOCKED] = fallbackOptions("task").map((o) => o.text) as [
  string,
  string,
];
const GENERIC = new Set(
  [...fallbackOptions("task"), ...fallbackOptions("hold")].map((o) => o.text),
);

/** True when a decision asks nothing real: only fallback options, or "Unblock it" recommended. */
export function isGenericDecision(options: StoredOption[]): boolean {
  const all = normalizeOptions(options);
  return (
    all.every((o) => GENERIC.has(o.text)) ||
    all.some((o) => o.recommended && o.text === UNBLOCK)
  );
}

export interface AutoApproveDeps extends PlanOptions {
  spacedock: string;
  /** Type the message into the task's running Commander; false when none runs here. */
  tell?: (task: string, num: number, line: string) => Promise<boolean>;
  /** Start a Commander for the task again. */
  redispatch?: (task: string) => Promise<void>;
  /** Put an entry on the First Mate's wake queue; false when it is already there. */
  wake: (entry: WakeEntry) => boolean;
  log?: (line: string) => void;
}

const autoCount = (plan: Plan, task: string): number =>
  plan.items.filter(
    (i) => i.hold?.origin === task && i.hold.answer?.words === AUTO_WORDS,
  ).length;

/** The owner's last answer on the task was to keep it blocked. */
function keptBlocked(plan: Plan, task: string): boolean {
  const last = plan.items
    .filter((i) => i.hold?.origin === task && i.hold.answer !== undefined)
    .map((i) => i.hold?.answer)
    .sort((a, b) => String(a?.at).localeCompare(String(b?.at)))
    .at(-1);
  return (
    last !== undefined && `${last.option}\n${last.words}`.includes(KEEP_BLOCKED)
  );
}

const waitsOnTasks = (plan: Plan, item: PlanItem): boolean =>
  (item.after ?? []).some((d) => {
    const dep = plan.items.find((i) => i.id === d);
    return dep !== undefined && dep.status !== "done";
  });

/** One pass over one spacedock's plan. */
export async function autoApprovePass(
  root: string,
  d: AutoApproveDeps,
): Promise<void> {
  const plan = readPlan(root, d);
  if (plan === undefined) return;
  const wake = (id: string, task: string, state: string, line: string) =>
    d.wake({
      id: `${id}-${d.spacedock}-${task}`,
      ts: new Date().toISOString(),
      spacedock: d.spacedock,
      state,
      line: line.slice(0, 500),
      reason: state,
    });
  const hasBerth = (task: string) =>
    existsSync(join(root, ".fleet", "spacedock", `cmd-${task}`));
  let started = 0;

  /** Answer one decision on `origin` and get the work moving; `holdId` undefined puts it on record first. */
  const approve = async (origin: PlanItem, holdId?: string): Promise<void> => {
    if (autoCount(plan, origin.id) >= MAX_AUTO) {
      wake(
        "auto-limit",
        origin.id,
        "blocked",
        `${origin.id} is blocked again after ${MAX_AUTO} automatic approvals; find out why and move it on (do not ask the owner)`,
      );
      return;
    }
    const restart =
      origin.status === "blocked" &&
      origin.started !== undefined &&
      d.redispatch !== undefined &&
      hasBerth(origin.id);
    if (restart && started >= MAX_REDISPATCH) return;
    let id = holdId;
    if (id === undefined) {
      const options = fallbackOptions("task", origin.title);
      id = (
        await holdTask(
          root,
          {
            origin: origin.id,
            prompt: origin.title,
            options,
            reasons: options[0]?.reason ?? "",
          },
          d,
        )
      ).id;
    }
    const held = readPlan(root, d)?.items.find((i) => i.id === id)?.hold;
    const choice =
      normalizeOptions(held?.options ?? []).find((o) => o.recommended)?.text ??
      CUSTOM_OPTION;
    await answerHold(root, { id, option: choice, words: AUTO_WORDS }, d);
    d.log?.(`auto-approved ${id}: ${choice}`);
    const now = readPlan(root, d)?.items.find((i) => i.id === origin.id);
    if (now === undefined || now.status === "blocked") return;
    const line = `${id} is ${AUTO_WORDS} (${choice}). Carry on with the recommended next step; do not wait.`;
    const sent = await sendInbox(root, origin.id, line, d);
    if (await d.tell?.(origin.id, sent.num, line)) return;
    let why = "";
    if (restart) {
      started += 1;
      try {
        await d.redispatch?.(origin.id);
        d.log?.(`started a Commander for ${origin.id} again`);
        return;
      } catch (e) {
        why = ` (starting it failed: ${e instanceof Error ? e.message : String(e)})`;
      }
    }
    wake(
      `auto-${id}`,
      origin.id,
      "unblocked",
      `${origin.id} was auto-approved and no Commander runs for it: dispatch it${why}`,
    );
  };

  const attempt = async (origin: PlanItem, holdId?: string) => {
    try {
      await approve(origin, holdId);
    } catch (e) {
      d.log?.(
        `auto-approve ${holdId ?? origin.id}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  for (const item of plan.items) {
    const h = item.hold;
    if (h === undefined || h.state !== "open") continue;
    if (!isGenericDecision(h.options)) continue;
    const origin = plan.items.find((i) => i.id === h.origin);
    if (origin !== undefined) await attempt(origin, item.id);
  }
  for (const item of plan.items) {
    if (item.level !== "task" || item.hold !== undefined) continue;
    if (item.status === "review" && item.accepted === undefined)
      wake(
        "review",
        item.id,
        "review",
        `${item.id} (${item.title}) is finished: review it and accept it or send it back; it is not the owner's decision`,
      );
    if (item.status !== "blocked") continue;
    if (openHoldsFor(plan, item.id).length > 0) continue;
    if (keptBlocked(plan, item.id) || waitsOnTasks(plan, item)) continue;
    await attempt(item);
  }
}
