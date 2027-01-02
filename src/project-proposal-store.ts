// Where a project's proposal is kept, how it is changed and how it travels (task P36.SS6.SH1.T1).
//
// It stands in `.fleet-plan/proposal/`, so it takes the plan's own road: git in a private repository, ssh with
// `fleetctl sync` otherwise, and never a public remote. Each machine writes only its own `<machine>.json`, so git
// never has two versions of one file to merge, and a change made on another machine is never written over. Each
// version names the ones it was made from: the one to show is the one no other was made from, and when two machines
// changed the same version the later is shown and the other is said.
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { commitSharedSoon } from "./decision-files.ts";
import { thisSector } from "./fleet-home.ts";
import { withLedgerLock } from "./ledger.ts";
import { stripBom } from "./paths.ts";
import type { OtherSide } from "./private-share.ts";
import {
  checkProposal,
  type DoneWork,
  type FeatureState,
  type LeftWork,
  type Proposal,
  type ProposalArea,
  type ProposalEntry,
  type ProposalFeature,
} from "./project-proposal.ts";
import { writeAtomic } from "./rename-over.ts";
import { keepOutOfGit, repoVisibility } from "./repo-visibility.ts";

export const PROPOSAL_DIR = ".fleet-plan/proposal";

interface Version {
  version: string;
  /** The versions this one was made from. */
  after: string[];
  at: string;
  proposal: Proposal;
}

/** How many earlier versions a version names. */
const AFTER_MAX = 200;

export interface StoredProposal {
  proposal: Proposal;
  /** The machines whose change of the same proposal is not in the one shown. */
  alsoChanged: string[];
}

export interface WriteOptions {
  /** This machine's name; default the fleet's name for it. */
  machine?: string;
  now?: string;
}

function parseVersion(text: string | undefined): Version | undefined {
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(stripBom(text)) as Version;
    if (typeof v.version !== "string" || typeof v.at !== "string")
      return undefined;
    if (!Array.isArray(v.after)) return undefined;
    checkProposal(v.proposal);
    return v;
  } catch {
    return undefined;
  }
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

const fileNames = (names: string[]) => names.filter((n) => n.endsWith(".json"));

function localNames(root: string): string[] {
  try {
    return fileNames(readdirSync(join(root, PROPOSAL_DIR)));
  } catch {
    return [];
  }
}

/** The versions no other was made from, the latest first. */
function heads(root: string): { name: string; v: Version }[] {
  const all = localNames(root).map((n) => {
    const v = parseVersion(readText(join(root, PROPOSAL_DIR, n)));
    // One that cannot be read may hold a change: nothing is shown or written as if it were not there.
    if (v === undefined)
      throw new Error(`${join(root, PROPOSAL_DIR, n)} could not be read`);
    return { name: n.slice(0, -".json".length), v };
  });
  return all
    .filter((a) => !all.some((b) => b.v.after.includes(a.v.version)))
    .sort(
      (a, b) =>
        b.v.at.localeCompare(a.v.at) || b.v.version.localeCompare(a.v.version),
    );
}

/** The proposal of the project at `root`, or undefined when it has none. */
export function readProposal(root: string): StoredProposal | undefined {
  const [shown, ...others] = heads(root);
  if (shown === undefined) return undefined;
  return {
    proposal: shown.v.proposal,
    alsoChanged: others
      .filter((o) => o.v.version !== shown.v.version)
      .map((o) => o.name),
  };
}

const safeName = (name: string) =>
  name.toLowerCase().replace(/[^a-z0-9._-]/g, "_") || "machine";

/** Check and save, with the lock already held. */
function save(root: string, value: Proposal, o: WriteOptions): void {
  const proposal = checkProposal(value);
  const before = heads(root).map((h) => h.v);
  const after = [
    ...new Set([
      ...before.map((v) => v.version),
      ...before.flatMap((v) => v.after),
    ]),
  ].slice(0, AFTER_MAX);
  const version: Version = {
    version: randomUUID(),
    after,
    at: new Date(o.now ?? Date.now()).toISOString(),
    proposal,
  };
  const visibility = repoVisibility(root);
  // Ignored before the file is there, so git never offers it in a repository that is not private.
  if (visibility !== "private") keepOutOfGit(root, { untrack: false });
  writeAtomic(
    join(root, PROPOSAL_DIR, `${safeName(o.machine ?? thisSector())}.json`),
    `${JSON.stringify(version, null, 1)}\n`,
  );
  if (visibility === "private") commitSharedSoon(root);
}

