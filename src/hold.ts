// Held tasks (plan task 54): a decision is a task held for the Fleet Admiral. `hold` makes the
// task, `answer` releases it with the option chosen and the Fleet Admiral's exact words, `defer`
// pushes the question to a date, and completing the work the hold came from is refused while it
// is open (the check is `assertCanComplete` in the plan store). `bearings` lists the open holds
// by spacedock, each with the work it gates.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { holdApprovals } from "./approvals.ts";
import { autoApproveHere } from "./auto-approve-home.ts";
import {
  BEARINGS_SCHEMA,
  type HeldShip,
  planWork,
  type SpacedockHeldShips,
  type SpacedockLanding,
  type SpacedockWork,
} from "./bearings.ts";
import { RANKS } from "./chain.ts";
import {
  AUTO_WORDS,
  autoApprovable,
  autoApproveOn,
  BLOCKED_PROMPT,
  blockedTaskOptions,
  blockedWithoutDecision,
  clearCommitPending,
  commitDecisions,
  type DecisionFileOptions,
  fileOnlyDecisions,
  readDecisionFiles,
  recommendedText,
  recordDecision,
  syncDecisions,
} from "./decision-files.ts";
import {
  ASK_ABOVE,
  type DecisionOption,
  needsSuggestion,
  normalizeOptions,
  optionsFromFlags,
  optionTexts,
  recommendedReasons,
  type StoredOption,
  type SuggestDeps,
  withFallback,
} from "./decision-options.ts";
import {
  NOT_CAUGHT_UP,
  pushDecisions,
  recordPush,
  retryUnsynced,
  type SpacedockUnsynced,
  unsyncedAnswers,
  unsyncedLine,
} from "./decision-push.ts";
import { suggestedFor } from "./decision-suggest-cache.ts";
import {
  afterDocsAnswer,
  DOCS_PROMPT,
  DOCS_SOURCE,
  type DocsPublisher,
  openDocsQuestion,
  publishTip,
  raisesDocsDecision,
} from "./docs-publish.ts";
import {
  guardedPush,
  publishStopped,
  runAutoPublish,
  STANDING_ANSWERS,
  type StandingAnswer,
  setStandingAnswer,
  standingAnswer,
  syncDocs,
} from "./docs-publish-auto.ts";
import {
  type PublishJobDeps,
  pushStagedHere,
  runPublishJob,
} from "./docs-publish-run.ts";
import { getFleetHome, listSpacedocks } from "./fleet-home.ts";
import { askGitAhead, keepGitReadsIn, withGitReads } from "./git-run.ts";
import {
  CATEGORY_WORDS,
  type Category,
  HOLD_LEVELS,
  type Holder,
  type HoldLevel,
  type HoldLevelFields,
  type HoldStep,
  heldSince,
  holderName,
  holderOf,
  holderSpeaker,
  holdersAbove,
  isHoldLevel,
  levelFields,
  movedUp,
  ownersOnly,
  waitsForOwner,
} from "./hold-levels.ts";
import { landStatus, waitingLine } from "./land.ts";
import { appendEvent, LedgerError, type LedgerOptions } from "./ledger.ts";
import { fileDecision } from "./memory-filing.ts";
import { ago } from "./origin-read.ts";
import { blockedOutside } from "./outside-block.ts";
import type { Platform } from "./paths.ts";
import { expirePermissions } from "./permission.ts";
import { planHome } from "./plan-home.ts";
import { finishUnmergedPlan, planShareReads } from "./plan-share.ts";
import {
  ANSWER_BY,
  type AnswerBy,
  answeringDecision,
  article,
  findItem,
  findRepoRoot,
  type Hold,
  openHoldsFor,
  PlanError,
  type PlanItem,
  type PlanOptions,
  readPlan,
  stampStatus,
  syncPlan,
  updatePlan,
} from "./plan-store.ts";
import { fromProofWindow, temporaryFolder } from "./proof-source.ts";
import { holdRecordedDecisions } from "./recorded-decisions.ts";
import { holdReportedDecisions } from "./reported-decisions.ts";
import { isAutomatic, settleReviews } from "./review-close.ts";
import { listShips } from "./ship.ts";

export interface HoldInput {
  /** The task whose completion the decision gates. */
  origin: string;
  prompt: string;
  /** Options in the new shape, or plain texts (the first recommended) for an internal caller. */
  options: StoredOption[];
  /** Whether the answer may choose more than one option. */
  multi?: boolean;
  /** `permission` for a prompt answered allow once, for the session or deny (task P21.SS1.SH1.T2); a decision by default. */
  kind?: import("./plan-store.ts").HoldKind;
  /** A permission hold: when it is denied for want of an answer (ISO time). */
  expires?: string;
  reasons: string;
  /**
   * Never approve it automatically: the hold is made only so the owner's own choice can answer it at once (the
   * Decisions page's "From the plan" rows), so the standing order must not answer it first (task P8.SS1.SH1.T84).
   */
  noAuto?: boolean;
  /** Where the decision came from, kept on the hold: a recorded decision's place, or a worker's report (`report:...`). */
  source?: string;
  /** Which level holds it and what it is about (src/hold-levels.ts); without them it waits for the owner. */
  levels?: HoldLevelFields;
  /**
   * Asked inside the plan's lock, on the plan as it is then: a hold it returns stands in for a new one, so two
   * writers (a report's own hold and a hold sync) that both saw no hold cannot both make one (task P10.SS1.SH1.T160).
   */
  reuse?: (plan: import("./plan-store.ts").Plan) => PlanItem | undefined;
}

function requirePlanIn(plan: import("./plan-store.ts").Plan | undefined) {
  if (plan === undefined)
    throw new PlanError(
      "no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>",
    );
  return plan;
}

function cleanTitle(prompt: string): string {
  const one = prompt.replace(/\s+/g, " ").trim();
  return `Decision: ${one.length > 80 ? `${one.slice(0, 77)}...` : one}`;
}

/**
 * Hold a task for the Fleet Admiral: add the decision task and return it. Its file is written at once (task
 * P8.SS1.SH1.T84), and a decision whose one recommended option is Unblock it is answered with it at once (the
 * owner's standing order), unless the repository turned that off; the answered item is returned then.
 */
export async function holdTask(
  root: string,
  input: HoldInput,
  o: DecisionFileOptions = {},
): Promise<PlanItem> {
  if (input.prompt.trim() === "") throw new PlanError("a hold needs a prompt");
  const texts = optionTexts(input.options);
  // Fewer than two options is allowed: `fleetctl hold` then asks the cheap model for 2 to 4 (ticket 37).
  if (texts.some((x) => x.trim() === ""))
    throw new PlanError("an option of a hold is empty");
  if (new Set(texts).size !== texts.length)
    throw new PlanError("the options must differ");
  // An id another machine already gave a decision (its file came in by git) is not given again.
  const taken = new Set(readDecisionFiles(root).keys());
  const { item, origin, reused } = await updatePlan(root, o, (current) => {
    const now = requirePlanIn(current);
    const had = input.reuse?.(now);
    if (had !== undefined)
      return {
        plan: undefined,
        result: { item: had, origin: undefined, reused: true },
      };
    const { plan, item } = addHold(now, input, taken);
    const origin = plan.items.find((i) => i.id === input.origin);
    return { plan, result: { item, origin, reused: false } };
  });
  if (reused) return item;
  if (
    input.noAuto !== true &&
    autoApproveOn() &&
    autoApprovable(item.hold as Hold, origin?.title ?? "") &&
    !blockedOutside(root, origin, o)
  )
    return answerHold(
      root,
      {
        id: item.id,
        option: recommendedText(input.options),
        words: AUTO_WORDS,
      },
      o,
    );
  await recordDecision(root, item.id, o);
  return item;
}

/** The plan with a decision task held on `input.origin` added (no write); the hold's `source` is kept. */
export function addHold(
  plan: import("./plan-store.ts").Plan,
  input: HoldInput,
  taken: Set<string> = new Set(),
): { plan: import("./plan-store.ts").Plan; item: PlanItem } {
  const origin = findItem(plan, input.origin);
  if (origin.level !== "task")
    throw new PlanError(
      `${origin.id} is ${article(origin.level)} ${origin.level}, not a task`,
    );
  if (origin.status === "done")
    throw new PlanError(`${origin.id} is already done; nothing to hold`);
  // Task P10.SS1.SH1.T143: a decision is the question itself; holding it again asked the owner twice.
  if (origin.hold !== undefined)
    throw new PlanError(
      `${origin.id} is already a decision; answer it instead of holding it again`,
    );
  // Task P10.SS1.SH1.T143: the docs update question is asked once across the plan, not once per task.
  if (
    input.prompt === DOCS_PROMPT &&
    input.source?.startsWith(DOCS_SOURCE) !== true
  ) {
    const open = openDocsQuestion(plan);
    if (open !== undefined)
      throw new PlanError(
        `${open.id} already asks the docs update question; answer it instead of asking again`,
      );
  }
  const parent = origin.parent as string;
  let n = 0;
  for (const i of [...plan.items, ...[...taken].map((id) => ({ id }))]) {
    const m = new RegExp(`^${origin.id.replace(/\./g, "\\.")}\\.D(\\d+)$`).exec(
      i.id,
    );
    if (m) n = Math.max(n, Number(m[1]));
  }
  // The id sits under the origin's own id, so it shows whose decision it is.
  const id = `${origin.id}.D${n + 1}`;
  const ref =
    Math.max(
      0,
      ...plan.items.flatMap((i) => (i.ref === undefined ? [] : [i.ref])),
    ) + 1;
  const item: PlanItem = {
    id,
    level: "task",
    parent,
    title: cleanTitle(input.prompt),
    status: "blocked",
    desc: input.reasons,
    ref,
    after: [],
    priority: "high",
    hold: {
      origin: origin.id,
      prompt: input.prompt,
      options: input.options,
      ...(input.multi ? { multi: true } : {}),
      ...(input.kind === undefined || input.kind === "decision"
        ? {}
        : { kind: input.kind }),
      ...(input.expires === undefined ? {} : { expires: input.expires }),
      reasons: input.reasons,
      state: "open",
      ...(input.source === undefined ? {} : { source: input.source }),
      ...levelFields(input.levels ?? {}),
    },
  };
  return {
    plan: { ...plan, items: [...plan.items, item] },
    item,
  };
}

function heldItem(plan: import("./plan-store.ts").Plan, id: string): PlanItem {
  const item = findItem(plan, id);
  if (item.hold === undefined) throw new PlanError(`${id} is not a held task`);
  return item;
}

