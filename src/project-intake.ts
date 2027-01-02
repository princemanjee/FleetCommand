// `fleetctl project intake`: the grill's rounds, the spec and their state, for the window
// (spec part 5.1, part 7 ticket 15). Wired in by src/project-cli.ts.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ASK_KEYS, detailText } from "./ask.ts";
import { isGrillTask } from "./brief.ts";
import { fileOnlyDecisions } from "./decision-files.ts";
import { type DecisionOption, normalizeOptions } from "./decision-options.ts";
import { listSpacedocks } from "./fleet-home.ts";
import { normalizePath, type Platform } from "./paths.ts";
import { approvedSpec } from "./plan-gate.ts";
import {
  type AnswerBy,
  type Hold,
  type Plan,
  type PlanItem,
  readPlan,
} from "./plan-store.ts";
import type { ProjectIo } from "./project-cli.ts";
import { PROPOSAL_DIR, readProposal } from "./project-proposal-store.ts";

const USAGE = "Usage: fleetctl project intake <name> [--json]";

export type IntakeRoundState = "waiting" | "answered";

export interface IntakeAnswer {
  option: string;
  words: string;
  at: string;
  chosen?: string[];
  own?: string;
  by?: AnswerBy;
}

export interface IntakeQuestion {
  hold: string;
  prompt: string;
  options: DecisionOption[];
  multi: boolean;
  reasons: string;
  state: IntakeRoundState;
  answer?: IntakeAnswer;
}

export interface IntakeRound {
  round: number;
  hold: string;
  state: IntakeRoundState;
  questions: IntakeQuestion[];
}

export interface IntakeSpec {
  written: boolean;
  file?: string;
  approved: boolean;
  decision?: string;
  commit?: string;
}

export interface IntakeProposal {
  waiting: boolean;
  name?: string;
  areas: number;
  alsoChanged?: string[];
}

export interface ProjectIntake {
  project: string;
  task?: string;
  folder?: string;
  rounds: IntakeRound[];
  spec: IntakeSpec;
  proposal: IntakeProposal;
}

class IntakeError extends Error {}

function parseArgs(args: string[]): {
  name: string | undefined;
  json: boolean;
} {
  let name: string | undefined;
  let json = false;
  for (const a of args) {
    if (a === "--json") json = true;
    else if (a.startsWith("--")) throw new IntakeError(`unknown option ${a}`);
    else if (name === undefined) name = a;
    else throw new IntakeError(`unexpected argument ${a}`);
  }
  return { name, json };
}

function findProject(name: string): { name: string; path: string } {
  const all = listSpacedocks();
  let hits = all.filter((s) => s.name === name);
  if (hits.length === 0) {
    const path = normalizePath(name, {
      platform: process.platform as Platform,
    });
    hits = all.filter((s) => s.path === path);
  }
  if (hits.length > 1)
    throw new IntakeError(
      `${name} is ambiguous: name one by its path: ${hits.map((h) => h.path).join(", ")}`,
    );
  const s = hits[0];
  if (s === undefined) throw new IntakeError(`no project named ${name}`);
  return { name: s.name, path: s.path };
}

function findGrillTasks(plan: Plan | undefined): PlanItem[] {
  if (plan === undefined) return [];
  return plan.items.filter((i) => isGrillTask(plan, i));
}

function primaryGrillTask(tasks: PlanItem[]): PlanItem | undefined {
  for (let i = tasks.length - 1; i >= 0; i--) {
    const t = tasks[i] as PlanItem;
    if (
      detailText(t, ASK_KEYS.ask) !== undefined ||
      detailText(t, ASK_KEYS.folder) !== undefined
    )
      return t;
  }
  return tasks.at(-1);
}

function readHoldAnswer(hold: Hold): IntakeAnswer | undefined {
  if (hold.state !== "answered" || hold.answer === undefined) return undefined;
  const a = hold.answer;
  return {
    option: a.option,
    words: a.words,
    at: a.at,
    ...(a.chosen === undefined ? {} : { chosen: a.chosen }),
    ...(a.own === undefined ? {} : { own: a.own }),
    ...(a.by === undefined ? {} : { by: a.by }),
  };
}

