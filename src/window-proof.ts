// The window-proof gate (task P10.SS1.SH1.T233). A Task whose branch changes FleetView
// (mods/fleet-view/) or a src/ file a FleetView page reads through is not accepted
// (`fleetctl task accept`) or merged (`fleetctl ship merge`) until it carries window proof:
// pictures of the named pages, taken in the real window on the branch's head commit and
// recorded with `fleetctl task proof`. Proof taken on an older commit counts only while nothing but
// plain merges of the default branch came after it (`madeOld`, task P30.SS1.SH1.T88). Only the
// owner can pass the gate without proof, with `--owner-override "<his words>"`, which is
// recorded; an agent (the First Mate included) cannot.
//
// The list of files a page reads through is PAGE_READS below: the one place it is kept.
// The records live in `<repo>/.fleet/window-proof/<task>.json`; each proof is also a note on
// the Task and a ledger record.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { newestBase } from "./berth.ts";
import { appendEvent } from "./ledger.ts";
import { readMergeTree } from "./merge-tree.ts";
import { freshenOrigin, originBase, originUnreached } from "./origin-base.ts";
import type { Platform } from "./paths.ts";
import { noteItem } from "./plan-store.ts";

export const WINDOW_PROOF_EVENT = "task.window_proof";
export const WINDOW_OVERRIDE_EVENT = "task.window_override";
export const WINDOW_REFUSED_EVENT = "task.window_refused";

export class WindowProofError extends Error {}

/** A page name that means "any page that uses this file": the proof must name at least one page. */
export const ANY_PAGE = "any";

/** One group of files a FleetView page reads through, and the pages it shows on. */
export interface PageRead {
  /** What the files are, in plain words. */
  what: string;
  /** Repository-relative path, with "/" separators. */
  match: RegExp;
  /** The pages the change must be seen on; {@link ANY_PAGE} when it feeds many. */
  pages: (file: string) => string[];
}

const fixed =
  (...pages: string[]) =>
  (): string[] =>
    pages;

/** FleetView files that are one page: `<name>view.js` is the `<name>` page, plus these. */
const VIEW_PAGES: Record<string, string> = {
  "mailbox.js": "mailbox",
  "decisions.js": "decisions",
  "decisionspec.js": "decisions",
  "chat.js": "chat",
  "chatsaved.js": "chat",
  "chattrace.js": "chat",
  "dashboard.js": "dashboard",
};

/** The page a FleetView file is, or {@link ANY_PAGE} for a file many pages share. */
export function fleetViewPage(file: string): string {
  const name = basename(file);
  const known = VIEW_PAGES[name];
  if (known !== undefined) return known;
  const m = /^([a-z]+)view\.js$/.exec(name);
  return m?.[1] ?? ANY_PAGE;
}

/**
 * Every file a FleetView page reads through (task P10.SS1.SH1.T233): FleetView itself and the
 * fleetctl reads it calls for the live store, the screen commands, spend, the plan, decisions,
 * chat, the mailbox and bearings. `test/window-proof.test.ts` checks each entry still names
 * files that exist.
 */
export const PAGE_READS: readonly PageRead[] = [
  {
    what: "FleetView",
    match: /^mods\/fleet-view\//,
    pages: (f) => [fleetViewPage(f)],
  },
  {
    what: "the live store FleetView reads",
    match:
      /^src\/(livestore-[a-z-]+|live-store-cli|live-socket|own-values)\.ts$/,
    pages: fixed(ANY_PAGE),
  },
  {
    what: "the screen reads (fleetctl screen ...)",
    match: /^src\/screen-[a-z-]+\.ts$/,
    pages: fixed(ANY_PAGE),
  },
  {
    what: "the spend reads",
    match:
      /^src\/(spend|spend-panel|spend-history|waste|token-views|usage)\.ts$/,
    pages: fixed("spend"),
  },
  {
    what: "the plan reads (fleetctl plan list, task show, item detail)",
    match:
      /^src\/(plan-store|plan-command|plan-detail-cli|plan-home|item-detail)\.ts$/,
    pages: fixed("tasks"),
  },
  {
    what: "the decisions reads",
    match:
      /^src\/(decision-[a-z-]+|recorded-decisions|reported-decisions|hold)\.ts$/,
    pages: fixed("decisions"),
  },
  {
    what: "the chat reads",
    match: /^src\/chat-[a-z-]+\.ts$/,
    pages: fixed("chat"),
  },
  {
    what: "the mailbox reads",
    match: /^src\/(mailbox|mailbox-marks)\.ts$/,
    pages: fixed("mailbox"),
  },
  {
    what: "the bearings read",
    match: /^src\/bearings\.ts$/,
    pages: fixed(ANY_PAGE),
  },
];

