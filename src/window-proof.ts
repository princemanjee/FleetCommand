// The window-proof gate (tasks P10.SS1.SH1.T233 and P30.SS2.SH1.T5). A Task whose branch changes FleetView
// (mods/fleet-view/) or a src/ file a FleetView page reads through is not accepted
// (`fleetctl task accept`), queued or merged until its head commit carries the whole-app check's own
// result (`fleetctl window check`, src/window-check-result.ts): a run on that exact commit with
// pictures of every page the change touches, every button on those pages pressed, and no finding
// that the known-faults list on the default branch does not cover. The pages come from the files
// changed; a file several pages share means every page. Pictures recorded by hand
// (`fleetctl task proof`) stay on the Task for a reader and pass nothing. Only the owner can pass the
// gate without the check, with `--owner-override "<his words>"`, which is recorded; an agent (the
// First Mate included) cannot.
//
// The list of files a page reads through is PAGE_READS below, and a FleetView file that belongs to
// certain pages is in VIEW_PAGES: the one place each is kept. Hand-made pictures and the owner's words
// live in `<repo>/.fleet/window-proof/<task>.json`.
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
import { noteItem, readPlan } from "./plan-store.ts";
import {
  type CheckResult,
  checkRecordOf,
  FRAME_PAGE,
  goneWords,
  type Judged,
  judgeRuns,
  knownFaultsAt,
  openWords,
  type Run,
  readRuns,
} from "./window-check-result.ts";

export const WINDOW_PROOF_EVENT = "task.window_proof";
export const WINDOW_OVERRIDE_EVENT = "task.window_override";
export const WINDOW_REFUSED_EVENT = "task.window_refused";

export class WindowProofError extends Error {}

/** Said of a file several pages share: every page must be checked. */
export const ANY_PAGE = "any";

/** One group of files a FleetView page reads through, and the pages it shows on. */
export interface PageRead {
  /** What the files are, in plain words. */
  what: string;
  /** Repository-relative path, with "/" separators. */
  match: RegExp;
  /** The pages the change must be checked on, by their ids in the check; {@link ANY_PAGE} when it feeds many. */
  pages: (file: string) => string[];
}

const fixed =
  (...pages: string[]) =>
  (): string[] =>
    pages;

const MACHINE_PAGES = [
  "machines",
  "machine",
  "machine-services",
  "machine-access",
  "machine-settings",
];
const PLAN_PAGES = ["artifacts", "plan-tree", "plan-map"];

/**
 * The FleetView files that belong to certain pages, by the pages' ids in the whole-app check. Every other file is
 * shared: a change to it means every page. A page's file that another page's file imports names that page too, which
 * `test/window-proof.test.ts` holds against the imports.
 */
export const VIEW_PAGES: Record<string, readonly string[]> = {
  "activityview.js": [
    "dashboard",
    "tasks",
    "project-activity",
    "project-agents",
    "agent",
    "map",
    ...MACHINE_PAGES,
  ],
  "agentsview.js": ["project-agents", "agent"],
  "artifacts.js": PLAN_PAGES,
  "assimilationfixture.js": [
    "assimilations",
    "decisions",
    "chat",
    "dashboard",
    "map",
  ],
  "assimilationsview.js": [
    "assimilations",
    "decisions",
    "chat",
    "dashboard",
    "map",
  ],
  "attachments.js": ["chat", "shipslog"],
  "boardview.js": ["project-board"],
  "bugsview.js": ["bugs"],
  "buildermodel.js": ["templates"],
  "builderview.js": ["templates"],
  "chat.js": ["chat"],
  "clipboard.js": ["clipboard"],
  "conversation.js": ["chat", "mailbox", "dashboard", "tasks"],
  "dashboard.js": ["dashboard", "tasks"],
  "limitsmodel.js": ["limits", ...MACHINE_PAGES],
  "limitsview.js": ["limits", ...MACHINE_PAGES],
  "mailbox.js": ["mailbox", "chat", "dashboard", "tasks"],
  "mapview.js": ["map"],
  "planlast.js": ["project-plan", "tasks"],
  "planview.js": ["project-plan", "tasks"],
  "prdata.js": ["project-prs"],
  "projectactivity.js": ["project-activity", "project-agents", "agent", "map"],
  "projectsview.js": ["projects"],
  "prs.js": ["project-prs"],
  "servicesview.js": ["services", ...MACHINE_PAGES],
  "shipslog.js": ["shipslog"],
  "spendview.js": ["spend", "dashboard", "tasks", ...MACHINE_PAGES],
  "tasksview.js": ["tasks"],
  "templatesview.js": ["templates"],
  "topologyview.js": ["topology"],
  "vmview.js": MACHINE_PAGES,
};

/** The pages a FleetView file is on, or {@link ANY_PAGE} for a file many pages share. */
export const fleetViewPages = (file: string): string[] =>
  /^mods\/fleet-view\/[^/]+$/.test(file)
    ? [...(VIEW_PAGES[basename(file)] ?? [ANY_PAGE])]
    : [ANY_PAGE];