interface HoldEntry {
  id: string;
  hold: Hold;
  /** When the question was asked (plan item creation, hold asked time, or first hold step). */
  time?: string;
}

function holdTime(hold: Hold, created?: string): string | undefined {
  return created ?? hold.asked ?? hold.path?.[0]?.at;
}

/** Sort by own time oldest first; entries with no time sort last. */
function compareByTime(a: HoldEntry, b: HoldEntry): number {
  if (a.time === b.time) return 0;
  if (a.time === undefined) return 1;
  if (b.time === undefined) return -1;
  return a.time.localeCompare(b.time);
}

/**
 * Group chronologically sorted grill decisions into rounds.
 *
 * What groups questions into one round:
 * 1. Explicit `source` (when set and non-empty): decisions sharing the same `hold.source` belong
 *    to the same round, in order.
 * 2. Timed batch (when `created`, `hold.asked`, or `hold.path[0].at` is present): consecutive
 *    questions asked strictly before the earliest `answer.at` in the current batch share a round.
 *    Once any question in the batch has been answered at time T, a question asked at or after T
 *    starts the next round.
 * 3. Untimed batch (`fleetctl hold` today records neither `item.created` nor `hold.asked`):
 *    consecutive untimed decisions without a `source` share one round (they still sort after all
 *    timed decisions).
 */
function groupIntoRounds(entries: HoldEntry[]): HoldEntry[][] {
  const batches: HoldEntry[][] = [];
  const bySource = new Map<string, HoldEntry[]>();
  let current: HoldEntry[] = [];
  let currentTimed: boolean | undefined;
  let earliestAnswer: string | undefined;

  const flush = () => {
    if (current.length > 0) {
      batches.push(current);
      current = [];
      currentTimed = undefined;
      earliestAnswer = undefined;
    }
  };

  for (const e of entries) {
    const src = e.hold.source?.trim() || undefined;
    if (src !== undefined) {
      flush();
      const existing = bySource.get(src);
      if (existing !== undefined) {
        existing.push(e);
      } else {
        const batch = [e];
        bySource.set(src, batch);
        batches.push(batch);
      }
      continue;
    }

    const timed = e.time !== undefined;
    const startsNewBatch =
      current.length === 0 ||
      currentTimed !== timed ||
      (timed &&
        earliestAnswer !== undefined &&
        (e.time as string) >= earliestAnswer);

    if (startsNewBatch) {
      flush();
      current = [e];
      currentTimed = timed;
      earliestAnswer = e.hold.answer?.at;
    } else {
      current.push(e);
      const ansAt = e.hold.answer?.at;
      if (
        ansAt !== undefined &&
        (earliestAnswer === undefined || ansAt < earliestAnswer)
      ) {
        earliestAnswer = ansAt;
      }
    }
  }
  flush();
  return batches;
}

function toQuestion(e: HoldEntry): IntakeQuestion {
  const state: IntakeRoundState =
    e.hold.state === "answered" ? "answered" : "waiting";
  const answer = readHoldAnswer(e.hold);
  return {
    hold: e.id,
    prompt: e.hold.prompt,
    options: normalizeOptions(e.hold.options),
    multi: Boolean(e.hold.multi),
    reasons: e.hold.reasons,
    state,
    ...(answer === undefined ? {} : { answer }),
  };
}

function roundsForTasks(
  root: string,
  plan: Plan | undefined,
  grillIds: Set<string>,
  specDecisionId?: string,
): IntakeRound[] {
  if (grillIds.size === 0) return [];
  const entries: HoldEntry[] = [
    ...(plan?.items ?? []).flatMap((i) =>
      i.hold === undefined
        ? []
        : [{ id: i.id, hold: i.hold, time: holdTime(i.hold, i.created) }],
    ),
    ...fileOnlyDecisions(root, plan).map((r) => ({
      id: r.id,
      hold: r,
      time: holdTime(r),
    })),
  ];
  const relevant = entries
    .filter(
      (e) =>
        grillIds.has(e.hold.origin) &&
        e.hold.kind !== "permission" &&
        e.id !== specDecisionId,
    )
    .sort(compareByTime);

  return groupIntoRounds(relevant).map((batch, i) => {
    const questions = batch.map(toQuestion);
    const state: IntakeRoundState = questions.every(
      (q) => q.state === "answered",
    )
      ? "answered"
      : "waiting";
    return {
      round: i + 1,
      hold: (batch[0] as HoldEntry).id,
      state,
      questions,
    };
  });
}

