// Wake classification rules (plan task 49): which events are actionable and which are
// absorbed. A port of firstmate's shared classifier (its `fm-classify-lib.sh`) as pure
// functions: no file, clock, process or environment is read, so every input is an argument.
// Standard library only.
//
// An event and the task's state go in; one of three answers comes out:
//   wake     the supervisor must see it (done, needs-decision, blocked, failed, an unknown
//            declaration, a terminal line on a stale pane, a declared pause due for a recheck)
//   absorb   routine, nothing to do (working lines, notes, answers, a declared pause)
//   escalate something is wrong that a wake does not cover: a stale pane with no proof of
//            work, or a pause past its ceiling (it becomes a decision)

/** The three answers. */
export type WakeAction = "wake" | "absorb" | "escalate";

/** Why, so a caller (and a test) can tell two wakes apart. */
export type WakeReason =
  | "terminal-verb" // done, needs-decision, blocked or failed
  | "unrecognized-prefix" // parked:, a bad correlation token: surfaced as itself
  | "legacy-token" // a bare line holding PR ready, checks green, ready in branch, merged
  | "routine" // working, note, resolved, or a line with nothing actionable
  | "declared-pause" // paused: a wait expected to clear on its own
  | "captain-held" // a decision transferred to the captain
  | "pause-recheck" // a declared pause that is due to be looked at again
  | "pause-overdue" // a pause past its ceiling
  | "working-proof" // positive evidence the crew is working
  | "stale-terminal" // a stale pane whose last event was actionable
  | "no-proof"; // nothing says the crew is working: it may be done, waiting or wedged

export interface WakeDecision {
  action: WakeAction;
  reason: WakeReason;
}

/**
 * What happened. `line` is a status line: the new one for `status`; for `signal` (an agent
 * ended its turn without a new verb) and `stale` (the pane went quiet) the latest status
 * line the task has, when it has one.
 */
export type WakeEvent =
  | { type: "status"; line: string }
  | { type: "signal"; line?: string }
  | { type: "stale"; line?: string };

/** What the supervisor knows about the task. Every field is optional. */
export interface TaskState {
  /**
   * The crew's authoritative state: `working` only with positive evidence (a running
   * step or live pane work), `paused` for a declared wait, otherwise `none` (the default).
   */
  crew?: "working" | "paused" | "none";
  /** The current time, UTC Unix seconds. Without it no pause is overdue or due. */
  nowEpoch?: number;
  /** Age of the latest status line in seconds, used when the line carries no `[at=]` stamp. */
  lineAgeSeconds?: number;
  /** Seconds since the supervisor last surfaced this pause. Without it no cadence recheck is due. */
  sinceSurfacedSeconds?: number;
  /** The charter opted in to turning an overdue pause into a decision. */
  pauseCeiling?: boolean;
  /** The captain is away: a captain-held item is never rechecked. */
  away?: boolean;
  /** Seconds between rechecks of a declared pause. Default 14400. */
  resurfaceSeconds?: number;
  /** Longest an undated pause may stand with the ceiling on. Default 86400. */
  undatedMaxSeconds?: number;
}

export const PAUSE_RESURFACE_SECONDS = 14400;
export const PAUSE_UNDATED_MAX_SECONDS = 86400;

const PAUSED_VERB = "paused";
const RESOLVE_VERB = "resolved";
const CAPTAIN_HELD_VERB = "captain-held";
const TERMINAL_VERBS = [
  "done",
  "needs-decision",
  "unknown",
  "blocked",
  "failed",
];
const RECOGNIZED_VERBS = [
  "working",
  "needs-decision",
  "unknown",
  "blocked",
  "done",
  "failed",
  "note",
  PAUSED_VERB,
  RESOLVE_VERB,
  CAPTAIN_HELD_VERB,
];

// Free-text tokens that only a bare legacy line (no standard verb) can be actionable by.
const LEGACY_TOKENS =
  /done:|needs-decision:|blocked:|failed:|PR ready|checks green|ready in branch|merged/i;

const CORR_TOKEN = /^corr=[0-9A-Fa-f]{16}$/;

const isSpace = (c: string): boolean => /\s/.test(c);

function firstWord(s: string): string {
  const m = /^\S*/.exec(s);
  return m ? m[0] : "";
}

/**
 * The line without a worker-written time tag in its head: every `[at=...]` run is removed
 * while nothing before it holds a colon. Once a colon has ended the head, later tags are
 * note text and stay. Used for matching only.
 */
function unstamped(line: string): string {
  let rest = line;
  let keep = "";
  for (;;) {
    const at = rest.indexOf("[at=");
    if (at < 0) break;
    const close = rest.indexOf("]", at);
    if (close < 0) break;
    const before = rest.slice(0, at);
    if (before.includes(":")) break;
    keep += before.endsWith(" ") ? before.slice(0, -1) : before;
    rest = rest.slice(close + 1);
  }
  return keep + rest;
}

/**
 * The leading verb: the text before the first colon, cut at the first `[`, trimmed, with
 * well-formed correlation tokens (`corr=` and 16 hex digits) dropped from every word after
 * the first. Anything else stays, so prose never reads as a verb.
 */