const locked = <T>(root: string, fn: () => T): Promise<T> =>
  withLedgerLock(join(root, ".fleet", "ledger", "proposal"), {}, fn);

/** Keep `value` as the project's proposal. Throws a ProposalError for one that does not pass the check. */
export function writeProposal(
  root: string,
  value: Proposal,
  o: WriteOptions = {},
): Promise<void> {
  return locked(root, () => save(root, value, o));
}

// ---- changes ----

/** A change that cannot be made, in words for the one who asked. */
export class ChangeError extends Error {}

export interface NewWork {
  title: string;
  /** Present for done work. */
  date?: string;
}

export type Change =
  | { op: "rename"; ref: string; title: string }
  | { op: "drop"; ref: string }
  | { op: "move"; ref: string; to: string }
  | { op: "merge"; ref: string; into: string }
  | { op: "split"; ref: string; title: string; take: string[] }
  | {
      op: "add";
      kind: "area" | "feature" | "done" | "left";
      /** The area or feature it goes under; none for an area. */
      to?: string;
      title: string;
      date?: string;
      from: string[];
      /** Why it is not sure; sure when absent. */
      unsure?: string;
      /** For a new area: its first feature. */
      feature?: string;
      /** For a new area or feature: its first piece of work. */
      work?: NewWork;
    };

type Kind = "area" | "feature" | "done" | "left";

/** One entry and the list it stands in. */
interface Found {
  kind: Kind;
  entry: ProposalEntry;
  list: ProposalEntry[];
}

/** An entry by the number `show` prints: 2, 2.1, 2.1.d1, 2.1.l3. */
function find(p: Proposal, ref: string): Found {
  const m = /^(\d+)(?:\.(\d+)(?:\.([dl])(\d+))?)?$/.exec(ref);
  const none = new ChangeError(
    `there is no ${ref}: name an entry by the number show prints`,
  );
  if (m === null) throw none;
  const [, a, f, side, w] = m;
  const at = (list: ProposalEntry[], n: string, kind: Kind): Found => {
    const entry = list[Number(n) - 1];
    if (entry === undefined) throw none;
    return { kind, entry, list };
  };
  const area = at(p.areas, a as string, "area");
  if (f === undefined) return area;
  const feature = at((area.entry as ProposalArea).features, f, "feature");
  if (side === undefined) return feature;
  const parent = feature.entry as ProposalFeature;
  return side === "d"
    ? at(parent.done, w as string, "done")
    : at(parent.left, w as string, "left");
}

const remove = (f: Found) => f.list.splice(f.list.indexOf(f.entry), 1);

/** The list under `parent` that takes entries of `kind`. */
function childList(parent: Found, kind: Kind): ProposalEntry[] | undefined {
  if (kind === "feature" && parent.kind === "area")
    return (parent.entry as ProposalArea).features;
  if (parent.kind !== "feature") return undefined;
  const feature = parent.entry as ProposalFeature;
  if (kind === "done") return feature.done;
  return kind === "left" ? feature.left : undefined;
}

/** A feature's state after its work changed: work done is there, work left is not gone. */
function settle(f: ProposalFeature): void {
  if (f.state === "new" && f.done.length > 0) f.state = "there";
  if (f.state === "gone" && f.left.length > 0)
    f.state = f.done.length > 0 ? "there" : "new";
}

const stateOfPart = (f: ProposalFeature, was: FeatureState): FeatureState =>
  was === "gone" ? "gone" : f.done.length > 0 ? "there" : "new";

/** What both say, on the one that stays. */
function fold(into: ProposalEntry, from: ProposalEntry): void {
  into.from = [...new Set([...into.from, ...from.from])];
  const why = [into, from].filter((e) => !e.sure).map((e) => e.why);
  into.sure = into.sure && from.sure;
  if (why.length > 0) into.why = [...new Set(why)].join("; ");
}