function specState(
  root: string,
  plan: Plan | undefined,
  folder: string | undefined,
): IntakeSpec {
  const approved = approvedSpec(root, plan);
  if (approved !== undefined) {
    return {
      written: true,
      file: approved.file,
      approved: true,
      decision: approved.decision,
      commit: approved.commit,
    };
  }
  if (folder !== undefined) {
    const rel = `${folder}/spec.md`;
    const full = join(root, folder, "spec.md");
    if (existsSync(full) && readFileSync(full, "utf8").trim() !== "") {
      return { written: true, file: rel, approved: false };
    }
  }
  return { written: false, approved: false };
}

function proposalState(root: string): IntakeProposal {
  const stored = readProposal(root);
  if (stored === undefined) return { waiting: false, areas: 0 };
  return {
    waiting: true,
    name: PROPOSAL_DIR,
    areas: stored.proposal.areas.length,
    ...(stored.alsoChanged.length > 0
      ? { alsoChanged: stored.alsoChanged }
      : {}),
  };
}

/** Read the project's grilling rounds, spec and proposal state. */
export function readProjectIntake(
  root: string,
  project: string,
): ProjectIntake {
  const plan = readPlan(root);
  const grillTasks = findGrillTasks(plan);
  const task = primaryGrillTask(grillTasks);
  const folder = detailText(task, ASK_KEYS.folder);
  const grillIds = new Set(grillTasks.map((t) => t.id));
  const spec = specState(root, plan, folder);
  return {
    project,
    ...(task === undefined ? {} : { task: task.id }),
    ...(folder === undefined ? {} : { folder }),
    rounds: roundsForTasks(root, plan, grillIds, spec.decision),
    spec,
    proposal: proposalState(root),
  };
}

function formatIntake(info: ProjectIntake): string[] {
  const lines: string[] = [`project: ${info.project}`];
  if (info.task !== undefined) {
    lines.push(
      `intake: ${info.task}${info.folder === undefined ? "" : ` (${info.folder})`}`,
    );
  } else {
    lines.push("intake: none");
  }
  if (info.rounds.length === 0) {
    lines.push("rounds: none");
  } else {
    lines.push(`rounds: ${info.rounds.length}`);
    for (const r of info.rounds) {
      lines.push(`  round ${r.round} [${r.state}] (${r.hold}):`);
      for (const q of r.questions) {
        const ans =
          q.answer === undefined
            ? ""
            : `: ${q.answer.words || q.answer.option}`;
        lines.push(`    - ${q.prompt} [${q.state}]${ans}`);
      }
    }
  }
  if (info.spec.approved) {
    lines.push(
      `spec: approved (${info.spec.file} at ${info.spec.commit}, decision ${info.spec.decision})`,
    );
  } else if (info.spec.written) {
    lines.push(`spec: written (${info.spec.file}, not approved)`);
  } else {
    lines.push("spec: not written");
  }
  if (info.proposal.waiting) {
    const areas = `${info.proposal.areas} ${info.proposal.areas === 1 ? "area" : "areas"}`;
    lines.push(`proposal: waiting (${info.proposal.name}, ${areas})`);
  } else {
    lines.push("proposal: none");
  }
  return lines;
}

export function runProjectIntake(args: string[], io: ProjectIo): number {
  try {
    const { name, json } = parseArgs(args);
    if (name === undefined) {
      io.err(USAGE);
      return 1;
    }
    const proj = findProject(name);
    const info = readProjectIntake(proj.path, proj.name);
    if (json) io.out(JSON.stringify(info, null, 2));
    else for (const l of formatIntake(info)) io.out(l);
    return 0;
  } catch (e) {
    io.err(`fleetctl project intake: ${(e as Error).message}`);
    return 1;
  }
}