export function statusLineVerb(line: string): string {
  const colon = line.indexOf(":");
  let v = colon < 0 ? line : line.slice(0, colon);
  const bracket = v.indexOf("[");
  if (bracket >= 0) v = v.slice(0, bracket);
  v = v.trim();
  if (!v.includes("corr=")) return v;
  const words = v.split(/\s+/);
  const out = [words[0] as string];
  for (const w of words.slice(1)) if (!CORR_TOKEN.test(w)) out.push(w);
  return out.join(" ");
}

function verbRecognized(verb: string): boolean {
  return RECOGNIZED_VERBS.includes(verb);
}

function corrAttempt(word: string): boolean {
  return word === "corr" || word.startsWith("corr=");
}

/**
 * True when the line declares a status prefix that did not parse as a recognized verb: an
 * unknown lowercase word (`parked:`), or a known verb followed only by a missing or
 * mismatched correlation token, or a token written ahead of the verb. Prose that merely
 * has a colon (a label like `Reason:`, a URL, a clock time) is not a prefix.
 */
export function statusPrefixUnrecognized(statusLine: string): boolean {
  const line = unstamped(statusLine);
  const colon = line.indexOf(":");
  if (colon < 0) return false;
  const after = line.slice(colon + 1);
  if (after !== "" && !isSpace(after[0] as string)) return false;
  const verb = statusLineVerb(line);
  if (verb === "" || verbRecognized(verb)) return false;
  const first = firstWord(verb);
  let rest = verb.slice(first.length).trimStart();
  if (rest === "") return /^[a-z][a-z-]*$/.test(first);
  if (corrAttempt(first)) {
    const word = firstWord(rest);
    if (!verbRecognized(word)) return false;
    rest = rest.slice(word.length).trimStart();
  } else if (!verbRecognized(first)) {
    return false;
  }
  while (rest !== "") {
    const word = firstWord(rest);
    if (!corrAttempt(word)) return false;
    rest = rest.slice(word.length).trimStart();
  }
  return true;
}

/** The line's leading verb is done, needs-decision, blocked or failed. */
export function statusIsTerminalVerb(line: string): boolean {
  return line !== "" && TERMINAL_VERBS.includes(statusLineVerb(line));
}

/**
 * The line is something the supervisor must see. Verb-aware: a terminal verb always is;
 * working, resolved, captain-held and paused never are, however their prose reads; an
 * unrecognized prefix is (shown as itself); any other line only by a legacy free-text token.
 */
export function statusIsCaptainRelevant(line: string): boolean {
  if (line === "") return false;
  const verb = statusLineVerb(line);
  if (
    verb === "working" ||
    verb === RESOLVE_VERB ||
    verb === CAPTAIN_HELD_VERB ||
    verb === PAUSED_VERB
  )
    return false;
  if (statusPrefixUnrecognized(line)) return true;
  if (TERMINAL_VERBS.includes(verb)) return true;
  return LEGACY_TOKENS.test(unstamped(line));
}

/** The leading verb is `paused`. */
export function statusIsPaused(line: string): boolean {
  return line !== "" && statusLineVerb(line) === PAUSED_VERB;
}

/** The leading verb is `captain-held`. */
export function statusIsCaptainHeld(line: string): boolean {
  return line !== "" && statusLineVerb(line) === CAPTAIN_HELD_VERB;
}

/** The `[at=<epoch>]` stamp: canonical decimal of at most 12 digits, exactly one. */
export function statusLineAtEpoch(line: string): number | undefined {
  const colon = line.indexOf(":");
  if (colon < 0) return undefined;
  const head = line.slice(0, colon);
  const tags = head.match(/\[at=/g);
  if (tags === null || tags.length !== 1) return undefined;
  const m = /\[at=([^\]]*)\]/.exec(head);
  if (m === null) return undefined;
  const value = m[1] as string;
  if (!/^(0|[1-9][0-9]{0,11})$/.test(value)) return undefined;
  return Number(value);
}

function utcIsoToEpoch(ts: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?Z$/.exec(ts);
  if (m === null) return undefined;
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[4], m[5], m[6] ?? "0"].map(
    Number,
  ) as [number, number, number, number, number, number];
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(ms);
  if (
    back.getUTCFullYear() !== y ||
    back.getUTCMonth() !== mo - 1 ||
    back.getUTCDate() !== d ||
    back.getUTCHours() !== h ||
    back.getUTCMinutes() !== mi ||
    back.getUTCSeconds() !== s
  )
    return undefined;
  return ms / 1000;
}

/**
 * When a paused line says it expects to clear: `until <YYYY-MM-DDTHH:MMZ>` (seconds
 * optional), the word `until` after whitespace in any case. The last such mention wins.
 * Undefined for a line that is not a pause or names no valid time.
 */