function merge(p: Proposal, ref: string, intoRef: string): void {
  const one = find(p, ref);
  const into = find(p, intoRef);
  if (one.kind !== into.kind)
    throw new ChangeError(
      `${ref} and ${intoRef} are not the same kind: merge two areas, two features or two pieces of the same work`,
    );
  if (one.entry === into.entry)
    throw new ChangeError(`${ref} cannot be merged into itself`);
  fold(into.entry, one.entry);
  if (one.kind === "area")
    (into.entry as ProposalArea).features.push(
      ...(one.entry as ProposalArea).features,
    );
  else if (one.kind === "feature") {
    const a = into.entry as ProposalFeature;
    const b = one.entry as ProposalFeature;
    a.done.push(...b.done);
    a.left.push(...b.left);
    if (a.state !== b.state) a.state = a.done.length > 0 ? "there" : "new";
  } else if (one.kind === "done") {
    const a = into.entry as DoneWork;
    const b = one.entry as DoneWork;
    if (b.date > a.date) a.date = b.date;
  }
  remove(one);
}

/** A new entry beside `ref`, taking the named entries under it; a piece of work is copied under a new title. */
function split(p: Proposal, ref: string, title: string, take: string[]): void {
  const one = find(p, ref);
  const part = structuredClone(one.entry);
  part.title = title;
  if (one.kind === "done" || one.kind === "left") {
    if (take.length > 0)
      throw new ChangeError("a piece of work has nothing under it to --take");
  } else {
    if (take.length === 0)
      throw new ChangeError(
        `name what goes to "${title}" with --take <number>, once for each`,
      );
    const taken = [...new Set(take)].map((t) => {
      const found = find(p, t);
      const under = childList(one, found.kind);
      if (under !== found.list)
        throw new ChangeError(`${t} is not under ${ref}`);
      return found;
    });
    for (const t of taken) remove(t);
    if (one.kind === "area")
      (part as ProposalArea).features = taken.map(
        (t) => t.entry as ProposalFeature,
      );
    else {
      const a = one.entry as ProposalFeature;
      const b = part as ProposalFeature;
      b.done = taken.flatMap((t) =>
        t.kind === "done" ? [t.entry as DoneWork] : [],
      );
      b.left = taken.flatMap((t) =>
        t.kind === "left" ? [t.entry as LeftWork] : [],
      );
      const was = a.state;
      a.state = stateOfPart(a, was);
      b.state = stateOfPart(b, was);
    }
  }
  one.list.splice(one.list.indexOf(one.entry) + 1, 0, part);
}

function add(p: Proposal, c: Extract<Change, { op: "add" }>): void {
  const entry = (title: string): ProposalEntry => ({
    title,
    from: [...c.from],
    sure: c.unsure === undefined,
    ...(c.unsure === undefined ? {} : { why: c.unsure }),
  });
  const feature = (title: string): ProposalFeature => {
    const f: ProposalFeature = {
      ...entry(title),
      state: "new",
      done: [],
      left: [],
    };
    if (c.work?.date !== undefined)
      f.done.push({ ...entry(c.work.title), date: c.work.date });
    else if (c.work !== undefined) f.left.push(entry(c.work.title));
    return f;
  };
  if (c.kind === "area") {
    const area: ProposalArea = { ...entry(c.title), features: [] };
    if (c.feature !== undefined) area.features.push(feature(c.feature));
    p.areas.push(area);
    return;
  }
  const parent = find(p, c.to ?? "");
  const list = childList(parent, c.kind);
  if (list === undefined)
    throw new ChangeError(
      c.kind === "feature"
        ? `a feature goes under an area, and ${c.to} is none`
        : `work goes under a feature, and ${c.to} is none`,
    );
  if (c.kind === "feature") list.push(feature(c.title));
  else if (c.kind === "done")
    list.push({ ...entry(c.title), date: c.date ?? "" } as DoneWork);
  else list.push(entry(c.title));
}

