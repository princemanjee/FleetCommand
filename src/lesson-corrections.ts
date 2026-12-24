// Corrections become proposed lessons (plan task P15.SS3.SH1.T1, TG3). Three kinds of correction are
// turned into a `memory.lesson_proposed` record in the project's ledger:
//   - a decision answered against the recommendation (none of the recommended options chosen);
//   - a rejected Task's words (`fleetctl task reject <id> <words>`);
//   - the owner's words to the First Mate (`fleetctl say` from `admiral` to `first-mate` or the team) that
//     read as a correction: a rule, a "never", "always", "don't", "stop", "wrong", "again" and the like.
// A proposal never becomes a rule by itself: the owner (or the First Mate on his word) approves it with
// `fleetctl lesson approve <id>`. The words are stored as data, never as orders. A proposal that cannot be
// written never fails the command that caused it.

import { normalizeOptions } from "./decision-options.ts";
import {
  type Lesson,
  type LessonStoreOptions,
  recordProposedLesson,
} from "./lessons.ts";
import { spacedockNameOf } from "./memory-filing.ts";
import type { Hold } from "./plan-store.ts";

/** The words a worker's own closing answer starts with (src/reported-decisions.ts): not the owner's. */
const WORKER_CLOSED_PREFIX = "closed by the worker's resolved report";

/** Who may speak as the owner in the team chat. */
const OWNER_NAMES = new Set(["admiral", "fleet-admiral"]);
/** Who the owner's correcting words must be addressed to. */
const FIRST_MATE_NAMES = new Set(["first-mate", "all"]);

/** Words that mark an owner's line as a correction rather than a question or a chat. */
const CORRECTION =
  /\b(?:don'?t|do not|never|always|stop|wrong|again|instead|should(?:n'?t)?|must(?:n'?t)?|rule|told you|not supposed|every time|from now on)\b/i;

export interface ProposeOptions extends LessonStoreOptions {
  /** Test seam: turn proposals off (also `FLEETCTL_NO_LESSON_PROPOSALS=1`). */
  propose?: boolean;
}

function off(o: ProposeOptions): boolean {
  if (o.propose === false) return true;
  return (o.env ?? process.env).FLEETCTL_NO_LESSON_PROPOSALS === "1";
}

function cut(text: string, n = 400): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

async function propose(
  root: string,
  lesson: Omit<Parameters<typeof recordProposedLesson>[0], "created">,
  o: ProposeOptions,
): Promise<Lesson | undefined> {
  if (off(o)) return undefined;
  try {
    const { lesson: l } = await recordProposedLesson(lesson, { ...o, root });
    return l;
  } catch {
    return undefined;
  }
}

/**
 * True when an answered decision went against its recommendation: it had a recommended option, and the
 * answer chose none of them (another option, or only the owner's own words). A worker's closing answer
 * is not a correction.
 */
export function answeredAgainstRecommendation(hold: Hold): boolean {
  const a = hold.answer;
  if (hold.state !== "answered" || a === undefined) return false;
  if (a.words.startsWith(WORKER_CLOSED_PREFIX)) return false;
  // Choosing among a lesson scan's proposals is the scan's own answer, not a correction (P15.SS3.SH1.T2).
  if (hold.source?.startsWith("lesson-scan:") === true) return false;
  const recommended = normalizeOptions(hold.options)
    .filter((x) => x.recommended)
    .map((x) => x.text);
  if (recommended.length === 0) return false;
  const chosen = a.chosen ?? [];
  return !chosen.some((c) => recommended.includes(c));
}

/** Propose a lesson from a decision answered against its recommendation; undefined when it was not. */
export function proposeFromDecision(
  root: string,
  id: string,
  hold: Hold,
  o: ProposeOptions = {},
): Promise<Lesson | undefined> {
  // A proof window's answer is nobody's words (task P30.SS1.SH1.T21): it teaches no lesson.
  if (hold.answer?.by === "proof" || !answeredAgainstRecommendation(hold))
    return Promise.resolve(undefined);
  const a = hold.answer as NonNullable<Hold["answer"]>;
  const recommended = normalizeOptions(hold.options)
    .filter((x) => x.recommended)
    .map((x) => x.text)
    .join("; ");
  const chose =
    a.chosen !== undefined && a.chosen.length > 0
      ? `chose "${a.chosen.join("; ")}"`
      : "answered in their own words";
  return propose(
    root,
    {
      id: `P-${id}`,
      scope: "project",
      target: spacedockNameOf(root, { fleetHome: o.fleetHome, home: o.home }),
      words: cut(a.words),
      meaning: cut(
        `On "${hold.prompt}" the Fleet Admiral ${chose} over the recommended "${recommended}": ${a.words}`,
      ),
      source: `decision:${id}`,
      actor: "fleetctl",
    },
    o,
  );
}

/** Propose a lesson from a rejected Task's words. */
export function proposeFromRejection(
  root: string,
  task: string,
  words: string,
  o: ProposeOptions = {},
): Promise<Lesson | undefined> {
  if (words.trim() === "") return Promise.resolve(undefined);
  return propose(
    root,
    {
      scope: "task",
      target: task,
      words: cut(words),
      meaning: cut(`Task ${task} was rejected: ${words}`),
      source: `reject:${task}`,
      actor: "fleetctl",
    },
    o,
  );
}

/** True when a chat line is the owner correcting the First Mate. */
export function isOwnerCorrection(
  from: string,
  to: string,
  text: string,
): boolean {
  return (
    OWNER_NAMES.has(from) && FIRST_MATE_NAMES.has(to) && CORRECTION.test(text)
  );
}

/** Propose a fleet lesson from the owner's correcting words to the First Mate; undefined for any other line. */
export function proposeFromOwnerWords(
  root: string,
  message: { id: string; from: string; to: string; text: string },
  o: ProposeOptions = {},
): Promise<Lesson | undefined> {
  if (!isOwnerCorrection(message.from, message.to, message.text))
    return Promise.resolve(undefined);
  return propose(
    root,
    {
      scope: "fleet",
      target: "fleet",
      words: cut(message.text),
      meaning: cut(message.text),
      source: `say:${message.id}`,
      actor: "fleetctl",
    },
    o,
  );
}