/** A changed file a page reads through, and the pages it must be seen on. */
export interface GatedFile {
  file: string;
  what: string;
  pages: string[];
}

/** The changed files the gate covers; an empty list means the change touches no page. */
export function gatedFiles(files: readonly string[]): GatedFile[] {
  const out: GatedFile[] = [];
  for (const raw of files) {
    const file = raw.replace(/\\/g, "/");
    const read = PAGE_READS.find((r) => r.match.test(file));
    if (read !== undefined)
      out.push({ file, what: read.what, pages: read.pages(file) });
  }
  return out;
}

/** The named pages a set of gated files must be seen on (without {@link ANY_PAGE}). */
export function requiredPages(gated: readonly GatedFile[]): string[] {
  const out: string[] = [];
  for (const g of gated)
    for (const p of g.pages)
      if (p !== ANY_PAGE && !out.includes(p)) out.push(p);
  return out;
}

// ---------------------------------------------------------------------------
// git

function git(root: string, args: string[]): { ok: boolean; out: string } {
  const r = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim() };
}

export const TASK_BRANCH_PREFIX = "fleet/cmd/";

/** The Task branch's head, the files it changes from where it left origin's default branch, and the head's time. */
export interface BranchChange {
  branch: string;
  head: string;
  /** The head commit's committer time, in milliseconds. */
  headTime: number;
  files: string[];
}

export function branchChange(root: string, task: string): BranchChange {
  const branch = `${TASK_BRANCH_PREFIX}${task}`;
  let head = git(root, [
    "rev-parse",
    "--verify",
    `refs/heads/${branch}^{commit}`,
  ]);
  // A branch built on another machine may be here only as origin's (task P10.SS1.SH1.T235).
  if (!head.ok)
    head = git(root, [
      "rev-parse",
      "--verify",
      `refs/remotes/origin/${branch}^{commit}`,
    ]);
  if (!head.ok)
    throw new WindowProofError(`the branch ${branch} does not exist`);
  let base: string;
  try {
    base = newestBase(root);
  } catch (e) {
    throw new WindowProofError((e as Error).message);
  }
  const fork = git(root, ["merge-base", base, head.out]);
  if (!fork.ok)
    throw new WindowProofError(
      `cannot tell where ${branch} left ${base}; nothing was checked`,
    );
  const diff = git(root, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--name-only",
    "--no-renames",
    fork.out,
    head.out,
  ]);
  const time = git(root, ["show", "-s", "--format=%ct", head.out]);
  return {
    branch,
    head: head.out,
    headTime: Number(time.out) * 1000,
    files: diff.out === "" ? [] : diff.out.split(/\r?\n/),
  };
}

// ---------------------------------------------------------------------------
// Pictures

/** The smallest picture taken as a real capture of a window, in pixels each way. */
export const MIN_PICTURE_SIDE = 100;

const PICTURE_EXT = /\.(png|jpe?g)$/i;

function head(file: string, bytes: number): Buffer {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    closeSync(fd);
  }
}

/** Width and height of a PNG or JPEG, or undefined when it is neither. */
export function pictureSize(
  file: string,
): { width: number; height: number } | undefined {
  const b = head(file, 256 * 1024);
  if (
    b.length >= 24 &&
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    b.subarray(12, 16).toString("latin1") === "IHDR"
  )
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = b[i + 1] as number;
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = b.readUInt16BE(i + 2);
      const sof =
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc;
      if (sof)
        return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return undefined;
}