/**
 * Every file a FleetView page reads through (task P10.SS1.SH1.T233): FleetView itself and the
 * fleetctl reads it calls for the live store, the screen commands, spend, the plan, decisions,
 * chat, the mailbox, bearings and the pages of one subject each. `test/window-proof.test.ts` checks each entry still names
 * files that exist.
 */
export const PAGE_READS: readonly PageRead[] = [
  {
    what: "FleetView",
    match: /^mods\/fleet-view\//,
    pages: fleetViewPages,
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
    pages: fixed("spend", "dashboard", "project-overview"),
  },
  {
    what: "the plan reads (fleetctl plan list, task show, item detail)",
    match:
      /^src\/(plan-store|plan-command|plan-detail-cli|plan-home|item-detail)\.ts$/,
    pages: fixed(ANY_PAGE),
  },
  {
    what: "the decisions reads",
    match:
      /^src\/(decision-[a-z-]+|recorded-decisions|reported-decisions|hold)\.ts$/,
    pages: fixed("decisions", "dashboard", "mailbox", "project-overview"),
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
  {
    what: "the reads of agents and machines (agent ls, fleet ls, sector ls, stats)",
    match:
      /^src\/(agent-cli|agent-here|agent-model|fleets|fleet-roster|sector|stats)\.ts$/,
    pages: fixed(ANY_PAGE),
  },
  {
    what: "the bugs reads",
    match: /^src\/(bugs|bugs-cli)\.ts$/,
    pages: fixed("bugs"),
  },
  {
    what: "the Assimilations reads",
    match:
      /^src\/(assimilation|assimilation-cli|assimilations|new-assimilation)\.ts$/,
    pages: fixed("assimilations", "map"),
  },
  {
    what: "the secrets reads",
    match:
      /^src\/(secret-request|secret-store|secret-sync|mac-secrets|linux-secrets|windows-secrets)\.ts$/,
    pages: fixed("tokens", "machine-access"),
  },
  {
    what: "the services reads",
    match: /^src\/services(-[a-z]+)*\.ts$/,
    pages: fixed("services", "machine-services"),
  },
  {
    what: "the pull requests read",
    match: /^src\/pr-list\.ts$/,
    pages: fixed("project-prs"),
  },
  {
    what: "the agent templates reads",
    match: /^src\/agent-(templates|template-draft|template-new)\.ts$/,
    pages: fixed("templates"),
  },
  {
    what: "the limits reads (fleetctl director show, set, override)",
    match:
      /^src\/director-(charter|cli|set|set-cli|overrides|override-cli)\.ts$/,
    pages: fixed("limits", "machine-settings"),
  },
  {
    what: "the topology read",
    match: /^src\/topology\.ts$/,
    pages: fixed("topology"),
  },
  {
    what: "the Ship's Log read",
    match: /^src\/ships-log\.ts$/,
    pages: fixed("shipslog"),
  },
  {
    what: "the usage limits reads",
    match: /^src\/(limits|ext-usage)\.ts$/,
    pages: fixed("dashboard"),
  },
  {
    what: "the reads of the Task's panel and the search",
    match:
      /^src\/(task-comments|berth-diff|git-json|git-json-cli|search|search-cli|deep-search)\.ts$/,
    // Not FRAME_PAGE: this list is made while the file loads, and the file that name is from may be loading this one.
    pages: fixed("frame"),
  },
];

/** A changed file a page reads through, and the pages it must be checked on. */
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

/** The pages a set of gated files must be checked on; undefined when one of them is shared, which means every page. */
export function requiredPages(
  gated: readonly GatedFile[],
): string[] | undefined {
  const out = new Set(gated.flatMap((g) => g.pages));
  return out.has(ANY_PAGE) ? undefined : [...out];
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

/** The Task branch's head, the files merging it would change on origin's default branch, and the head's time. */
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
  // What the merged tree differs from the default branch in. A diff from a merge base is not that: a branch holding
  // another branch that was merged into the default branch by itself has two, and either one counts what came in with
  // the other (task P32.SS1.SH2.T16). Two that do not merge cleanly have no merged tree: counted from the fork.
  const merged = git(root, [
    "merge-tree",
    "--write-tree",
    "--no-messages",
    base,
    head.out,
  ]);
  const [from, to] = merged.ok
    ? [base, readMergeTree(merged.out).tree]
    : [fork.out, head.out];
  const diff = git(root, [
    "-c",
    "core.quotePath=false",
    "diff",
    "--name-only",
    "--no-renames",
    from,
    to,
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
  /** Judge by what is on this machine: nothing is fetched (`task ready`). */
  here?: boolean;
  /** Runs another machine gave that are not kept here (`task ready`): judged beside this machine's own. */
  also?: Extract<Run, { result: CheckResult }>[];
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
  const line = `Pictures by hand: ${proof.pages.join(", ")} seen on ${proof.machine} on commit ${short(proof.commit)} (${pictures.length} picture${pictures.length === 1 ? "" : "s"})`;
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
      via: "check" | "override";
      /** The runs that show the pages together, newest first. */
      runs?: CheckResult[];
      /** Lines of the known-faults list that can go. */
      gone?: string;
      override?: OwnerOverride;
    }
  | {
      state: "refused";
      head: string;
      gated: GatedFile[];
      /** The pages the change touches; {@link ANY_PAGE} alone for every page. */
      pages: string[];
      judged: Judged;
      message: string;
    };

/**
 * Whether `task` may be accepted or merged: its change touches no page, or the whole-app check's own result on its head
 * commit covers it. The change is what the branch adds to origin's default branch. An old copy of that only adds other
 * Tasks' files, and may lack a line of the known-faults list, so a fetch is made only before a refusal, and a page that
 * asks for many Tasks waits on no network.
 */
export function windowGate(
  root: string,
  task: string,
  o: ProofOptions = {},
): GateResult {
  const g = gateAsKnown(root, task, o);
  if (g.state !== "refused" || o.here === true) return g;
  if (freshenOrigin(root)) return gateAsKnown(root, task, o);
  const unreached = originUnreached(root);
  return unreached === undefined
    ? g
    : { ...g, message: `${g.message} (${unreached})` };
}

/** The plan's Tasks and their status, for the Tasks the known-faults list names; undefined when it cannot be read. */
function taskStates(
  root: string,
  o: ProofOptions,
): Record<string, string> | undefined {
  try {
    const plan = readPlan(root, { platform: o.platform, home: o.home });
    return plan === undefined
      ? undefined
      : Object.fromEntries(plan.items.map((i) => [i.id, i.status]));
  } catch {
    return undefined;
  }
}

/** The machine that holds a result of this commit, as the check's record on the Task says. */
function ranOn(
  root: string,
  task: string,
  head: string,
  o: ProofOptions,
): string | undefined {
  try {
    const plan = readPlan(root, { platform: o.platform, home: o.home });
    const r = checkRecordOf(plan?.items.find((i) => i.id === task));
    return r?.commit === head ? r.machine : undefined;
  } catch {
    return undefined;
  }
}

function gateAsKnown(root: string, task: string, o: ProofOptions): GateResult {
  const change = branchChange(root, task);
  const { head } = change;
  const gated = gatedFiles(change.files);
  if (gated.length === 0) return { state: "not-gated", head };
  const pages = requiredPages(gated);
  const kept = readRuns(root, head, o);
  const also = (o.also ?? []).filter(
    (a) =>
      a.result.commit === head &&
      !kept.some((k) => "text" in k && k.text === a.text),
  );
  const runs =
    also.length === 0
      ? kept
      : [...kept, ...also].sort((a, b) =>
          basename(b.file).localeCompare(basename(a.file)),
        );
  const judged = judgeRuns(
    runs,
    pages,
    knownFaultsAt(root, originBase(root)),
    runs.length === 0 ? undefined : taskStates(root, o),
  );
  if (judged.passes) {
    const gone = goneWords(judged);
    return {
      state: "passed",
      head,
      via: "check",
      runs: judged.runs,
      ...(gone === undefined ? {} : { gone }),
    };
  }
  const rec = readProofs(root, task);
  const override = [...rec.overrides].reverse().find((x) => x.commit === head);
  if (override !== undefined)
    return { state: "passed", head, via: "override", override };
  const files = gated.map((g) => g.file);
  const changed =
    files.length > 4
      ? `${files.slice(0, 4).join(", ")} and ${files.length - 4} more`
      : files.join(", ");
  const byHand =
    rec.proofs.length === 0
      ? ""
      : " Pictures recorded by hand are on the Task, and they do not count.";
  const there = runs.length === 0 ? ranOn(root, task, head, o) : undefined;
  const elsewhere =
    there === undefined
      ? ""
      : ` ${there} has a result of this commit, which is not here yet (fleetctl task accept ${task} brings it).`;
  const message = `${task} changes FleetView (${changed}), and the whole-app check has not passed on its commit ${short(head)}: ${openWords(judged).join(". ")}.${elsewhere}${byHand} Run it on that commit, in the Task's isolated copy with everything committed: bun src/cli.ts window check${pages === undefined || pages.includes(FRAME_PAGE) ? "" : ` (or, for these pages only, --page ${pages.join(",")})`}`;
  return {
    state: "refused",
    head,
    gated,
    pages: pages ?? [ANY_PAGE],
    judged,
    message,
  };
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
  o: ProofOptions = {},
): Extract<GateResult, { state: "refused" }> | undefined {
  try {
    const g = windowGate(root, task, o);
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
          // The refusal's words name the first few; all of them are here.
          not_checked: r.judged.noPage.map((p) => p.id),
          not_pressed: r.judged.noButton.map((b) => `${b.page}: ${b.what}`),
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