export interface AnswerInput {
  id: string;
  /** An option's text, or its 1-based number in the list. */
  option: string;
  /** More choices, for a multi-select decision. */
  more?: string[];
  /** The Fleet Admiral's words, stored exactly as given. */
  words: string;
  /** The words as their own (not an option's text), kept as the answer's own words. */
  own?: string;
  /** The words are the Fleet Admiral's, recorded by someone else (`hold answer`). */
  quoted?: boolean;
  /** Who answered (task P10.SS1.SH1.T134); left out for an automatic approval, which no one answered. */
  by?: AnswerBy;
  /** The decision this one is closed as a copy of (task P10.SS1.SH1.T160); set by `closeAsCopy` only. */
  copyOf?: string;
  /** The owner input it came from (task P10.SS1.SH1.T234). */
  input?: string;
  now?: Date;
}

/** The words a decision closed as a copy waits with until the decision it copies is answered. */
export const COPY_WAITING = "closed as a copy of";

/**
 * Close a duplicate decision (task P10.SS1.SH1.T160): it leaves the Decisions page at once and keeps the id of the
 * decision it copies. When that one is answered already its answer is copied now; otherwise the copy is made the
 * moment it is answered (`copyAnswers`, run by `answerHold`). Both must be held decisions; the one copied may not
 * itself be a copy.
 */
export async function closeAsCopy(
  root: string,
  id: string,
  copyOf: string,
  o: DecisionFileOptions = {},
): Promise<PlanItem> {
  if (id === copyOf)
    throw new PlanError("a decision cannot be closed as a copy of itself");
  const plan = requirePlanIn(readPlan(root, o));
  const dup = heldItem(plan, id);
  const orig = heldItem(plan, copyOf);
  if ((dup.hold as Hold).state === "answered")
    throw new PlanError(`${id} is already answered`);
  if ((orig.hold as Hold).copyOf !== undefined)
    throw new PlanError(
      `${copyOf} is itself closed as a copy of ${(orig.hold as Hold).copyOf}; name that one`,
    );
  const from = (orig.hold as Hold).answer;
  const texts = optionTexts((dup.hold as Hold).options);
  const chosen = from?.chosen ?? [];
  const mappable =
    from !== undefined &&
    chosen.length > 0 &&
    chosen.every((c) => texts.includes(c));
  const done = await answerInPlan(
    root,
    {
      id,
      option: mappable ? (chosen[0] as string) : CUSTOM_OPTION,
      ...(mappable && chosen.length > 1 ? { more: chosen.slice(1) } : {}),
      words:
        from === undefined
          ? `${COPY_WAITING} ${copyOf}; its answer is copied when it arrives`
          : from.words,
      by: "first-mate",
      copyOf,
    },
    o,
  );
  await recordDecision(root, done.id, o);
  return done;
}

/** The words a decision closed as not needed is answered with, before the reason given. */
export const NOT_NEEDED = "closed as not needed:";

/**
 * Close a decision that needs no answer and has no copy to name (task P10.SS1.SH1.T175: the docs questions the
 * Linux containers raised, which only the plan home may publish). It leaves the Decisions page answered by the
 * First Mate in its own words, choosing none of the options, so nothing an option would start (a docs publish) runs.
 */
export async function closeNotNeeded(
  root: string,
  id: string,
  why: string,
  o: DecisionFileOptions = {},
): Promise<PlanItem> {
  if (why.trim() === "")
    throw new PlanError("--not-needed needs the reason, in plain words");
  const done = await answerInPlan(
    root,
    {
      id,
      option: CUSTOM_OPTION,
      words: `${NOT_NEEDED} ${why.trim()}`,
      by: "first-mate",
    },
    o,
  );
  await recordDecision(root, done.id, o);
  return done;
}

/**
 * After a decision is answered, the decisions closed as copies of it take its answer (task P10.SS1.SH1.T160).
 * Returns the ids that took it.
 */
export async function copyAnswers(
  root: string,
  from: PlanItem,
  o: DecisionFileOptions = {},
): Promise<string[]> {
  const answer = from.hold?.answer;
  if (answer === undefined) return [];
  const waiting = (p: import("./plan-store.ts").Plan) =>
    p.items.filter(
      (i) =>
        i.hold?.copyOf === from.id &&
        i.hold.state === "answered" &&
        i.hold.answer?.words.startsWith(COPY_WAITING) === true,
    );
  const now = readPlan(root, o);
  if (now === undefined || waiting(now).length === 0) return [];
  const ids = await updatePlan(root, answeringDecision(o), (current) => {
    const plan = requirePlanIn(current);
    const hit = waiting(plan);
    if (hit.length === 0) return { plan: undefined, result: [] as string[] };
    const ids = hit.map((i) => i.id);
    return {
      plan: {
        ...plan,
        items: plan.items.map((i) => {
          if (!ids.includes(i.id)) return i;
          const h = i.hold as Hold;
          const texts = optionTexts(h.options);
          const fit = (answer.chosen ?? []).every((c) => texts.includes(c));
          const chosen = fit ? (answer.chosen ?? []) : [];
          return {
            ...i,
            hold: {
              ...h,
              answer: {
                ...answer,
                option: chosen.length === 0 ? CUSTOM_OPTION : chosen.join("; "),
                chosen,
                by: "first-mate" as const,
              },
            },
          };
        }),
      },
      result: ids,
    };
  });
  for (const id of ids) await recordDecision(root, id, o);
  return ids;
}

/** The option recorded when the Fleet Admiral answers in their own words, choosing none of the listed ones. */
export const CUSTOM_OPTION = "custom";

/** Answer a hold: store the option and the exact words, and release it. */
export async function answerHold(
  root: string,
  input: AnswerInput,
  o: DecisionFileOptions = {},
): Promise<PlanItem> {
  const done = await answerInPlan(root, input, o);
  await recordDecision(root, done.id, o);
  // Decisions closed as copies of this one take its answer now (task P10.SS1.SH1.T160).
  try {
    await copyAnswers(root, done, o);
  } catch {
    // the answer stands; the copy is made by the next answer or `fleetctl hold close`
  }
  // A lesson scan's decision (P15.SS3.SH1.T2): the lessons chosen are saved, the rest dropped.
  if (done.hold?.source?.startsWith("lesson-scan:")) {
    try {
      const { settleScanAnswer } = await import("./lesson-scan.ts");
      await settleScanAnswer(root, done.id, o);
      // Retro lessons that waited for this answer are offered now (task P29.SS3.SH1.T2).
      if (done.hold.source.startsWith("lesson-scan:retro-")) {
        const { offerRetroLessons } = await import("./retro.ts");
        await offerRetroLessons(root, o);
      }
    } catch {
      // the answer stands; the next `fleetctl lesson scan` saves what it chose
    }
  }
  // An answer against the recommendation is a correction: it becomes a proposed lesson (P15.SS3.SH1.T1).
  // A permission prompt's answer is no lesson: allowing a tool is not a correction of a recommendation.
  if (done.hold !== undefined && done.hold.kind !== "permission") {
    try {
      const { proposeFromDecision } = await import("./lesson-corrections.ts");
      await proposeFromDecision(root, done.id, done.hold, o);
    } catch {
      // the answer stands without the proposal
    }
  }
  // A decision made from a worker's needs-decision report closes that report with it (task P10.SS1.SH1.T121).
  if (done.hold?.source?.startsWith("report:")) {
    try {
      await holdReportedDecisions(root, o);
    } catch {
      // the answer stands; the next hold sync or bearings closes the report
    }
  }
  return done;
}

function answerInPlan(
  root: string,
  input: AnswerInput,
  o: PlanOptions,
): Promise<PlanItem> {
  return updatePlan(root, answeringDecision(o), (current) => {
    const plan = requirePlanIn(current);
    const item = heldItem(plan, input.id);
    const hold = item.hold as Hold;
    if (hold.state === "answered")
      throw new PlanError(`${input.id} is already answered`);
    const texts = optionTexts(hold.options);
    const pick = (o: string): string | undefined => {
      if (/^\d+$/.test(o) && texts[Number(o) - 1] !== undefined)
        return texts[Number(o) - 1];
      if (texts.includes(o)) return o;
      return o === CUSTOM_OPTION ? CUSTOM_OPTION : undefined;
    };
    const asked = [input.option, ...(input.more ?? [])];
    const picked = asked.map(pick);
    if (picked.includes(undefined))
      throw new PlanError(
        `--option must be one of: ${texts.map((x, i) => `${i + 1}. ${x}`).join("; ")}`,
      );
    const chosenList = [...new Set(picked as string[])].filter(
      (x) => x !== CUSTOM_OPTION,
    );
    if (chosenList.length > 1 && hold.multi !== true)
      throw new PlanError(
        `${input.id} takes one option; only a multi-select decision takes more`,
      );
    // Asking the level above is a step, not an answer: taken as one it would close the question with nobody asked.
    if (chosenList.includes(ASK_ABOVE) && !waitsForOwner(hold))
      throw new PlanError(
        `to ask the level above, run fleetctl hold up ${input.id} "<why>"`,
      );
    const chosen =
      chosenList.length === 0 ? CUSTOM_OPTION : chosenList.join("; ");
    if (input.words.trim() === "")
      throw new PlanError("an answer needs the Fleet Admiral's words");
    const next: PlanItem = {
      ...item,
      status: "done",
      hold: {
        ...hold,
        state: "answered",
        until: undefined,
        ...(input.copyOf === undefined ? {} : { copyOf: input.copyOf }),
        answer: {
          option: chosen,
          words: input.words,
          at: (input.now ?? new Date()).toISOString(),
          chosen: chosenList,
          ...(input.by === undefined ? {} : { by: input.by }),
          ...(input.input === undefined || input.input === ""
            ? {}
            : { input: input.input }),
          ...(input.own === undefined || input.own.trim() === ""
            ? {}
            : { own: input.own }),
          ...(input.quoted === true ? { quoted: true } : {}),
        },
      },
    };
    delete next.hold?.until;
    // The answer is what the origin waited for: once no other decision holds it, a blocked origin goes
    // back to work (plan task P9.SS1.SH2.T15: a blocked plan task stayed blocked and was listed again).
    const at = (input.now ?? new Date()).toISOString();
    const items = plan.items.map((i) => (i.id === item.id ? next : i));
    const origin = items.find((i) => i.id === hold.origin);
    const released =
      origin !== undefined &&
      origin.status === "blocked" &&
      openHoldsFor({ ...plan, items }, origin.id).length === 0;
    return {
      plan: {
        ...plan,
        items: released
          ? items.map((i) =>
              i.id === origin.id
                ? stampStatus(i, i.started === undefined ? "todo" : "doing", at)
                : i,
            )
          : items,
      },
      result: next,
    };
  });
}

