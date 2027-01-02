// Plan store (plan task P2.SS3.SH2.T1): the five levels of the build plan (Planet, Space
// Station, Ship, Task, Target) kept in `.fleet/ledger/plan.json`, in the same file shape as the
// plan file HyperView's screens already read: top-level `title`, `project`, `labels` and `items`.
// Every write holds the same exclusive-create lock as the ledger and replaces the file by an
// atomic rename, so readers see the old plan or the new one, never half of one. Standard
// library only.

import { spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { berthRootOf } from "./berth.ts";
import { formatBlockReason, impliedReason } from "./blocked-review.ts";
import { branchHead } from "./branch-head.ts";
import { SILO_DIR } from "./commission.ts";
import type { StoredOption } from "./decision-options.ts";
import { topLevelQuick } from "./git-disk.ts";
import { gitDirsOf } from "./git-refs.ts";
import {
  type LedgerOptions,
  tryWithLedgerLockSync,
  withLedgerLock,
} from "./ledger.ts";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type Platform,
  stripBom,
} from "./paths.ts";
import { type FoldResult, foldPlan } from "./plan-fold.ts";
import { syncHomeSoon } from "./plan-home.ts";
import { conflictKey, type PlanConflict, recordGone } from "./plan-merge.ts";
import { oldPending, settleOld } from "./plan-old.ts";
import {
  EDIT_FIELDS,
  type Edited,
  markEdited,
  ordersFor,
  type Place,
  planOrder,
  siblingsOf,
  tidyKeys,
} from "./plan-order.ts";
import {
  type Incoming,
  incoming,
  isUnshared,
  keepBeforeShared,
  markUnshared,
  moveDecisionFiles,
  sharedBase,
  sharedConflicts,
  sharedPlanPath,
  sharingOn,
  thisMachine,
  writeShared,
} from "./plan-share.ts";
import { noteUnreadable } from "./plan-unreadable.ts";
import {
  type ClosedException,
  closedRefusal,
  EXCEPTION_KEY,
  setClosed,
} from "./planet-closed.ts";
import { fromPortable } from "./portable-path.ts";
import { writeAtomic } from "./rename-over.ts";
import { verdictMark } from "./route-ladder.ts";
import { isSectorName } from "./sector-names.ts";
import { isValidSkillName } from "./skills.ts";

export const PLAN_FILE = "plan.json";

/** The level keys, top to bottom: Planet, Space Station, Ship, Task, Target. */
export const LEVELS = ["epic", "feature", "sprint", "task", "item"] as const;
export type Level = (typeof LEVELS)[number];

export const STATUSES = [
  "backlog",
  "todo",
  "doing",
  "review",
  "blocked",
  "done",
] as const;
export type Status = (typeof STATUSES)[number];

export const PRIORITIES = ["urgent", "high", "normal", "low"] as const;
export type Priority = (typeof PRIORITIES)[number];

/** The kinds a task can have besides the ordinary one (no kind): "rea" is a REA task. */
export const TASK_KINDS = ["rea"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/** Id prefix of each level below its parent's id: `P2`, `P2.SS3`, `P2.SS3.SH2`, `.T1`, `.TG1`. */
const ID_PREFIX: Record<Level, string> = {
  epic: "P",
  feature: "SS",
  sprint: "SH",
  task: "T",
  item: "TG",
};

export class PlanError extends Error {
  /** One line for each problem when the plan or an edit is invalid. */
  readonly problems: string[];
  constructor(message: string, problems: string[] = []) {
    super(message);
    this.problems = problems;
  }
}

export const VERIFICATION_STATES = [
  "pass",
  "fail",
  "not-run",
  "running",
] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];

/** Latest verification result per machine from the watcher's ledger records. */
export interface TaskVerification {
  /** The branch head commit these results are for, when known. */
  head?: string;
  windows?: VerificationState;
  macos?: VerificationState;
  /** Timestamp of the latest verification record, when known. */
  updated_at?: string;
  /** Any other paired Sector's result, by its Sector name (ADR 0003). */
  [sector: string]: string | undefined;
}

export interface PlanItem {
  id: string;
  level: Level;
  parent: string | null;
  title: string;
  status: Status;
  desc: string;
  /** The full URL of the pull request opened for this item (`fleetctl pr create`). */
  pr?: string;
  /** Latest verification results on the two machines from the watcher's ledger records. */
  verification?: TaskVerification;
  /** When the item was added (ISO 8601); items from before this field have none. */
  created?: string;
  /** When the item first went to `doing`. */
  started?: string;
  /** When the item was set `done`. */
  completed?: string;
  /** Why the item is blocked, from `block --reason`; cleared when it leaves `blocked`. */
  blocked_reason?: string;
  /** Tasks only: the task's number in the plan. */
  ref?: number;
  /** Tasks only: ids of the tasks that must be done first. */
  after?: string[];
  /**
   * Tasks only: the Task whose merge carries this one's work (`task lands-with`, task P30.SS1.SH1.T126). When that Task
   * is merged and done, this one closes by itself (src/review-close.ts).
   */
  lands_with?: string;
  /**
   * How urgent it is, at any level (task P30.SS1.SH1.T61); with none of its own, an item shows its parent's
   * (src/plan-order.ts).
   */
  priority?: Priority;
  /** Its place among its siblings, smallest first; those with none come after, as the plan has them (`plan move`). */
  order?: number;
  /**
   * When its title, description, priority and order were last edited (ISO 8601), so an older copy of the plan never
   * puts back what an edit replaced (src/plan-merge.ts, src/plan-fold.ts).
   */
  edited?: Edited;
  /** Tasks only: the agent the task is for, set by `task add|set --assignee`, `task assign` and `task handoff`; `dispatch` still puts the Commander on it. */
  assignee?: string;
  /** Tasks only: skill names from the owner's skills library copied into the Berth at dispatch (task P18.SS4.SH1.T1). */
  skills?: string[];
  /** Tasks only: the agent template a dispatch builds the Commander from (task P23.SS1.SH1.T5); `--agent` on dispatch wins. */
  agent?: string;
  /** Tasks only: set when the task is a decision held for the Fleet Admiral. */
  hold?: Hold;
  /** Tasks only: comments on the task, oldest first (`task note`). */
  notes?: TaskNote[];
  /** Tasks only: the owner's acceptance of the work (`task accept`), in the owner's words. */
  accepted?: Acceptance;
  /** Tasks only: the owner's word that its work may start (`task authorize`, task P30.SS1.SH1.T109). */
  authorized?: Authorization;
  /**
   * Planets, Space Stations and Ships only: the owner's press of Start work on it (task P30.SS2.SH1.T18). Every Task
   * inside with no mark of its own takes it, one added later too. A key of its own, so an older build keeps it.
   */
  go?: Go;
  /** Tasks only: closed with nothing merged (`task withdraw`). Only that command writes it. */
  withdrawn?: { why: string; at: string };
  /** Tasks only: its Captain's word that the Director may start it, and what its agent is given (`task prepare`). */
  prepared?: Preparation;
  /** Tasks only: "rea" marks a REA task (screen name Assimilation); a task with no kind is an ordinary task. */
  kind?: TaskKind;
  /** REA tasks only: the program to study. */
  program?: string;
  /** REA tasks only: the feature to understand. */
  feature?: string;
  /**
   * The machine (Sector) the work is assigned to or runs on (task P10.SS1.SH1.T83): a task or work item of the one
   * plan a project has, whichever machine holds a copy. A REA task names the machine that runs it here too.
   */
  machine?: string;
  /**
   * What the plans page's detail view shows for the item (task P10.SS1.SH1.T84): agent, tools, branch, tests,
   * tokens, harness, models, time and the like, as plain values under lower-case keys.
   */
  detail?: Record<string, ItemDetailValue>;
  /**
   * Where each `detail` value came from, by the same key (task P10.SS1.SH1.T84): "recorded" when fleetctl wrote it as
   * the work ran, or the place it was mined from later, such as an agent's chat transcript and line
   * (`transcript:<path>#<line>`).
   */
  detail_sources?: Record<string, string>;
  /**
   * REA tasks only: the repository path the findings report is written to. A REA task with it is
   * a Scan of an Assimilation (src/assimilation.ts): it writes that one report and changes nothing.
   */
  findings?: string;
}

/** One value of an item's `detail`: a string, number, true/false, or a list of strings. */
export type ItemDetailValue = string | number | boolean | string[];

const DETAIL_KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** What is wrong with an item's `detail` (empty when it is fine). */
export function detailProblems(v: unknown): string[] {
  if (!isObject(v)) return [": expected an object"];
  const out: string[] = [];
  for (const [k, x] of Object.entries(v)) {
    if (!DETAIL_KEY.test(k)) out.push(`.${k}: keys are lower-case words`);
    const ok =
      typeof x === "string" ||
      typeof x === "boolean" ||
      (typeof x === "number" && Number.isFinite(x)) ||
      (Array.isArray(x) && x.every((e) => typeof e === "string"));
    if (!ok)
      out.push(
        `.${k}: expected a string, number, true/false or list of strings`,
      );
  }
  return out;
}

/** The owner's acceptance of a task: their own words and when they gave them. */
export interface Acceptance {
  words: string;
  /** When it was given (ISO 8601). */
  at: string;
  /** The commit of the branch it was given for; a landing takes no newer work (task P29.SS2.SH1.T1). */
  commit?: string;
}

/**
 * The owner's authorization of a Task's work. A take back is a mark of its own (`off`), never a mark taken away, so the
 * later of two copies always stands (src/plan-merge.ts).
 */
export interface Authorization {
  /** When it was given, or taken back (ISO 8601). */
  at: string;
  off?: true;
  /** Start work NOW (`task authorize --now`, task P33.SS1.SH2.T2): before the other authorized Tasks, the latest press first. */
  first?: true;
  /** What the Task waits for, in the Director's words; none while nothing is known to hold it. */
  waits?: string;
  /** When the Director last changed `waits`. */
  checked?: string;
  /** Since when it has lacked what `waits` names, when the Director tells how long it waits. */
  since?: string;
}

export type Go = Pick<Authorization, "at" | "off">;

/** Whether the owner's word that its work may start stands. */
export const isAuthorized = (i: Pick<PlanItem, "authorized">): boolean =>
  i.authorized !== undefined && i.authorized.off !== true;

/**
 * What the layer above a Task gave it before it may start (`fleetctl task prepare`, task P28.SS4.SH1.T1). Its template
 * is the Task's `agent` and its Targets are its work items; the rest is here.
 */
export interface Preparation {
  /** When it was last prepared (ISO 8601). */
  at: string;
  /** The model its agent runs, in place of the template's. */
  model?: string;
  /** What its agent reads first. */
  read?: string[];
  /** The steps that show the work is done; at least one. */
  try: string[];
}

/** Whether a Task is prepared: the Director starts no other (src/director.ts). */
export const isPrepared = (i: Pick<PlanItem, "prepared">): boolean =>
  i.prepared !== undefined;

/** One comment on a task. */
export interface TaskNote {
  /** When it was written (ISO 8601). */
  ts: string;
  /** Who wrote it: an agent name, or `admiral`. */
  by: string;
  text: string;
}

export const HOLD_STATES = ["open", "deferred", "answered"] as const;
export type HoldState = (typeof HOLD_STATES)[number];

export const HOLD_KINDS = ["decision", "permission"] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];

/** A decision held for the Fleet Admiral; the task that carries it gates `origin`. */
export interface Hold {
  /** The task whose completion this decision gates. */
  origin: string;
  prompt: string;
  /** The choices (ticket 37a); a decision from before it holds plain texts, the first recommended. */
  options: StoredOption[];
  /** Whether the answer may choose more than one option. */
  multi?: boolean;
  /**
   * What the hold asks (task P21.SS1.SH1.T2): a `decision` for the owner's choice, or a `permission` prompt (an
   * agent program asking to run a tool, or a `fleetctl ask` approval) answered allow once, allow for the session
   * or deny. Absent reads as `decision`.
   */
  kind?: HoldKind;
  /** A permission hold only: when it is denied for want of an answer (ISO time). */
  expires?: string;
  /** Why the recommended options are recommended. */
  reasons: string;
  state: HoldState;
  /**
   * Where the decision is recorded as open (`<path>#decision-<n>` or `<path>#status`), for a hold
   * made from a spec, ticket or ADR (P9.SS2.SH2.T2); it is held once per source.
   */
  source?: string;
  /**
   * The id of the decision this one was closed as a copy of (`fleetctl hold close --as-copy-of`, task
   * P10.SS1.SH1.T160): it takes that decision's answer when it arrives.
   */
  copyOf?: string;
  /** Deferred holds: the date (YYYY-MM-DD) the question comes back. */
  until?: string;
  /** Answered holds: the option chosen and the Fleet Admiral's exact words. */
  answer?: {
    option: string;
    words: string;
    at: string;
    /** The texts of the options chosen (none when only own words were given). */
    chosen?: string[];
    /** The Fleet Admiral's own words, when given. */
    own?: string;
    /** The First Mate recorded it with `hold answer`, whose words are the owner's (task P30.SS2.SH5.T6). */
    quoted?: boolean;
    /**
     * Who answered (task P10.SS1.SH1.T134): `fleet-admiral` when he answered on the Decisions page, `first-mate`
     * when the First Mate, the supervisor or an agent ran `fleetctl answer`. An answer from before this field has
     * none; it is read as his unless its words are an automatic approval's.
     */
    by?: AnswerBy;
    /** The owner input this answer came from (task P10.SS1.SH1.T234): sent again after a restart, it answers once. */
    input?: string;
  };
  /**
   * The docs update decision only (task P2.SS1.SH1.T42): how the publish its answer started went, so the
   * Decisions page can say it is running, published, or why it failed.
   */
  publish?: {
    state: (typeof PUBLISH_STATES)[number];
    line: string;
    at: string;
    commit?: string;
    where?: string;
    /** The machine that pushed it, when not the one that built it. */
    pushed?: string;
  };
}

/**
 * Who may answer a decision: the owner on the Decisions page, the First Mate (or an agent) with `fleetctl answer`,
 * or a proof or test window (task P30.SS1.SH1.T21), whose answer is nobody's words.
 */
export const ANSWER_BY = ["fleet-admiral", "first-mate", "proof"] as const;
export type AnswerBy = (typeof ANSWER_BY)[number];

/** The states of a docs publish kept on its decision (src/docs-publish-run.ts). */
export const PUBLISH_STATES = ["running", "published", "failed"] as const;

export interface Plan {
  title: string;
  project: string;
  /** Display name of each level key (`epic` is shown as `Planet`, and so on). */
  labels: Record<Level, string>;
  items: PlanItem[];
}

