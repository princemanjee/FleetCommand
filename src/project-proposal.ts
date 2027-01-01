// The shape of a proposal (task P36.SS3.SH1.T1): what a project scan says is there, done and left, before it is a plan.
//
// One tree holds the three lists, so no entry can point at a feature that is not in it. What is there is the areas and
// their features; what is done and what is left stand under the feature they belong to. Work on an area that is not
// there yet stands under a new feature of that area, since the plan has no place for work right under a Planet.
import { PlanError, TITLE_MAX } from "./plan-store.ts";

/** What every entry of the three lists carries. */
export interface ProposalEntry {
  title: string;
  /** What it was read from, at least one: a file, a commit, an issue. */
  from: string[];
  sure: boolean;
  /** Why the scan is not sure; always there when `sure` is false. */
  why?: string;
}

export interface DoneWork extends ProposalEntry {
  /** The day it was finished, YYYY-MM-DD. */
  date: string;
}

export type LeftWork = ProposalEntry;

/** `there`: in the product today. `new`: not there yet, only work left. `gone`: built and later removed, only work done. */
export const FEATURE_STATES = ["there", "new", "gone"] as const;
export type FeatureState = (typeof FEATURE_STATES)[number];

export interface ProposalFeature extends ProposalEntry {
  state: FeatureState;
  done: DoneWork[];
  left: LeftWork[];
}

export interface ProposalArea extends ProposalEntry {
  features: ProposalFeature[];
}

export interface Proposal {
  areas: ProposalArea[];
}

/** A refused proposal; `problems` has every one of them, each naming the entry it is about. */
export class ProposalError extends PlanError {
  constructor(problems: string[]) {
    super(`the proposal is refused: ${problems.join("; ")}`, problems);
  }
}

type Fields = Record<string, unknown>;

const isFields = (v: unknown): v is Fields =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const isText = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";

const isTitle = (v: unknown): v is string =>
  isText(v) && v.length <= TITLE_MAX && !/[\r\n]/.test(v);

/** True for a day of the calendar: 2026-02-30 is none. */
function isDay(v: unknown): boolean {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(v);
}

const ENTRY_KEYS = ["title", "from", "sure", "why"];

/** Every problem of a proposal, in its own order. */
function proposalProblems(value: unknown): string[] {
  const out: string[] = [];

  const onlyKeys = (fields: Fields, keys: string[], at: string) => {
    for (const key of Object.keys(fields))
      if (!keys.includes(key))
        out.push(`${at} has a field "${key}" that a proposal does not know`);
  };

  /** Checks what every entry carries, and says where it is: by its title, or by its number when it has none. */
  const entry = (
    v: unknown,
    kind: string,
    index: number,
    parent: string,
    ownKeys: string[],
  ): { at: string; fields: Fields } | undefined => {
    const numbered = `${parent}${kind} ${index + 1}`;
    if (!isFields(v)) {
      out.push(`${numbered} is not an entry with a title and a source`);
      return undefined;
    }
    const titled = isTitle(v.title);
    const at = titled ? `${parent}${kind} "${v.title}"` : numbered;
    if (!titled)
      out.push(
        `${at} needs a title of one line, at most ${TITLE_MAX} characters`,
      );
    if (!Array.isArray(v.from) || v.from.length === 0 || !v.from.every(isText))
      out.push(
        `${at} names no source: "from" lists what it was read from (a file, a commit, an issue)`,
      );
    if (typeof v.sure !== "boolean")
      out.push(
        `${at} does not say whether it is sure: "sure" is true or false`,
      );
    else if (v.why === undefined ? !v.sure : !isText(v.why))
      out.push(`${at} needs words in "why": why it is not sure`);
    onlyKeys(v, [...ENTRY_KEYS, ...ownKeys], at);
    return { at, fields: v };
  };

  /** The list under `key`; one that is not a list is a problem of its own. */
  const list = (fields: Fields, key: string, at: string) => {
    const v = fields[key];
    if (Array.isArray(v)) return v as unknown[];
    out.push(`${at} needs a list "${key}"`);
    return undefined;
  };

  const feature = (v: unknown, index: number, parent: string) => {
    const e = entry(v, "feature", index, parent, ["state", "done", "left"]);
    if (e === undefined) return;
    const { at, fields } = e;
    const done = list(fields, "done", at);
    const left = list(fields, "left", at);
    done?.forEach((w, i) => {
      const work = entry(w, "done", i, `${at}, `, ["date"]);
      if (work !== undefined && !isDay(work.fields.date))
        out.push(
          `${work.at} needs the day it was finished in "date", as YYYY-MM-DD`,
        );
    });
    left?.forEach((w, i) => {
      entry(w, "left", i, `${at}, `, []);
    });
    const { state } = fields;
    if (!(FEATURE_STATES as readonly unknown[]).includes(state))
      out.push(`${at} needs a "state": one of ${FEATURE_STATES.join(", ")}`);
    if (done === undefined || left === undefined) return;
    if (done.length === 0 && left.length === 0)
      out.push(`${at} has nothing under it: no work done and none left`);
    else if (state === "there" && done.length === 0)
      out.push(
        `${at} is there, so it needs at least one piece of done work under it`,
      );
    else if (state === "new" && done.length > 0)
      out.push(`${at} is new, so it has no done work under it`);
    else if (state === "gone" && left.length > 0)
      out.push(`${at} is gone, so it has no work left under it`);
  };

  if (!isFields(value)) return ['a proposal is an object with a list "areas"'];
  onlyKeys(value, ["areas"], "the proposal");
  const areas = list(value, "areas", "the proposal");
  if (areas?.length === 0) out.push("the proposal has no area");
  areas?.forEach((v, i) => {
    const e = entry(v, "area", i, "", ["features"]);
    if (e === undefined) return;
    const features = list(e.fields, "features", e.at);
    if (features?.length === 0)
      out.push(`${e.at} has nothing under it: no feature`);
    features?.forEach((f, k) => {
      feature(f, k, `${e.at}, `);
    });
  });
  return out;
}

/** The proposal in `value`, checked whole. Throws a ProposalError otherwise. */
export function checkProposal(value: unknown): Proposal {
  const problems = proposalProblems(value);
  if (problems.length > 0) throw new ProposalError(problems);
  return value as Proposal;
}

/** The proposal a file's text holds, checked whole. Throws a ProposalError otherwise. */
export function parseProposal(raw: string): Proposal {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (e) {
    throw new ProposalError([`it is not valid JSON: ${(e as Error).message}`]);
  }
  return checkProposal(value);
}
