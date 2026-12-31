// Clashes between Tasks (task P30.SS1.SH1.T92). On 25 Dec 2026 the owner asked that a clash is found before work is
// started or a merge is scheduled, and that the program refuses it, not a rule somebody must remember.
//
//   compareBranches  the open task branches against the default branch and against each other, through
//                    `git merge-tree`: a few git processes take every pair on their standard input. What git makes
//                    on the way goes to a folder of its own that is deleted, so the repository is only read.
//   landingClash     why a Task may not be queued to merge: it clashes with the default branch, or with a Task
//                    ahead of it in the merge line (src/land.ts says which are ahead)
//   startClash       why a Task may not start: a running, or finished and unmerged, Task changes the same files
//   bestOrder        the merge order in which the fewest branches must be brought up to date
//
// A file git joins by a merge rule of its own (`merge=union`, the shared plan's driver) never counts as a clash.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BERTH_BRANCH_PREFIX, defaultBase } from "./berth.ts";
import { forkPointAsync } from "./fork-point.ts";
import { runGitFree } from "./git-run.ts";
import { appendEvent, type LedgerOptions } from "./ledger.ts";
import type { Plan, PlanItem } from "./plan-store.ts";
import { globMatch, globOverlap, normalizeGlob } from "./reservations.ts";

/** A clash passed with a written reason. */
export const CLASH_OVERRIDE_EVENT = "task.clash_override";
/** The option that carries the reason, on `task accept`, `land retry` and `dispatch`. */
export const CLASH_OPTION = "--despite-clash";

export class ClashError extends Error {}

const GIT_MS = 60_000;
/** git processes that merge at the same time. */
const WORKERS = 4;

// ---------------------------------------------------------------------------
// The branches

export interface MainTip {
  /** The default branch's name (`main`). */
  name: string;
  tip: string;
}

export interface OpenBranches {
  main: MainTip;
  /** Task id -> the tip of its branch; only branches with commits the default branch lacks. */
  branches: Map<string, string>;
}

async function isAncestor(root: string, a: string, b: string) {
  const r = await runGitFree(root, ["merge-base", "--is-ancestor", a, b]);
  return r.code === 0;
}

/** Of a branch here and on origin: origin's when it has all of ours and more, else ours. */
async function newer(root: string, here?: string, origin?: string) {
  if (here === undefined || origin === undefined) return here ?? origin;
  if (here === origin) return here;
  return (await isAncestor(root, here, origin)) ? origin : here;
}

/**
 * The default branch and every task branch not merged into it, as this repository knows them (origin is not
 * asked). `landing` takes the branch here where there is one, as the landing does; otherwise the newer one.
 */