/** An agent template's slug (src/agent-templates.ts): lower-case words joined by "-". */
const AGENT_SLUG = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;

function assertAgentSlug(slug: string): void {
  if (!AGENT_SLUG.test(slug))
    throw new PlanError(
      `invalid agent template "${slug}": use lower-case words joined by "-" (fleetctl agent template list)`,
    );
}

const TASK_KEYS = [
  "ref",
  "after",
  "lands_with",
  "assignee",
  "skills",
  "agent",
  "hold",
  "notes",
  "accepted",
  "authorized",
  "withdrawn",
  "prepared",
  "kind",
  "program",
  "feature",
  "findings",
];

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function oneOf<T extends string>(list: readonly T[], v: unknown): v is T {
  return typeof v === "string" && (list as readonly string[]).includes(v);
}

function quoted(list: readonly string[]): string {
  return list.map((s) => `"${s}"`).join(", ");
}

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ITEM_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*(\.[A-Za-z0-9_-]+)*$/;

/** An agent name follows the id rules: letters, digits, "-", "_" and ".". */
function isAgentName(v: unknown): v is string {
  return typeof v === "string" && v.length <= 64 && ITEM_ID_PATTERN.test(v);
}

export function isValidItemId(id: string): boolean {
  return (
    ITEM_ID_PATTERN.test(id) &&
    !id.toLowerCase().endsWith(".lock") &&
    id.length <= 64
  );
}

/** Pattern for an item id following the plan's numbering under `parent`: `P2`, `P2.SS3`, `P2.SS3.SH2`, `.T1`, `.TG1`. */
export function expectedIdPattern(level: Level, parent: string | null): RegExp {
  const head = parent === null ? "" : `${parent}.`;
  return new RegExp(
    `^${(head + ID_PREFIX[level]).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([1-9]\\d*)$`,
  );
}

export function checkPlanItemId(
  id: string,
  level: Level,
  parent: string | null,
): void {
  if (!isValidItemId(id) || !expectedIdPattern(level, parent).test(id)) {
    const sample =
      parent === null
        ? `${ID_PREFIX[level]}1`
        : `${parent}.${ID_PREFIX[level]}1`;
    throw new PlanError(
      `invalid ${level} id "${id}": expected ${sample} (following the plan's numbering)`,
    );
  }
}

function validateHold(
  h: unknown,
  byId: Map<string, Record<string, unknown>>,
): string[] {
  if (!isObject(h)) return [": expected an object"];
  const out: string[] = [];
  // A key this fleetctl does not know is a newer fleetctl's: kept, never a problem (task P30.SS1.SH1.T73).
  if (typeof h.origin !== "string" || byId.get(h.origin)?.level !== "task")
    out.push(`.origin: expected the id of a task`);
  if (typeof h.prompt !== "string" || h.prompt === "")
    out.push(".prompt: expected a non-empty string");
  if (
    // An empty list is allowed: a decision held with no options waits for suggested ones (ticket 37).
    !Array.isArray(h.options) ||
    h.options.some(
      (o) =>
        !(typeof o === "string" && o !== "") &&
        !(
          isObject(o) &&
          typeof o.text === "string" &&
          o.text !== "" &&
          typeof o.recommended === "boolean" &&
          typeof o.reason === "string"
        ),
    )
  )
    out.push(
      ".options: expected a list of option texts or {text, recommended, reason}",
    );
  if (h.multi !== undefined && typeof h.multi !== "boolean")
    out.push(".multi: expected true or false");
  if (h.kind !== undefined && !oneOf(HOLD_KINDS, h.kind))
    out.push(`.kind: expected one of ${quoted(HOLD_KINDS)}`);
  if (
    h.expires !== undefined &&
    (typeof h.expires !== "string" || Number.isNaN(Date.parse(h.expires)))
  )
    out.push(".expires: expected a time");
  if (
    h.source !== undefined &&
    (typeof h.source !== "string" || h.source === "")
  )
    out.push(".source: expected a non-empty string");
  if (
    h.copyOf !== undefined &&
    (typeof h.copyOf !== "string" || h.copyOf === "")
  )
    out.push(".copyOf: expected a non-empty string");
  if (typeof h.reasons !== "string") out.push(".reasons: expected a string");
  if (!oneOf(HOLD_STATES, h.state))
    out.push(`.state: expected one of ${quoted(HOLD_STATES)}`);
  if (
    h.until !== undefined &&
    !(typeof h.until === "string" && DATE_PATTERN.test(h.until))
  )
    out.push(".until: expected a date as YYYY-MM-DD");
  if (h.state === "answered") {
    const a = h.answer;
    if (
      !isObject(a) ||
      typeof a.option !== "string" ||
      typeof a.words !== "string" ||
      typeof a.at !== "string"
    )
      out.push(".answer: expected option, words and at");
    else if (
      (a.chosen !== undefined &&
        !(
          Array.isArray(a.chosen) &&
          a.chosen.every((c) => typeof c === "string")
        )) ||
      (a.own !== undefined && typeof a.own !== "string") ||
      (a.quoted !== undefined && typeof a.quoted !== "boolean")
    )
      out.push(".answer: chosen must be a list of texts and own a string");
    else if (
      a.by !== undefined &&
      !(ANSWER_BY as readonly unknown[]).includes(a.by)
    )
      out.push(`.answer: by must be one of ${ANSWER_BY.join(", ")}`);
  } else if (h.answer !== undefined)
    out.push(".answer: only an answered hold has one");
  if (h.publish !== undefined) {
    const p = h.publish;
    if (
      !isObject(p) ||
      !oneOf(PUBLISH_STATES, p.state) ||
      typeof p.line !== "string" ||
      typeof p.at !== "string" ||
      (p.commit !== undefined && typeof p.commit !== "string") ||
      (p.where !== undefined && typeof p.where !== "string") ||
      (p.pushed !== undefined && typeof p.pushed !== "string")
    )
      out.push(
        `.publish: expected state (${quoted(PUBLISH_STATES)}), line and at`,
      );
  }
  return out;
}

function validateVerification(v: unknown): string[] {
  if (!isObject(v)) return [": expected an object"];
  const out: string[] = [];
  const keys = ["head", "updated_at"];
  if (v.head !== undefined && (typeof v.head !== "string" || v.head === ""))
    out.push(".head: expected a non-empty string");
  for (const s of Object.keys(v))
    if (
      !keys.includes(s) &&
      isSectorName(s) &&
      v[s] !== undefined &&
      !oneOf(VERIFICATION_STATES, v[s])
    )
      out.push(`.${s}: expected one of ${quoted(VERIFICATION_STATES)}`);
  if (
    v.updated_at !== undefined &&
    (typeof v.updated_at !== "string" || v.updated_at === "")
  )
    out.push(".updated_at: expected a non-empty string");
  return out;
}

/** Check a plan value; returns one line for each problem (empty when the plan is valid). */
/** A list of texts of one line each, with something in every one. */
const isLines = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.every((x) => typeof x === "string" && x.trim() !== "" && !/[\r\n]/.test(x));

const isPreparation = (v: unknown): v is Preparation =>
  isObject(v) &&
  typeof v.at === "string" &&
  !Number.isNaN(Date.parse(v.at)) &&
  isLines(v.try) &&
  v.try.length > 0 &&
  (v.read === undefined || isLines(v.read)) &&
  (v.model === undefined || (typeof v.model === "string" && v.model !== ""));

export function validatePlan(value: unknown): string[] {
  const out: string[] = [];
  if (!isObject(value)) return ["the plan is not a JSON object"];
  // A key this fleetctl does not know, on the plan or on an item, is a newer fleetctl's (task P30.SS1.SH1.T73):
  // it is kept through read, merge and write and is never a problem. Calling it one made a machine take the plan
  // home's copy for "not a plan" and send its own over it.
  for (const k of ["title", "project"] as const)
    if (typeof value[k] !== "string") out.push(`${k}: expected a string`);
  const labels = value.labels;
  if (!isObject(labels)) out.push("labels: expected an object");
  else {
    for (const k of Object.keys(labels))
      if (!oneOf(LEVELS, k)) out.push(`labels.${k}: unknown level key`);
    for (const l of LEVELS)
      if (typeof labels[l] !== "string" || labels[l] === "")
        out.push(`labels.${l}: expected a non-empty string`);
  }
  if (!Array.isArray(value.items)) {
    out.push("items: expected an array");
    return out;
  }

  const items = value.items as unknown[];
  const byId = new Map<string, Record<string, unknown>>();
  items.forEach((it, i) => {
    if (isObject(it) && typeof it.id === "string" && it.id !== "") {
      if (byId.has(it.id)) out.push(`items[${i}].id: duplicate id ${it.id}`);
      else byId.set(it.id, it);
    }
  });

  items.forEach((it, i) => {
    const at =
      isObject(it) && typeof it.id === "string" ? it.id : `items[${i}]`;
    if (!isObject(it)) {
      out.push(`${at}: expected an object`);
      return;
    }
    if (typeof it.id !== "string" || it.id === "")
      out.push(`${at}: id must be a non-empty string`);
    else if (!isValidItemId(it.id))
      out.push(
        `${at}: invalid id "${it.id}"; use letters, digits, "-", "_" and "." (up to 64 characters)`,
      );
    if (!oneOf(LEVELS, it.level))
      out.push(`${at}.level: expected one of ${quoted(LEVELS)}`);
    if (typeof it.title !== "string" || it.title.trim() === "")
      out.push(`${at}.title: expected a non-empty string`);
    else if (/[\r\n]/.test(it.title))
      out.push(`${at}.title: title must be a single line`);
    if (!oneOf(STATUSES, it.status))
      out.push(`${at}.status: expected one of ${quoted(STATUSES)}`);
    if (typeof it.desc !== "string") out.push(`${at}.desc: expected a string`);
    if (it.pr !== undefined && (typeof it.pr !== "string" || it.pr === ""))
      out.push(`${at}.pr: expected a non-empty string`);
    for (const k of ["created", "started", "completed", "blocked_reason"])
      if (it[k] !== undefined && (typeof it[k] !== "string" || it[k] === ""))
        out.push(`${at}.${k}: expected a non-empty string`);
    if (
      it.machine !== undefined &&
      (typeof it.machine !== "string" ||
        it.machine === "" ||
        /[\r\n]/.test(it.machine))
    )
      out.push(`${at}.machine: expected a non-empty single-line string`);
    if (it.priority !== undefined && !oneOf(PRIORITIES, it.priority))
      out.push(`${at}.priority: expected one of ${quoted(PRIORITIES)}`);
    if (it.order !== undefined && !Number.isFinite(it.order))
      out.push(`${at}.order: expected a number`);
    if (it.edited !== undefined) {
      if (!isObject(it.edited)) out.push(`${at}.edited: expected an object`);
      else
        for (const [k, v] of Object.entries(it.edited))
          if (
            !oneOf(EDIT_FIELDS, k) ||
            typeof v !== "string" ||
            Number.isNaN(Date.parse(v))
          )
            out.push(
              `${at}.edited.${k}: expected a time, under one of ${quoted(EDIT_FIELDS)}`,
            );
    }
    if (it.detail !== undefined)
      for (const p of detailProblems(it.detail)) out.push(`${at}.detail${p}`);
    if (it.detail_sources !== undefined) {
      if (!isObject(it.detail_sources))
        out.push(`${at}.detail_sources: expected an object`);
      else
        for (const [k, v] of Object.entries(it.detail_sources))
          if (!DETAIL_KEY.test(k) || typeof v !== "string" || v === "")
            out.push(
              `${at}.detail_sources.${k}: expected a lower-case key and a non-empty string`,
            );
    }
    if (it.verification !== undefined)
      for (const p of validateVerification(it.verification))
        out.push(`${at}.verification${p}`);

    const isTask = it.level === "task";
    for (const k of Object.keys(it))
      if (!isTask && TASK_KEYS.includes(k))
        out.push(`${at}.${k}: only a task has this key`);
    if (isTask) {
      if (
        it.assignee !== undefined &&
        (typeof it.assignee !== "string" || it.assignee === "")
      )
        out.push(`${at}.assignee: expected a non-empty string`);
      if (
        it.agent !== undefined &&
        (typeof it.agent !== "string" || !AGENT_SLUG.test(it.agent))
      )
        out.push(`${at}.agent: expected an agent template slug`);
      if (it.skills !== undefined) {
        if (!Array.isArray(it.skills))
          out.push(`${at}.skills: expected an array of skill names`);
        else
          for (const s of it.skills as unknown[]) {
            if (!isValidSkillName(s))
              out.push(`${at}.skills: invalid skill name ${JSON.stringify(s)}`);
          }
      }
      if (it.kind !== undefined && !oneOf(TASK_KINDS, it.kind))
        out.push(`${at}.kind: expected one of ${quoted(TASK_KINDS)}`);
      for (const k of ["program", "feature", "findings"])
        if (
          it[k] !== undefined &&
          (typeof it[k] !== "string" || it[k] === "" || /[\r\n]/.test(it[k]))
        )
          out.push(`${at}.${k}: expected a non-empty single-line string`);
      if (it.kind === undefined)
        for (const k of ["program", "feature", "findings"])
          if (it[k] !== undefined)
            out.push(`${at}.${k}: only a REA task (kind "rea") has this key`);
      // Only its shape: a carrier that is missing or in a circle after a merge of two copies closes nothing, and must
      // not make a whole plan unreadable. `setLandsWith` refuses both.
      if (
        it.lands_with !== undefined &&
        (typeof it.lands_with !== "string" || it.lands_with === "")
      )
        out.push(`${at}.lands_with: expected a task id`);
      if (!Number.isInteger(it.ref)) out.push(`${at}.ref: expected an integer`);
      if (!Array.isArray(it.after)) out.push(`${at}.after: expected an array`);
      else
        for (const a of it.after as unknown[]) {
          const target = typeof a === "string" ? byId.get(a) : undefined;
          if (target === undefined)
            out.push(`${at}.after: no such task ${String(a)}`);
          else if (target.level !== "task")
            out.push(`${at}.after: ${String(a)} is not a task`);
          else if (a === it.id)
            out.push(`${at}.after: a task cannot follow itself`);
        }
    }

    if (isTask && it.hold !== undefined)
      for (const p of validateHold(it.hold, byId)) out.push(`${at}.hold${p}`);
    if (
      isTask &&
      it.accepted !== undefined &&
      (!isObject(it.accepted) ||
        typeof it.accepted.words !== "string" ||
        it.accepted.words.trim() === "" ||
        typeof it.accepted.at !== "string" ||
        Number.isNaN(Date.parse(it.accepted.at)))
    )
      out.push(
        `${at}.accepted: expected { words, at } with the owner's words and a time`,
      );
    if (isTask && it.authorized !== undefined) {
      const a = it.authorized;
      const time = (v: unknown) =>
        typeof v === "string" && !Number.isNaN(Date.parse(v));
      if (
        !isObject(a) ||
        !time(a.at) ||
        (a.off !== undefined && a.off !== true) ||
        (a.first !== undefined && a.first !== true) ||
        (a.waits !== undefined && typeof a.waits !== "string") ||
        (a.checked !== undefined && !time(a.checked))
      )
        out.push(
          `${at}.authorized: expected { at } with a time, and off, first, waits or checked`,
        );
    }
    if (isTask && it.prepared !== undefined && !isPreparation(it.prepared))
      out.push(
        `${at}.prepared: expected { at, try } with a time and at least one step, and read or model`,
      );
    if (isTask && it.notes !== undefined) {
      if (!Array.isArray(it.notes)) out.push(`${at}.notes: expected an array`);
      else
        (it.notes as unknown[]).forEach((n, j) => {
          if (
            !isObject(n) ||
            typeof n.ts !== "string" ||
            n.ts === "" ||
            !isAgentName(n.by) ||
            typeof n.text !== "string" ||
            n.text.trim() === ""
          )
            out.push(
              `${at}.notes[${j}]: expected { ts, by, text } with a time, an agent name and a text`,
            );
        });
    }

    const li = LEVELS.indexOf(it.level as Level);
    if (li === 0) {
      if (it.parent !== null)
        out.push(`${at}.parent: expected null for an epic`);
    } else if (li > 0) {
      const expected = LEVELS[li - 1]!;
      const parent =
        typeof it.parent === "string" ? byId.get(it.parent) : undefined;
      if (parent === undefined)
        out.push(`${at}.parent: no such item ${String(it.parent)}`);
      else if (parent.level !== expected)
        out.push(
          `${at}.parent: ${article(String(it.level))} ${String(it.level)} belongs under ${article(expected)} ${expected}, not ${article(String(parent.level))} ${String(parent.level)}`,
        );
    }
  });

  // A cycle in `after` could never be worked off.
  const state = new Map<string, 1 | 2>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) {
      out.push(
        `after: cycle ${[...trail.slice(trail.indexOf(id)), id].join(" -> ")}`,
      );
      return;
    }
    state.set(id, 1);
    const after = byId.get(id)?.after;
    if (Array.isArray(after))
      for (const a of after)
        if (typeof a === "string" && byId.get(a)?.level === "task")
          visit(a, [...trail, id]);
    state.set(id, 2);
  };
  for (const [id, it] of byId) if (it.level === "task") visit(id, []);
  return out;
}