/** The ledger kind of a question passed one level up; the Ship's Log shows it. */
export const QUESTION_UP_KIND = "question.up";

export interface PassUpInput {
  why: string;
  by: HoldStep["by"];
  /** Who gets it; the next level up by default. */
  to?: Holder;
  /** Only while it stands as this copy says; one that moved or was answered since is left alone. */
  from?: HoldLevelFields;
  now?: Date;
}

/**
 * Pass a question from the level that holds it to the one above (task P28.SS5.SH1.T1), with the reason on its path and
 * in the Ship's Log. Undefined when `from` no longer holds.
 */
export async function passUp(
  root: string,
  id: string,
  input: PassUpInput,
  o: DecisionFileOptions & LedgerOptions = {},
): Promise<{ item: PlanItem; from: Holder; to: Holder } | undefined> {
  const why = input.why.replace(/\s+/g, " ").trim();
  if (why === "") throw new PlanError("passing a question up needs the reason");
  const now = input.now ?? new Date();
  const moved = await updatePlan(root, o, (current) => {
    const plan = requirePlanIn(current);
    const item = heldItem(plan, id);
    const hold = item.hold as Hold;
    const asked = input.from;
    if (
      asked !== undefined &&
      (hold.state === "answered" ||
        hold.with !== asked.with ||
        (hold.path?.length ?? 0) !== (asked.path?.length ?? 0))
    )
      return { plan: undefined, result: undefined };
    if (hold.state === "answered")
      throw new PlanError(`${id} is already answered`);
    if (waitsForOwner(hold))
      throw new PlanError(
        `${id} waits for the owner already; there is no level above`,
      );
    const from = holderOf(plan, hold);
    const chain = holdersAbove(plan, hold.origin, "fighter");
    const to =
      input.to ??
      (chain[chain.findIndex((h) => h.level === from.level) + 1] as Holder);
    const up = movedUp(hold, to, { why, at: now.toISOString(), by: input.by });
    // Nobody is above the owner (`report unknown`, task P29.SS2.SH1.T1).
    if (to.level === "owner")
      up.options = up.options.filter((x) => optionTexts([x])[0] !== ASK_ABOVE);
    const next: PlanItem = { ...item, hold: up };
    return {
      plan: { ...plan, items: plan.items.map((i) => (i.id === id ? next : i)) },
      result: { item: next, from, to },
    };
  });
  if (moved === undefined) return undefined;
  await recordDecision(root, id, o);
  const { from, to, item } = moved;
  await appendEvent(
    root,
    {
      kind: QUESTION_UP_KIND,
      actor: input.by === "watcher" ? "watcher" : holderSpeaker(from),
      data: {
        task: item.hold?.origin,
        question: id,
        from: holderSpeaker(from),
        to: holderSpeaker(to),
        state: "passed up",
        why,
        line: `${id} passed up to ${holderName(to)}: ${why}`,
      },
    },
    o,
  );
  return moved;
}

/** Put a hold off to a date (YYYY-MM-DD); it stays open and keeps gating its origin. */
export async function deferHold(
  root: string,
  id: string,
  until: string,
  o: DecisionFileOptions = {},
): Promise<PlanItem> {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(until) ||
    Number.isNaN(Date.parse(`${until}T00:00:00Z`)) ||
    new Date(`${until}T00:00:00Z`).toISOString().slice(0, 10) !== until
  )
    throw new PlanError(
      `--until: expected a real date as YYYY-MM-DD, got "${until}"`,
    );
  const deferred = await updatePlan(root, o, (current) => {
    const plan = requirePlanIn(current);
    const item = heldItem(plan, id);
    const hold = item.hold as Hold;
    if (hold.state === "answered")
      throw new PlanError(`${id} is already answered`);
    const next: PlanItem = {
      ...item,
      hold: { ...hold, state: "deferred", until },
    };
    return {
      plan: {
        ...plan,
        items: plan.items.map((i) => (i.id === id ? next : i)),
      },
      result: next,
    };
  });
  await recordDecision(root, id, o);
  return deferred;
}

/**
 * The owner's standing order reaches a blocked plan task too (task P8.SS1.SH1.T84, in place of the cron job
 * that did it every 5 minutes): each blocked task with no decision, whose decision would be approved
 * automatically, is held with Unblock it (recommended) / keep blocked / drop, and so answered and released at
 * once. A task about outward work is left for the owner.
 */
export async function holdBlockedTasks(
  root: string,
  o: DecisionFileOptions = {},
): Promise<PlanItem[]> {
  // Only the plan home holds and answers these (task P10.SS1.SH1.T108): two machines doing it clash in git.
  if (!autoApproveHere(o)) return [];
  const plan = readPlan(root, o);
  if (plan === undefined) return [];
  const out: PlanItem[] = [];
  for (const t of blockedWithoutDecision(plan)) {
    const prompt = [`${BLOCKED_PROMPT}: ${t.title}`, t.blocked_reason]
      .map((x) => String(x ?? "").trim())
      .filter(Boolean)
      .join(". ");
    const options = blockedTaskOptions();
    if (!autoApprovable({ options, prompt }, t.title)) continue;
    if (blockedOutside(root, t, o)) continue;
    out.push(
      await holdTask(
        root,
        {
          origin: t.id,
          prompt,
          options,
          reasons: options[0]?.reason ?? "",
        },
        o,
      ),
    );
  }
  return out;
}

export interface BearingHold {
  id: string;
  prompt: string;
  /** The option texts. */
  options: string[];
  /** Each option with its recommendation flag and reason. */
  choices: DecisionOption[];
  /** Whether the answer may choose more than one option. */
  multi: boolean;
  /** The first recommended option. */
  recommendation: string;
  reasons: string;
  /** `open`, or `deferred` while its date is still ahead. */
  state: "open" | "deferred";
  until?: string;
  /** The work this decision gates. */
  gates: { id: string; title: string; status: string };
  /** Where the decision is recorded as open, for one held from a spec, ticket or ADR. */
  source?: string;
  /** `permission` for a prompt on the Prompts tab; absent reads as a decision (task P21.SS1.SH1.T2). */
  kind?: "permission";
  /** A permission prompt: when it is denied for want of an answer. */
  expires?: string;
  /** The level that holds it and the item that level commands; without `with` it waits for the owner. */
  with?: HoldLevel;
  holder?: string;
  category?: Category;
  /** Since when that level holds it, and when its wake was queued. */
  since?: string;
  woken?: string;
}

export interface AnsweredHold {
  id: string;
  /** The task the decision was asked about (task P8.SS1.SH1.T70: the screen covers that task's row with it). */
  origin?: string;
  prompt: string;
  option: string;
  words: string;
  at: string;
  /** Who answered, when the record says (task P10.SS1.SH1.T134). */
  by?: AnswerBy;
  /** The level that held it when it was answered, and that level's item. */
  with?: HoldLevel;
  holder?: string;
  /** The docs update decision: how the publish its answer started went (task P2.SS1.SH1.T42). */
  publish?: NonNullable<Hold["publish"]>;
}

export interface SpacedockAnswered {
  spacedock: string;
  path: string;
  holds: AnsweredHold[];
}

const heldWith = (h: HoldLevelFields) => ({
  ...(h.with === undefined ? {} : { with: h.with }),
  ...(h.holder === undefined ? {} : { holder: h.holder }),
});

/** Who holds an open decision, for a line of text. */
export const heldByName = (h: Pick<BearingHold, "with" | "holder">): string =>
  holderName({
    level: h.with ?? "owner",
    ...(h.holder === undefined ? {} : { item: h.holder }),
  });

/** The answered holds of one repository, newest first. */
export function answeredHolds(
  root: string,
  o: PlanOptions = {},
): AnsweredHold[] {
  const plan = readPlan(root, o);
  const out: AnsweredHold[] = [];
  // Task P8.SS1.SH1.T84: a decision on file whose task this plan lacks is listed from its file.
  for (const r of fileOnlyDecisions(root, plan))
    if (r.answer !== undefined)
      out.push({
        id: r.id,
        origin: r.origin,
        prompt: r.prompt,
        option: r.answer.option,
        words: r.answer.words,
        at: r.answer.at,
        ...(r.answer.by === undefined ? {} : { by: r.answer.by }),
        ...heldWith(r),
        ...(r.publish === undefined ? {} : { publish: r.publish }),
      });
  for (const i of plan?.items ?? []) {
    const a = i.hold?.answer;
    if (i.hold === undefined || a === undefined) continue;
    out.push({
      id: i.id,
      origin: i.hold.origin,
      prompt: i.hold.prompt,
      option: a.option,
      words: a.words,
      at: a.at,
      ...(a.by === undefined ? {} : { by: a.by }),
      ...heldWith(i.hold),
      ...(i.hold.publish === undefined ? {} : { publish: i.hold.publish }),
    });
  }
  return out.sort((x, y) => y.at.localeCompare(x.at));
}

export interface SpacedockBearings {
  spacedock: string;
  path: string;
  holds: BearingHold[];
}