export interface Picture {
  file: string;
  sha256: string;
  width: number;
  height: number;
  /** When the file was last written (ISO 8601). */
  taken: string;
}

/**
 * The pictures in `folder`, each checked to be a real capture (a PNG or JPEG at least
 * {@link MIN_PICTURE_SIDE} pixels each way) taken after `after` (milliseconds) and not used
 * by an earlier proof (`used`, by sha256).
 */
export function checkPictures(
  folder: string,
  after: number,
  used: ReadonlySet<string> = new Set(),
): Picture[] {
  if (!existsSync(folder) || !statSync(folder).isDirectory())
    throw new WindowProofError(`no such folder of pictures: ${folder}`);
  const names = readdirSync(folder)
    .filter((n) => PICTURE_EXT.test(n))
    .sort();
  if (names.length === 0)
    throw new WindowProofError(
      `${folder} holds no pictures (.png or .jpg captures of the window)`,
    );
  const out: Picture[] = [];
  const problems: string[] = [];
  for (const name of names) {
    const file = join(folder, name);
    const st = statSync(file);
    if (!st.isFile()) continue;
    const size = pictureSize(file);
    if (size === undefined) {
      problems.push(`${name} is not a PNG or JPEG picture`);
      continue;
    }
    if (size.width < MIN_PICTURE_SIDE || size.height < MIN_PICTURE_SIDE) {
      problems.push(
        `${name} is ${size.width}x${size.height}, too small to be a capture of the window`,
      );
      continue;
    }
    if (st.mtimeMs < after) {
      problems.push(
        `${name} was taken at ${new Date(st.mtimeMs).toISOString()}, before the branch's last commit (${new Date(after).toISOString()})`,
      );
      continue;
    }
    const sha256 = createHash("sha256")
      .update(readFileSync(file))
      .digest("hex");
    if (used.has(sha256)) {
      problems.push(`${name} is the same picture an earlier proof used`);
      continue;
    }
    out.push({
      file,
      sha256,
      width: size.width,
      height: size.height,
      taken: new Date(st.mtimeMs).toISOString(),
    });
  }
  if (problems.length > 0)
    throw new WindowProofError(
      `the pictures do not count as proof:\n${problems.map((p) => `- ${p}`).join("\n")}`,
    );
  return out;
}

// ---------------------------------------------------------------------------
// Records

export interface WindowProof {
  /** The branch head the pictures were taken on. */
  commit: string;
  machine: string;
  pages: string[];
  pictures: Picture[];
  /** When the proof was recorded (ISO 8601). */
  at: string;
}

export interface OwnerOverride {
  /** The branch head the owner let through. */
  commit: string;
  words: string;
  at: string;
  /** `accept` or `merge`. */
  command: string;
}

export interface ProofRecord {
  task: string;
  proofs: WindowProof[];
  overrides: OwnerOverride[];
}

export function proofPath(root: string, task: string): string {
  return join(root, ".fleet", "window-proof", `${task}.json`);
}

export function readProofs(root: string, task: string): ProofRecord {
  const file = proofPath(root, task);
  if (!existsSync(file)) return { task, proofs: [], overrides: [] };
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as Partial<ProofRecord>;
    return {
      task,
      proofs: Array.isArray(r.proofs) ? r.proofs : [],
      overrides: Array.isArray(r.overrides) ? r.overrides : [],
    };
  } catch (e) {
    throw new WindowProofError(
      `the window proof record ${file} cannot be read: ${(e as Error).message}`,
    );
  }
}