// ---------------------------------------------------------------------------
// Locating and reading the store

/** Set only by `acceptItem`: the one write allowed to record an acceptance. */
const WRITES_ACCEPTANCE = Symbol("writes acceptance");
/** Set only through `answeringDecision`: the write that answers a decision. */
const WRITES_ANSWER = Symbol("writes answer");
/** Set only through `withdrawingTask`: the write that closes a Task with nothing merged. */
const WRITES_WITHDRAWAL = Symbol("writes withdrawal");
/** Set only through `approvingProposal`: the write that adds work finished before the plan as done. */
const ADDS_DONE = Symbol("adds done");

/** The options for the write that answers a decision (`fleetctl hold answer`, src/hold.ts). */
export function answeringDecision(o: PlanOptions): PlanOptions {
  return { ...o, [WRITES_ANSWER]: true };
}

/** The options for the write that closes a Task with nothing merged (`withdrawTask`, and a split: src/task-split.ts). */
export function withdrawingTask(o: PlanOptions): PlanOptions {
  return { ...o, [WRITES_WITHDRAWAL]: true };
}

/**
 * The options for the one save of an approved proposal (src/project-proposal-approve.ts, and nothing else): a Task that
 * is new in that save may be done, with no acceptance, as it was finished before the plan knew it.
 */
export function approvingProposal(o: PlanOptions): PlanOptions {
  return { ...o, [ADDS_DONE]: true };
}

export interface PlanOptions
  extends Pick<LedgerOptions, "lockTimeoutMs" | "staleMs"> {
  [WRITES_ACCEPTANCE]?: boolean;
  [WRITES_ANSWER]?: boolean;
  [WRITES_WITHDRAWAL]?: boolean;
  [ADDS_DONE]?: boolean;
  platform?: Platform;
  home?: string;
  /** Require a supplied `id` to follow the plan's `<parent>.<prefix><n>` numbering. */
  strictId?: boolean;
  /** `acceptItem`: the commit whose proof was looked at; default the head of the Task's branch. */
  acceptedCommit?: string;
  /** The clock for the dates an item records (tests). */
  planNow?: () => Date;
}

function plat(o: PlanOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

/** The root of the git repository containing `start`. */
export function findRepoRoot(start: string, o: PlanOptions = {}): string {
  const p = { platform: plat(o), home: o.home };
  // A portable path (`~/REA`) names the same spacedock on every machine.
  const dir = fromPortable(start, p);
  const kind = folderKind(dir);
  if (kind !== "folder")
    throw new PlanError(
      kind === "missing"
        ? `not a folder: ${start}`
        : deniedMessage(start, kind, p.platform),
    );
  const top =
    topLevelQuick(dir) ??
    (() => {
      const r = spawnSync("git", ["rev-parse", "--show-toplevel"], {
        cwd: dir,
        encoding: "utf8",
        windowsHide: true,
      });
      return r.status === 0 ? r.stdout.trim() : "";
    })();
  if (top === "") {
    const denied = folderDenied(dir);
    if (denied) throw new PlanError(deniedMessage(start, denied, p.platform));
    throw new PlanError(`not inside a git repository: ${start}`);
  }
  return normalizePath(top, p);
}

/**
 * The error code when the folder exists but this process may not list it (EPERM, EACCES), else null.
 * On a Mac an app not allowed into Documents sees the folder but none of its files, so the repository
 * looked like no repository at all (task P1.SS2.SH1.T14: every Mac spacedock on FleetView's Tasks page).
 */
/**
 * Bug B28: what `dir` is to this process: a "folder", "missing" (absent or not a folder), or the error code
 * (EPERM, EACCES) when it may not even look the path up. macOS privacy refuses the look-up itself for a GUI
 * app not allowed into Documents, so `existsSync` said false and FleetView on the Mac read
 * `not a folder: /Users/me/Documents/GitHub/wipEout` for a repository that is there.
 */
export function folderKind(dir: string): "folder" | "missing" | string {
  try {
    return statSync(dir).isDirectory() ? "folder" : "missing";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    return code === "EPERM" || code === "EACCES" ? code : "missing";
  }
}

/** The line for a folder this program may not read, with where to allow it on a Mac. */
export function deniedMessage(
  start: string,
  code: string,
  platform: Platform,
): string {
  return `cannot read ${start}: this program is not allowed into the folder (${code})${
    platform === "darwin"
      ? "; macOS keeps Documents, Desktop and Downloads from an app until it is allowed: System Settings > Privacy & Security > Files and Folders, turn on the folder for the app that runs fleetctl (Herdr for FleetView)"
      : ""
  }`;
}

export function folderDenied(dir: string): string | null {
  try {
    readdirSync(dir);
    return null;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    return code === "EPERM" || code === "EACCES" ? code : null;
  }
}

/** The main checkout that the linked worktree `top` was made from; undefined when `top` is not a linked worktree. */
function mainOfWorktree(top: string, o: PlanOptions): string | undefined {
  const p = { platform: plat(o), home: o.home };
  try {
    if (!statSync(joinPath(p, top, ".git")).isFile()) return undefined;
  } catch {
    return undefined;
  }
  const common =
    gitDirsOf(top)?.commonDir ??
    (() => {
      const r = spawnSync("git", ["rev-parse", "--git-common-dir"], {
        cwd: top,
        encoding: "utf8",
        windowsHide: true,
      });
      return r.status === 0 ? r.stdout.trim() : "";
    })();
  if (common === "") return undefined;
  const abs = isAbsolutePath(common, p)
    ? normalizePath(common, p)
    : joinPath(p, top, common);
  return normalizePath(joinPath(p, abs, ".."), p);
}

/** Whether the linked worktree `top` lies in the folder where the repository `main` keeps its berths. */
function isBerthOf(main: string, top: string, o: PlanOptions): boolean {
  const fold = (f: string) => {
    const t = f.replaceAll("\\", "/");
    return plat(o) === "win32" ? t.toLowerCase() : t;
  };
  return fold(top).startsWith(`${fold(berthRootOf(main, plat(o), o.home))}/`);
}

export interface PlanRoot {
  /** The repository whose plan a command run in `start` uses. */
  root: string;
  /** The plain worktree the command runs in, when `root`'s plan is only lent to it. */
  plain?: string;
}

/**
 * The repository whose plan, inbox and messages `start` uses (task P30.SS1.SH1.T87):
 * - in a berth, the main checkout it was made from, also when a command once left a ledger folder in the berth;
 * - in any other worktree that was commissioned (it holds a ledger folder), that worktree itself;
 * - in a worktree that is neither, the main checkout, named as `plain` so the command can say whose plan it reads;
 * - elsewhere the git top level.
 * A `.fleet/` folder alone is no sign of a silo: a repository that tracks files under it checks one out into
 * every worktree.
 */
export function findPlanRoot(start: string, o: PlanOptions = {}): PlanRoot {
  const p = { platform: plat(o), home: o.home };
  const holds = (dir: string, ...rest: string[]) =>
    existsSync(joinPath(p, dir, SILO_DIR, ...rest));
  const top = findRepoRoot(start, o);
  const main = mainOfWorktree(top, o);
  if (main === undefined) return { root: top };
  const berth = isBerthOf(main, top, o);
  if (berth && holds(main, "ledger")) return { root: main };
  if (holds(top, "ledger") || !holds(main)) return { root: top };
  return berth ? { root: main } : { root: main, plain: top };
}

/** The repository of {@link findPlanRoot}. */
export function findSpacedockRoot(start: string, o: PlanOptions = {}): string {
  return findPlanRoot(start, o).root;
}

/** The one line a command prints when it reads the main repository's plan from a plain worktree. */
export function lentPlanLine(r: PlanRoot): string | undefined {
  return r.plain === undefined
    ? undefined
    : `${r.plain} is a worktree with no plan of its own: reading the plan of ${r.root}`;
}

/** `<repo>/.fleet/ledger/plan.json` for a repository root. */
export function planPath(root: string, o: PlanOptions = {}): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(p, normalizePath(root, p), SILO_DIR, "ledger", PLAN_FILE);
}

function requireSilo(root: string, o: PlanOptions): void {
  const p = { platform: plat(o), home: o.home };
  if (!existsSync(joinPath(p, normalizePath(root, p), SILO_DIR)))
    throw new PlanError(
      `${root} is not commissioned (no ${SILO_DIR}/); run fleetctl commission first`,
    );
  // A berth never gets a plan of its own (task P30.SS1.SH1.T87).
  const main = mainOfWorktree(normalizePath(root, p), o);
  if (
    main !== undefined &&
    existsSync(joinPath(p, main, SILO_DIR, "ledger")) &&
    isBerthOf(main, normalizePath(realpathSync(root), p), o)
  )
    throw new PlanError(
      `${root} is an isolated copy and keeps no plan of its own: the plan is in ${main}; pass --root ${main}`,
    );
}

function parsePlan(text: string, file: string): Plan {
  let v: unknown;
  try {
    v = JSON.parse(stripBom(text));
  } catch (e) {
    throw new PlanError(`${file} is not valid JSON: ${(e as Error).message}`);
  }
  const problems = validatePlan(v);
  if (problems.length > 0)
    throw new PlanError(`${file} is not a valid plan`, problems);
  return v as Plan;
}

function readLocal(file: string): Plan | undefined {
  if (!existsSync(file)) return undefined;
  return parsePlan(readFileSync(file, "utf8"), file);
}

/**
 * Store what the shared plan brought in (task P8.SS1.SH1.T90): the local file, the shared file and its base, the
 * plan from before the first merge, and decision files whose id the merge moved. Under the plan's lock.
 */
function takeIncoming(root: string, file: string, first: Incoming): Incoming {
  let inc = first;
  for (let i = 1; ; i++) {
    if (inc.first) keepBeforeShared(root, file);
    const { plan, renamed } = inc;
    const wrote = writeShared(root, plan, inc.conflicts, inc.from, () => {
      writeAtomic(file, serializePlan(plan));
      if (renamed.length > 0) moveDecisionFiles(root, plan, renamed);
    });
    // Another machine's copy landed since this one was read (task P30.SS1.SH1.T76): it is taken in too, never
    // written over. After a few, it waits in the shared file for the next read.
    if (wrote !== "moved" || i >= SHARE_TRIES) return inc;
    // Nothing was stored: the newer copy is merged with the plan this machine still holds, from the same base.
    const next = incoming(root, readLocal(file));
    if (next === undefined) return inc;
    inc = next;
  }
}

/** How often a save takes in a shared plan that keeps changing under it before it leaves that to the next read. */
const SHARE_TRIES = 5;

/** Share the plan just stored in `file`; a copy that landed in the shared file meanwhile is merged in first. */
function shareStored(
  root: string,
  file: string,
  plan: Plan,
  conflicts: PlanConflict[],
): void {
  if (writeShared(root, plan, conflicts) !== "moved") return;
  const inc = incoming(root, plan);
  if (inc === undefined) return;
  // What this save listed itself (a fold's joins and moves) is kept beside the merge's list.
  const have = new Set(inc.conflicts.map(conflictKey));
  const own = conflicts.filter(
    (c) => c.kind !== "gone" && c.kind !== "seal" && !have.has(conflictKey(c)),
  );
  takeIncoming(root, file, { ...inc, conflicts: [...inc.conflicts, ...own] });
}

/**
 * Share a plan that is already stored in `file`. A failure here is no failure of the save (task P30.SS1.SH1.T76): it
 * is recorded for doctor and the First Mate, and the next read or save shares it.
 */
function shareSaved(
  root: string,
  file: string,
  plan: Plan,
  conflicts: PlanConflict[],
): void {
  try {
    shareStored(root, file, plan, conflicts);
  } catch (e) {
    noteUnreadable(root, {
      where: "share-late",
      file: sharedPlanPath(root),
      why: `the change is saved in this machine's plan, and sharing it failed (${(e as Error).message})`,
    });
  }
}