export function statusPausedUntil(line: string): number | undefined {
  if (!statusIsPaused(line)) return undefined;
  const re = /\suntil\s+(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?Z)/gi;
  let token: string | undefined;
  for (let m = re.exec(line); m !== null; m = re.exec(line))
    token = m[1] as string;
  return token === undefined ? undefined : utcIsoToEpoch(token);
}

/** Age of a pause: from its own stamp when that is known and not in the future, else the line's age. */
export function statusPauseAge(
  line: string,
  lineAgeSeconds: number,
  nowEpoch: number,
): number {
  const at = statusLineAtEpoch(line);
  return at !== undefined && at <= nowEpoch ? nowEpoch - at : lineAgeSeconds;
}

function positive(n: number | undefined, fallback: number): number {
  return n !== undefined && Number.isInteger(n) && n > 0 ? n : fallback;
}

/**
 * A pause is overdue only when the charter opted in to the ceiling. A dated pause is overdue
 * once now passes its time plus the re-surface window. An undated one is overdue past the
 * undated maximum; a pause that names `until` but with a time that does not parse is never
 * overdue (it stays on the plain recheck).
 */
export function statusPauseIsOverdue(
  line: string,
  ageSeconds: number,
  nowEpoch: number,
  options: Pick<
    TaskState,
    "pauseCeiling" | "resurfaceSeconds" | "undatedMaxSeconds"
  > = {},
): boolean {
  if (options.pauseCeiling !== true || !statusIsPaused(line)) return false;
  const until = statusPausedUntil(line);
  if (until !== undefined)
    return (
      nowEpoch >
      until + positive(options.resurfaceSeconds, PAUSE_RESURFACE_SECONDS)
    );
  if (/\suntil/i.test(line)) return false;
  return (
    ageSeconds > positive(options.undatedMaxSeconds, PAUSE_UNDATED_MAX_SECONDS)
  );
}

/** What a declared pause or hold gets: absorbed, rechecked (a wake), or past its ceiling. */
function judgePause(
  line: string | undefined,
  state: TaskState,
  held: boolean,
): WakeDecision {
  const text = line ?? "";
  const reason: WakeReason = held ? "captain-held" : "declared-pause";
  const now = state.nowEpoch;
  if (now !== undefined && statusIsPaused(text)) {
    const age = statusPauseAge(text, state.lineAgeSeconds ?? 0, now);
    if (statusPauseIsOverdue(text, age, now, state))
      return { action: "escalate", reason: "pause-overdue" };
  }
  // The captain is the one who can clear a hold, and is away: never recheck it.
  if (held && state.away === true) return { action: "absorb", reason };
  if (now !== undefined) {
    const until = statusPausedUntil(text);
    if (until !== undefined && now >= until)
      return { action: "wake", reason: "pause-recheck" };
  }
  const every = positive(state.resurfaceSeconds, PAUSE_RESURFACE_SECONDS);
  if (
    state.sinceSurfacedSeconds !== undefined &&
    state.sinceSurfacedSeconds >= every
  )
    return { action: "wake", reason: "pause-recheck" };
  return { action: "absorb", reason };
}

function actionableReason(line: string): WakeReason {
  if (statusIsTerminalVerb(line)) return "terminal-verb";
  if (statusPrefixUnrecognized(line)) return "unrecognized-prefix";
  return "legacy-token";
}

/**
 * Classify one event for one task. Rules, in the order they apply:
 *
 * status  a terminal verb, an unrecognized prefix or a legacy token wakes; a pause is
 *         absorbed (escalated when past its ceiling); everything else is routine.
 * signal  an agent ended its turn with no new verb: absorbed only with positive proof it is
 *         working, otherwise it wakes, because it may be done, waiting or wedged.
 * stale   proof of work absorbs (it is checked before the status log, so an old terminal
 *         line cannot override an active run); a declared pause (from the crew's state or
 *         the line) is absorbed with a recheck cadence; an actionable last line wakes;
 *         with none of those the pane may be wedged and the answer is escalate.
 */
export function classifyWake(
  event: WakeEvent,
  state: TaskState = {},
): WakeDecision {
  const crew = state.crew ?? "none";
  const line = event.line ?? "";
  switch (event.type) {
    case "status": {
      if (statusIsPaused(line)) return judgePause(line, state, false);
      if (statusIsCaptainHeld(line))
        return { action: "absorb", reason: "captain-held" };
      if (statusIsCaptainRelevant(line))
        return { action: "wake", reason: actionableReason(line) };
      return { action: "absorb", reason: "routine" };
    }
    case "signal": {
      if (crew === "working")
        return { action: "absorb", reason: "working-proof" };
      return {
        action: "wake",
        reason: statusIsCaptainRelevant(line)
          ? actionableReason(line)
          : "no-proof",
      };
    }
    case "stale": {
      if (crew === "working")
        return { action: "absorb", reason: "working-proof" };
      const held = statusIsCaptainHeld(line);
      if (crew === "paused" || statusIsPaused(line) || held)
        return judgePause(line, state, held && crew !== "paused");
      if (statusIsCaptainRelevant(line))
        return { action: "wake", reason: "stale-terminal" };
      return { action: "escalate", reason: "no-proof" };
    }
  }
}