export async function openBranches(
  root: string,
  o: { landing?: boolean } = {},
): Promise<OpenBranches> {
  const base = defaultBase(root);
  const name = base.replace(/^origin\//, "");
  const refs = await runGitFree(
    root,
    [
      "for-each-ref",
      "--format=%(objectname) %(refname)",
      `refs/heads/${name}`,
      `refs/remotes/origin/${name}`,
    ],
    GIT_MS,
  );
  const tips = new Map(
    refs.out
      .split(/\r?\n/)
      .map((l) => l.split(" ") as [string, string])
      .map(([sha, ref]) => [ref, sha]),
  );
  const tip = await newer(
    root,
    tips.get(`refs/heads/${name}`),
    tips.get(`refs/remotes/origin/${name}`),
  );
  if (tip === undefined)
    throw new ClashError(`the default branch ${name} has no commit here`);
  const listed = await runGitFree(
    root,
    [
      "for-each-ref",
      `--no-merged=${tip}`,
      "--format=%(objectname) %(refname)",
      `refs/heads/${BERTH_BRANCH_PREFIX}`,
      `refs/remotes/origin/${BERTH_BRANCH_PREFIX}`,
    ],
    GIT_MS,
  );
  if (listed.code !== 0)
    throw new ClashError(
      `git could not list the task branches: ${listed.err || listed.code}`,
    );
  const here = new Map<string, string>();
  const origin = new Map<string, string>();
  for (const line of listed.out.split(/\r?\n/)) {
    const [sha, ref] = line.split(" ") as [string, string?];
    if (ref === undefined) continue;
    const at = ref.indexOf(BERTH_BRANCH_PREFIX) + BERTH_BRANCH_PREFIX.length;
    (ref.startsWith("refs/heads/") ? here : origin).set(ref.slice(at), sha);
  }
  const branches = new Map<string, string>();
  for (const task of new Set([...here.keys(), ...origin.keys()])) {
    const mine = here.get(task);
    const best =
      o.landing === true && mine !== undefined
        ? mine
        : await newer(root, mine, origin.get(task));
    if (best !== undefined) branches.set(task, best);
  }
  return { main: { name, tip }, branches };
}

// ---------------------------------------------------------------------------
// Trial merges

/** The files that clash when each pair of commits is merged; an Error for a pair git cannot merge. */
async function trialMerges(
  root: string,
  pairs: readonly (readonly [string, string])[],
): Promise<(string[] | Error)[]> {
  if (pairs.length === 0) return [];
  const objects = await runGitFree(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "objects",
  ]);
  // Attributes are read from the empty tree, so no merge driver is started for every pair (`joined` answers for them).
  const empty = await runGitFree(root, [
    "hash-object",
    "-t",
    "tree",
    "--stdin",
  ]);
  if (objects.code !== 0 || empty.code !== 0)
    throw new ClashError(
      `git could not be asked: ${objects.err || empty.err || "no answer"}`,
    );
  const dir = mkdtempSync(join(tmpdir(), "fleetctl-clash-"));
  const env = {
    GIT_OBJECT_DIRECTORY: dir,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects.out,
    GIT_ATTR_SOURCE: empty.out,
  };
  const merge = (list: readonly (readonly [string, string])[]) =>
    runGitFree(
      root,
      ["merge-tree", "--write-tree", "--stdin", "--name-only", "--no-messages"],
      GIT_MS,
      env,
      `${list.map((p) => p.join(" ")).join("\n")}\n`,
    );
  const out: (string[] | Error)[] = new Array(pairs.length);
  const take = async (from: number, to: number) => {
    const part = pairs.slice(from, to);
    const r = await merge(part);
    const read = r.code === 0 ? readMerges(r.out, part.length) : undefined;
    if (read !== undefined) {
      for (const [i, files] of read.entries()) out[from + i] = files;
      return;
    }
    // One pair git cannot merge ends the whole run: each is then asked alone, to say which.
    if (part.length > 1) {
      for (let i = from; i < to; i++) await take(i, i + 1);
      return;
    }
    out[from] = new Error(
      r.err.split(/\r?\n/)[0] || `git merge-tree ended with ${r.code}`,
    );
  };
  try {
    const size = Math.max(10, Math.ceil(pairs.length / WORKERS));
    const runs: Promise<void>[] = [];
    for (let i = 0; i < pairs.length; i += size)
      runs.push(take(i, Math.min(i + size, pairs.length)));
    await Promise.all(runs);
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
  return out;
}

/** `git merge-tree --stdin` output: for each merge `<clean 1|0>`, the tree, the files, then an empty field. */
function readMerges(text: string, count: number): string[][] | undefined {
  const f = text.split("\0");
  const out: string[][] = [];
  let i = 0;
  while (out.length < count) {
    if (f[i] !== "0" && f[i] !== "1") return undefined;
    i += 2;
    const files: string[] = [];
    while (i < f.length && f[i] !== "") files.push(f[i++] as string);
    i++;
    out.push([...new Set(files)]);
  }
  return out;
}

/** Those of `files` that git joins by a merge rule of their own: `union`, or a driver this checkout has. */
async function joined(root: string, files: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (files.length === 0) return out;
  const r = await runGitFree(
    root,
    ["check-attr", "-z", "--stdin", "merge"],
    GIT_MS,
    undefined,
    `${files.join("\0")}\0`,
  );
  const f = r.out.split("\0");
  const drivers = new Map<string, boolean>([
    ["union", true],
    ...["unspecified", "set", "unset", "text", "binary"].map(
      (k) => [k, false] as const,
    ),
  ]);
  for (let i = 0; i + 2 < f.length; i += 3) {
    const rule = f[i + 2] as string;
    if (!drivers.has(rule))
      drivers.set(
        rule,
        (await runGitFree(root, ["config", `merge.${rule}.driver`])).code === 0,
      );
    if (drivers.get(rule) === true) out.add(f[i] as string);
  }
  return out;
}

interface OwnChange {
  files: Set<string>;
  /** Old name -> new name and new name -> old name, for each file the branch renamed. */
  renamed: Map<string, string>;
}

const ownCache = new Map<string, OwnChange>();

/**
 * The files a branch changed itself since it last met the default branch, a rename under both names; undefined
 * when git cannot say.
 */
async function ownChange(
  root: string,
  main: string,
  tip: string,
): Promise<OwnChange | undefined> {
  const key = `${main} ${tip}`;
  const known = ownCache.get(key);
  if (known !== undefined) return known;
  const from = await forkPointAsync(root, main, tip, GIT_MS);
  if (from === undefined) return undefined;
  const r = await runGitFree(
    root,
    ["diff", "--name-status", "-z", "-M", from, tip],
    GIT_MS,
  );
  if (r.code !== 0) return undefined;
  const own: OwnChange = { files: new Set(), renamed: new Map() };
  const f = r.out.split("\0");
  for (let i = 0; i + 1 < f.length; i += 2) {
    const name = f[i + 1] as string;
    own.files.add(name);
    if (!/^[RC]/.test(f[i] as string)) continue;
    const to = f[i + 2] as string;
    own.files.add(to);
    own.renamed.set(name, to).set(to, name);
    i++;
  }
  if (ownCache.size > 500) ownCache.clear();
  ownCache.set(key, own);
  return own;
}

/** Whether a branch changed `file` itself, under its own name or the one the other branch gave it. */
function touches(own: OwnChange, file: string, other: OwnChange): boolean {
  const alias = other.renamed.get(file);
  return own.files.has(file) || (alias !== undefined && own.files.has(alias));
}

/** `fn` for every entry, `WORKERS` at a time. */
async function eachFew<T>(list: readonly T[], fn: (x: T) => Promise<void>) {
  const left = [...list];
  const work = async () => {
    for (let x = left.shift(); x !== undefined; x = left.shift()) await fn(x);
  };
  await Promise.all(Array.from({ length: WORKERS }, work));
}

export interface BranchPair {
  a: string;
  b: string;
  files: string[];
}

export interface BranchClashes {
  /** Task -> the files its branch and the default branch clash in; a Task that does not clash is not in it. */
  main: Map<string, string[]>;
  /** The pairs of Tasks that clash. */
  pairs: BranchPair[];
  /** Pairs git could not merge at all; `a` is the default branch's name or a Task. */
  problems: { a: string; b: string; why: string }[];
}

/**
 * Compare `branches` (Task and tip) with the default branch and with each other. `want` leaves out pairs nobody
 * asks about. Between two branches only a file both changed themselves counts: one that merely has another state
 * of the default branch in it is in nobody's way.
 */
export async function compareBranches(
  root: string,
  main: MainTip,
  branches: readonly (readonly [string, string])[],
  want: (a: string, b: string) => boolean = () => true,
): Promise<BranchClashes> {
  const tips = new Map(branches);
  const tasks = [...tips.keys()];
  const jobs: { a?: string; b: string }[] = tasks.map((b) => ({ b }));
  for (const [i, a] of tasks.entries())
    for (const b of tasks.slice(i + 1)) if (want(a, b)) jobs.push({ a, b });
  const tip = (t: string) => tips.get(t) as string;
  const results = await trialMerges(
    root,
    jobs.map((j) => [j.a === undefined ? main.tip : tip(j.a), tip(j.b)]),
  );
  const rules = await joined(root, [
    ...new Set(results.flatMap((r) => (r instanceof Error ? [] : r))),
  ]);
  const out: BranchClashes = { main: new Map(), pairs: [], problems: [] };
  const own = new Map<string, OwnChange | undefined>();
  const inPairs = jobs.flatMap((j, i) => {
    const r = results[i];
    return j.a !== undefined && Array.isArray(r) && r.length > 0
      ? [j.a, j.b]
      : [];
  });
  await eachFew([...new Set(inPairs)], async (t) => {
    own.set(t, await ownChange(root, main.tip, tip(t)));
  });
  for (const [i, j] of jobs.entries()) {
    const r = results[i] as string[] | Error;
    if (r instanceof Error) {
      out.problems.push({ a: j.a ?? main.name, b: j.b, why: r.message });
      continue;
    }
    let files = r.filter((f) => !rules.has(f));
    if (j.a === undefined) {
      if (files.length > 0) out.main.set(j.b, files);
      continue;
    }
    const a = own.get(j.a);
    const b = own.get(j.b);
    if (a !== undefined && b !== undefined)
      files = files.filter((f) => touches(a, f, b) && touches(b, f, a));
    if (files.length > 0) out.pairs.push({ a: j.a, b: j.b, files });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The order

export interface OrderStep {
  task: string;
  /** The Tasks before it that it clashes with: it is brought up to date after they land. */
  after: string[];
  /** It clashes with the default branch as it is now. */
  main: boolean;
}

/** After this many choices the largest group is no longer proven, only a good one. */
const MAX_CHOICES = 20_000;

/**
 * The order in which the fewest branches must be brought up to date. Whatever the order, one of two that clash
 * has to give way, so the largest group with no clash among them goes first and the others follow.
 */
export function bestOrder(
  tasks: readonly string[],
  clashMain: ReadonlySet<string>,
  pairs: readonly BranchPair[],
): OrderStep[] {
  const near = new Map(tasks.map((t) => [t, new Set<string>()]));
  for (const { a, b } of pairs) {
    near.get(a)?.add(b);
    near.get(b)?.add(a);
  }
  const of = (t: string) => near.get(t) as Set<string>;
  let choices = 0;
  const largest = (left: readonly string[]): string[] => {
    if (left.length === 0) return [];
    let most = left[0] as string;
    let max = -1;
    for (const t of left) {
      const degree = left.filter((x) => of(t).has(x)).length;
      if (degree <= 1)
        return [t, ...largest(left.filter((x) => x !== t && !of(t).has(x)))];
      if (degree > max) {
        max = degree;
        most = t;
      }
    }
    const without = largest(left.filter((x) => x !== most));
    if (++choices > MAX_CHOICES) return without;
    const taken = largest(left.filter((x) => x !== most && !of(most).has(x)));
    return taken.length + 1 > without.length ? [most, ...taken] : without;
  };
  const first = new Set(largest(tasks.filter((t) => !clashMain.has(t))));
  const order = [
    ...tasks.filter((t) => first.has(t)),
    ...tasks.filter((t) => !first.has(t) && !clashMain.has(t)),
    ...tasks.filter((t) => clashMain.has(t)),
  ];
  return order.map((task, i) => ({
    task,
    after: order.slice(0, i).filter((x) => of(task).has(x)),
    main: clashMain.has(task),
  }));
}

// ---------------------------------------------------------------------------
// Before a merge is queued

/** The Tasks whose merges changed `files` in the default branch since `tip` left it. */
async function mergedBy(
  root: string,
  main: MainTip,
  tip: string,
  files: readonly string[],
): Promise<string[]> {
  // No path is given to git: it leaves out a merge whose file is just as the merged branch has it.
  const r = await runGitFree(
    root,
    [
      "log",
      "--first-parent",
      "--diff-merges=first-parent",
      "--name-only",
      "-z",
      "--format=%x01%s%x00",
      main.tip,
      `^${tip}`,
    ],
    GIT_MS,
  );
  const found = new Set<string>();
  for (const commit of r.out.split("\x01")) {
    const [subject, ...names] = commit
      .split("\0")
      .map((x) => x.replace(/^\n/, ""));
    const task = /fleet\/cmd\/([A-Za-z0-9._-]+)/.exec(subject ?? "")?.[1];
    if (task !== undefined && names.some((x) => files.includes(x)))
      found.add(task);
  }
  return [...found];
}

/**
 * Why `task` may not be queued to merge, naming the Task and the files, or undefined when it may. `ahead` is the
 * merge line in front of it. A Task whose branch is not here, or is merged, has nothing to clash.
 */
export async function landingClash(
  root: string,
  task: string,
  ahead: readonly string[],
): Promise<string | undefined> {
  try {
    defaultBase(root);
  } catch {
    return undefined; // no default branch to merge into: the merge itself says what is wrong
  }
  const open = await openBranches(root, { landing: true });
  const tip = open.branches.get(task);
  if (tip === undefined) return undefined;
  const line = ahead.filter((t) => t !== task && open.branches.has(t));
  const got = await compareBranches(
    root,
    open.main,
    [task, ...line].map((t) => [t, open.branches.get(t) as string]),
    (a, b) => a === task || b === task,
  );
  const { name } = open.main;
  const update = `merge ${name} into ${BERTH_BRANCH_PREFIX}${task}`;
  const parts: string[] = [];
  const onMain = got.main.get(task);
  if (onMain !== undefined) {
    const by = await mergedBy(root, open.main, tip, onMain);
    parts.push(
      `it clashes with ${name} in ${onMain.join(", ")}${by.length > 0 ? ` (${by.join(", ")})` : ""}; ${update} first`,
    );
  }
  for (const p of got.pairs) {
    const other = p.a === task ? p.b : p.a;
    parts.push(
      `it clashes with ${other}, ahead of it in the merge line, in ${p.files.join(", ")}. Wait for ${other} to land, then ${update}`,
    );
  }
  for (const p of got.problems)
    if (p.b === task || p.a === task)
      parts.push(
        `git cannot compare it with ${p.b === task ? p.a : p.b}: ${p.why}`,
      );
  return parts.length === 0
    ? undefined
    : `${task} is not queued to merge: ${parts.join("; ")}`;
}

// ---------------------------------------------------------------------------
// The files a Task will change: the `Files:` line of its description

const FILES_LINE = /^[ \t]*files:[ \t]*(.*)$/im;

/** The files and folders a Task says it will change; [] for `none`, undefined when it does not say. */
export function taskFiles(desc: string): string[] | undefined {
  // The list ends at its full stop: what follows is a sentence. A dot inside a name has no space after it.
  const text = FILES_LINE.exec(desc)?.[1]
    ?.replaceAll("`", "")
    .replace(/(?<=[^\s.,])\.(?:\s.*)?$/, "")
    .trim();
  if (text === undefined || text === "") return undefined;
  if (/^(none|no files?)\b/i.test(text)) return [];
  return text
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

/** `desc` with its `Files:` line set to `files`. */
export function withFilesLine(desc: string, files: string): string {
  const line = `Files: ${files.trim()}`;
  if (FILES_LINE.test(desc)) return desc.replace(FILES_LINE, () => line);
  return desc.trim() === "" ? line : `${desc.trimEnd()}\n${line}`;
}

/** Whether two entries (a file, a folder or a pattern) name a file in common. */
export function sameFiles(a: string, b: string): boolean {
  if (globMatch(a, b) || globMatch(b, a)) return true;
  const pattern = (s: string) => /[*?]/.test(s);
  return pattern(a) && pattern(b) && globOverlap(a, b);
}

/** Without the entries git joins by a rule of their own. An entry outside the repository throws. */
export async function comparableFiles(
  root: string,
  files: readonly string[],
): Promise<string[]> {
  for (const f of files) normalizeGlob(f);
  const rules = await joined(root, [...files]);
  return files.filter((f) => !rules.has(f));
}

export interface ActiveTask {
  task: string;
  status: string;
  /** What it says it will change and what its unmerged branch has changed. */
  files: string[];
}

/** The running Tasks and the finished or stopped ones with unmerged work, with the files each changes. */
export async function activeTasks(
  root: string,
  plan: Plan,
): Promise<ActiveTask[]> {
  const items = plan.items.filter(
    (i) =>
      i.level === "task" &&
      i.hold === undefined &&
      (["doing", "review", "blocked"].includes(i.status) ||
        (i.accepted !== undefined && i.status !== "done")),
  );
  if (items.length === 0) return [];
  let open: OpenBranches | undefined;
  try {
    open = await openBranches(root);
  } catch {
    // No default branch to compare with yet: the lists alone say what is changed.
  }
  const found: ActiveTask[] = [];
  for (const i of items) {
    const tip = open?.branches.get(i.id);
    const own =
      open === undefined || tip === undefined
        ? []
        : [...((await ownChange(root, open.main.tip, tip))?.files ?? [])];
    // A blocked Task that has changed nothing yet is in nobody's way.
    if (i.status === "blocked" && own.length === 0) continue;
    const listed = (taskFiles(i.desc) ?? []).filter((f) => {
      try {
        return normalizeGlob(f) !== "";
      } catch {
        return false;
      }
    });
    found.push({
      task: i.id,
      status: i.status,
      files: [...new Set([...listed, ...own])],
    });
  }
  const rules = await joined(root, [...new Set(found.flatMap((f) => f.files))]);
  return found.map((f) => ({
    ...f,
    files: f.files.filter((x) => !rules.has(x)),
  }));
}

const SHOWN = 10;

/** `a, b and 3 more`. */
export function fewFiles(files: readonly string[], max = SHOWN): string {
  return files.length <= max
    ? files.join(", ")
    : `${files.slice(0, max).join(", ")} and ${files.length - max} more`;
}

/** Why a Task that changes `files` may not start beside `active`, or undefined when it may. */
export function clashWith(
  task: string,
  files: readonly string[],
  active: readonly ActiveTask[],
): string | undefined {
  const parts: string[] = [];
  for (const a of active) {
    if (a.task === task) continue;
    const same = a.files.filter((f) => files.some((m) => sameFiles(m, f)));
    if (same.length > 0)
      parts.push(`${a.task} (${a.status}) changes ${fewFiles(same)}`);
  }
  return parts.length === 0
    ? undefined
    : `${task} is not started: another Task that is not merged changes the same files: ${parts.join("; ")}. Wait until it is merged`;
}

/** What a Task without a list of files is told. */
export const noFilesLine = (task: string): string =>
  `${task} does not say which files it will change, so it cannot be compared with the Tasks that run; add the list: fleetctl plan set ${task} --files "<file or folder>, ..." (none when it changes no file)`;

/** Why `item` may not start now; `noList` when it does not say what it changes. */
export async function startClash(
  root: string,
  plan: Plan,
  item: Pick<PlanItem, "id" | "desc">,
): Promise<{ refusal?: string; noList?: string }> {
  const listed = taskFiles(item.desc);
  if (listed === undefined) return { noList: noFilesLine(item.id) };
  if (listed.length === 0) return {};
  let files: string[];
  try {
    files = await comparableFiles(root, listed);
  } catch (e) {
    return {
      refusal: `${item.id} is not started: its list of files cannot be read: ${(e as Error).message}`,
    };
  }
  const refusal = clashWith(item.id, files, await activeTasks(root, plan));
  return refusal === undefined ? {} : { refusal };
}

// ---------------------------------------------------------------------------
// Going on despite a clash

/**
 * Settle a refusal: with no reason, or an empty one, it is thrown with how to pass it; with a written one that
 * reason goes into the ledger first, and a ledger that cannot be written stops it.
 */
export async function passClash(
  root: string,
  task: string,
  command: "task accept" | "land retry" | "land" | "dispatch",
  refusal: string,
  reason: string | undefined,
  o: LedgerOptions = {},
): Promise<string> {
  const said = (reason ?? "").trim();
  if (said === "")
    throw new ClashError(
      `${refusal}. To go on all the same, give a written reason: ${CLASH_OPTION} "<why>" (kept in the ledger)`,
    );
  await appendEvent(
    root,
    {
      kind: CLASH_OVERRIDE_EVENT,
      actor: "fleetctl",
      data: { task, command, reason: said, refusal },
    },
    o,
  );
  return `${task} goes on despite a clash, reason recorded: "${said}"`;
}