/** The open holds of one repository. A deferred hold whose date has come counts as open. */
export function openHolds(
  root: string,
  o: PlanOptions = {},
  today: string = new Date().toISOString().slice(0, 10),
): BearingHold[] {
  const plan = readPlan(root, o);
  const out: BearingHold[] = [];
  const items = [
    ...(plan?.items ?? []),
    // Task P8.SS1.SH1.T84: a decision on file whose task this plan lacks is listed from its file.
    ...fileOnlyDecisions(root, plan).map(
      (r): PlanItem =>
        ({
          id: r.id,
          level: "task",
          parent: null,
          title: r.title,
          status: r.state === "answered" ? "done" : "blocked",
          desc: r.reasons,
          hold: {
            origin: r.origin,
            prompt: r.prompt,
            options: r.options,
            ...(r.multi ? { multi: true } : {}),
            ...(r.kind === undefined ? {} : { kind: r.kind }),
            ...(r.expires === undefined ? {} : { expires: r.expires }),
            reasons: r.reasons,
            state: r.state,
            ...(r.until === undefined ? {} : { until: r.until }),
            ...(r.source === undefined ? {} : { source: r.source }),
            ...levelFields(r),
          },
          origin_title: r.origin_title,
        }) as PlanItem & { origin_title?: string },
    ),
  ];
  for (const i of items) {
    const h = i.hold;
    if (h === undefined || h.state === "answered") continue;
    const origin = items.find((x) => x.id === h.origin);
    const fileTitle = (i as PlanItem & { origin_title?: string }).origin_title;
    const waiting = h.state === "deferred" && (h.until ?? "") > today;
    const since = heldSince(h);
    out.push({
      id: i.id,
      prompt: h.prompt,
      options: optionTexts(h.options),
      choices: normalizeOptions(h.options),
      multi: h.multi === true,
      recommendation:
        (
          normalizeOptions(h.options).find((o) => o.recommended) ??
          normalizeOptions(h.options)[0]
        )?.text ?? "",
      reasons: h.reasons,
      state: waiting ? "deferred" : "open",
      ...(waiting ? { until: h.until } : {}),
      gates: {
        id: h.origin,
        title: origin?.title ?? fileTitle ?? "",
        status: origin?.status ?? "",
      },
      ...(h.source === undefined ? {} : { source: h.source }),
      ...(h.kind === "permission" ? { kind: "permission" as const } : {}),
      ...(h.expires === undefined ? {} : { expires: h.expires }),
      ...heldWith(h),
      ...(h.category === undefined ? {} : { category: h.category }),
      ...(since === undefined ? {} : { since }),
      ...(h.woken === undefined ? {} : { woken: h.woken }),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Command line

export interface HoldCommandOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  cwd?: string;
  platform?: Platform;
  home?: string;
  /** The environment a proof window is told by (tests); this program's own by default. */
  env?: Record<string, string | undefined>;
  /** The caller's terminal role; default asks herdr-core. Tests pass a stand-in. */
  callerRole?: () => Promise<string | undefined>;
  /** The caller's terminal labels, as src/plan-rights.ts takes them (tests). */
  callerLabels?: () => Promise<Readonly<Record<string, string>> | undefined>;
  /** Where `hold suggest` asks (tests); the fleet's own providers by default. */
  suggest?: SuggestDeps;
  /** Where `hold publish-docs` builds and how it pushes (tests); the fleet's machines by default. */
  publishDeps?: Pick<PublishJobDeps, "places" | "pushHere">;
  /** Starts the docs publish when the owner chooses it (tests); `bun run pages:publish` by default. */
  publishDocs?: DocsPublisher;
}

/** After any answer: the docs update decision finishes its Task and, when chosen, starts the one publish. */
async function docsAfterAnswer(
  root: string,
  id: string,
  o: HoldCommandOptions,
  po: PlanOptions,
  name: string,
): Promise<void> {
  try {
    const line = await afterDocsAnswer(root, id, {
      ...po,
      ...(o.publishDocs === undefined ? {} : { publish: o.publishDocs }),
    });
    if (line !== undefined) o.out(line);
  } catch (e) {
    o.err(
      `${name}: the docs update was not started: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/** After any answer: an archive question of a de-registered project commits and pushes when he said so. */
async function archiveAfterAnswer(
  root: string,
  id: string,
  o: HoldCommandOptions,
  name: string,
): Promise<void> {
  try {
    const { settleArchiveAnswer } = await import("./archive-publish.ts");
    const line = await settleArchiveAnswer(root, id);
    if (line !== undefined) o.out(line);
  } catch (e) {
    o.err(
      `${name}: the answer stands, but the archive was not pushed: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * `fleetctl hold suggest <id>`: 2 to 4 suggested options for a decision that has fewer than two, from the
 * cheap model, asked once and kept (src/decision-suggest-cache.ts). `<id>` is an open hold, whose options
 * are then filled in on the hold itself, or a plan task with no hold, whose suggestions are only kept.
 */
async function suggestFor(
  root: string,
  id: string,
  o: HoldCommandOptions,
  po: PlanOptions,
): Promise<{
  options: DecisionOption[] | null;
  cached: boolean;
  /** True when no model answered and the fixed fallback stands in (plan task P8.SS1.SH1.T52). */
  fallback?: boolean;
  warning?: string;
}> {
  const plan = readPlan(root, po);
  const item = plan === undefined ? undefined : findItem(plan, id);
  const hold = item?.hold;
  if (hold !== undefined && hold.state === "answered")
    throw new PlanError(`${id} is already answered`);
  // Options of its own (not only the fixed fallback) are final; fallback ones may still be replaced.
  if (hold !== undefined && !needsSuggestion(hold.options))
    return { options: normalizeOptions(hold.options), cached: true };
  const prompt =
    hold?.prompt ??
    [item?.title, item?.blocked_reason, item?.desc]
      .map((x) => String(x ?? "").trim())
      .filter(Boolean)
      .join("\n\n");
  const key = `${root.replaceAll("\\", "/").toLowerCase()}|${id}`;
  const asked = await suggestedFor(key, prompt, o.suggest ?? { home: o.home });
  // No model answered: the fixed fallback stands in, so a decision is never left without options.
  const got: {
    options: DecisionOption[];
    cached: boolean;
    fallback?: boolean;
    warning?: string;
  } =
    asked.options !== null
      ? { options: asked.options, cached: asked.cached }
      : {
          options: withFallback(
            hold === undefined ? [] : normalizeOptions(hold.options),
            hold === undefined ? "task" : "hold",
            prompt,
          ),
          cached: false,
          fallback: true,
          warning: "no model answered; the fixed fallback options stand in",
        };
  if (hold !== undefined) {
    const options = got.options;
    await updatePlan(root, po, (current) => {
      const p = requirePlanIn(current);
      const it = heldItem(p, id);
      const h = it.hold as Hold;
      if (h.state === "answered" || !needsSuggestion(h.options))
        return { plan: undefined, result: undefined };
      const next: PlanItem = {
        ...it,
        hold: { ...h, options, reasons: recommendedReasons(options) },
      };
      return {
        plan: { ...p, items: p.items.map((i) => (i.id === id ? next : i)) },
        result: undefined,
      };
    });
    await recordDecision(root, id, po);
  }
  return got;
}

/**
 * Ask for a decision's options in a detached `fleetctl hold suggest`, so raising a decision never waits on
 * a model. Off when FLEETCTL_NO_BG_SUGGEST is set (the test preload sets it). Returns whether it started.
 */
export function suggestInBackground(root: string, id: string): boolean {
  if (process.env.FLEETCTL_NO_BG_SUGGEST) return false;
  try {
    // This same program: the compiled binary, or `bun src/cli.ts` from a checkout (as selfCommand in self-command.ts).
    const entry = join(import.meta.dir, "cli.ts");
    const [program, ...lead] = existsSync(entry)
      ? [process.execPath, entry]
      : [process.execPath];
    const kid = spawn(
      program as string,
      [...lead, "hold", "suggest", id, "--root", root],
      { detached: true, stdio: "ignore", windowsHide: true },
    );
    kid.on("error", () => {});
    kid.unref();
    return true;
  } catch {
    return false;
  }
}

export const HOLD_USAGE = [
  "Usage: fleetctl hold <task> --prompt <question> (--option <text> --reason <why>) x 2 to 4 --recommend <number|text> [--recommend ...] [--multi]",
  "       fleetctl hold <task> --prompt <question> [--no-suggest]  (fewer than two options: a warning, then a cheap model suggests 2 to 4, or the fixed fallback is added)",
  "       fleetctl hold answer <id> --option <text|number> --words <words> [--owner-words: they are the Fleet Admiral's exact words, so the answer counts as theirs]",
  "       fleetctl answer <id> [--option <text|number> ...] [--words <words>] [--by <level>] [--input <owner input id>]  (options, your own words, or both; several --option only on a --multi decision; --by is commander, captain, commodore, admiral, first-mate or fleet-admiral: the level that holds the question; it defaults to first-mate, for an agent to its own level, and the Decisions page sends fleet-admiral)",
  "       fleetctl hold up <id> <why>  (pass a question you cannot or may not answer one level up; taste, money, an application, a destructive step and anything outside the ask always go up to the owner)",
  "       fleetctl hold defer <id> --until <YYYY-MM-DD>",
  "       fleetctl hold close <id> --as-copy-of <id>  (First Mate only: close a duplicate decision; it takes the other's answer when it arrives)",
  "       fleetctl hold close <id> --not-needed <why>  (First Mate only: close a decision that needs no answer; nothing is chosen, nothing runs)",
  "       fleetctl hold suggest <id|task> [--json]  (2 to 4 options from a cheap model for a decision with none, else the fixed fallback; a model answer is kept)",
  "       fleetctl hold list [--json]",
  "       fleetctl hold publish-docs <id> [--commit <sha>]  (the docs update decision: publish where Docker answers and keep the outcome on it)",
  "       fleetctl hold auto-publish-docs [--commit <sha>]  (the automatic docs publish a manuals merge starts; [docs] auto_publish in ops.toml)",
  "       fleetctl hold docs-answer [publish|not-now|ask]  (show or change the owner's standing answer to the docs question)",
  "       fleetctl hold sync  (bring the decisions on file in .fleet-decisions/ and the plan together; bearings does it too)",
  "       fleetctl hold commit [--no-push]  (commit the changed decision files on the checkout's branch, then push when only decisions wait to go; hold and answer start it)",
  "       every command also takes --root <path> (default: the current folder's repository)",
];

/**
 * Who `--by` says answered (task P10.SS1.SH1.T134). No `--by` is the First Mate: the supervisor and the agents run
 * `fleetctl answer` without it, and only the Decisions page, which sends `--by fleet-admiral`, speaks for him.
 */
function answeredBy(
  f: Flags,
  env?: Record<string, string | undefined>,
): AnswerBy {
  // Task P30.SS1.SH1.T21: a proof or test window never speaks for the Fleet Admiral, whatever it says. `hold answer`
  // sends no `--by` and records his words, so it is marked too.
  const given = f.values.get("by")?.[0];
  if (
    (given === undefined || given === "fleet-admiral") &&
    fromProofWindow(env)
  )
    return "proof";
  const said = f.values.get("by")?.[0];
  const v =
    said === "owner"
      ? "fleet-admiral"
      : said === undefined || isHoldLevel(said)
        ? "first-mate" // which level it was stays on the hold, as `with`
        : said;
  if (!(ANSWER_BY as readonly string[]).includes(v))
    throw new PlanError(`--by must be one of: ${ANSWER_BY.join(", ")}`);
  return v as AnswerBy;
}

/**
 * Only the owner or the supervisor answers a decision (task P30.SS1.SH1.T47). An agent that proves the Decisions
 * page in a proof window on a throwaway project still can: nothing real reads that answer.
 */
async function refuseAgentAnswer(
  root: string,
  o: HoldCommandOptions,
): Promise<void> {
  if (fromProofWindow(o.env) && temporaryFolder(root)) return;
  const { refuseAgent } = await import("./agent-guard.ts");
  await refuseAgent("answers a decision", o);
}

/** The level `--by` names, undefined when it is not given; the First Mate and the Orchestrator are one role. */
function saidLevel(f: Flags): HoldLevel | undefined {
  const by = f.values.get("by")?.[0];
  if (by === undefined) return undefined;
  if (by === "first-mate") return "orchestrator";
  if (by === "fleet-admiral" || by === "proof") return "owner";
  if (isHoldLevel(by)) return by;
  throw new PlanError(
    `--by must be one of: ${HOLD_LEVELS.join(", ")}, first-mate, fleet-admiral, proof`,
  );
}

const sameItem = (a: string | undefined, b: string | undefined): boolean =>
  a?.toLowerCase() === b?.toLowerCase();

/** The agent that runs this on the project in `root`, unless it only tries things out in temporary folders. */
async function agentOn(root: string, o: HoldCommandOptions) {
  if (fromProofWindow(o.env) && temporaryFolder(root)) return undefined;
  const { holderIn } = await import("./plan-rights.ts");
  return holderIn(root, o);
}

/** Refuse an agent that is not the holder `at` of question `id`. */
function refuseOtherLevel(
  id: string,
  at: Holder,
  agent: NonNullable<Awaited<ReturnType<typeof agentOn>>>,
): void {
  if (
    agent.own &&
    agent.rank === at.level &&
    sameItem(agent.item, at.item) &&
    agent.item !== undefined
  )
    return;
  const me = `the ${RANKS[agent.rank].title}${agent.item === undefined ? "" : ` of ${agent.item}`}`;
  throw new PlanError(
    `refused: ${id} is held by ${holderName(at)}, and ${me} runs this. Only the level that holds a question answers it or passes it up`,
  );
}

/**
 * Whether the caller may answer decision `id` (task P28.SS5.SH1.T1), and who the answer is by. A question is answered
 * by the level that holds it, and one of the owner's categories by the owner alone. The owner may answer any. A decision
 * no level holds is answered as before: by the owner, or by the First Mate for him.
 */
async function answerRights(
  root: string,
  id: string,
  f: Flags,
  o: HoldCommandOptions,
): Promise<AnswerBy> {
  const said = saidLevel(f);
  const plan = readPlan(root, pathOpts(o));
  const hold = plan?.items.find((i) => i.id === id)?.hold;
  const tryOut = fromProofWindow(o.env) && temporaryFolder(root);
  const lead = async () => {
    if (tryOut) return undefined;
    const { leadCaller } = await import("./agent-guard.ts");
    return leadCaller(o);
  };
  const own = "it signs with its own name (--by first-mate)";
  if (plan === undefined || hold === undefined || hold.with === undefined) {
    if (said !== undefined && said !== "owner" && said !== "orchestrator")
      throw new PlanError(
        `refused: ${id} waits for the owner, not for the ${RANKS[said].title}`,
      );
    await refuseAgentAnswer(root, o);
    const who = said === "owner" ? await lead() : undefined;
    if (who !== undefined && who !== "unknown")
      throw new PlanError(
        `refused: this runs in the First Mate's terminal, and ${own}`,
      );
    return answeredBy(f, o.env);
  }
  const at = holderOf(plan, hold);
  const agent = await agentOn(root, o);
  let level = said ?? "orchestrator";
  if (agent !== undefined) {
    if (said === "owner")
      throw new PlanError(
        `refused: an agent (${RANKS[agent.rank].title}) runs this, and only the owner's own act answers as the owner; a window started from an agent's terminal counts as that agent`,
      );
    refuseOtherLevel(id, at, agent);
    if (said !== undefined && said !== at.level)
      throw new PlanError(
        `refused: ${holderName(at)} runs this and signs as itself; leave --by out or give --by ${at.level}`,
      );
    level = at.level;
  } else {
    const by = answeredBy(f, o.env);
    if (said === "owner" || by === "proof") {
      await refuseAgentAnswer(root, o);
      const who = await lead();
      if (who === "unknown")
        throw new PlanError(
          "refused: herdr-core does not answer, so it cannot be told whose terminal this is, and only the owner answers as the owner; try again",
        );
      if (who !== undefined)
        throw new PlanError(
          `refused: this runs in the First Mate's terminal, and only the owner's own act answers as the owner; ${own}; a window started from that terminal counts as it`,
        );
      return by;
    }
    if (level !== "orchestrator" && !temporaryFolder(root)) {
      const who = await lead();
      if (who !== undefined && who !== "unknown")
        throw new PlanError(
          `refused: this runs in the First Mate's terminal, and ${own}`,
        );
    }
    if (level !== at.level)
      throw new PlanError(
        at.level === "owner"
          ? `refused: ${id} waits for the owner, who answers it on the Decisions page`
          : `refused: ${id} is held by ${holderName(at)}, and only that level answers it`,
      );
  }
  if (ownersOnly(hold))
    throw new PlanError(
      `refused: ${id} is ${CATEGORY_WORDS[hold.category as Category]}, which only the owner answers, on the Decisions page. Pass it up: fleetctl hold up ${id} "<why>"`,
    );
  return "first-mate";
}

/**
 * An answer of a Captain, a Commodore or an Admiral goes to the Task that asked, in its inbox. The First Mate sends its
 * own, and the owner's, as before; a Commander speaks to its Fighter directly.
 */
async function tellAsker(
  root: string,
  item: PlanItem,
  o: HoldCommandOptions,
): Promise<void> {
  const h = item.hold as Hold;
  if (h.with === "commander") {
    o.out("tell your Fighter the answer: hc send <its terminal> '<answer>'");
    return;
  }
  if (h.with !== "captain" && h.with !== "commodore" && h.with !== "admiral")
    return;
  const { defaultCore, sendInbox, tellAgent } = await import("./inbox.ts");
  const { MAX_LINE } = await import("./report.ts");
  const { option, own } = h.answer as NonNullable<Hold["answer"]>;
  const said = [option === CUSTOM_OPTION ? "" : option, own ?? ""]
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(". ");
  const line = `${heldByName(h)} answered ${item.id}: ${said}`;
  try {
    const { num } = await sendInbox(root, h.origin, line.slice(0, MAX_LINE), {
      ...pathOpts(o),
      from: holderSpeaker({
        level: h.with,
        ...(h.holder === undefined ? {} : { item: h.holder }),
      }),
    });
    const told = await tellAgent(
      root,
      h.origin,
      num,
      line,
      defaultCore,
      o.platform ?? (process.platform as Platform),
    ).catch((e) => String((e as Error).message));
    o.out(`sent to ${h.origin}, message ${num}: ${told}`);
  } catch (e) {
    o.err(
      `fleetctl answer: ${h.origin} was not told: ${(e as Error).message}; send it with fleetctl inbox send ${h.origin} '<answer>'`,
    );
  }
}

/** `fleetctl hold up <id> "<why>"`: the level that holds a question passes it to the one above. */
async function holdUpCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  try {
    const f = parseFlags(args, ["root"], []);
    const [id, why] = f.positional;
    if (id === undefined || why === undefined || f.positional.length !== 2)
      throw new PlanError(
        'up needs the decision id and the reason: fleetctl hold up <id> "<why>"',
      );
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const plan = requirePlanIn(readPlan(root, po));
    const hold = heldItem(plan, id).hold as Hold;
    const at = holderOf(plan, hold);
    // The First Mate and the owner stand above every level, so either may move a question up from any.
    const agent = await agentOn(root, o);
    if (agent !== undefined) refuseOtherLevel(id, at, agent);
    const moved = await passUp(root, id, { why, by: at.level }, po);
    if (moved !== undefined)
      o.out(`${id} is now held by ${holderName(moved.to)}`);
    return 0;
  } catch (e) {
    return fail(o, "fleetctl hold up", e);
  }
}

/**
 * `fleetctl answer <id> [--option <text|number>] [--words <words>]`: an option alone records the
 * option's text as the words; words alone are a custom decision; both are kept as given.
 */
export async function runAnswerCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  try {
    const f = parseFlags(args, ["option", "words", "root", "by", "input"], []);
    if (f.positional.length !== 1)
      throw new PlanError("answer needs one argument: the decision id");
    const id = f.positional[0] as string;
    const by = await answerRights(
      findRepoRoot(one(f, "root") ?? o.cwd ?? ".", pathOpts(o)),
      id,
      f,
      o,
    );
    // An owner input sent again after a restart (task P10.SS1.SH1.T234): answered by it already, nothing more.
    const inputId = one(f, "input");
    if (inputId !== undefined && inputId !== "") {
      const plan = readPlan(
        findRepoRoot(one(f, "root") ?? o.cwd ?? ".", pathOpts(o)),
        pathOpts(o),
      );
      const had =
        plan === undefined ? undefined : findItem(plan, id).hold?.answer;
      if (had?.input === inputId) {
        o.out(`answered ${id}: ${had.option} (already, by input ${inputId})`);
        return 0;
      }
    }
    const given = f.values.get("option") ?? [];
    const option = given[0];
    const more = given.slice(1);
    const words = one(f, "words");
    const noWords = words === undefined || words.trim() === "";
    if (option === undefined && noWords)
      throw new PlanError("answer needs --option, --words or both");
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const useOption = option ?? CUSTOM_OPTION;
    let useWords = words ?? "";
    if (noWords) {
      const plan = readPlan(root, po);
      const hold = plan === undefined ? undefined : findItem(plan, id).hold;
      if (hold === undefined) throw new PlanError(`${id} is not a held task`);
      const texts = optionTexts(hold.options);
      useWords = [useOption, ...more]
        .map((x) => (/^\d+$/.test(x) ? texts[Number(x) - 1] : undefined) ?? x)
        .join("; ");
    }
    const item = await answerHold(
      root,
      {
        id,
        option: useOption,
        more,
        words: useWords,
        by,
        ...(inputId === undefined ? {} : { input: inputId }),
        ...(noWords ? {} : { own: useWords }),
      },
      po,
    );
    o.out(`answered ${item.id}: ${item.hold?.answer?.option}`);
    if (by === "first-mate") await tellAsker(root, item, o);
    await docsAfterAnswer(root, item.id, o, po, "fleetctl answer");
    await archiveAfterAnswer(root, item.id, o, "fleetctl answer");
    try {
      const plan = readPlan(root, po);
      if (plan !== undefined)
        await fileDecision(root, plan, item.id, { home: o.home });
    } catch (e) {
      o.err(
        `fleetctl answer: the decision was not filed in Memory Alpha: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return 0;
  } catch (e) {
    return fail(o, "fleetctl answer", e);
  }
}

export const BEARINGS_USAGE =
  "Usage: fleetctl bearings [--json | --schema] [--root <path>]";

interface Flags {
  values: Map<string, string[]>;
  positional: string[];
  json: boolean;
  schema: boolean;
  multi: boolean;
  noSuggest: boolean;
  noAuto: boolean;
  ownerWords: boolean;
  noPush: boolean;
}

function parseFlags(args: string[], names: string[], bools: string[]): Flags {
  const values = new Map<string, string[]>();
  const positional: string[] = [];
  let json = false;
  let schema = false;
  let multi = false;
  let noSuggest = false;
  let noAuto = false;
  let noPush = false;
  let ownerWords = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = a.slice(2, eq === -1 ? undefined : eq);
    if (bools.includes(name)) {
      if (eq !== -1) throw new PlanError(`--${name} takes no value`);
      if (name === "json") json = true;
      if (name === "schema") schema = true;
      if (name === "multi") multi = true;
      if (name === "no-suggest") noSuggest = true;
      if (name === "no-auto") noAuto = true;
      if (name === "no-push") noPush = true;
      if (name === "owner-words") ownerWords = true;
    } else if (names.includes(name)) {
      let v: string;
      if (eq !== -1) v = a.slice(eq + 1);
      else {
        const next = args[i + 1];
        if (next === undefined) throw new PlanError(`--${name} needs a value`);
        v = next;
        i++;
      }
      values.set(name, [...(values.get(name) ?? []), v]);
    } else throw new PlanError(`unknown option --${name}`);
  }
  return {
    values,
    positional,
    json,
    schema,
    multi,
    noSuggest,
    noAuto,
    noPush,
    ownerWords,
  };
}

/** The options of an agent's decision from `--option`, `--reason` and `--recommend`; refuses plainly. */
export function decisionOptions(f: Flags, texts: string[]): DecisionOption[] {
  try {
    return optionsFromFlags(
      texts,
      f.values.get("reason") ?? [],
      f.values.get("recommend") ?? [],
    );
  } catch (e) {
    throw new PlanError(e instanceof Error ? e.message : String(e));
  }
}

function one(f: Flags, name: string): string | undefined {
  const v = f.values.get(name);
  if (v === undefined) return undefined;
  if (v.length > 1) throw new PlanError(`--${name} given twice`);
  return v[0];
}

function pathOpts(o: HoldCommandOptions): PlanOptions {
  return {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home ?? homedir(),
  };
}

function fail(o: HoldCommandOptions, name: string, e: unknown): number {
  if (e instanceof LedgerError) {
    o.err(`${name}: ${e.message}`);
    return 1;
  }
  if (e instanceof PlanError) {
    o.err(`${name}: ${e.message}`);
    for (const p of e.problems) o.err(`${name}: ${p}`);
    return 1;
  }
  throw e;
}

/**
 * `fleetctl hold publish-docs <id> [--commit <sha>]` (task P2.SS1.SH1.T42): the publish the answer
 * "Publish the docs update" starts in the background, and the way to try again by hand. It builds where
 * Docker answers and keeps "running", then "published" or "failed" with the reason, on the decision.
 */
async function publishDocsCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  const name = "fleetctl hold publish-docs";
  try {
    const f = parseFlags(args, ["root", "commit"], []);
    const po = pathOpts(o);
    if (f.positional.length !== 1)
      throw new PlanError("publish-docs needs one argument");
    const id = f.positional[0] as string;
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const plan = readPlan(root, po);
    const item = plan === undefined ? undefined : findItem(plan, id);
    if (item?.hold?.source?.startsWith(DOCS_SOURCE) !== true)
      throw new PlanError(`${id} is not a docs update decision`);
    const why = publishStopped(root, po);
    if (why !== undefined) throw new PlanError(why);
    const commit = one(f, "commit") ?? publishTip(root);
    if (commit === undefined)
      throw new PlanError("the default branch could not be read");
    const r = await runPublishJob(root, id, commit, {
      ...po,
      ...(o.publishDeps?.places === undefined
        ? {}
        : { places: o.publishDeps.places }),
      pushHere: guardedPush(
        root,
        o.publishDeps?.pushHere ?? pushStagedHere(root),
        po,
      ),
      note: (l) => o.out(`[publish] ${l}`),
    });
    (r.ok ? o.out : o.err)(r.status.line);
    return r.ok ? 0 : 1;
  } catch (e) {
    return fail(o, name, e);
  }
}

/**
 * `fleetctl hold auto-publish-docs [--commit <sha>]` (task P10.SS1.SH1.T153): the background job a merge
 * that changed the manuals starts when `[docs] auto_publish` is on; also the way to run it by hand.
 */
async function autoPublishDocsCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  const name = "fleetctl hold auto-publish-docs";
  try {
    const f = parseFlags(args, ["root", "commit"], []);
    if (f.positional.length > 0)
      throw new PlanError("auto-publish-docs takes no arguments");
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const commit = one(f, "commit") ?? publishTip(root);
    if (commit === undefined)
      throw new PlanError("the default branch could not be read");
    const r = await runAutoPublish(root, commit, {
      ...po,
      note: (l) => o.out(`[publish] ${l}`),
    });
    (r.ok ? o.out : o.err)(r.status.line);
    return r.ok ? 0 : 1;
  } catch (e) {
    return fail(o, name, e);
  }
}

/**
 * `fleetctl hold docs-answer <publish|not-now|ask>` (task P30.SS2.SH5.T6): change the owner's standing answer
 * to "publish the docs update?"; with no argument, say what it is. Refused to agents, as answering is.
 */
async function docsAnswerCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  const name = "fleetctl hold docs-answer";
  try {
    const f = parseFlags(args, ["root"], []);
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const [value, ...more] = f.positional;
    if (value === undefined) {
      o.out(standingAnswer(root, po));
      return 0;
    }
    if (
      more.length > 0 ||
      !(STANDING_ANSWERS as readonly string[]).includes(value)
    )
      throw new PlanError(`give one of: ${STANDING_ANSWERS.join(", ")}`);
    await refuseAgentAnswer(root, o);
    // Only the plan home publishes, and its file is the one read: a change made elsewhere would do nothing.
    if (!raisesDocsDecision(po))
      throw new PlanError(
        `not changed: only the plan home publishes; run this on ${planHome(po) ?? "the plan home"}: fleetctl hold docs-answer ${value}`,
      );
    await setStandingAnswer(root, value as StandingAnswer, po);
    await syncDocs(root, po);
    o.out(`docs update standing answer: ${value}`);
    return 0;
  } catch (e) {
    return fail(o, name, e);
  }
}

/** `fleetctl hold sync | commit` (task P8.SS1.SH1.T84). */
async function decisionFilesCommand(
  sub: "sync" | "commit",
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  const name = `fleetctl hold ${sub}`;
  try {
    const f = parseFlags(
      args,
      sub === "commit" ? ["root", "delay"] : ["root"],
      sub === "commit" ? ["no-push"] : [],
    );
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    if (f.positional.length > 0)
      throw new PlanError(`${sub} takes no arguments`);
    if (sub === "sync") {
      const r = await syncDecisions(root, po);
      // A worker's needs-decision report already in the ledger is held here (task P10.SS1.SH1.T121).
      const rep = await holdReportedDecisions(root, po);
      // A pending fleetctl ask approval gets its hold, once (task P21.SS1.SH1.T2); an unanswered prompt past its
      // expiry is denied.
      const carried = await holdApprovals(root, po);
      const expired = await expirePermissions(root, po);
      const written = [...r.written, ...rep.held, ...carried.held];
      if (carried.held.length > 0)
        o.out(
          `held from pending approvals: ${carried.held.length} (${carried.held.join(", ")})`,
        );
      if (carried.answered.length > 0)
        o.out(
          `answered from their recorded approval: ${carried.answered.join(", ")}`,
        );
      if (expired.length > 0)
        o.out(`denied for want of an answer: ${expired.join(", ")}`);
      o.out(
        `synced: ${written.length} file${written.length === 1 ? "" : "s"} written${written.length ? ` (${written.join(", ")})` : ""}, ${r.applied.length} taken into the plan${r.applied.length ? ` (${r.applied.join(", ")})` : ""}`,
      );
      if (rep.held.length > 0)
        o.out(
          `held from workers' reports: ${rep.held.length} (${rep.held.join(", ")})`,
        );
      if (rep.closed.length > 0)
        o.out(
          `closed by the worker's resolved report: ${rep.closed.join(", ")}`,
        );
      if (rep.resolved.length > 0)
        o.out(
          `reports resolved by their answered decision: ${rep.resolved.join(", ")}`,
        );
      return 0;
    }
    // A plan change waits a few seconds, so a burst of plan writes makes one commit (task P8.SS1.SH1.T90).
    const delay = Number(one(f, "delay") ?? 0);
    if (delay > 0) await Bun.sleep(Math.min(delay, 300) * 1000);
    clearCommitPending(root);
    const c = commitDecisions(root);
    (c.committed || !c.line.startsWith("not committed") ? o.out : o.err)(
      c.line,
    );
    if (c.line.startsWith("not committed")) {
      // A plan or decision file in conflict or unreadable: the First Mate is told, once (task P30.SS1.SH1.T73).
      if (c.blocked === true) {
        const { tellFirstMateOfUnreadable } = await import(
          "./plan-unreadable.ts"
        );
        await tellFirstMateOfUnreadable(root);
      }
      // Kept for the warnings: nothing else reads a background commit's output (task P4.SS1.SH1.T9).
      recordPush(root, false, c.line);
      return 1;
    }
    if (c.line.startsWith("kept out of git")) return 0; // a public repository: nothing to push (task P8.SS1.SH1.T91)
    // Decision commits waiting to go go at once, so the other machines' next pull has them.
    if (f.noPush) return 0;
    const p = pushDecisions(root);
    // A checkout that could not follow origin is said on stderr and fails the command (task P10.SS1.SH1.T145).
    const stuck = p.line.includes(NOT_CAUGHT_UP);
    (stuck ? o.err : o.out)(p.line);
    if (c.line.startsWith("skipped")) recordPush(root, false, c.line);
    if (stuck) return 1;
    const left = unsyncedAnswers(root, { graceMs: 0 });
    if (left.length === 0) return 0;
    o.err(unsyncedLine(root, left));
    return 1;
  } catch (e) {
    return fail(o, name, e);
  }
}

export async function runHoldCommand(
  args: string[],
  o: HoldCommandOptions,
): Promise<number> {
  const sub = args[0];
  if (sub === "publish-docs") return publishDocsCommand(args.slice(1), o);
  if (sub === "auto-publish-docs")
    return autoPublishDocsCommand(args.slice(1), o);
  if (sub === "docs-answer") return docsAnswerCommand(args.slice(1), o);
  if (sub === "up") return holdUpCommand(args.slice(1), o);
  if (sub === "sync" || sub === "commit")
    return decisionFilesCommand(sub, args.slice(1), o);
  const verb =
    sub === "answer" ||
    sub === "defer" ||
    sub === "list" ||
    sub === "suggest" ||
    sub === "close"
      ? sub
      : "hold";
  const name = verb === "hold" ? "fleetctl hold" : `fleetctl hold ${verb}`;
  if (sub === undefined) {
    for (const l of HOLD_USAGE) o.err(l);
    return 1;
  }
  try {
    const rest = verb === "hold" ? args : args.slice(1);
    const f = parseFlags(
      rest,
      {
        hold: ["prompt", "option", "reason", "recommend", "reasons", "root"],
        answer: ["option", "words", "root", "by"],
        defer: ["until", "root"],
        list: ["root"],
        suggest: ["root"],
        close: ["as-copy-of", "not-needed", "root"],
      }[verb] as string[],
      verb === "list" || verb === "suggest"
        ? ["json"]
        : verb === "hold"
          ? ["multi", "no-suggest", "no-auto"]
          : verb === "answer"
            ? ["owner-words"]
            : [],
    );
    const po = pathOpts(o);
    const root = findRepoRoot(one(f, "root") ?? o.cwd ?? ".", po);
    const want = verb === "list" ? 0 : 1;
    if (f.positional.length !== want)
      throw new PlanError(
        want === 0 ? "list takes no arguments" : `${verb} needs one argument`,
      );
    const target = f.positional[0] as string;
    if (verb === "hold") {
      const prompt = one(f, "prompt");
      const texts = f.values.get("option") ?? [];
      if (prompt === undefined) throw new PlanError("hold needs --prompt");
      let options: StoredOption[];
      let reasons: string;
      const legacy = one(f, "reasons");
      const given = f.values.get("reason") ?? [];
      if (texts.length < 2 && f.values.get("recommend") === undefined) {
        // Fewer than two options: a warning, and the fixed fallback is added at once, so the decision is
        // never without a drop-down; then a model is asked (below) and its options replace the fallback
        // ones when it answers (plan task P8.SS1.SH1.T52).
        o.err(
          `${name}: warning: ${texts.length} option${texts.length === 1 ? "" : "s"} given; a decision needs 2 to 4, so the fixed fallback options are added${f.noSuggest ? "" : " until a model suggests better ones"}`,
        );
        const own = texts.map((text, i) => ({
          text,
          recommended: i === 0,
          reason: given[i] ?? legacy ?? "",
        }));
        options = withFallback(own, "hold", prompt);
        reasons = legacy ?? recommendedReasons(options as DecisionOption[]);
      } else if (legacy !== undefined && f.values.get("reason") === undefined) {
        // FleetView's own question for a plan-blocked task: plain options and one overall reason.
        options = texts;
        reasons = legacy;
      } else {
        options = decisionOptions(f, texts);
        reasons = recommendedReasons(options as DecisionOption[]);
      }
      // The record says who raised it by hand, so the supervisor closes its own refusal question only for the First Mate's.
      const role = await (async () => {
        try {
          const { terminalRole } = await import("./agent-guard.ts");
          return await (
            o.callerRole ?? (() => terminalRole(o.env ?? process.env))
          )();
        } catch {
          return undefined;
        }
      })();
      const item = await holdTask(
        root,
        {
          origin: target,
          prompt,
          options,
          multi: f.multi,
          reasons,
          ...(role === "first-mate" || role === "orchestrator"
            ? { levels: { raisedBy: "first-mate" as const } }
            : {}),
          ...(f.noAuto ? { noAuto: true } : {}),
        },
        po,
      );
      o.out(`held ${item.id}: ${target} waits for the Fleet Admiral`);
      if (item.hold?.state === "answered") {
        o.out(
          `approved ${item.id} automatically: ${item.hold.answer?.option} (owner standing order)`,
        );
        return 0;
      }
      // Ticket 37, P8.SS1.SH1.T52: a decision held with fewer than two options is asked about when it is
      // raised. A model can take most of a minute, so the real command asks in a background fleetctl and
      // returns at once (the fallback stands meanwhile); a caller with its own model route (tests) asks inline.
      // A model that does not answer leaves the fallback, and the screen asks again later.
      if (texts.length < 2 && !f.noSuggest && o.suggest === undefined) {
        if (suggestInBackground(root, item.id))
          o.out(`  ${item.id}: asking a model for options in the background`);
      } else if (texts.length < 2 && !f.noSuggest) {
        const r = await suggestFor(root, item.id, o, po).catch((e) => ({
          options: null,
          cached: false,
          warning: e instanceof Error ? e.message : String(e),
        }));
        if (r.warning !== undefined) o.err(`${name}: ${item.id}: ${r.warning}`);
        if (r.options !== null)
          for (const [i, x] of r.options.entries())
            o.out(
              `  ${i + 1}. ${x.text}${x.recommended ? " (recommended)" : ""}: ${x.reason}`,
            );
      }
    } else if (verb === "close") {
      const of = one(f, "as-copy-of");
      const notNeeded = one(f, "not-needed");
      if ((of === undefined) === (notNeeded === undefined))
        throw new PlanError(
          "close needs one of --as-copy-of <id> or --not-needed <why>",
        );
      // First Mate only: a worker's berth never closes a decision (task P10.SS1.SH1.T160).
      const { resolveSpacedock } = await import("./report.ts");
      let berth: string | undefined;
      try {
        berth = resolveSpacedock(
          one(f, "root") ?? o.cwd ?? ".",
          po.platform,
          po.home,
        ).berth;
      } catch {
        berth = undefined;
      }
      if (berth !== undefined)
        throw new PlanError(
          "only the First Mate closes a decision; run it from the repository, not a berth",
        );
      // One of the owner's questions is closed by his answer, or as a copy of one that waits for it.
      const open = readPlan(root, po)?.items;
      const kindOf = (id: string | undefined): HoldLevelFields =>
        open?.find((i) => i.id === id)?.hold ?? {};
      const mine = kindOf(target);
      if (ownersOnly(mine) && !ownersOnly(kindOf(of)))
        throw new PlanError(
          `${target} is ${CATEGORY_WORDS[mine.category as Category]}, which only the owner closes, on the Decisions page`,
        );
      if (notNeeded !== undefined) {
        // Nothing is chosen, so nothing runs after it (no docs publish): task P10.SS1.SH1.T175.
        const item = await closeNotNeeded(root, target, notNeeded, po);
        o.out(`closed ${item.id} as not needed: ${notNeeded.trim()}`);
        return 0;
      }
      const item = await closeAsCopy(root, target, of as string, po);
      o.out(
        item.hold?.answer?.words.startsWith(COPY_WAITING)
          ? `closed ${item.id} as a copy of ${of}; it takes ${of}'s answer when it arrives`
          : `closed ${item.id} as a copy of ${of}; copied the answer: ${item.hold?.answer?.option}`,
      );
    } else if (verb === "answer") {
      const option = one(f, "option");
      const words = one(f, "words");
      if (option === undefined) throw new PlanError("answer needs --option");
      if (words === undefined) throw new PlanError("answer needs --words");
      const by = await answerRights(root, target, f, o);
      const item = await answerHold(
        root,
        {
          id: target,
          option,
          words,
          by,
          quoted: f.ownerWords && !isAutomatic(words),
        },
        po,
      );
      o.out(`answered ${item.id}: ${item.hold?.answer?.option}`);
      await docsAfterAnswer(root, item.id, o, po, name);
      await archiveAfterAnswer(root, item.id, o, name);
      // Plan task 89: the answered decision goes to Memory Alpha as an Engineering Spec; a
      // hub that cannot be reached is a warning, the answer itself stands.
      try {
        const plan = readPlan(root, po);
        if (plan !== undefined)
          await fileDecision(root, plan, item.id, { home: o.home });
      } catch (e) {
        o.err(
          `${name}: the decision was not filed in Memory Alpha: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    } else if (verb === "suggest") {
      const r = await suggestFor(root, target, o, po);
      if (f.json) o.out(JSON.stringify(r));
      else if (r.options === null) o.out(`${target}: ${r.warning}`);
      else {
        if (r.warning !== undefined) o.err(`${name}: ${target}: ${r.warning}`);
        for (const [i, x] of r.options.entries())
          o.out(
            `${i + 1}. ${x.text}${x.recommended ? " (recommended)" : ""}: ${x.reason}`,
          );
      }
    } else if (verb === "defer") {
      const until = one(f, "until");
      if (until === undefined) throw new PlanError("defer needs --until");
      const item = await deferHold(root, target, until, po);
      o.out(`deferred ${item.id} until ${until}`);
    } else {
      const holds = openHolds(root, po);
      if (f.json) o.out(JSON.stringify(holds, null, 2));
      else if (holds.length === 0) o.out("no open holds");
      else
        for (const h of holds)
          o.out(
            `${h.id}  ${h.state}${h.until ? ` until ${h.until}` : ""}  held by ${heldByName(h)}  gates ${h.gates.id}  ${h.prompt}`,
          );
    }
    return 0;
  } catch (e) {
    return fail(o, name, e);
  }
}

/** `fleetctl bearings`: the Fleet Admiral's decisions, by spacedock. */
export function runBearingsCommand(
  args: string[],
  o: HoldCommandOptions & { fleetHome?: string },
): Promise<number> {
  return withGitReads(() => bearings(args, o));
}

async function bearings(
  args: string[],
  o: HoldCommandOptions & { fleetHome?: string },
): Promise<number> {
  try {
    const f = parseFlags(args, ["root"], ["json", "schema"]);
    if (f.schema) {
      o.out(JSON.stringify(BEARINGS_SCHEMA, null, 2));
      return 0;
    }
    if (f.positional.length > 0)
      throw new PlanError("bearings takes no arguments");
    const po = pathOpts(o);
    const root = one(f, "root");
    const docks: { name: string; path: string }[] = [];
    if (root !== undefined) {
      const top = findRepoRoot(root, po);
      docks.push({
        name: top.split(/[\\/]/).filter(Boolean).pop() ?? top,
        path: top,
      });
    } else
      for (const s of listSpacedocks({ ...po, fleetHome: o.fleetHome }))
        if (s.exists) docks.push({ name: s.name, path: s.path });
    // Git's answers are left for the next read in the fleet home, never in a project (P30.SS1.SH1.T125).
    try {
      const home = { ...po, fleetHome: o.fleetHome };
      keepGitReadsIn(
        join(getFleetHome(home), "git-reads.json"),
        listSpacedocks(home).map((s) => s.path),
      );
    } catch {
      // no fleet home to read: nothing is kept
    }
    const decisions: SpacedockBearings[] = [];
    const work: SpacedockWork[] = [];
    const heldShips: SpacedockHeldShips[] = [];
    const answered: SpacedockAnswered[] = [];
    const landing: SpacedockLanding[] = [];
    const unsynced: SpacedockUnsynced[] = [];
    // What every project is asked whatever it holds, side by side before the projects are read one by one.
    await askGitAhead(
      docks.flatMap((d) =>
        planShareReads().map((args) => ({ cwd: d.path, args })),
      ),
    );
    for (const d of docks) {
      try {
        const waiting = landStatus(d.path, po).map((w) => ({
          task: w.task,
          state: w.state,
          accepted_at: w.accepted_at,
          waited_ms: w.waited_ms,
          line: waitingLine(w),
          ...(w.step === undefined ? {} : { step: w.step }),
          ...(w.reason === undefined ? {} : { reason: w.reason }),
        }));
        if (waiting.length > 0)
          landing.push({ spacedock: d.name, path: d.path, waiting });
      } catch {
        // a folder that is no longer a repository has nothing waiting to land
      }
      let holds: BearingHold[];
      try {
        // Task P8.SS1.SH1.T90: the shared plan first (a pulled plan taken in, this plan shared, a merge git left
        // unfinished on it completed), so the decisions below sit under the same tasks on every machine.
        try {
          const fixed = await finishUnmergedPlan(d.path);
          if (fixed !== undefined) o.err(`${d.name}: ${fixed}`);
          await syncPlan(d.path, po);
        } catch (e) {
          if (!(e instanceof PlanError) && !(e instanceof LedgerError)) throw e;
          o.err(`${d.name}: plan not synced: ${(e as Error).message}`);
        }
        // Task P8.SS1.SH1.T84: the decisions on file (from git, held or answered on any machine) and this
        // plan are brought together first, then each blocked task gets the decision the standing order answers.
        await syncDecisions(d.path, po).catch((e: unknown) => {
          o.err(
            `${d.name}: decisions on file not synced: ${(e as Error).message}`,
          );
        });
        // Task P10.SS1.SH1.T121: a worker's needs-decision report is held, so the page shows it.
        await holdReportedDecisions(d.path, po).catch((e: unknown) => {
          o.err(
            `${d.name}: workers' decisions not held: ${(e as Error).message}`,
          );
        });
        // Task P21.SS1.SH1.T2: pending approvals become permission holds, and a prompt past its expiry is denied.
        await holdApprovals(d.path, po).catch((e: unknown) => {
          o.err(
            `${d.name}: pending approvals not held: ${(e as Error).message}`,
          );
        });
        await expirePermissions(d.path, po).catch((e: unknown) => {
          o.err(
            `${d.name}: expired prompts not denied: ${(e as Error).message}`,
          );
        });
        await holdBlockedTasks(d.path, po).catch((e: unknown) => {
          o.err(
            `${d.name}: blocked tasks not approved: ${(e as Error).message}`,
          );
        });
        // Task P4.SS1.SH1.T1: finished work never waits on the owner. A Task in review whose branch is on main
        // is done here (and so in the shared plan); any other gets the standing order's automatic decision.
        await settleReviews(d.path, po)
          .then((r) => {
            for (const t of r.closed)
              o.err(`${d.name}: ${t} is merged already: marked done`);
            for (const t of r.accepted)
              o.err(`${d.name}: ${t} accepted automatically (standing order)`);
            for (const l of r.said) o.err(`${d.name}: ${l}`);
            // One that lacks only a proof is in the First Mate's one line instead (src/auto-unblock.ts).
            const unmerged = r.unproven.filter((u) =>
              u.lacks.includes("merge"),
            );
            for (const u of unmerged)
              o.err(`${d.name}: ${u.task} is not marked done: ${u.why}`);
            // Bearings never asks origin itself: it says how old the watcher's reading is.
            if (
              r.originRead !== undefined &&
              r.closed.length + unmerged.length > 0
            )
              o.err(
                `${d.name}: origin as the watcher read it ${ago(Date.now() - Date.parse(r.originRead))} ago`,
              );
          })
          .catch((e: unknown) => {
            o.err(
              `${d.name}: tasks in review not settled: ${(e as Error).message}`,
            );
          });
        // An open decision recorded in a spec, ticket or ADR is held here, so the Decisions page shows
        // it with nobody running fleetctl hold (P9.SS2.SH2.T2).
        await holdRecordedDecisions(d.path, po).catch((e: unknown) => {
          if (!(e instanceof PlanError) && !(e instanceof LedgerError)) throw e;
          o.err(
            `${d.name}: recorded decisions not held: ${(e as Error).message}`,
          );
        });
        // Merged changes to the manuals keep one docs update decision open; nothing is published
        // until the owner chooses to (P2.SS1.SH1.T20).
        await syncDocs(d.path, po).catch((e: unknown) => {
          o.err(
            `${d.name}: docs update decision not kept: ${(e as Error).message}`,
          );
        });
        holds = openHolds(d.path, po);
        const plan = readPlan(d.path, po);
        if (plan !== undefined) {
          const w = planWork(plan);
          if (w.inFlight.length + w.queued.length + w.recent.length > 0)
            work.push({ spacedock: d.name, path: d.path, ...w });
        }
      } catch (e) {
        if (e instanceof PlanError) continue; // a repository with an unreadable plan has no bearings
        throw e;
      }
      if (holds.length > 0)
        decisions.push({ spacedock: d.name, path: d.path, holds });
      // Task P4.SS1.SH1.T9: an answer origin does not have is said loudly, and sent again.
      try {
        const answers = unsyncedAnswers(d.path);
        if (answers.length > 0) {
          unsynced.push({ spacedock: d.name, path: d.path, answers });
          retryUnsynced(d.path);
        }
      } catch (e) {
        o.err(
          `${d.name}: answers not checked against origin: ${(e as Error).message}`,
        );
      }
      try {
        const done = answeredHolds(d.path, po).slice(0, 20);
        if (done.length > 0)
          answered.push({ spacedock: d.name, path: d.path, holds: done });
      } catch {
        // an unreadable plan has no answered decisions to show
      }
      try {
        const { ships } = listShips(d.path, po);
        const held: HeldShip[] = [];
        for (const s of ships) {
          if (s.hold === undefined) continue;
          held.push({
            ship: s.sprint,
            reason: s.hold.reason,
            limit: s.hold.limit,
            ...(s.hold.limit_usd === undefined
              ? {}
              : { limit_usd: s.hold.limit_usd }),
            ...(s.hold.rank === undefined ? {} : { rank: s.hold.rank }),
            ...(s.hold.key === undefined ? {} : { key: s.hold.key }),
            held_at: s.hold.held_at,
            resets_at: s.hold.resets_at,
            held_agents: s.hold.held_agents,
          });
        }
        if (held.length > 0)
          heldShips.push({ spacedock: d.name, path: d.path, ships: held });
      } catch {
        // unreadable bridge logs do not hide the rest of the bearings report
      }
    }
    // A de-registered project is on no list, and nothing else of it is read: only its archive question.
    if (root === undefined) {
      const { ARCHIVE_QUESTION, deregisteredFolders } = await import(
        "./archive-publish.ts"
      );
      for (const d of deregisteredFolders(
        getFleetHome({ ...po, fleetHome: o.fleetHome }),
      )) {
        try {
          const holds = openHolds(d.path, po).filter((h) =>
            h.source?.startsWith(ARCHIVE_QUESTION),
          );
          if (holds.length > 0)
            decisions.push({ spacedock: d.name, path: d.path, holds });
        } catch (e) {
          if (!(e instanceof PlanError)) throw e;
          o.err(
            `${d.name}: its archive question could not be read: ${e.message}`,
          );
        }
      }
    }
    if (f.json)
      o.out(
        JSON.stringify(
          { decisions, work, answered, heldShips, landing, unsynced },
          null,
          2,
        ),
      );
    else {
      for (const d of unsynced)
        o.out(`${d.spacedock}: ${unsyncedLine(d.path, d.answers)}`);
      if (decisions.length === 0 && heldShips.length === 0)
        o.out("no decisions waiting");
      for (const d of landing) {
        o.out(`${d.spacedock} (accepted, not landed):`);
        for (const w of d.waiting) o.out(`  ${w.line}`);
      }
      for (const d of decisions) {
        o.out(`${d.spacedock}:`);
        for (const h of d.holds)
          o.out(
            `  ${h.id}  ${h.state}${h.until ? ` until ${h.until}` : ""}  held by ${heldByName(h)}  gates ${h.gates.id} (${h.gates.title})  ${h.prompt}`,
          );
      }
      for (const d of heldShips) {
        o.out(`${d.spacedock} (held ships):`);
        for (const s of d.ships) {
          const amt = s.limit_usd === undefined ? "" : ` $${s.limit_usd}`;
          o.out(
            `  Ship ${s.ship}  held for ${s.reason} (${s.limit} limit${amt} reached; resets ${s.resets_at})`,
          );
        }
      }
      for (const w of work)
        o.out(
          `${w.spacedock}: ${w.inFlight.length} in flight, ${w.queued.length} queued, ${w.recent.length} recent`,
        );
    }
    return 0;
  } catch (e) {
    return fail(o, "fleetctl bearings", e);
  }
}