/** Under the lock: take in what another machine shared (the result), or share what a stopped save left. */
function settleShared(
  root: string,
  file: string,
  local: Plan | undefined,
): Incoming | undefined {
  // What an older build wrote under the plan's old name comes into the shared plan first (src/plan-old.ts).
  if (sharingOn(root)) settleOld(root);
  const inc = incoming(root, local);
  if (inc !== undefined) return takeIncoming(root, file, inc);
  if (local !== undefined && isUnshared(root) && sharingOn(root))
    shareSaved(
      root,
      file,
      local,
      recordGone(sharedBase(root), local, sharedConflicts(root), {
        machine: thisMachine(),
      }),
    );
  return undefined;
}

/**
 * Read the plan of the repository at `root`; undefined when there is none yet. When the shared plan
 * (`.fleet-plan/v2/plan.json`, src/plan-share.ts) changed since this machine last wrote or took it (a pull), the plan
 * read is the one it brings in, and it is stored at once if nobody is writing the plan this moment.
 */
export function readPlan(root: string, o: PlanOptions = {}): Plan | undefined {
  const file = planPath(root, o);
  const local = readLocal(file);
  const r = normalizePath(root, { platform: plat(o), home: o.home });
  const late = sharingOn(r) && oldPending(r);
  const inc = incoming(r, local);
  if (inc === undefined && !late && !isUnshared(r)) return local;
  const taken = tryWithLedgerLockSync(file, () => {
    // Read both files again under the lock: a write to either may have landed since. Only the local one used to be
    // looked at, so a copy another machine had just sent was written over (task P30.SS1.SH1.T76).
    const now = readLocal(file);
    try {
      return settleShared(r, file, now)?.plan ?? readLocal(file);
    } catch (e) {
      // It could not be stored now (another program holds the file): the read still answers; the next one stores it.
      if (e instanceof PlanError || inc === undefined) throw e;
      return inc.plan;
    }
  });
  return taken?.value ?? inc?.plan ?? local;
}

/** The conflicts the shared plan lists for the First Mate (task P8.SS1.SH1.T90). */
export function planConflicts(
  root: string,
  o: PlanOptions = {},
): PlanConflict[] {
  readPlan(root, o); // take in a pulled plan first
  return unsealed(
    sharedConflicts(normalizePath(root, { platform: plat(o), home: o.home })),
  );
}

/** The list as a person sees it: the seal, its last entry, is not a conflict (src/plan-seal.ts). */
function unsealed(list: PlanConflict[]): PlanConflict[] {
  return list.filter((c) => c.kind !== "seal");
}

/**
 * Bring this machine's plan and the shared plan together now: take in a pulled plan, share a plan that is not
 * shared yet, and save the shared file's conflict list as `fn` changes it. Returns the plan.
 */
export async function syncPlan(
  root: string,
  o: PlanOptions = {},
  fn?: (conflicts: PlanConflict[]) => PlanConflict[],
): Promise<{ plan: Plan | undefined; conflicts: PlanConflict[] }> {
  requireSilo(root, o);
  const file = planPath(root, o);
  const r = normalizePath(root, { platform: plat(o), home: o.home });
  return withLedgerLock(file, o, () => {
    const inc = settleShared(r, file, readLocal(file));
    const plan = inc?.plan ?? readLocal(file);
    let conflicts = inc?.conflicts ?? sharedConflicts(r);
    if (plan !== undefined && sharingOn(r)) {
      if (fn !== undefined) conflicts = fn(conflicts);
      shareStored(r, file, plan, conflicts);
    }
    return { plan, conflicts: unsealed(conflicts) };
  });
}

/**
 * Fold another machine's plan into this one, the project's one plan (task P10.SS1.SH1.T83; src/plan-fold.ts): the
 * same work joins, the rest is added (moved to a free id where its own is taken) and every join and move is listed
 * in the shared plan's conflicts. Items carried in keep the state they had there, as a pulled plan does, so a done
 * task from the other machine stays done.
 */
export async function foldIntoPlan(
  root: string,
  other: Plan,
  from: string,
  o: PlanOptions & { machine?: string; now?: string } = {},
): Promise<FoldResult> {
  requireSilo(root, o);
  const file = planPath(root, o);
  const r = normalizePath(root, { platform: plat(o), home: o.home });
  return withLedgerLock(file, o, () => {
    const inc = settleShared(r, file, readLocal(file));
    const current = inc?.plan ?? readLocal(file);
    if (current === undefined) throw new PlanError(NO_PLAN);
    const res = foldPlan(
      { ...current, conflicts: inc?.conflicts ?? sharedConflicts(r) },
      other,
      { from, machine: o.machine ?? from, now: o.now },
    );
    const { conflicts, ...plain } = res.plan;
    const problems = validatePlan(plain);
    if (problems.length > 0)
      throw new PlanError("the folded plan would be invalid", problems);
    // A run that changes nothing (the same plan folded again) writes nothing.
    if (
      res.added.length === 0 &&
      res.edited.length === 0 &&
      plain.items.length === current.items.length
    )
      return res;
    if (sharingOn(r)) markUnshared(r);
    writeAtomic(file, serializePlan(plain));
    if (sharingOn(r)) shareSaved(r, file, plain, conflicts ?? []);
    return res;
  });
}

/** Like {@link readPlan}, but a missing plan is an error that says how to make one. */
export function requirePlan(root: string, o: PlanOptions = {}): Plan {
  const plan = readPlan(root, o);
  if (plan === undefined)
    throw new PlanError(
      "no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>",
    );
  return plan;
}

/** The text a plan is stored and exported as: JSON indented by one space, with LF endings. */
export function serializePlan(plan: Plan): string {
  return `${JSON.stringify(plan, null, 1)}\n`;
}

/**
 * What a change from `before` to `after` would do against the owner's acceptance (working
 * slice, ticket 10): a task may become done only when the owner accepted it (or, for a
 * decision, answered it), and only `acceptItem` may write an acceptance. Tasks that were done
 * already, as in plans made before this rule, are left as they are. A plan stored where there
 * was none (the first import, a plan carried over from firstmate) is taken as it is; replacing
 * a plan that has items is checked like any other change.
 */
function acceptanceProblems(
  before: Plan | undefined,
  after: Plan,
  writes: {
    acceptance: boolean;
    answer: boolean;
    withdrawal: boolean;
    addsDone: boolean;
  },
): string[] {
  const out: string[] = [];
  // Only where no plan file exists at all: an emptied plan is checked like any other.
  if (before === undefined) return out;
  const was = new Map(before.items.map((i) => [i.id, i]));
  for (const item of after.items) {
    if (item.level !== "task") continue;
    const old = was.get(item.id);
    // An acceptance may be cleared (a reopened task) but only written by task accept.
    if (
      !writes.acceptance &&
      item.accepted !== undefined &&
      (item.accepted.words !== old?.accepted?.words ||
        item.accepted.at !== old?.accepted?.at ||
        item.accepted.commit !== old?.accepted?.commit)
    )
      out.push(
        `${item.id}: only fleetctl task accept records the owner's acceptance`,
      );
    if (
      !writes.answer &&
      item.hold?.state === "answered" &&
      old?.hold?.state !== "answered"
    )
      out.push(`${item.id}: only fleetctl hold answer answers a decision`);
    if (
      !writes.withdrawal &&
      item.withdrawn !== undefined &&
      item.withdrawn.at !== old?.withdrawn?.at
    )
      out.push(`${item.id}: only fleetctl task withdraw withdraws a Task`);
    if (
      item.status === "done" &&
      old?.status !== "done" &&
      item.accepted === undefined &&
      item.withdrawn === undefined &&
      item.hold?.state !== "answered" &&
      !(writes.addsDone && old === undefined)
    )
      out.push(`${item.id} cannot be done: ${notAccepted(item.id)}`);
  }
  return out;
}

/** Why a task without the owner's acceptance cannot go on, and how the owner gives it. */
export function notAccepted(id: string): string {
  return `the owner has not accepted it; the owner accepts it with fleetctl task accept ${id} <your words>`;
}

/**
 * Run `fn` only while task `id` carries the owner's acceptance: the plan is read under its
 * lock and held until `fn` returns, so a reopen that clears the acceptance cannot land in
 * between. `fn` must be quick and must not write the plan (the lock is not re-entrant).
 */
export async function whileAccepted<T>(
  root: string,
  id: string,
  o: PlanOptions,
  fn: () => T,
): Promise<T> {
  requireSilo(root, o);
  const file = planPath(root, o);
  return withLedgerLock(file, o, () => {
    const plan = existsSync(file)
      ? parsePlan(readFileSync(file, "utf8"), file)
      : undefined;
    if (plan === undefined) throw new PlanError(NO_PLAN);
    const item = requireTaskItem(plan, id);
    if (item.accepted === undefined)
      throw new PlanError(`${id} is not merged: ${notAccepted(id)}`);
    return fn();
  });
}

/**
 * Change the plan under the lock: `fn` gets the current plan (undefined if none) and returns the
 * plan to store plus a result. The new plan is validated before anything is written, so the
 * store never holds an invalid plan. Return `plan: undefined` to leave the store untouched.
 */
export async function updatePlan<T>(
  root: string,
  o: PlanOptions,
  fn: (current: Plan | undefined) => { plan: Plan | undefined; result: T },
): Promise<T> {
  requireSilo(root, o);
  const file = planPath(root, o);
  const r = normalizePath(root, { platform: plat(o), home: o.home });
  return withLedgerLock(file, o, () => {
    // A plan pulled from another machine comes in before the change (task P8.SS1.SH1.T90).
    const inc = settleShared(r, file, readLocal(file));
    const current = inc?.plan ?? readLocal(file);
    // An earlier save that could not be shared yet: what it took away is recorded with this one's.
    const agreed = isUnshared(r) ? (sharedBase(r) ?? current) : current;
    const { plan: changed, result } = fn(current);
    // A Task that becomes done closes its open work items (task P10.SS1.SH1.T84, supervisor 16 Dec).
    const at = (o.planNow?.() ?? new Date()).toISOString();
    // And every Epic, Feature and Sprint takes the status its Tasks give it (task P10.SS1.SH1.T123).
    const plan =
      changed === undefined
        ? undefined
        : settleAbove(
            current,
            closeItemsOfNewlyDone(current, spreadGo(current, changed, at), at),
            at,
          );
    if (plan === undefined) {
      // Nothing changed here; a plan never shared yet is shared now.
      if (
        current !== undefined &&
        sharingOn(r) &&
        !existsSync(sharedPlanPath(r))
      )
        writeShared(r, current, []);
    }
    if (plan !== undefined) {
      // A closed Planet takes no new Task, by whatever route it was made (task P32.SS1.SH2.T6).
      const closed = current && closedRefusal(current, plan);
      if (closed) throw new PlanError(closed);
      const problems = validatePlan(plan);
      if (problems.length > 0)
        throw new PlanError(
          "that change would make the plan invalid",
          problems,
        );
      const refused = acceptanceProblems(current, plan, {
        acceptance: o[WRITES_ACCEPTANCE] === true,
        answer: o[WRITES_ANSWER] === true,
        withdrawal: o[WRITES_WITHDRAWAL] === true,
        addsDone: o[ADDS_DONE] === true,
      });
      if (refused.length > 0)
        throw new PlanError(refused[0] as string, refused.slice(1));
      if (sharingOn(r)) markUnshared(r);
      writeAtomic(file, serializePlan(plan));
      if (sharingOn(r)) {
        // With a record of what this change took away on purpose, so no merge takes a lost Task for a removed one.
        shareSaved(
          r,
          file,
          plan,
          recordGone(agreed, plan, inc?.conflicts ?? sharedConflicts(r), {
            machine: thisMachine(),
            now: at,
          }),
        );
        // Not the plan home: the change goes to the one plan soon (task P10.SS1.SH1.T83).
        syncHomeSoon(r);
      }
    }
    return result;
  });
}

// ---------------------------------------------------------------------------
// Operations

/**
 * Work items under done Tasks closed (task P10.SS1.SH1.T84): every open work item whose Task is done (or, with
 * `only`, whose Task id is in it) is set done at `at`. Returns the plan (the same object when nothing changed) and
 * the ids closed.
 */
export function closeItemsUnderDone(
  plan: Plan,
  at: string,
  only?: Set<string>,
): { plan: Plan; closed: string[] } {
  const done = new Set(
    plan.items
      .filter(
        (i) =>
          i.level === "task" &&
          i.status === "done" &&
          (only === undefined || only.has(i.id)),
      )
      .map((i) => i.id),
  );
  const closed: string[] = [];
  const items = plan.items.map((i) => {
    if (
      i.level !== "item" ||
      i.status === "done" ||
      i.parent == null ||
      !done.has(i.parent)
    )
      return i;
    closed.push(i.id);
    return stampStatus(i, "done", at);
  });
  return { plan: closed.length ? { ...plan, items } : plan, closed };
}

/**
 * Every Epic, Feature and Sprint carrying the status its Tasks give it, stored (task P10.SS1.SH1.T123). The plan
 * screens and `plan list` already read the rolled status; this writes it, so an export, the version count and a
 * machine that reads the file raw agree (P8 stood "doing" and P9, P11, P13, P14 "backlog" with every Task done).
 * Returns the plan (the same object when nothing changed) and the ids changed.
 */
export function settleStatuses(
  plan: Plan,
  at: string = new Date().toISOString(),
  only?: Set<string>,
): { plan: Plan; changed: string[] } {
  const rolled = new Map(rolledItems(plan).map((i) => [i.id, i.status]));
  const changed: string[] = [];
  const items = plan.items.map((i) => {
    if (i.level === "task" || i.level === "item") return i;
    if (only !== undefined && !only.has(i.id)) return i;
    const status = rolled.get(i.id);
    if (status === undefined || status === i.status) return i;
    // Not started reads backlog or todo alike: a todo stays todo.
    if (status === "backlog" && i.status === "todo") return i;
    changed.push(i.id);
    return stampStatus(i, status, at);
  });
  return { plan: changed.length ? { ...plan, items } : plan, changed };
}

/** `next` with the Epics, Features and Sprints above a Task whose status this write changed settled (task P10.SS1.SH1.T123). */
function settleAbove(before: Plan | undefined, next: Plan, at: string): Plan {
  if (before === undefined) return next;
  const was = new Map(before.items.map((i) => [i.id, i.status]));
  const byId = new Map(next.items.map((i) => [i.id, i]));
  const above = new Set<string>();
  for (const i of next.items) {
    if (i.level !== "task" || !was.has(i.id) || was.get(i.id) === i.status)
      continue;
    for (
      let p = i.parent === null ? undefined : byId.get(i.parent);
      p !== undefined && !above.has(p.id);
      p = p.parent === null ? undefined : byId.get(p.parent)
    )
      above.add(p.id);
  }
  return above.size === 0 ? next : settleStatuses(next, at, above).plan;
}