function writeProofs(root: string, rec: ProofRecord): void {
  const file = proofPath(root, rec.task);
  mkdirSync(join(root, ".fleet", "window-proof"), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(rec, null, 2)}\n`);
  renameSync(tmp, file);
}

export interface ProofOptions {
  platform?: Platform;
  home?: string;
  now?: () => Date;
}

/** Split `--pages` ("mailbox, decisions") into page names, lower-cased. */
export function parsePages(list: string): string[] {
  const out: string[] = [];
  for (const p of list.split(/[,\s]+/)) {
    const page = p.trim().toLowerCase();
    if (page !== "" && !out.includes(page)) out.push(page);
  }
  return out;
}

/**
 * Record window proof for `task`: the pictures in `folder` of `pages`, taken on `machine` on
 * the branch's head commit. Each picture must be a real capture taken after that commit.
 */
/**
 * The lines of the window's logs (`*.log` beside the pictures) that say "interrupted": the runtime ended a step of
 * FleetView (task P30.SS1.SH1.T13; three of five proof runs held one, and their notes said "no errors").
 */
export function interruptedIn(folder: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(folder)
    .filter((n) => n.endsWith(".log"))
    .sort())
    for (const l of readFileSync(join(folder, name), "utf8").split("\n"))
      if (/interrupted/i.test(l))
        out.push(
          // biome-ignore lint/suspicious/noControlCharactersInRegex: the log's colour codes
          `${name}: ${l.replace(/\x1b\[[0-9;]*m/g, "").trim()}`.slice(0, 300),
        );
  return out;
}

export async function recordProof(
  root: string,
  task: string,
  input: { folder: string; pages: string[]; machine: string },
  o: ProofOptions = {},
): Promise<WindowProof> {
  if (input.pages.length === 0)
    throw new WindowProofError("--pages needs at least one page name");
  if (input.pages.includes(ANY_PAGE))
    throw new WindowProofError(
      `name the pages the pictures show; "${ANY_PAGE}" is not a page`,
    );
  if (input.machine.trim() === "")
    throw new WindowProofError("--machine needs the machine's name");
  const change = branchChange(root, task);
  const rec = readProofs(root, task);
  const used = new Set(
    rec.proofs.flatMap((p) => p.pictures.map((x) => x.sha256)),
  );
  const pictures = checkPictures(input.folder, change.headTime, used);
  const cut = interruptedIn(input.folder);
  if (cut.length > 0)
    throw new WindowProofError(
      `the window's own log says a step of FleetView was cut off (${cut.length} time${cut.length === 1 ? "" : "s"}), so this is no proof:\n${cut.slice(0, 5).join("\n")}`,
    );
  const proof: WindowProof = {
    commit: change.head,
    machine: input.machine.trim(),
    pages: input.pages,
    pictures,
    at: (o.now?.() ?? new Date()).toISOString(),
  };
  rec.proofs.push(proof);
  writeProofs(root, rec);
  const popts = { platform: o.platform, home: o.home };
  const line = `Window proof: ${proof.pages.join(", ")} seen on ${proof.machine} on commit ${short(proof.commit)} (${pictures.length} picture${pictures.length === 1 ? "" : "s"})`;
  try {
    await noteItem(root, task, line, "system", popts);
  } catch {
    // The proof stands without the note; the record above is what the gate reads.
  }
  try {
    await appendEvent(
      root,
      {
        kind: WINDOW_PROOF_EVENT,
        actor: "fleetctl",
        data: { task, ...proof },
      },
      popts,
    );
  } catch {
    // The proof stands without its ledger record.
  }
  return proof;
}

const short = (sha: string): string => sha.slice(0, 7);

// ---------------------------------------------------------------------------
// The gate

export type GateResult =
  | { state: "not-gated"; head: string }
  | {
      state: "passed";
      head: string;
      via: "proof" | "override";
      /** The proofs that show the pages together, newest first; each may be from before a plain merge of main. */
      proofs?: WindowProof[];
      override?: OwnerOverride;
    }
  | {
      state: "refused";
      head: string;
      gated: GatedFile[];
      pages: string[];
      message: string;
    };

/** The pages of `pages` that `proof` does not show. */
function lacks(proof: WindowProof, pages: readonly string[]): string[] {
  const seen = proof.pages.map((p) => p.toLowerCase());
  return pages.filter((p) => !seen.includes(p));
}

/** A few file names for a sentence: those a page reads through first. */
function named(files: readonly string[]): string {
  const page = new Set(gatedFiles(files).map((g) => g.file));
  const all = [
    ...files.filter((f) => page.has(f)),
    ...files.filter((f) => !page.has(f)),
  ];
  if (all.length === 0) return "no file";
  return all.length > 3
    ? `${all.slice(0, 3).join(", ")} and ${all.length - 3} more`
    : all.join(", ");
}