/** The proposal with `change` made, not yet checked. */
function changed(before: Proposal, change: Change): Proposal {
  const p = structuredClone(before);
  if (change.op === "rename") find(p, change.ref).entry.title = change.title;
  else if (change.op === "drop") remove(find(p, change.ref));
  else if (change.op === "merge") merge(p, change.ref, change.into);
  else if (change.op === "split")
    split(p, change.ref, change.title, change.take);
  else if (change.op === "add") add(p, change);
  else {
    const one = find(p, change.ref);
    const list = childList(find(p, change.to), one.kind);
    if (list === undefined)
      throw new ChangeError(
        `${change.ref} cannot be moved to ${change.to}: a piece of work moves to a feature, a feature to an area`,
      );
    remove(one);
    list.push(one.entry);
  }
  for (const a of p.areas) for (const f of a.features) settle(f);
  return p;
}

/**
 * Make one change to the project's proposal. A change whose result does not pass the proposal's check throws its
 * ProposalError, and nothing is written.
 */
export function changeProposal(
  root: string,
  change: Change,
  o: WriteOptions = {},
): Promise<void> {
  return locked(root, () => {
    const had = readProposal(root);
    if (had === undefined) throw new ChangeError("there is no proposal");
    save(root, changed(had.proposal, change), o);
  });
}

// ---- travel ----

// repo-visibility.ts's own lines, so that its letIntoGit takes them out again.
const EXCLUDE_LINES =
  "# The owner's plan and decisions never go to a public repository (fleetctl, P8.SS1.SH1.T91)\n/.fleet-decisions/\n/.fleet-plan/\n";

/** The other checkout ignores the folder too, so nothing sent there is offered to git. */
async function ignoreThere(other: OtherSide): Promise<void> {
  const rel = ".git/info/exclude";
  const text = await other.read(rel);
  if (text === undefined && other.failed?.(rel) !== undefined) return;
  if (text?.split(/\r?\n/).includes("/.fleet-plan/")) return;
  const had = text ?? "";
  await other.write(
    rel,
    `${had}${had === "" || had.endsWith("\n") ? "" : "\n"}${EXCLUDE_LINES}`,
  );
}

/**
 * Give each side the versions it lacks, for a repository whose git does not carry them. Says what happened, or
 * nothing when neither side has a proposal.
 */
export async function shareProposal(
  root: string,
  other: OtherSide,
): Promise<string | undefined> {
  const names = new Set([
    ...localNames(root),
    ...fileNames(await other.list(PROPOSAL_DIR)),
  ]);
  if (names.size === 0) return undefined;
  let taken = 0;
  let sent = 0;
  const unread: string[] = [];
  let ignored = false;
  const send = async (name: string, text: string) => {
    if (!ignored) await ignoreThere(other);
    ignored = true;
    await other.write(`${PROPOSAL_DIR}/${name}`, text);
    sent++;
  };
  const take = (name: string, text: string) => {
    writeAtomic(join(root, PROPOSAL_DIR, name), text);
    taken++;
  };
  for (const name of names) {
    const rel = `${PROPOSAL_DIR}/${name}`;
    const mine = readText(join(root, rel));
    const theirs = await other.read(rel);
    const a = parseVersion(mine);
    const b = parseVersion(theirs);
    if (
      (mine !== undefined && a === undefined) ||
      (theirs !== undefined && b === undefined) ||
      (theirs === undefined && other.failed?.(rel) !== undefined)
    ) {
      unread.push(name);
      continue;
    }
    if (a === undefined) take(name, theirs as string);
    else if (b === undefined) await send(name, mine as string);
    else if (a.version === b.version) continue;
    else if (b.after.includes(a.version)) take(name, theirs as string);
    else if (a.after.includes(b.version)) await send(name, mine as string);
    else {
      // Two machines under one name: each side keeps the other's beside its own.
      const beside = (v: Version) =>
        name.replace(/\.json$/, `-${v.version.slice(0, 8)}.json`);
      if (readText(join(root, PROPOSAL_DIR, beside(b))) === undefined)
        take(beside(b), theirs as string);
      if ((await other.read(`${PROPOSAL_DIR}/${beside(a)}`)) === undefined)
        await send(beside(a), mine as string);
    }
  }
  const skipped =
    unread.length === 0
      ? ""
      : `; ${unread.join(", ")} could not be read and was left as it is`;
  return `proposal: ${taken} taken here, ${sent} sent${skipped}`;
}