/** The Tasks `next` has done that `before` did not, with their open work items closed. */
function closeItemsOfNewlyDone(
  before: Plan | undefined,
  next: Plan,
  at: string,
): Plan {
  const was = new Map((before?.items ?? []).map((i) => [i.id, i.status]));
  const newly = new Set(
    next.items
      .filter(
        (i) =>
          i.level === "task" && i.status === "done" && was.get(i.id) !== "done",
      )
      .map((i) => i.id),
  );
  if (newly.size === 0) return next;
  return closeItemsUnderDone(next, at, newly).plan;
}

/** Replace the stored plan with the one in `text` (a plan file's contents). */
export async function importPlan(
  root: string,
  text: string,
  o: PlanOptions & { replace?: boolean } = {},
): Promise<{ items: number }> {
  let v: unknown;
  try {
    v = JSON.parse(stripBom(text));
  } catch (e) {
    throw new PlanError(`not valid JSON: ${(e as Error).message}`);
  }
  const problems = validatePlan(v);
  if (problems.length > 0) throw new PlanError("not a valid plan", problems);
  const plan = v as Plan;
  return updatePlan(root, o, (current) => {
    if (current !== undefined && current.items.length > 0 && !o.replace)
      throw new PlanError(
        `the plan store already holds ${current.items.length} items; pass --replace to overwrite it`,
      );
    return { plan, result: { items: plan.items.length } };
  });
}

/** The holds that came from `origin` and are not answered yet. */
export function openHoldsFor(plan: Plan, origin: string): PlanItem[] {
  return plan.items.filter(
    (i) =>
      i.hold !== undefined &&
      i.hold.origin === origin &&
      i.hold.state !== "answered",
  );
}

/**
 * Refuse to finish `item` while a hold from it is open, or when it is itself a hold nobody
 * has answered. An answer (`fleetctl hold answer`) is what releases a hold.
 */
export function assertCanComplete(plan: Plan, item: PlanItem): void {
  const open = openHoldsFor(plan, item.id);
  if (open.length > 0)
    throw new PlanError(
      `${item.id} cannot be completed: held for the Fleet Admiral by ${open.map((h) => h.id).join(", ")} (answer with fleetctl hold answer)`,
    );
  if (item.hold !== undefined && item.hold.state !== "answered")
    throw new PlanError(
      `${item.id} is a decision held for the Fleet Admiral; answer it with fleetctl hold answer ${item.id}`,
    );
}

export function findItem(plan: Plan, id: string): PlanItem {
  const it = plan.items.find((i) => i.id === id);
  if (it === undefined) throw new PlanError(`no such item: ${id}`);
  return it;
}