/** The files that differ between two commits or trees. */
function changedBetween(root: string, a: string, b: string): string[] {
  const d = git(root, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--name-only",
    "--no-renames",
    a,
    b,
  ]);
  if (!d.ok)
    throw new WindowProofError(
      `git cannot compare ${short(a)} with ${short(b)}; nothing was checked`,
    );
  return d.out === "" ? [] : d.out.split(/\r?\n/);
}

/** The page files the branch changed as of `commit`, against where it had left the default branch then. */
function ownPageFiles(root: string, commit: string): string[] {
  const fork = git(root, ["merge-base", newestBase(root), commit]);
  if (!fork.ok)
    throw new WindowProofError(
      `cannot tell where the branch had left the default branch at ${short(commit)}; nothing was checked`,
    );
  return gatedFiles(changedBetween(root, fork.out, commit)).map((g) => g.file);
}

/**
 * The files of a merge that are not as git's own merge of its two parents leaves them: each file that conflicted, and
 * each that was changed beside. Undefined when git cannot make that merge again.
 */
function settledByHand(
  root: string,
  commit: string,
  parents: readonly string[],
): string[] | undefined {
  // Not `git()`: a merge with conflicts ends with 1 and still prints what is asked for.
  const r = spawnSync(
    "git",
    [
      "-c",
      "core.quotePath=false",
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      ...parents,
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  if (r.status !== 0 && r.status !== 1) return undefined;
  try {
    const { tree, rest } = readMergeTree(r.stdout ?? "");
    const files = new Set([...rest, ...changedBetween(root, tree, commit)]);
    // A conflict with no file to name is a conflict all the same.
    return r.status === 1 && files.size === 0 ? undefined : [...files];
  } catch {
    return undefined;
  }
}

/**
 * Why pictures taken on `commit` are old on the branch's head, or undefined when they still count (task
 * P30.SS1.SH1.T88): every commit after it is a merge of origin's default branch that git makes the same by itself, and
 * none changes a page file the Task changes. Only the commits are read, never a message. Origin's default branch is its
 * own line of commits: neither a commit only this machine's copy has, nor a side branch, landed since or not, is a merge
 * of it. Whatever git cannot say makes the pictures old.
 */
function madeOld(
  root: string,
  change: BranchChange,
  commit: string,
): string | undefined {
  if (commit === change.head) return undefined;
  const line = git(root, [
    "rev-list",
    "--first-parent",
    "--parents",
    change.head,
  ]);
  const commits = line.ok
    ? line.out.split(/\r?\n/).map((l) => l.split(" "))
    : [];
  const at = commits.findIndex((c) => c[0] === commit);
  if (at < 0) {
    if (!git(root, ["cat-file", "-e", `${commit}^{commit}`]).ok)
      return `commit ${short(commit)} is not on this machine`;
    return `commit ${short(commit)} is no longer on the branch's own line, which differs from it in ${named(changedBetween(root, commit, change.head))}`;
  }
  const mains = git(root, ["rev-list", "--first-parent", originBase(root)]);
  const ofMain = new Set(mains.ok ? mains.out.split(/\r?\n/) : []);
  // As the branch was then and as it is now: a merge may have made one of its files main's.
  const own = new Set([
    ...gatedFiles(change.files).map((g) => g.file),
    ...ownPageFiles(root, commit),
  ]);
  for (const [c = "", ...parents] of commits.slice(0, at).reverse()) {
    const [mine = "", other = ""] = parents;
    const files = changedBetween(root, mine, c);
    if (parents.length !== 2)
      return `commit ${short(c)} after it changed ${named(files)}`;
    if (!ofMain.has(other))
      return `the merge ${short(c)} after it is not one of origin's default branch and changed ${named(files)}`;
    const hand = settledByHand(root, c, parents);
    if (hand === undefined)
      return `git cannot make the merge ${short(c)} after it again, which changed ${named(files)}`;
    if (hand.length > 0)
      return `the merge ${short(c)} after it was settled by hand in ${named(hand)}`;
    const touched = files.filter((f) => own.has(f));
    if (touched.length > 0)
      return `the merge ${short(c)} of the default branch changed ${named(touched)}`;
  }
  return undefined;
}

/**
 * Whether `task` may be accepted or merged: its change touches no page, or it carries window proof on its head. The
 * change is what the branch adds to origin's default branch. An old copy of that only adds other Tasks' files, so a
 * fetch is made only before a refusal, and a page that asks for many Tasks waits on no network. When that fetch fails,
 * only commits already known here to be origin's are left out. What any other merge brought in needs proof, whatever its
 * message says of where it came from: whoever makes the merge writes the message.
 */
export function windowGate(root: string, task: string): GateResult {
  const g = gateAsKnown(root, task);
  if (g.state !== "refused") return g;
  if (freshenOrigin(root)) return gateAsKnown(root, task);
  const unreached = originUnreached(root);
  return unreached === undefined
    ? g
    : { ...g, message: `${g.message} (${unreached})` };
}

function gateAsKnown(root: string, task: string): GateResult {
  const change = branchChange(root, task);
  const gated = gatedFiles(change.files);
  if (gated.length === 0) return { state: "not-gated", head: change.head };
  const pages = requiredPages(gated);
  const rec = readProofs(root, task);
  // Newest first. Proofs add up: a branch's pages may be taken on two machines (task P30.SS1.SH1.T88).
  const old = new Map<string, string | undefined>();
  const why = (p: WindowProof): string | undefined => {
    if (!old.has(p.commit)) old.set(p.commit, madeOld(root, change, p.commit));
    return old.get(p.commit);
  };
  const shown = [...rec.proofs].reverse().filter((p) => p.pictures.length > 0);
  const proofs: WindowProof[] = [];
  let lacking = pages;
  for (const p of shown) {
    if (proofs.length > 0 && lacking.length === 0) break;
    const left = lacks(p, lacking);
    if (proofs.length > 0 && left.length === lacking.length) continue;
    if (why(p) !== undefined) continue;
    proofs.push(p);
    lacking = left;
  }
  if (proofs.length > 0 && lacking.length === 0)
    return { state: "passed", head: change.head, via: "proof", proofs };
  const override = [...rec.overrides]
    .reverse()
    .find((x) => x.commit === change.head);
  if (override !== undefined)
    return { state: "passed", head: change.head, via: "override", override };

  const files = gated.map((g) => g.file);
  const changed =
    files.length > 4
      ? `${files.slice(0, 4).join(", ")} and ${files.length - 4} more`
      : files.join(", ");
  // What the proofs that count show already is not asked for again.
  const want =
    lacking.length > 0
      ? `the ${lacking.join(", ")} page${lacking.length === 1 ? "" : "s"}`
      : "each page it changes";
  let missing: string;
  // The newest proof that would have helped, had nothing made it old.
  const stale = shown.find(
    (p) =>
      why(p) !== undefined &&
      (pages.length === 0 || lacks(p, lacking).length < lacking.length),
  );
  const latest = stale ?? shown.find((p) => why(p) !== undefined);
  if (proofs.length > 0)
    missing = `its window proof on ${short(change.head)} does not show the ${lacking.join(", ")} page${lacking.length === 1 ? "" : "s"}${stale === undefined ? "" : ` (the one taken on commit ${short(stale.commit)} does not count: ${why(stale)})`}`;
  else if (latest !== undefined)
    missing = `its window proof was taken on commit ${short(latest.commit)}, not on the branch head ${short(change.head)}, and does not count: ${why(latest)}`;
  else missing = "it has no window proof";
  const message = `${task} changes FleetView (${changed}) and ${missing}. It needs pictures of ${want} seen working in the real window on commit ${short(change.head)}: take them, then run fleetctl task proof ${task} --pictures <folder> --pages ${lacking.length > 0 ? lacking.join(",") : "<pages>"} --machine <name>`;
  return { state: "refused", head: change.head, gated, pages, message };
}

/**
 * The gate on a landing path with no owner at the keyboard (task P10.SS1.SH1.T235): the standing
 * order's automatic accept, the landing queue, `berth merge` and every merge `mergeTask` makes. The
 * refusal, or undefined when the change may land. A branch that exists nowhere here is not refused:
 * the merge itself says why nothing can be merged.
 */
export function landingGate(
  root: string,
  task: string,
): Extract<GateResult, { state: "refused" }> | undefined {
  try {
    const g = windowGate(root, task);
    return g.state === "refused" ? g : undefined;
  } catch (e) {
    if (e instanceof WindowProofError && e.message.startsWith("the branch "))
      return undefined;
    throw e;
  }
}

/** Record the owner's word to pass the gate for the branch head as it is now. */
export async function recordOverride(
  root: string,
  task: string,
  words: string,
  command: "accept" | "merge",
  o: ProofOptions = {},
): Promise<OwnerOverride> {
  if (words.trim() === "")
    throw new WindowProofError("--owner-override needs the owner's words");
  const change = branchChange(root, task);
  const rec = readProofs(root, task);
  const override: OwnerOverride = {
    commit: change.head,
    words: words.trim(),
    at: (o.now?.() ?? new Date()).toISOString(),
    command,
  };
  rec.overrides.push(override);
  writeProofs(root, rec);
  const popts = { platform: o.platform, home: o.home };
  try {
    await noteItem(
      root,
      task,
      `Window proof passed on the owner's word on commit ${short(change.head)}: "${override.words}"`,
      "system",
      popts,
    );
  } catch {
    // The override stands without the note.
  }
  try {
    await appendEvent(
      root,
      {
        kind: WINDOW_OVERRIDE_EVENT,
        actor: "owner",
        data: { task, ...override },
      },
      popts,
    );
  } catch {
    // The override stands without its ledger record.
  }
  return override;
}

/** Record a refusal in the ledger; it never fails the refusal. */
export async function recordRefusal(
  root: string,
  task: string,
  /** `land`: the standing order's accept, the landing queue or a merge with nobody at the keyboard. */
  command: "accept" | "merge" | "land",
  r: Extract<GateResult, { state: "refused" }>,
  o: ProofOptions = {},
): Promise<void> {
  try {
    await appendEvent(
      root,
      {
        kind: WINDOW_REFUSED_EVENT,
        actor: "fleetctl",
        data: {
          task,
          command,
          head: r.head,
          pages: r.pages,
          files: r.gated.map((g) => g.file),
        },
      },
      { platform: o.platform, home: o.home },
    );
  } catch {
    // The refusal stands without its record.
  }
}

// ---------------------------------------------------------------------------
// Who may override

/** Terminal roles that are agents (the owner's own terminals carry none of these). */
export const AGENT_TERMINAL_ROLES = [
  "commander",
  "fighter",
  "captain",
  "admiral",
  "first-mate",
  "orchestrator",
  "watcher",
];

/** Environment variables an agent's harness or a fleet agent sets; the owner's own terminal has none. */
export const AGENT_ENV = [
  "FLEET_AGENT",
  "FLEET_COMMANDER_TASK",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "GEMINI_CLI",
  "ANTIGRAVITY_AGENT",
];

export interface CallerContext {
  env: Record<string, string | undefined>;
  /** The role label of the terminal it runs in, when it runs in one herdr-core knows. */
  role?: string;
  /** The berth it runs in, when it runs in an agent's isolated copy. */
  berth?: string;
  /** Why the programs above this command are no sign of the owner's own hand (src/owner-hand.ts); none when they are. */
  unsigned?: string;
}

/** Why the caller is not the owner, or null when it is the owner's own hand. */
export function notOwner(c: CallerContext): string | null {
  if (c.berth !== undefined)
    return `this runs in an agent's isolated copy (${c.berth})`;
  if (c.role !== undefined && AGENT_TERMINAL_ROLES.includes(c.role))
    return `this runs in an agent's terminal (${c.role})`;
  for (const k of AGENT_ENV) {
    const v = (c.env[k] ?? "").trim();
    if (v !== "" && v !== "0") return `this runs under an agent (${k} is set)`;
  }
  // No variable set is no sign of the owner: an agent leaves one out (task P29.SS2.SH1.T1).
  return c.unsigned ?? null;
}