/** The English article for a level or item name: `an epic`, `a sprint`. */
export function article(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

export interface ListFilter {
  level?: Level;
  status?: Status;
  parent?: string;
}

/**
 * The status a parent's children give it (bugs B4 and B30). Every child counts, Task or not: a
 * Task gives its own status, and a Space Station, Ship or other parent gives the status its own
 * children give. A parent is done only when every child is done (B30: a feature with no Tasks
 * still open keeps its epic open); with every child backlog or todo it is not started (backlog);
 * otherwise it is in progress (doing). A parent with no child (or only Targets) keeps its own
 * status, and so does a Task or Target itself.
 *
 * A parent the plan itself marks done stays done (bug B33): history added as done, or a Ship
 * closed while some of its Tasks were left behind as stale, is finished work. Only an open Task
 * below it that was added or started after the parent was completed reopens it; a parent done
 * with no completion time (imported history) stays done.
 */
export function rolledStatus(plan: Plan, item: PlanItem): Status {
  // A work item under a done Task reads done (task P10.SS1.SH1.T84), as on the plans page; `plan close-items`
  // writes it so.
  if (item.level === "item" && item.status !== "done" && item.parent != null) {
    const task = plan.items.find((i) => i.id === item.parent);
    if (task?.level === "task" && task.status === "done") return "done";
  }
  if (item.level === "task" || item.level === "item") return item.status;
  return rollUp(item, kidsOf(plan), new Set());
}

function kidsOf(plan: Plan): Map<string, PlanItem[]> {
  const kids = new Map<string, PlanItem[]>();
  for (const i of plan.items)
    if (i.parent !== null)
      (kids.get(i.parent) ?? kids.set(i.parent, []).get(i.parent)!).push(i);
  return kids;
}

function rollUp(
  item: PlanItem,
  kids: Map<string, PlanItem[]>,
  path: Set<string>,
): Status {
  path.add(item.id);
  const statuses: Status[] = [];
  for (const k of kids.get(item.id) ?? []) {
    if (k.level === "item" || path.has(k.id)) continue;
    statuses.push(
      k.level === "task" ? k.status : rollUp(k, kids, new Set(path)),
    );
  }
  if (statuses.length === 0) return item.status;
  if (statuses.every((s) => s === "done")) return "done";
  if (item.status === "done" && !openTaskSince(item, kids, item.completed))
    return "done";
  if (statuses.every((s) => s === "backlog" || s === "todo")) return "backlog";
  return "doing";
}

/**
 * Whether an open Task below `item` was added or started after `since` (bug B33). With no
 * `since` (a parent done before the plan kept dates) nothing reopens it.
 */
function openTaskSince(
  item: PlanItem,
  kids: Map<string, PlanItem[]>,
  since: string | undefined,
  seen: Set<string> = new Set(),
): boolean {
  if (since === undefined || seen.has(item.id)) return false;
  seen.add(item.id);
  for (const k of kids.get(item.id) ?? []) {
    if (k.level === "item") continue;
    if (k.level !== "task") {
      if (openTaskSince(k, kids, since, seen)) return true;
      continue;
    }
    if (k.status === "done") continue;
    if ((k.created ?? "") > since || (k.started ?? "") > since) return true;
  }
  return false;
}

/** The plan's items with each Epic, Feature and Ship carrying the status its children give it. */
export function rolledItems(plan: Plan): PlanItem[] {
  const kids = kidsOf(plan);
  const doneTasks = new Set(
    plan.items
      .filter((i) => i.level === "task" && i.status === "done")
      .map((i) => i.id),
  );
  return plan.items.map((i) => {
    // A work item under a done Task reads done (task P10.SS1.SH1.T84), as in rolledStatus.
    if (
      i.level === "item" &&
      i.status !== "done" &&
      i.parent != null &&
      doneTasks.has(i.parent)
    )
      return { ...i, status: "done" };
    if (i.level === "task" || i.level === "item") return i;
    const status = rollUp(i, kids, new Set());
    return status === i.status ? i : { ...i, status };
  });
}

/** The items `f` asks for, in the owner's order: each item, then everything under it (src/plan-order.ts). */
export function listItems(plan: Plan, f: ListFilter = {}): PlanItem[] {
  return planOrder(rolledItems(plan)).filter(
    (i) =>
      (f.level === undefined || i.level === f.level) &&
      (f.status === undefined || i.status === f.status) &&
      (f.parent === undefined || i.parent === f.parent),
  );
}

export function childrenOf(plan: Plan, id: string): PlanItem[] {
  return plan.items.filter((i) => i.parent === id);
}

/** The next free id under `parent`: `P3` for an epic, else `<parent>.<prefix><n>`. */
export function nextId(
  plan: Plan,
  level: Level,
  parent: string | null,
): string {
  const head = parent === null ? "" : `${parent}.`;
  const re = new RegExp(
    `^${(head + ID_PREFIX[level]).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`,
  );
  let n = 0;
  for (const i of plan.items) {
    const m = re.exec(i.id);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${head}${ID_PREFIX[level]}${n + 1}`;
}

export interface NewItem {
  level: Level;
  title: string;
  parent?: string;
  id?: string;
  desc?: string;
  status?: Status;
  ref?: number;
  after?: string[];
  priority?: Priority;
  assignee?: string;
  skills?: string[];
  agent?: string;
  kind?: TaskKind;
  program?: string;
  feature?: string;
  machine?: string;
  findings?: string;
  /** Its try-it steps were held to the rule of src/try-it-steps.ts as it was added. */
  tryChecked?: boolean;
  /** Why it goes into a closed Planet all the same (src/planet-closed.ts). */
  exception?: ClosedException;
}

/** The `detail` key of a Task added under that rule; one without it was added before and is only warned. */
export const TRY_CHECKED_KEY = "try_steps";

/** Titles of the default epic, feature and sprint a task without a parent goes into. */
export const DEFAULT_TITLES = {
  epic: "Default epic",
  feature: "Default feature",
  sprint: "Default sprint",
} as const;

/** What `level`'s parent must be and how to list those, for an error about a wrong parent. */
function parentRule(level: Level): string {
  const want = LEVELS[LEVELS.indexOf(level) - 1] as Level;
  return `${article(level)} ${level}'s parent must be ${article(want)} ${want}; list them with fleetctl plan list --level ${want}`;
}

/**
 * The id of the default sprint (under the default feature and epic), found by its titles.
 * Whatever of it is not there yet is made and appended to `made`.
 */
function defaultSprint(plan: Plan, made: PlanItem[], now: string): string {
  let items = plan.items;
  let parent: string | null = null;
  for (const level of ["epic", "feature", "sprint"] as const) {
    let id = items.find(
      (i) =>
        i.level === level &&
        i.parent === parent &&
        i.title === DEFAULT_TITLES[level],
    )?.id;
    if (id === undefined) {
      id = nextId({ ...plan, items }, level, parent);
      const item: PlanItem = {
        id,
        level,
        parent,
        title: DEFAULT_TITLES[level],
        status: "backlog",
        desc: "",
        created: now,
      };
      made.push(item);
      items = [...items, item];
    }
    parent = id;
  }
  return parent as string;
}

/** The titles of the standing Planet, Space Station and Ship that hold the Ad hoc Tasks (D20). */
export const ADHOC_TITLE = "Ad hoc";

/**
 * The id of the standing Ad hoc Ship (Planet "Ad hoc" > Space Station "Ad hoc" > Ship "Ad hoc"),
 * found by its titles, the way the standing Bugs Ship is. Whatever of it is not there yet is made
 * and appended to `made`, so it is written with the Task in one plan write.
 */
function adhocShip(plan: Plan, made: PlanItem[], now: string): string {
  return standingShip(
    plan,
    made,
    now,
    ADHOC_TITLE,
    "The standing Ship for agents started from FleetView without a Task: each such start gets its Task here.",
  );
}

/** The titles of the standing Planet, Space Station and Ship that hold the loops' Tasks (task P19.SS1.SH1.T1). */
export const LOOPS_TITLE = "Loops";

/** The standing Loops Ship: each run of a loop gets its Task here. */
function loopsShip(plan: Plan, made: PlanItem[], now: string): string {
  return standingShip(
    plan,
    made,
    now,
    LOOPS_TITLE,
    "The standing Ship for loops: each run of a scheduled loop gets its Task here.",
  );
}

/** The titles of the standing Planet, Space Station and Ship that hold workflow calls' Tasks (task P21.SS4.SH1.T2). */
export const WORKFLOWS_TITLE = "Workflows";

/** The standing Workflows Ship: each agent() call of a workflow run gets its Task here (D3). */
function workflowsShip(plan: Plan, made: PlanItem[], now: string): string {
  return standingShip(
    plan,
    made,
    now,
    WORKFLOWS_TITLE,
    "The standing Ship for workflows: each agent() call of a workflow run gets its Task here.",
  );
}

/**
 * The id of a standing Ship (Planet, Space Station and Ship all titled `title`), found by its
 * titles. Whatever of it is not there yet is made and appended to `made`, for the caller to write
 * with its own change in one plan write.
 */
export function standingShip(
  plan: Plan,
  made: PlanItem[],
  now: string,
  title: string,
  desc: string,
): string {
  let items = [...plan.items, ...made];
  let parent: string | null = null;
  for (const level of ["epic", "feature", "sprint"] as const) {
    let id = items.find(
      (i) => i.level === level && i.parent === parent && i.title === title,
    )?.id;
    if (id === undefined) {
      id = nextId({ ...plan, items }, level, parent);
      const item: PlanItem = {
        id,
        level,
        parent,
        title,
        status: "todo",
        desc: level === "sprint" ? desc : "",
        created: now,
      };
      made.push(item);
      items = [...items, item];
    }
    parent = id;
  }
  return parent as string;
}

export interface AddOptions extends PlanOptions {
  /** The plan to start from when the repository has none yet (default: refuse). */
  newPlan?: Plan;
  /** A task without a parent goes into the default sprint, made when first needed. */
  defaultSprint?: boolean;
  /** A task without a parent goes into the standing Ad hoc Ship, made when first needed. */
  adhoc?: boolean;
  /** A task without a parent goes into the standing Loops Ship, made when first needed. */
  loops?: boolean;
  /** A task without a parent goes into the standing Workflows Ship, made when first needed. */
  workflows?: boolean;
}

/** Add one item at the end of the plan; returns it. */
export async function addItem(
  root: string,
  input: NewItem,
  o: AddOptions = {},
): Promise<PlanItem> {
  return updatePlan(root, o, (stored) => {
    const start = stored ?? o.newPlan;
    if (start === undefined)
      throw new PlanError(
        "no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>",
      );
    const now = (o.planNow?.() ?? new Date()).toISOString();
    const made: PlanItem[] = [];
    let parent = input.parent ?? null;
    if (input.level === "epic" && parent !== null)
      throw new PlanError("an epic has no parent");
    if (input.level === "task" && parent === null && o.adhoc)
      parent = adhocShip(start, made, now);
    else if (input.level === "task" && parent === null && o.loops)
      parent = loopsShip(start, made, now);
    else if (input.level === "task" && parent === null && o.workflows)
      parent = workflowsShip(start, made, now);
    else if (input.level === "task" && parent === null && o.defaultSprint)
      parent = defaultSprint(start, made, now);
    if (input.level !== "epic") {
      if (parent === null)
        throw new PlanError(
          `${article(input.level)} ${input.level} needs a parent: ${parentRule(input.level)}`,
        );
    }
    const current: Plan = { ...start, items: [...start.items, ...made] };
    if (parent !== null) {
      const p = current.items.find((i) => i.id === parent);
      if (p === undefined)
        throw new PlanError(
          `no such item ${parent}: ${parentRule(input.level)}`,
        );
      if (p.level !== LEVELS[LEVELS.indexOf(input.level) - 1])
        throw new PlanError(
          `${parent} is ${article(p.level)} ${p.level}, and ${parentRule(input.level)}`,
        );
    }
    if (/[\r\n]/.test(input.title))
      throw new PlanError("the title must be a single line");
    if (
      input.id !== undefined &&
      (o.strictId || input.level === "epic" || !isValidItemId(input.id))
    )
      checkPlanItemId(input.id, input.level, parent);
    const item: PlanItem = {
      id: input.id ?? nextId(current, input.level, parent),
      level: input.level,
      parent,
      title: input.title,
      status: input.status ?? "backlog",
      desc: input.desc ?? "",
      created: now,
    };
    if (item.status === "doing") item.started = item.created;
    if (item.status === "done") item.completed = item.created;
    if (input.level === "task") {
      const refs = current.items.flatMap((i) =>
        i.ref === undefined ? [] : [i.ref],
      );
      item.ref = input.ref ?? Math.max(0, ...refs) + 1;
      item.after = input.after ?? [];
      item.priority = input.priority ?? "normal";
      if (input.assignee) item.assignee = input.assignee;
      if (input.agent !== undefined) {
        assertAgentSlug(input.agent);
        item.agent = input.agent;
      }
      if (input.skills !== undefined) {
        const clean = [...new Set(input.skills)];
        for (const s of clean)
          if (!isValidSkillName(s))
            throw new PlanError(
              `invalid skill name "${s}": use letters, digits, "-", "_" and "." with no path separators`,
            );
        if (clean.length > 0) item.skills = clean;
      }
      if (input.machine) item.machine = input.machine;
      if (input.tryChecked) {
        item.detail = { [TRY_CHECKED_KEY]: "checked" };
        item.detail_sources = { [TRY_CHECKED_KEY]: "recorded" };
      }
      if (input.exception !== undefined) {
        item.detail = { ...item.detail, [EXCEPTION_KEY]: input.exception };
        item.detail_sources = {
          ...item.detail_sources,
          [EXCEPTION_KEY]: "recorded",
        };
      }
      if (input.kind === "rea") {
        item.kind = "rea";
        if (input.program) item.program = input.program;
        if (input.feature) item.feature = input.feature;
        if (input.findings) item.findings = input.findings;
      }
    } else if (
      input.kind !== undefined ||
      input.ref !== undefined ||
      input.after !== undefined ||
      input.assignee !== undefined ||
      input.skills !== undefined ||
      input.agent !== undefined
    )
      throw new PlanError(
        "ref, after, assignee, skills and agent belong to tasks only",
      );
    else if (input.priority !== undefined) item.priority = input.priority;
    if (current.items.some((i) => i.id === item.id))
      throw new PlanError(`an item with id ${item.id} already exists`);
    return {
      plan: { ...current, items: [...current.items, item] },
      result: item,
    };
  });
}

export interface ItemChanges {
  title?: string;
  desc?: string;
  pr?: string;
  status?: Status;
  ref?: number;
  after?: string[];
  /** At any level; "" takes it off, so the item shows its parent's. */
  priority?: Priority | "";
  /** The agent the task is for; "" takes it off. */
  assignee?: string;
  /** Skills copied into the Berth at dispatch; `[]` clears them. */
  skills?: string[];
  /** The agent template a dispatch builds the Commander from (task P23.SS1.SH1.T5); "" takes it off. */
  agent?: string;
  /** The machine the task or work item is assigned to (task P10.SS1.SH1.T83); "" takes it off. */
  machine?: string;
  /** Why the Task needs no work item (task P30.SS1.SH1.T40), kept in its detail; "" takes it off. */
  noItems?: string;
  /** Planets only: closed for new Tasks, the next Planet's id; "" opens it again (task P32.SS1.SH2.T6). */
  closed?: string;
}

/** The `detail` key of why a Task needs no work item: `GATE_KEYS.noItems` of the plan gate (src/plan-gate.ts). */
const NO_ITEMS_KEY = "no_work_items";

/** The most characters a title takes; FleetView's form has the same (planedit.js TITLE_MAX). A longer one already in a plan stays. */
export const TITLE_MAX = 200;
export function checkTitle(title: string): void {
  if (title.length > TITLE_MAX)
    throw new PlanError(
      `the title has ${title.length} characters; ${TITLE_MAX} is the most. Put the rest in the details`,
    );
}

/** Change fields of one item; returns the item and the names of the fields that changed. */
export async function setItem(
  root: string,
  id: string,
  changes: ItemChanges,
  o: PlanOptions & { byHand?: boolean } = {},
): Promise<{ item: PlanItem; changed: string[]; before: PlanItem }> {
  return updatePlan(root, o, (current) => {
    if (current === undefined)
      throw new PlanError(
        "no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>",
      );
    const before = findItem(current, id);
    if (changes.title !== undefined && /[\r\n]/.test(changes.title))
      throw new PlanError("the title must be a single line");
    if (changes.title !== undefined && changes.title !== before.title)
      checkTitle(changes.title);
    if (changes.status === "done" && before.status !== "done")
      assertCanComplete(current, before);
    const next: PlanItem =
      changes.status !== undefined && changes.status !== before.status
        ? stampStatus(
            before,
            changes.status,
            (o.planNow?.() ?? new Date()).toISOString(),
          )
        : { ...before };
    const changed: string[] = [];
    if (
      changes.status === "blocked" &&
      o.byHand === true &&
      next.level === "task" &&
      next.blocked_reason === undefined
    ) {
      next.blocked_reason = HAND_BLOCK;
      changed.push("blocked_reason");
    }
    if (changes.assignee !== undefined && before.level !== "task")
      throw new PlanError("assignee belongs to tasks only");
    if (changes.agent !== undefined) {
      if (before.level !== "task")
        throw new PlanError("agent belongs to tasks only");
      if (changes.agent !== "") assertAgentSlug(changes.agent);
    }
    if (changes.skills !== undefined) {
      if (before.level !== "task")
        throw new PlanError("skills belongs to tasks only");
      for (const s of changes.skills)
        if (!isValidSkillName(s))
          throw new PlanError(
            `invalid skill name "${s}": use letters, digits, "-", "_" and "." with no path separators`,
          );
    }
    if (
      changes.machine !== undefined &&
      before.level !== "task" &&
      before.level !== "item"
    )
      throw new PlanError("machine belongs to tasks and work items only");
    if (changes.machine !== undefined && /[\r\n]/.test(changes.machine))
      throw new PlanError("the machine must be a single line");
    for (const [k, v] of Object.entries(changes)) {
      if (v === undefined) continue;
      if (k === "closed") {
        const set = setClosed(current, next, v as string);
        if ("problem" in set) throw new PlanError(set.problem);
        if (set.item.detail?.closed_next === before.detail?.closed_next)
          continue;
        next.detail = set.item.detail;
        next.detail_sources = set.item.detail_sources;
        if (set.item.detail === undefined) delete next.detail;
        if (set.item.detail_sources === undefined) delete next.detail_sources;
        changed.push("closed");
        continue;
      }
      if (k === "noItems") {
        if (before.level !== "task")
          throw new PlanError("--no-items belongs to tasks only");
        const why = (v as string).trim();
        if (((before.detail?.[NO_ITEMS_KEY] as string) ?? "") === why) continue;
        const detail = { ...(before.detail ?? {}) };
        const detail_sources = { ...(before.detail_sources ?? {}) };
        delete detail[NO_ITEMS_KEY];
        delete detail_sources[NO_ITEMS_KEY];
        if (why !== "") {
          detail[NO_ITEMS_KEY] = why;
          detail_sources[NO_ITEMS_KEY] = "recorded";
        }
        next.detail = detail;
        next.detail_sources = detail_sources;
        changed.push("no-items");
        continue;
      }
      if (
        (k === "assignee" ||
          k === "machine" ||
          k === "agent" ||
          k === "priority") &&
        v === ""
      ) {
        if (before[k] !== undefined) changed.push(k);
        delete next[k];
        continue;
      }
      if (k === "skills") {
        const clean = [...new Set(v as string[])];
        if (clean.length === 0) {
          if (before.skills !== undefined && before.skills.length > 0)
            changed.push("skills");
          delete next.skills;
          continue;
        }
        if (JSON.stringify(before.skills) !== JSON.stringify(clean))
          changed.push("skills");
        next.skills = clean;
        continue;
      }
      if (
        JSON.stringify((before as unknown as Record<string, unknown>)[k]) !==
        JSON.stringify(v)
      )
        changed.push(k);
      (next as unknown as Record<string, unknown>)[k] = v;
    }
    const item = markEdited(
      next,
      changed,
      (o.planNow?.() ?? new Date()).toISOString(),
    );
    const items = current.items.map((i) => (i.id === id ? item : i));
    return {
      plan: changed.length === 0 ? undefined : { ...current, items },
      result: { item, changed, before },
    };
  });
}

/**
 * `plan` with item `id` at `place` among its siblings (task P30.SS1.SH1.T61): the items under the same parent, or the
 * Planets. Its id never changes. Undefined when it stands there already.
 */
export function placeAmong(
  plan: Plan,
  id: string,
  place: Place,
  at: string,
): Plan | undefined {
  const before = findItem(plan, id);
  const siblings = siblingsOf(plan, before);
  const beside =
    "above" in place ? place.above : "below" in place ? place.below : undefined;
  if (beside !== undefined) {
    if (beside === id)
      throw new PlanError(`${id} cannot be moved next to itself`);
    findItem(plan, beside);
    if (!siblings.some((i) => i.id === beside))
      throw new PlanError(
        `${beside} is not a sibling of ${id}: an item moves among ${before.parent === null ? "the epics" : `the items under ${before.parent}`}; list them with fleetctl plan list ${before.parent === null ? "--level epic" : `--parent ${before.parent}`}`,
      );
  }
  const orders = ordersFor(siblings, id, place);
  if (orders.size === 0) return undefined;
  return {
    ...plan,
    items: plan.items.map((i) => {
      const order = orders.get(i.id);
      if (order === undefined) return i;
      const next = { ...i, order };
      // Only the moved item is the owner's edit: a sibling numbered on the way gives way to a real move of it.
      return i.id === id ? markEdited(next, ["order"], at) : tidyKeys(next);
    }),
  };
}

/** `placeAmong`, saved. Returns the siblings in their order and whether anything moved. */
export async function placeItem(
  root: string,
  id: string,
  place: Place,
  o: PlanOptions = {},
): Promise<{ siblings: PlanItem[]; changed: boolean }> {
  return updatePlan<{ siblings: PlanItem[]; changed: boolean }>(
    root,
    o,
    (current) => {
      if (current === undefined) throw new PlanError(NO_PLAN);
      const at = (o.planNow?.() ?? new Date()).toISOString();
      const plan = placeAmong(current, id, place, at);
      const siblings = siblingsOf(plan ?? current, findItem(current, id));
      return { plan, result: { siblings, changed: plan !== undefined } };
    },
  );
}

/** The item with its new status and the dates and reason that status brings. */
export function stampStatus(
  before: PlanItem,
  status: Status,
  at: string,
): PlanItem {
  const next: PlanItem = { ...before, status };
  if (status === "doing" && next.started === undefined) next.started = at;
  if (status === "done") next.completed = at;
  else delete next.completed;
  if (status !== "blocked") delete next.blocked_reason;
  if (status !== "done") delete next.withdrawn;
  // A done task that is reopened needs the owner's acceptance again.
  if (before.status === "done" && status !== "done") {
    delete next.accepted;
    // What carried it is merged already, so the tie would close it again at once (task P30.SS1.SH1.T126).
    delete next.lands_with;
    // It starts again now (task P30.SS1.SH1.T67): what was merged before this is not this round's work.
    next.started = at;
    // And the owner's word to start it again.
    if (isAuthorized(before)) next.authorized = markAt(before, at, true);
  }
  return next;
}

/** A new mark on `i`, always later than the one it has, even when a clock is behind. */
export function markAt(i: PlanItem, at: string, off: boolean): Authorization {
  const was = i.authorized?.at;
  const later =
    was !== undefined && was >= at
      ? new Date(Date.parse(was) + 1).toISOString()
      : at;
  return off ? { at: later, off: true } : { at: later };
}

/** Why the owner's word to start `i` changes nothing, or undefined when it may be given. */
function notAuthorizable(i: PlanItem): string | undefined {
  if (i.hold !== undefined)
    return "is a decision; it is answered, never started";
  if (i.kind === "rea")
    return "is a REA task, which the Director never starts; start it with fleetctl dispatch";
  if (i.status === "done") return "is done";
  if (i.status === "doing" || i.status === "review")
    return "is already being worked";
  return undefined;
}

/** Whether an agent has started on `i` since its authorization. */
export const startedSince = (i: PlanItem): boolean =>
  ["doing", "review", "done"].includes(i.status) ||
  (i.status === "blocked" && (i.started ?? "") > (i.authorized?.at ?? ""));

/** The owner's latest press or take back on `i` or anything above it; undefined when there is none. */
export function goOver(
  byId: ReadonlyMap<string, PlanItem>,
  i: PlanItem,
): Go | undefined {
  let latest: Go | undefined;
  const seen = new Set<string>();
  for (let x: PlanItem | undefined = i; x && !seen.has(x.id); ) {
    seen.add(x.id);
    if (x.go !== undefined && (latest === undefined || x.go.at > latest.at))
      latest = x.go;
    x = x.parent === null ? undefined : byId.get(x.parent);
  }
  return latest;
}

/**
 * Every Task under a standing go that has no mark of its own takes it, with the press's own time, so two machines
 * give the same mark (task P30.SS2.SH1.T18). A Task opened again takes a take back instead: it needs a new press.
 * Returns the plan given when nothing changed.
 */
export function spreadGo(
  before: Plan | undefined,
  plan: Plan,
  at: string,
): Plan {
  if (!plan.items.some((i) => i.go !== undefined)) return plan;
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const done = new Set(
    before?.items.filter((i) => i.status === "done").map((i) => i.id),
  );
  let changed = false;
  const items = plan.items.map((i) => {
    if (i.level !== "task" || i.authorized !== undefined) return i;
    const go = goOver(byId, i);
    if (go === undefined || go.off === true) return i;
    const reopened = i.status !== "done" && done.has(i.id);
    if (!reopened && notAuthorizable(i) !== undefined) return i;
    changed = true;
    return {
      ...i,
      authorized: reopened ? markAt(i, at, true) : { at: go.at },
    };
  });
  return changed ? { ...plan, items } : plan;
}

/**
 * The presses made before a Planet, Space Station or Ship kept its own (task P30.SS2.SH1.T18): the Tasks of one press
 * share its time, and the lowest item that holds them all is what was pressed. It takes that press as its go, once: an
 * item with a go is left as it is. A take back of several Tasks at once is read the same way, and a press with no Task
 * of it left to start and a later take back inside counts as taken back. Returns the plan given when nothing changed.
 */
export function goFromMarks(plan: Plan): Plan {
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const above = (i: PlanItem): PlanItem[] => {
    const up: PlanItem[] = [];
    for (let x = i.parent; x !== null && up.length < LEVELS.length; ) {
      const p = byId.get(x);
      if (p === undefined) break;
      up.push(p);
      x = p.parent;
    }
    return up;
  };
  // A Task opened again or withdrawn has a take back nobody pressed.
  const marked = plan.items.filter(
    (i) =>
      i.level === "task" &&
      i.authorized !== undefined &&
      !(
        i.authorized.off === true &&
        (i.authorized.at === i.started || i.withdrawn !== undefined)
      ),
  );
  const presses = new Map<string, PlanItem[]>();
  for (const i of marked) {
    const a = i.authorized as Authorization;
    const key = `${a.at} ${a.off === true}`;
    presses.set(key, [...(presses.get(key) ?? []), i]);
  }
  const found = new Map<string, Go>();
  for (const tasks of presses.values()) {
    if (tasks.length < 2) continue;
    const { at, off } = tasks[0]?.authorized as Authorization;
    const [first, ...rest] = tasks.map(above);
    const top = first?.find((p) => rest.every((up) => up.includes(p)));
    if (top === undefined || top.go !== undefined) continue;
    const over = goOver(byId, top);
    if (over !== undefined && over.at >= at) continue;
    const takenBack =
      off !== true &&
      tasks.every((i) => notAuthorizable(i) !== undefined) &&
      marked.some(
        (i) =>
          i.authorized?.off === true &&
          i.authorized.at > at &&
          above(i).includes(top),
      );
    if (takenBack) continue;
    const had = found.get(top.id);
    if (had === undefined || at > had.at)
      found.set(top.id, off === true ? { at, off: true } : { at });
  }
  if (found.size === 0) return plan;
  return {
    ...plan,
    items: plan.items.map((i) => {
      const go = found.get(i.id);
      return go === undefined ? i : { ...i, go };
    }),
  };
}

/**
 * Give each Task the go of what it is in, where a write of its own has not: one that came from another machine, or
 * that was added under a press made before the item kept it. Writes only when something changes.
 */
export async function giveGo(root: string, o: PlanOptions = {}): Promise<void> {
  await updatePlan<null>(root, o, (current) => {
    if (current === undefined) return { plan: undefined, result: null };
    const at = (o.planNow?.() ?? new Date()).toISOString();
    const next = spreadGo(current, goFromMarks(current), at);
    return { plan: next === current ? undefined : next, result: null };
  });
}

/** `before` closed with nothing merged: no acceptance and no carrier stays, and the owner's word to start it ends. */
export function withdrawn(before: PlanItem, why: string, at: string): PlanItem {
  const item: PlanItem = {
    ...stampStatus(before, "done", at),
    withdrawn: { why: why.trim(), at },
  };
  delete item.accepted;
  delete item.lands_with;
  if (isAuthorized(before)) item.authorized = markAt(before, at, true);
  return item;
}

/**
 * Close a Task with nothing merged (`fleetctl task withdraw`, task P30.SS2.SH1.T18). Its branch is not touched, and
 * no acceptance stays, so no landing takes it. Returns the Tasks that come after it and are still open.
 */
export async function withdrawTask(
  root: string,
  id: string,
  why: string,
  o: PlanOptions = {},
): Promise<{ changed: boolean; followers: string[] }> {
  if (why.trim() === "")
    throw new PlanError("withdraw needs the reason, in plain words");
  type Done = { changed: boolean; followers: string[] };
  return updatePlan<Done>(root, withdrawingTask(o), (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const before = requireTaskItem(current, id);
    if (before.withdrawn !== undefined)
      return { plan: undefined, result: { changed: false, followers: [] } };
    if (before.hold !== undefined)
      throw new PlanError(`${id} is a decision; it is answered or closed`);
    if (before.status === "done")
      throw new PlanError(`${id} is done; there is nothing to withdraw`);
    const at = (o.planNow?.() ?? new Date()).toISOString();
    const item = withdrawn(before, why, at);
    const followers = current.items
      .filter((i) => i.status !== "done" && i.after?.includes(id))
      .map((i) => i.id);
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? item : i)),
      },
      result: { changed: true, followers },
    };
  });
}

/**
 * The owner authorizes the work of `id` to start, or takes that back (task P30.SS1.SH1.T109): a Task itself, and of
 * anything above one every Task inside that is not done. A work item stands for its Task, which is then also given back
 * as `of`. Returns the Tasks whose mark changed. Only the owner or the supervisor runs this (`task authorize` refuses an
 * agent). With `first` (Start work NOW, task P33.SS1.SH2.T2) a Task authorized already takes the new press too, which
 * puts it in front.
 */
export async function authorizeItems(
  root: string,
  id: string,
  on: boolean,
  o: PlanOptions & { first?: boolean } = {},
): Promise<{ tasks: string[]; of?: { id: string; title: string } }> {
  type Done = { tasks: string[]; of?: { id: string; title: string } };
  return updatePlan<Done>(root, o, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const asked = findItem(current, id);
    let top = asked;
    while (top.level === "item") top = findItem(current, top.parent ?? "");
    const of = top === asked ? {} : { of: { id: top.id, title: top.title } };
    if (on && asked !== top && asked.status === "done")
      throw new PlanError(`${id} is done`);
    const kids = kidsOf(current);
    const inside: PlanItem[] = [];
    const walk = (i: PlanItem): void => {
      if (i.level === "task") inside.push(i);
      else for (const k of kids.get(i.id) ?? []) walk(k);
    };
    walk(top);
    // A Planet, Space Station or Ship keeps the press itself, for the Tasks added to it later (P30.SS2.SH1.T18).
    const group = top.level !== "task";
    const over = goOver(new Map(current.items.map((i) => [i.id, i])), top);
    const standing = group && over !== undefined && over.off !== true;
    let wanted: PlanItem[];
    if (on) {
      const why = group ? undefined : notAuthorizable(top);
      if (why !== undefined) throw new PlanError(`${top.id} ${why}`);
      const open = inside.filter((i) => notAuthorizable(i) === undefined);
      const pressed = inside.some(
        (i) => isAuthorized(i) && i.status !== "done",
      );
      if (open.length === 0 && !standing && !pressed)
        throw new PlanError(`${id} has no Task to start`);
      wanted = open.filter((i) => o.first === true || !isAuthorized(i));
    } else {
      const given = inside.filter(isAuthorized);
      wanted = given.filter((i) => !startedSince(i));
      if (given.length > 0 && wanted.length === 0 && !standing)
        throw new PlanError(
          `${top.id} is not taken back: an agent has started on ${given.length === 1 ? "it" : "every authorized Task in it"}`,
        );
    }
    const tasks = wanted.map((i) => i.id);
    const goes = group && standing !== on;
    if (tasks.length === 0 && !goes)
      return { plan: undefined, result: { tasks, ...of } };
    const now = (o.planNow?.() ?? new Date()).toISOString();
    // The Tasks of one press share its time, also when a clock is behind.
    const at = wanted
      .map((i) => markAt(i, now, !on).at)
      .reduce((a, b) => (a > b ? a : b), now);
    // Later than any press it answers, even when a clock is behind.
    const goAt =
      over !== undefined && over.at >= at
        ? new Date(Date.parse(over.at) + 1).toISOString()
        : at;
    return {
      plan: {
        ...current,
        items: current.items.map((i) => {
          if (goes && i.id === top.id)
            return {
              ...i,
              go: on ? { at: goAt } : { at: goAt, off: true as const },
            };
          return wanted.includes(i)
            ? {
                ...i,
                authorized: {
                  at,
                  ...(on ? {} : { off: true as const }),
                  ...(on && o.first === true ? { first: true as const } : {}),
                },
              }
            : i;
        }),
      },
      result: { tasks, ...of },
    };
  });
}

/** Why `i` cannot be put in To do by hand, or undefined when it can. */
function notActivatable(i: PlanItem): string | undefined {
  if (i.hold !== undefined)
    return "is a decision; it is answered, never started";
  if (i.kind === "rea")
    return "is a REA task, which the Director never starts; start it with fleetctl dispatch";
  if (i.status === "done") return "is done";
  if (i.status === "blocked")
    return "is blocked; it goes to To do when what it waits for is gone";
  if (i.status !== "backlog" && i.status !== "todo")
    return "is already being worked";
  return undefined;
}

/**
 * Put a Backlog Task in To do, or every Backlog Task inside a Planet, Space Station or Ship, in one save (`fleetctl task
 * activate`, task P33.SS1.SH2.T2). It is ready then and starts in its turn; it is not the owner's word to start.
 * Decisions and REA tasks inside are left as they are. Returns the Tasks it moved, in the plan's order.
 */
export async function activateItems(
  root: string,
  id: string,
  o: PlanOptions = {},
): Promise<string[]> {
  return updatePlan<string[]>(root, o, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const top = findItem(current, id);
    if (top.level === "item")
      throw new PlanError(
        `${id} is a work item, which has no turn of its own; activate its Task ${top.parent}`,
      );
    const why = top.level === "task" ? notActivatable(top) : undefined;
    if (why !== undefined) throw new PlanError(`${id} ${why}`);
    const kids = kidsOf(current);
    const inside = new Set<string>();
    const walk = (i: PlanItem): void => {
      if (i.level === "task") {
        if (i.status === "backlog" && notActivatable(i) === undefined)
          inside.add(i.id);
      } else for (const k of kids.get(i.id) ?? []) walk(k);
    };
    walk(top);
    if (inside.size === 0) return { plan: undefined, result: [] };
    const at = (o.planNow?.() ?? new Date()).toISOString();
    return {
      plan: {
        ...current,
        items: current.items.map((i) =>
          inside.has(i.id) ? stampStatus(i, "todo", at) : i,
        ),
      },
      result: planOrder(current.items)
        .filter((i) => inside.has(i.id))
        .map((i) => i.id),
    };
  });
}

export interface PrepareInput {
  /** The agent template it is built from. */
  agent: string;
  model?: string;
  /** Titles of the work items it needs; one it has already is not added again. */
  targets?: readonly string[];
  read?: readonly string[];
  try: readonly string[];
  /** The steps were held to the rule of src/try-it-steps.ts, so a done report is held to them too. */
  tryChecked?: boolean;
}

/** Why `i` cannot be prepared, or undefined when it can. */
function notPreparable(i: PlanItem): string | undefined {
  if (i.hold !== undefined)
    return "is a decision; it is answered, never started";
  if (i.status === "done") return "is done";
  if (i.status === "doing" || i.status === "review")
    return "is already being worked";
  return undefined;
}

/**
 * Prepare a Task for its start (`fleetctl task prepare`, task P28.SS4.SH1.T1): its template, model, Targets, what to
 * read first and its try-it steps, in one write. Preparing it again replaces all but the Targets, which are only added
 * to. Returns the Task and the ids of the Targets it made.
 */
export async function prepareTask(
  root: string,
  id: string,
  input: PrepareInput,
  o: PlanOptions = {},
): Promise<{ item: PlanItem; added: string[] }> {
  assertAgentSlug(input.agent);
  const clean = (list: readonly string[] | undefined, what: string) => {
    const out = [...new Set((list ?? []).map((s) => s.trim()))];
    if (!isLines(out))
      throw new PlanError(`${what} needs a text of one line each time`);
    return out;
  };
  const steps = clean(input.try, "--try");
  if (steps.length === 0)
    throw new PlanError(
      'a Task is prepared with at least one step that shows it works: --try "<step>"',
    );
  const read = clean(input.read, "--read");
  const targets = clean(input.targets, "--target");
  for (const t of targets) checkTitle(t);
  return updatePlan(root, o, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const before = requireTaskItem(current, id);
    const why = notPreparable(before);
    if (why !== undefined) throw new PlanError(`${id} ${why}`);
    const at = (o.planNow?.() ?? new Date()).toISOString();
    const item: PlanItem = {
      ...before,
      agent: input.agent,
      prepared: {
        at,
        ...(input.model === undefined ? {} : { model: input.model }),
        ...(read.length === 0 ? {} : { read }),
        try: steps,
      },
    };
    if (input.tryChecked) {
      item.detail = { ...before.detail, [TRY_CHECKED_KEY]: "checked" };
      item.detail_sources = {
        ...before.detail_sources,
        [TRY_CHECKED_KEY]: "recorded",
      };
    }
    const plan: Plan = {
      ...current,
      items: current.items.map((i) => (i.id === id ? item : i)),
    };
    const had = new Set(childrenOf(current, id).map((i) => i.title));
    const added: string[] = [];
    for (const title of targets) {
      if (had.has(title)) continue;
      const target: PlanItem = {
        id: nextId(plan, "item", id),
        level: "item",
        parent: id,
        title,
        status: "backlog",
        desc: "",
        created: at,
      };
      plan.items.push(target);
      added.push(target.id);
    }
    return { plan, result: { item, added } };
  });
}

/** What a Task waits for, with since when where the Director tells how long. */
export type Waits = string | { waits: string; since: string };

export const waitsText = (w: Waits | undefined): string | undefined =>
  typeof w === "object" ? w.waits : w;

/** The Director's word on authorized Tasks: what each waits for, or undefined when nothing holds it any more. */
export async function sayWaits(
  root: string,
  said: ReadonlyMap<string, Waits | undefined>,
  o: PlanOptions = {},
): Promise<void> {
  await updatePlan<null>(root, o, (current) => {
    let changed = false;
    const checked = (o.planNow?.() ?? new Date()).toISOString();
    const items = (current?.items ?? []).map((i) => {
      if (!said.has(i.id) || i.authorized === undefined || !isAuthorized(i))
        return i;
      const word = said.get(i.id);
      const waits = waitsText(word);
      if (i.authorized.waits === waits) return i;
      changed = true;
      return {
        ...i,
        authorized: {
          at: i.authorized.at,
          ...(i.authorized.first === true ? { first: true as const } : {}),
          ...(waits === undefined ? {} : { waits }),
          ...(typeof word === "object" ? { since: word.since } : {}),
          checked,
        },
      };
    });
    return {
      plan:
        current !== undefined && changed ? { ...current, items } : undefined,
      result: null,
    };
  });
}

/** The plan alone, for a reason recorded at block time: nothing outside it is known. */
const NO_OUTSIDE_CHECKS = {
  signedIn: () => undefined,
  machineUp: () => undefined,
  reportResolved: () => false,
  openReportKey: () => undefined,
};

/** start, done or block: set the status the verb names. */
export const VERB_STATUS = {
  start: "doing",
  done: "done",
  block: "blocked",
} as const satisfies Record<string, Status>;
export type StatusVerb = keyof typeof VERB_STATUS;

/**
 * The reason recorded when the First Mate or the owner blocks a Task and gives none (task P30.SS1.SH1.T72). A Task
 * blocked with a reason is never reopened by the automatic Unblock it (src/outside-block.ts); on 25 Dec one the
 * First Mate had blocked with no reason was, and an agent was started on it again.
 */
export const HAND_BLOCK =
  "Set by hand, no reason given; it stays blocked until it is lifted by hand.";

/**
 * Move an item to the status a verb names. A finished item cannot be started or blocked (set
 * its status to reopen it); doing the same thing twice changes nothing.
 */
export async function moveItem(
  root: string,
  id: string,
  verb: StatusVerb,
  o: PlanOptions & { reason?: string; byHand?: boolean } = {},
): Promise<{ item: PlanItem; from: Status; changed: boolean }> {
  const status: Status = VERB_STATUS[verb];
  const r = await updatePlan<{
    item: PlanItem;
    from: Status;
    changed: boolean;
  }>(root, o, (current) => {
    if (current === undefined)
      throw new PlanError(
        "no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>",
      );
    const before = findItem(current, id);
    if (o.reason !== undefined && verb !== "block")
      throw new PlanError("--reason belongs to block only");
    if (before.status === status) {
      // Blocking again with a reason records the reason; anything else changes nothing.
      const reason =
        o.reason ??
        (o.byHand === true && before.blocked_reason === undefined
          ? HAND_BLOCK
          : undefined);
      if (
        verb === "block" &&
        reason !== undefined &&
        before.blocked_reason !== reason
      ) {
        const again: PlanItem = { ...before, blocked_reason: reason };
        return {
          plan: {
            ...current,
            items: current.items.map((i) => (i.id === id ? again : i)),
          },
          result: { item: again, from: before.status, changed: true },
        };
      }
      return {
        plan: undefined,
        result: { item: before, from: before.status, changed: false },
      };
    }
    if (before.status === "done")
      throw new PlanError(
        `${id} is already done; use plan set ${id} --status <status> to reopen it`,
      );
    if (status === "done") assertCanComplete(current, before);
    const next: PlanItem = stampStatus(
      before,
      status,
      (o.planNow?.() ?? new Date()).toISOString(),
    );
    if (verb === "block" && o.reason !== undefined)
      next.blocked_reason = o.reason;
    // Every block records what it waits on (task P10.SS1.SH1.T172): with no reason given, the one the plan
    // shows (an open decision on the Task, a dependency not done) is recorded, so the Director can check it.
    if (verb === "block" && o.reason === undefined && next.level === "task") {
      const implied = impliedReason(current, next, NO_OUTSIDE_CHECKS);
      if (implied !== undefined)
        next.blocked_reason = formatBlockReason(implied);
      else if (o.byHand === true) next.blocked_reason = HAND_BLOCK;
    }
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? next : i)),
      },
      result: { item: next, from: before.status, changed: true },
    };
  });
  return r;
}

const NO_PLAN =
  "no plan in this repository yet; run fleetctl plan init or fleetctl plan import <file>";

export function requireTaskItem(plan: Plan, id: string): PlanItem {
  const item = findItem(plan, id);
  if (item.level !== "task")
    throw new PlanError(
      `${item.id} is ${article(item.level)} ${item.level}, not a task`,
    );
  return item;
}

/**
 * An agent's finished report: the task waits for the owner's review ("review"). This never
 * sets done, and a done task is left as it is, acceptance and all.
 */
export async function markReady(
  root: string,
  id: string,
  o: PlanOptions = {},
): Promise<{ item: PlanItem; from: Status; changed: boolean }> {
  return updatePlan<{ item: PlanItem; from: Status; changed: boolean }>(
    root,
    o,
    (current) => {
      if (current === undefined) throw new PlanError(NO_PLAN);
      const before = requireTaskItem(current, id);
      if (before.status === "done" || before.status === "review")
        return {
          plan: undefined,
          result: { item: before, from: before.status, changed: false },
        };
      const next = stampStatus(
        before,
        "review",
        (o.planNow?.() ?? new Date()).toISOString(),
      );
      return {
        plan: {
          ...current,
          items: current.items.map((i) => (i.id === id ? next : i)),
        },
        result: { item: next, from: before.status, changed: true },
      };
    },
  );
}

/** A status in the words the owner reads: "review" is a task ready for the owner. */
export function statusWords(status: Status): string {
  return status === "review" ? "ready for you" : status;
}

function checkAgentName(name: string, what: string): void {
  if (!isAgentName(name))
    throw new PlanError(
      `${what} "${name}" is not an agent name: use letters, digits, "-", "_" and "." (up to 64 characters)`,
    );
}

/**
 * Record the acceptance of task `id` by the owner or the supervisor: their words and the time. A second
 * acceptance replaces the first. Only the owner or the supervisor runs this; `task accept` refuses from inside
 * an agent's isolated copy and from an agent's terminal.
 */
export async function acceptItem(
  root: string,
  id: string,
  words: string,
  o: PlanOptions = {},
): Promise<PlanItem> {
  if (words.trim() === "")
    throw new PlanError("say in your own words what you accept");
  const commit = o.acceptedCommit ?? branchHead(root, id);
  return updatePlan(root, { ...o, [WRITES_ACCEPTANCE]: true }, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const before = requireTaskItem(current, id);
    const item: PlanItem = {
      ...before,
      accepted: {
        words: words.trim(),
        at: (o.planNow?.() ?? new Date()).toISOString(),
        ...(commit === undefined ? {} : { commit }),
      },
      // Its verdict counts for the route ladder of the template it ran (task P29.SS4.SH1.T1).
      ...verdictMark(
        root,
        before,
        "accept",
        (o.planNow?.() ?? new Date()).toISOString(),
        o,
      ),
    };
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? item : i)),
      },
      result: item,
    };
  });
}

/** Why `id` cannot land with `carrier`: the carrier itself waits for `id`, by its own tie or by `after`. */
function waitsFor(plan: Plan, carrier: string, id: string): boolean {
  const byId = new Map(plan.items.map((i) => [i.id, i]));
  const seen = new Set<string>();
  const next = [carrier];
  for (let at = next.pop(); at !== undefined; at = next.pop()) {
    if (at === id) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    const i = byId.get(at);
    next.push(
      ...(i?.after ?? []),
      ...(i?.lands_with === undefined ? [] : [i.lands_with]),
    );
  }
  return false;
}

/**
 * Tie task `id` to `carrier`, whose merge carries its work, or take the tie off with `carrier: null` (task
 * P30.SS1.SH1.T126). A missing Task, a decision, a Task that is done and a circle are refused.
 */
export async function setLandsWith(
  root: string,
  id: string,
  carrier: string | null,
  o: PlanOptions = {},
): Promise<{ item: PlanItem; changed: boolean }> {
  return updatePlan<{ item: PlanItem; changed: boolean }>(
    root,
    o,
    (current) => {
      if (current === undefined) throw new PlanError(NO_PLAN);
      const before = requireTaskItem(current, id);
      if ((before.lands_with ?? null) === carrier)
        return { plan: undefined, result: { item: before, changed: false } };
      const item: PlanItem = { ...before };
      if (carrier === null) delete item.lands_with;
      else {
        const to = requireTaskItem(current, carrier);
        if (carrier === id)
          throw new PlanError(`${id} cannot land with itself`);
        for (const i of [before, to])
          if (i.hold !== undefined)
            throw new PlanError(`${i.id} is a decision, which lands nothing`);
        if (before.status === "done")
          throw new PlanError(`${id} is already done`);
        if (waitsFor(current, carrier, id))
          throw new PlanError(
            `${id} cannot land with ${carrier}: that is a circle, since ${carrier} waits for ${id}`,
          );
        item.lands_with = carrier;
      }
      return {
        plan: {
          ...current,
          items: current.items.map((i) => (i.id === id ? item : i)),
        },
        result: { item, changed: true },
      };
    },
  );
}

/**
 * Accept task `id` in `words`, tie it to `carrier` and set it done, in one write: its work was merged inside
 * `carrier`'s (src/review-close.ts, which proves it). Read again under the lock, and left as it is (undefined) when it
 * is not as it was judged any more: moved, tied to another Task, a question put on it, or the carrier opened again.
 */
export async function closeCarried(
  root: string,
  was: Pick<PlanItem, "id" | "status" | "started" | "lands_with">,
  carrier: string,
  words: string,
  o: PlanOptions & { replaces?: (words: string) => boolean } = {},
): Promise<PlanItem | undefined> {
  return updatePlan<PlanItem | undefined>(
    root,
    { ...o, [WRITES_ACCEPTANCE]: true },
    (current) => {
      const before = current?.items.find((i) => i.id === was.id);
      if (
        current === undefined ||
        before === undefined ||
        before.status !== was.status ||
        before.started !== was.started ||
        before.lands_with !== was.lands_with ||
        openHoldsFor(current, was.id).length > 0 ||
        current.items.find((i) => i.id === carrier)?.status !== "done"
      )
        return { plan: undefined, result: undefined };
      const at = (o.planNow?.() ?? new Date()).toISOString();
      const item: PlanItem = {
        ...stampStatus(before, "done", at),
        lands_with: carrier,
      };
      // The owner's words stand; the standing order's own give way to those that name the carrier.
      if (
        before.accepted === undefined ||
        o.replaces?.(before.accepted.words) === true
      ) {
        item.accepted = {
          words,
          at,
          ...(o.acceptedCommit === undefined
            ? {}
            : { commit: o.acceptedCommit }),
        };
        Object.assign(item, verdictMark(root, before, "accept", at, o));
      }
      return {
        plan: {
          ...current,
          items: current.items.map((i) => (i.id === was.id ? item : i)),
        },
        result: item,
      };
    },
  );
}

/**
 * Reject task `id`: returns the task to working ("doing") and clears any previous acceptance.
 * Only the owner or the supervisor runs this; `task reject` refuses from inside an agent's
 * isolated copy and from an agent's terminal.
 */
export async function rejectItem(
  root: string,
  id: string,
  o: PlanOptions = {},
): Promise<PlanItem> {
  return updatePlan(root, o, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const before = requireTaskItem(current, id);
    const item = stampStatus(
      before,
      "doing",
      (o.planNow?.() ?? new Date()).toISOString(),
    );
    delete item.accepted;
    // What it was to land with does not finish it.
    delete item.lands_with;
    Object.assign(
      item,
      verdictMark(
        root,
        before,
        "reject",
        (o.planNow?.() ?? new Date()).toISOString(),
        o,
      ),
    );
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? item : i)),
      },
      result: item,
    };
  });
}

/** Append a comment to a task; returns the task and the note. */
export async function noteItem(
  root: string,
  id: string,
  text: string,
  by: string,
  /** `once`: the note's time, given by a sender that may send it again: the same note is then not added twice. */
  o: PlanOptions & { once?: string } = {},
): Promise<{ item: PlanItem; note: TaskNote }> {
  if (text.trim() === "") throw new PlanError("the note text is empty");
  checkAgentName(by, "the author");
  return updatePlan(root, o, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const before = requireTaskItem(current, id);
    const had = before.notes?.find(
      (n) => n.ts === o.once && n.by === by && n.text === text,
    );
    if (had !== undefined)
      return { plan: current, result: { item: before, note: had } };
    const note: TaskNote = {
      ts: o.once ?? (o.planNow?.() ?? new Date()).toISOString(),
      by,
      text,
    };
    const item: PlanItem = {
      ...before,
      notes: [...(before.notes ?? []), note],
    };
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? item : i)),
      },
      result: { item, note },
    };
  });
}

/**
 * Assign a task to an agent, or to nobody with `agent: null`. Returns the task and who had it
 * before; assigning it to the agent that already has it changes nothing.
 */
export async function assignItem(
  root: string,
  id: string,
  agent: string | null,
  o: PlanOptions = {},
): Promise<{ item: PlanItem; from: string | null; changed: boolean }> {
  if (agent !== null) checkAgentName(agent, "the agent");
  return updatePlan<{
    item: PlanItem;
    from: string | null;
    changed: boolean;
  }>(root, o, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const before = requireTaskItem(current, id);
    const from = before.assignee ?? null;
    if (from === agent)
      return {
        plan: undefined,
        result: { item: before, from, changed: false },
      };
    const item: PlanItem = { ...before };
    if (agent === null) delete item.assignee;
    else item.assignee = agent;
    return {
      plan: {
        ...current,
        items: current.items.map((i) => (i.id === id ? item : i)),
      },
      result: { item, from, changed: true },
    };
  });
}

/**
 * Remove one item from the plan. An item other items depend on stays: one with children, a
 * task another task comes after, and a task a held decision gates are refused, each with the
 * ids that need it.
 */
export async function removeItem(
  root: string,
  id: string,
  o: PlanOptions = {},
): Promise<PlanItem> {
  return updatePlan(root, o, (current) => {
    if (current === undefined) throw new PlanError(NO_PLAN);
    const item = findItem(current, id);
    const ids = (list: PlanItem[]) => list.map((i) => i.id).join(", ");
    const children = childrenOf(current, id);
    if (children.length > 0)
      throw new PlanError(
        `${id} has ${children.length === 1 ? "a child" : "children"} (${ids(children)}); remove ${children.length === 1 ? "it" : "them"} first`,
      );
    const followers = current.items.filter((i) => i.after?.includes(id));
    if (followers.length > 0)
      throw new PlanError(
        `${id} must be done before ${ids(followers)}; change --after there first`,
      );
    const tied = current.items.filter(
      (i) => i.lands_with === id && i.status !== "done",
    );
    if (tied.length > 0)
      throw new PlanError(
        `${ids(tied)} ${tied.length === 1 ? "lands" : "land"} with ${id}; take that off first with fleetctl task lands-with <id> --clear`,
      );
    const holds = current.items.filter((i) => i.hold?.origin === id);
    if (holds.length > 0)
      throw new PlanError(
        `${id} is gated by the held decision ${ids(holds)}; answer or remove it first`,
      );
    return {
      plan: { ...current, items: current.items.filter((i) => i.id !== id) },
      result: item,
    };
  });
}
