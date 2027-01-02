// `fleetctl report <state> <line> [--key <slug>]` (plan task P2.SS3.SH2.T2): a Commander
// reports its status by appending one record to its spacedock's event ledger. Run from a
// Commander berth (a git worktree under `.fleet/spacedock/`); the spacedock is found with git.
// Standard library only.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { newerThanAccepted } from "./accepted-commit.ts";
import { BERTH_PREFIX } from "./berth.ts";
import { pushBerthOnReport } from "./berth-push.ts";
import { branchHead } from "./branch-head.ts";
import { isGrillTask, REA_REPORT_DIR } from "./brief.ts";
import {
  type DecisionOption,
  optionsProblem,
  unknownOptions,
} from "./decision-options.ts";
import {
  alreadyOnBase,
  branchChanges,
  countRefusal,
  EMPTY_DONE_KIND,
  emptyDoneReason,
  isBuildTask,
  lastDispatch,
  quietLoopRun,
  routeKey,
} from "./empty-done.ts";
import { topLevelQuick } from "./git-disk.ts";
import { gitDirsOf } from "./git-refs.ts";
import type { HeredocScanDirs } from "./heredoc-report.ts";
import { CATEGORIES, isCategory } from "./hold-fields.ts";
import {
  asRecorded,
  defaultProjectsDir,
  finishedRun,
  recordDetail,
} from "./item-detail.ts";
import type { CatchupReportOptions } from "./land.ts";
import {
  type AppendResult,
  appendEvent,
  type LedgerOptions,
  ledgerPath,
  readLedger,
} from "./ledger.ts";
import { ownChangedFiles } from "./merged-proof.ts";
import { createPaneReporter, type PaneReporter } from "./pane-report.ts";
import {
  isAbsolutePath,
  joinPath,
  normalizePath,
  type Platform,
} from "./paths.ts";
import {
  deniedMessage,
  findItem,
  folderKind,
  markReady,
  readPlan,
  TRY_CHECKED_KEY,
  updatePlan,
} from "./plan-store.ts";
import {
  copyState,
  newTestFaults,
  PROOF_ENV,
  ProofError,
  proofFault,
  proofFile,
  proofHelp,
  proofSummary,
  readProof,
  recordedProof,
  skippedFaults,
  staleProof,
} from "./proof.ts";
import {
  type ProofRecord,
  proofRecord,
  proofRecordOf,
  withProofRecord,
} from "./proof-record.ts";
import { withDue } from "./retro-record.ts";
import type { ServicesFleet } from "./services-fleet.ts";
import { doneFaults } from "./try-it-steps.ts";

export const REPORT_KIND = "ship.report";

/** The states a Commander can report. */
export const REPORT_STATES = [
  "working",
  "needs-decision",
  "unknown",
  "blocked",
  "paused",
  "done",
  "failed",
] as const;
export type ReportState = (typeof REPORT_STATES)[number];

/** Closes the open record that carries the same key. */
export const RESOLVED = "resolved";

/** The state a report was made in, as a page or a list shows it: `unknown` is stored as a marked question. */
export function shownState(data: Record<string, unknown> | undefined): string {
  if (data?.unknown === true) return "unknown";
  return typeof data?.state === "string" ? data.state : "";
}

/** The states that ask something: each is held as a decision when it carries options (`unknown` always does). */
export const ASKING_STATES: readonly string[] = ["needs-decision", "unknown"];

/** A decision, blocker or wait stays open until a `resolved` record with its key lands. */
export const KEYED_OPEN: readonly string[] = [
  "needs-decision",
  "unknown",
  "blocked",
  "paused",
];

export const MAX_LINE = 500;
export const KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;

export class ReportError extends Error {}

export interface ReportInput {
  state: string;
  line: string;
  key?: string;
  /** A needs-decision report's options (ticket 37a), and whether the answer may take several. */
  options?: DecisionOption[];
  multi?: boolean;
  /** An `unknown` report's named next step, for its "look further with" option (task P29.SS2.SH1.T1). */
  step?: string;
  /** A done report's proof file, from the isolated copy's top folder (task P29.SS2.SH1.T1). */
  proof?: string;
  /** What a needs-decision report is about (src/hold-levels.ts). */
  category?: string;
}

export interface ReportOptions extends LedgerOptions {
  /** The labels of the terminal this runs in, as src/plan-rights.ts takes them (tests). */
  callerLabels?: () => Promise<Readonly<Record<string, string>> | undefined>;
  /** Folder to resolve the spacedock from. Default: the current folder. */
  cwd?: string;
  /** Push the berth's branch to origin after the record lands (P8.SS1.SH1.T67). Default true. */
  push?: boolean;
  /** The landing a catch-up worker's report resumes (bug B37); tests pass stand-ins. */
  land?: CatchupReportOptions;
  /**
   * The Claude Code `projects` folder a finished report reads the agent's own transcript from, for the task's
   * detail (task P10.SS1.SH1.T84). Default: this machine's `~/.claude/projects`; `null` reads none.
   */
  transcripts?: string | null;
  /**
   * Where a `done` report looks for heredoc-written files (task P10.SS1.SH1.T148): the agent's
   * transcript folders. Default: this machine's Claude Code `projects` (or none when `transcripts`
   * is null) and Codex `sessions`; `null` skips the check.
   */
  heredocScan?: HeredocScanDirs | null;
  /**
   * The herdr pane reporter (task P20.SS3.SH1.T1). Default: made from this process's
   * environment, which sends nothing outside Herdr; `null` sends nothing.
   */
  pane?: PaneReporter | null;
  /** The fleet home a refused empty done report is counted in (task P10.SS1.SH1.T189). Default: this machine's. */
  fleetHome?: string;
  /** How a done report reaches the machines its new test files run on (task P32.SS1.SH2.T3); tests pass a stand-in. */
  fleet?: () => Promise<ServicesFleet>;
}

export interface ReportResult extends AppendResult {
  root: string;
  /** The task a finished report from its berth left ready for the owner's review. */
  ready?: string;
  /** Why the plan could not show the finished task as ready, when it could not. */
  planError?: string;
  /** The berth's branch pushed to origin by this report. */
  pushed?: string;
  /** Why the push to origin failed; the report itself still landed. */
  pushWarning?: string;
  /**
   * The landing this report took up (bug B37): `queued` (a catch-up worker's `done` put the Task
   * back on the landing queue and started it), `landed`, or `stuck` (it reported failed or blocked).
   */
  landing?: string;
  /** Why the landing could not be taken up; the report itself still landed. */
  landingWarning?: string;
  /** The default branch, when a `done` report's branch is already on it (task P30.SS1.SH1.T47). */
  onMain?: string;
  /** Heredoc-written files a `done` report found in the agent's transcript, one warning each (task P10.SS1.SH1.T148). */
  heredocWrites?: string[];
  /**
   * Try-it steps with neither a command nor a picture, on a Task added before that was asked (task P32.SS1.SH2.T2), and
   * the machines the new test files were not run on (task P32.SS1.SH2.T3).
   */
  tryItWarnings?: string[];
  /** The decisions held from this report, so the Decisions page shows them (task P10.SS1.SH1.T121). */
  held?: string[];
  /** The decision a `resolved` report closed. */
  closed?: string[];
  /** Why the report's decision could not be held or closed; the report itself still landed. */
  holdWarning?: string;
}

/** Check the input; throws {@link ReportError} naming what is wrong. */
export function validateReport(input: ReportInput): void {
  const { state, line, key } = input;
  if (
    state !== RESOLVED &&
    !(REPORT_STATES as readonly string[]).includes(state)
  )
    throw new ReportError(
      `unknown state "${state}"; expected one of ${[...REPORT_STATES, RESOLVED].join(", ")}`,
    );
  if (line.trim() === "") throw new ReportError("the status line is empty");
  if (/[\r\n]/.test(line))
    throw new ReportError("the status line must be a single line");
  if (line.length > MAX_LINE)
    throw new ReportError(
      `the status line is longer than ${MAX_LINE} characters`,
    );
  if (key !== undefined && !KEY_PATTERN.test(key))
    throw new ReportError(
      `invalid key "${key}"; use lower-case letters, digits, "." "_" "-", starting with a letter or digit, up to 64 characters`,
    );
  if (state === RESOLVED && key === undefined)
    throw new ReportError("resolved needs --key naming the record it closes");
  if (input.category !== undefined) {
    if (state !== "needs-decision")
      throw new ReportError(
        "a category goes only with a needs-decision report",
      );
    if (!isCategory(input.category))
      throw new ReportError(
        `unknown category "${input.category}"; expected one of ${CATEGORIES.join(", ")}`,
      );
  }
  if (input.options !== undefined) {
    if (state !== "needs-decision")
      throw new ReportError("options go only with a needs-decision report");
    const problem = optionsProblem(input.options);
    if (problem !== undefined) throw new ReportError(problem);
  }
  if (input.step !== undefined && state !== "unknown")
    throw new ReportError("--step goes only with an unknown report");
  if (input.proof !== undefined && state !== "done")
    throw new ReportError("--proof goes only with a done report");
}

function git(cwd: string, args: string[]): string | undefined {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.error || r.status !== 0) return undefined;
  return r.stdout.trim();
}

/**
 * Find the spacedock a berth belongs to. In a linked worktree the common git directory is
 * the spacedock's own `.git`, so its parent is the spacedock root; in the spacedock itself
 * the top level is the root.
 */
export function resolveSpacedock(
  cwd: string,
  platform: Platform = process.platform as Platform,
  home?: string,
): { root: string; berth: string | undefined } {
  const p = { platform, home };
  const start = normalizePath(cwd, p);
  const kind = folderKind(start);
  if (kind !== "folder")
    throw new ReportError(
      kind === "missing"
        ? `not a folder: ${cwd}`
        : deniedMessage(cwd, kind, platform),
    );
  const top =
    topLevelQuick(start) ?? git(start, ["rev-parse", "--show-toplevel"]);
  if (!top) throw new ReportError(`not inside a git repository: ${cwd}`);
  const common =
    gitDirsOf(top)?.commonDir ?? git(start, ["rev-parse", "--git-common-dir"]);
  if (!common) throw new ReportError("git did not report its common directory");
  const commonAbs = isAbsolutePath(common, p)
    ? normalizePath(common, p)
    : joinPath(p, normalizePath(top, p), common);
  const root = normalizePath(joinPath(p, commonAbs, ".."), p);
  const topN = normalizePath(top, p);
  const fold = (s: string) => (platform === "win32" ? s.toLowerCase() : s);
  const berth =
    fold(topN) === fold(root)
      ? undefined
      : (topN.replaceAll("\\", "/").split("/").pop() ?? undefined);
  return { root, berth };
}

/** A REA task cannot be reported done until its findings report exists (REA ticket 04). */
function requireReaReport(
  state: string,
  root: string,
  berth: string | undefined,
  o: ReportOptions,
): void {
  if (
    state !== "done" ||
    berth === undefined ||
    !berth.startsWith(BERTH_PREFIX) ||
    berth.length <= BERTH_PREFIX.length
  )
    return;
  const popts = {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
  const id = berth.slice(BERTH_PREFIX.length);
  let isRea = false;
  let isGrill = false;
  let findings: string | undefined;
  let specPathFile: string | undefined;
  try {
    const plan = readPlan(root, popts);
    const item = plan === undefined ? undefined : findItem(plan, id);
    isRea = item?.kind === "rea";
    findings = item?.findings;
    if (plan && item && isGrillTask(plan, item)) {
      isGrill = true;
      // An Assimilation's spec, or an ask's (src/ask.ts) in .scratch, never outside it.
      const m =
        /write\s+(docs\/assimilations\/[^\s)]+\/spec\.md|\.scratch\/(?!\S*\.\.)[^\s)]+\/spec\.md)/.exec(
          item.desc,
        );
      if (m) specPathFile = m[1];
    }
  } catch {
    return;
  }
  if (!isRea && !isGrill) return;
  const top = git(normalizePath(o.cwd ?? ".", popts), [
    "rev-parse",
    "--show-toplevel",
  ]);
  if (isGrill && specPathFile !== undefined) {
    if (!existsSync(joinPath(popts, top ?? root, specPathFile)))
      throw new ReportError(
        `${id} is a grilling Task: write the spec at ${specPathFile} before reporting done`,
      );
    return;
  }
  // A Scan writes its findings report at its own path (src/assimilation.ts).
  if (findings !== undefined) {
    if (!existsSync(joinPath(popts, top ?? root, findings)))
      throw new ReportError(
        `${id} is a Scan: write the findings report at ${findings} before reporting done`,
      );
    return;
  }
  const dir = joinPath(popts, top ?? root, REA_REPORT_DIR);
  let found = false;
  try {
    for (const d of readdirSync(dir))
      if (existsSync(joinPath(popts, dir, d, "report.md"))) found = true;
  } catch {
    // no folder yet: no report
  }
  if (!found)
    throw new ReportError(
      `${id} is a REA task: write the findings report at ${REA_REPORT_DIR}/<name>/report.md before reporting done`,
    );
}

/** The folder the agent works in: the berth's top folder, else the report's own folder. */
function workFolder(o: ReportOptions): string {
  const cwd = normalizePath(o.cwd ?? ".", {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  });
  try {
    return git(cwd, ["rev-parse", "--show-toplevel"]) ?? cwd;
  } catch {
    return cwd;
  }
}

/**
 * A build Task's done report is refused when its berth branch changes no file against its base, plan.json left out
 * (task P10.SS1.SH1.T189). The refusal is recorded in the ledger against the route and model of the Task's latest
 * dispatch, and counted in the fleet home, which turns that route off for build work until the owner turns it on.
 * A branch whose work is already on its base is not empty: resolves with that base (task P30.SS1.SH1.T47).
 */
async function refuseEmptyDone(
  root: string,
  berth: string | undefined,
  o: ReportOptions,
): Promise<string | undefined> {
  if (
    berth === undefined ||
    !berth.startsWith(BERTH_PREFIX) ||
    berth.length <= BERTH_PREFIX.length
  )
    return undefined;
  const task = berth.slice(BERTH_PREFIX.length);
  const records = readLedger(ledgerPath(root, o)).records;
  const dispatch = lastDispatch(records, task);
  const popts = { platform: o.platform, home: o.home };
  if (!isBuildTask(root, task, dispatch, popts)) return undefined;
  const changes = branchChanges(workFolder(o), root);
  if (changes === undefined) return undefined;
  const reason = emptyDoneReason(task, changes);
  if (reason === undefined) return undefined;
  if (alreadyOnBase(workFolder(o), task, changes.base, records)) {
    if (changes.uncommitted === 0) return changes.base;
    throw new ReportError(
      `${task}'s branch is already on ${changes.base}, but its isolated copy has ${changes.uncommitted} uncommitted change${changes.uncommitted === 1 ? "" : "s"}: commit or remove them, then report done again`,
    );
  }
  const d = dispatch?.data ?? {};
  const cls =
    typeof d.class === "string" && d.class !== "" ? d.class : undefined;
  const model =
    typeof d.model === "string" && d.model !== "" ? d.model : undefined;
  const route = cls === undefined ? undefined : routeKey(cls, model);
  const rec = await appendEvent(
    root,
    {
      kind: EMPTY_DONE_KIND,
      actor: berth,
      data: {
        task,
        state: "done",
        reason,
        base: changes.base,
        uncommitted: changes.uncommitted,
        ...(cls === undefined ? {} : { class: cls }),
        ...(model === undefined ? {} : { model }),
        ...(route === undefined ? {} : { route }),
        ...(typeof d.route === "string" ? { via: d.route } : {}),
      },
    },
    o,
  );
  let routeNote =
    " No dispatch record names its route, so no route was turned off.";
  if (cls !== undefined) {
    try {
      const { getFleetHome } = await import("./fleet-home.ts");
      const r = countRefusal(
        o.fleetHome ?? getFleetHome(),
        { class: cls, ...(model === undefined ? {} : { model }) },
        {
          task,
          spacedock: root.replaceAll("\\", "/").split("/").pop() ?? root,
          at: rec.record.ts,
        },
      );
      routeNote = ` The refusal is recorded against route ${r.key} (${r.refusals} so far), which gets no new build Task until the owner turns it back on.`;
    } catch (e) {
      routeNote = ` The refusal is in the ledger, but the route could not be turned off: ${(e as Error).message}`;
    }
  }
  throw new ReportError(`${reason}${routeNote}`);
}

/**
 * Whether a done report comes from a catch-up worker that only merged: its Task is accepted already and the branch is
 * the accepted commit with merges of the default branch, or its landing waits for it. Newer work needs its own proof.
 */
async function landsAlready(
  root: string,
  task: string,
  popts: { platform?: Platform; home?: string },
): Promise<boolean> {
  try {
    const plan = readPlan(root, popts);
    const accepted = plan?.items.find((i) => i.id === task)?.accepted;
    if (accepted !== undefined) {
      const head = branchHead(root, task);
      return (
        head === undefined ||
        newerThanAccepted(root, task, accepted, head) === undefined
      );
    }
    const { readLandQueue } = await import("./land.ts");
    return readLandQueue(root).some(
      (e) => e.task === task && e.state === "catching-up",
    );
  } catch {
    return false;
  }
}

/**
 * A build Task's done report carries the proof `fleetctl proof run` wrote (task P29.SS2.SH1.T1). Resolves with what
 * the ledger keeps of it. A scout, REA or grilling Task needs none, nor does a catch-up worker, whose Task was
 * accepted on its proof before and whose landing runs the merged tree's own check.
 */
async function requireProof(
  input: ReportInput,
  root: string,
  berth: string | undefined,
  o: ReportOptions,
  warn: (line: string) => void,
): Promise<Record<string, unknown> | undefined> {
  if (input.state !== "done") return undefined;
  const task = berth?.startsWith(BERTH_PREFIX)
    ? berth.slice(BERTH_PREFIX.length)
    : "";
  if (task === "") {
    if (input.proof !== undefined)
      throw new ReportError(
        "--proof goes with a report from a Task's isolated copy",
      );
    return undefined;
  }
  const popts = {
    platform: o.platform ?? (process.platform as Platform),
    home: o.home,
  };
  if (input.proof === undefined) {
    const records = readLedger(ledgerPath(root, o)).records;
    if (!isBuildTask(root, task, lastDispatch(records, task), popts))
      return undefined;
    if (quietLoopRun(root, task, records, input.line)) return undefined;
    if (await landsAlready(root, task, popts)) return undefined;
    throw new ReportError(
      `${task} is a build Task and this done report has no proof: ${proofHelp(task)}. If you cannot establish that it works, run fleetctl report unknown "<what>" --key <slug>`,
    );
  }
  const top = workFolder(o);
  const file = joinPath(popts, top, proofFile(task));
  const same = (p: string) => normalizePath(p, popts) === file;
  if (
    isAbsolutePath(input.proof, popts)
      ? !same(input.proof)
      : !same(joinPath(popts, top, input.proof))
  )
    throw new ReportError(
      `the proof of ${task} is ${proofFile(task)}, not ${input.proof}: ${proofHelp(task)}`,
    );
  try {
    const p = readProof(file, task);
    const plan = readPlan(root, popts);
    const item = plan?.items.find((i) => i.id === task);
    const fault =
      proofFault(
        p,
        item ?? "",
        recordedProof(readLedger(ledgerPath(root, o)).records, task),
      ) ?? staleProof(p.proof, copyState(top));
    if (fault !== undefined)
      throw new ProofError(`${fault}: ${proofHelp(task)}`);
    // No test that never failed (task P32.SS1.SH2.T53); the try by another agent is the accept's to ask for.
    const { underRules } = await import("./task-tried.ts");
    if (underRules(readLedger(ledgerPath(root, o)).records, plan, task)) {
      const hollow =
        p.proof.new_tests === undefined
          ? [
              `the proof does not say how the new tests end without the work: ${proofHelp(task)}`,
            ]
          : newTestFaults(p.proof.new_tests);
      if (hollow.length > 0) throw new ProofError(hollow.join("\n"));
    }
    const steps = item === undefined ? [] : doneFaults(item, p.proof, top);
    if (item?.detail?.[TRY_CHECKED_KEY] === undefined)
      for (const l of steps)
        warn(`${l} (not refused: ${task} was added before this was asked)`);
    else if (steps.length > 0) throw new ProofError(steps.join("\n"));
    return proofSummary(p);
  } catch (e) {
    if (e instanceof ProofError) throw new ReportError(e.message);
    throw e;
  }
}

/**
 * `done` and `paused` are refused while the Task has a message its agent was not given (task P30.SS1.SH1.T83). The
 * refusal is how it is given: it holds the messages in full, so the next report goes through.
 */
async function refuseUnread(
  state: string,
  root: string,
  berth: string | undefined,
  o: ReportOptions,
): Promise<void> {
  if (state !== "done" && state !== "paused") return;
  if (!berth?.startsWith(BERTH_PREFIX) || berth === BERTH_PREFIX) return;
  const task = berth.slice(BERTH_PREFIX.length);
  const { giveUnread, InboxError } = await import("./inbox.ts");
  let text: string;
  try {
    ({ text } = await giveUnread(root, task, "report", {
      ...o,
      doubtful: true,
    }));
  } catch (e) {
    if (!(e instanceof InboxError)) throw e;
    throw new ReportError(
      `${state} is refused: a message for the task cannot be read (${e.message}); report blocked so the supervisor sends it again`,
    );
  }
  if (text !== "")
    throw new ReportError(
      `${state} is refused: the task has messages you had not read.\n${text}\nReport again once you have acted on them.`,
    );
}

/**
 * The Target of the Fighter that runs this, undefined for its Commander: both work in one berth, so only the terminal
 * tells them apart. A Fighter's question goes to its Commander (task P28.SS5.SH1.T1).
 */
async function fighterTarget(
  berth: string | undefined,
  o: ReportOptions,
): Promise<string | undefined> {
  if (!berth?.startsWith(BERTH_PREFIX)) return undefined;
  const { planHolder } = await import("./plan-rights.ts");
  const h = await planHolder(o);
  const task = berth.slice(BERTH_PREFIX.length).toLowerCase();
  return h?.rank === "fighter" && h.item?.toLowerCase().startsWith(`${task}.`)
    ? h.item
    : undefined;
}

/**
 * A finished agent's report owes a retro (task P29.SS3.SH1.T2): said on its Task in the plan, which travels to the
 * machine that accepts. A Fighter's report is none of its own: its work is in its Task's retro. A loop's run that found
 * nothing has nothing to look back on. The mark never stops a report.
 */
async function markRetroDue(
  state: string,
  root: string,
  berth: string | undefined,
  at: string,
  data: Record<string, unknown>,
  o: ReportOptions,
): Promise<void> {
  if (
    (state !== "done" && state !== "failed") ||
    berth?.startsWith(BERTH_PREFIX) !== true ||
    process.env.FLEETCTL_NO_RETRO === "1"
  )
    return;
  const task = berth.slice(BERTH_PREFIX.length);
  try {
    if ((await fighterTarget(berth, o)) !== undefined) return;
    const { records } = readLedger(ledgerPath(root, o));
    if (quietLoopRun(root, task, records, String(data.line ?? ""))) return;
    const popts = { platform: o.platform, home: o.home };
    await updatePlan(root, popts, (current) => {
      const item = current?.items.find(
        (i) => i.id === task && i.level === "task",
      );
      if (current === undefined || item === undefined)
        return { plan: undefined, result: undefined };
      const next = withDue(item, {
        report: at,
        commit: typeof data.sha === "string" ? data.sha : "",
        state,
      });
      return {
        plan: {
          ...current,
          items: current.items.map((i) => (i.id === task ? next : i)),
        },
        result: undefined,
      };
    });
  } catch {
    // the report stands without the mark
  }
}

/**
 * A done report's proof, put on its Task in the plan (task P29.SS2.SH1.T2): the ledger stays on this machine, and the
 * accept may be made on another. A Task that needs no proof is marked so too, since the record of what kind of run it
 * was is in this ledger alone; that never takes the place of a proof. The mark never stops a report.
 */
async function markProof(
  root: string,
  berth: string | undefined,
  at: string,
  data: Record<string, unknown>,
  o: ReportOptions,
): Promise<void> {
  if (data.state !== "done" || berth?.startsWith(BERTH_PREFIX) !== true) return;
  const task = berth.slice(BERTH_PREFIX.length);
  const popts = { platform: o.platform, home: o.home };
  try {
    let record: ProofRecord;
    if (data.proof !== undefined) {
      const file = joinPath(
        { ...popts, platform: o.platform ?? (process.platform as Platform) },
        workFolder(o),
        proofFile(task),
      );
      const p = readProof(file, task);
      // Written again since the report took it: then it is not the one that was reported.
      if (p.sha256 !== (data.proof as { sha256?: unknown }).sha256) return;
      record = proofRecord(p, at);
    } else {
      if ((await fighterTarget(berth, o)) !== undefined) return;
      const { records } = readLedger(ledgerPath(root, o));
      const quiet = quietLoopRun(root, task, records, String(data.line ?? ""));
      // A catch-up worker's: the proof its Task was accepted on stands.
      if (!quiet && isBuildTask(root, task, lastDispatch(records, task), popts))
        return;
      record = {
        at,
        commit: typeof data.sha === "string" ? data.sha : "",
        none: quiet ? "quiet" : "not-build",
      };
    }
    await updatePlan(root, popts, (current) => {
      const item = current?.items.find(
        (i) => i.id === task && i.level === "task",
      );
      if (
        current === undefined ||
        item === undefined ||
        (record.none !== undefined && proofRecordOf(item)?.sha256 !== undefined)
      )
        return { plan: undefined, result: undefined };
      const next = withProofRecord(item, record);
      return {
        plan: {
          ...current,
          items: current.items.map((i) => (i.id === task ? next : i)),
        },
        result: undefined,
      };
    });
  } catch {
    // the report stands without the mark
  }
}

/**
 * A Task's done report runs its branch's new and changed test files on every machine that is on, and is refused when
 * one fails (task P32.SS1.SH2.T3). Resolves with what the ledger keeps of it.
 */
async function requireNewTests(
  state: string,
  berth: string | undefined,
  o: ReportOptions,
  warn: (line: string) => void,
  proved: boolean,
): Promise<Record<string, unknown> | undefined> {
  if (state !== "done" || berth?.startsWith(BERTH_PREFIX) !== true)
    return undefined;
  const { newTestsEverywhere, ranOn } = await import(
    "./new-tests-everywhere.ts"
  );
  const r = await newTestsEverywhere(workFolder(o), {
    open: o.fleet,
    push: o.push,
    again: true,
  });
  if (r?.refusal !== undefined)
    throw new ReportError(`done is refused: ${r.refusal}`);
  // A new test skipped here is done only once another machine has run it (task P32.SS1.SH2.T54).
  if (proved) {
    const task = berth.slice(BERTH_PREFIX.length);
    const top = workFolder(o);
    const { proof } = readProof(
      joinPath(
        { platform: o.platform ?? (process.platform as Platform) },
        top,
        proofFile(task),
      ),
      task,
    );
    const skipped = skippedFaults(proof.new_tests ?? [], ranOn(top, r));
    if (skipped.length > 0)
      throw new ReportError(
        [
          `done is refused: ${skipped[0]}`,
          ...skipped.slice(1),
          ...(r?.lines ?? []),
        ].join("\n"),
      );
  }
  if (r === undefined) return undefined;
  for (const l of r.lines) warn(`new test files: ${l}`);
  return { files: r.files.length, passed: r.passed, skipped: r.lines };
}

/** Validate, resolve the spacedock from `cwd` and append exactly one ledger record. */
export async function report(
  input: ReportInput,
  o: ReportOptions = {},
): Promise<ReportResult> {
  validateReport(input);
  const { root, berth } = resolveSpacedock(o.cwd ?? ".", o.platform, o.home);
  if (
    berth !== undefined &&
    process.env[PROOF_ENV]?.replaceAll("\\", "/").split("/").pop() === berth
  )
    throw new ReportError("a proof's own command cannot report");
  // Stored as the question it is, with a mark: a machine on an older version counts it as open too.
  const data: Record<string, unknown> = {
    state: input.state === "unknown" ? "needs-decision" : input.state,
    line: input.line,
    ...(input.state === "unknown" ? { unknown: true } : {}),
  };
  if (input.key !== undefined) data.key = input.key;
  const options =
    input.state === "unknown" ? unknownOptions(input.step) : input.options;
  if (options !== undefined) {
    data.options = options;
    data.multi = input.multi === true;
    if (input.category !== undefined) data.category = input.category;
    const target = await fighterTarget(berth, o);
    if (target !== undefined) data.target = target;
  }
  // The commit the berth is at (task P30.SS1.SH1.T67): what "merged" is later held to (src/merged-proof.ts).
  if (berth?.startsWith(BERTH_PREFIX) === true) {
    const at = git(
      normalizePath(o.cwd ?? ".", {
        platform: o.platform ?? (process.platform as Platform),
        home: o.home,
      }),
      ["rev-parse", "--verify", "--quiet", "HEAD"],
    );
    if (at !== undefined && /^[0-9a-f]{40,64}$/.test(at.trim())) {
      data.sha = at.trim();
      // How many files the branch's own commits change (no merges, against origin's default branch fetched
      // now, plan.json left out): a report from a branch with none is no sign of work. Left out when origin
      // cannot be reached: this machine cannot know, and the commit alone is recorded.
      try {
        const c = ownChangedFiles(workFolder(o));
        if (c !== undefined) data.changed = c;
      } catch {
        // the default branch cannot be found: the commit alone is recorded
      }
    }
  }
  if (input.state === RESOLVED) data.status = "resolved";
  else if (input.key !== undefined && KEYED_OPEN.includes(input.state))
    data.status = "open";
  await refuseUnread(input.state, root, berth, o);
  requireReaReport(input.state, root, berth, o);
  const onMain =
    input.state === "done" ? await refuseEmptyDone(root, berth, o) : undefined;
  const tryItWarnings: string[] = [];
  const proof = await requireProof(input, root, berth, o, (l) =>
    tryItWarnings.push(l),
  );
  if (proof !== undefined) data.proof = proof;
  const newTests = await requireNewTests(
    input.state,
    berth,
    o,
    (l) => tryItWarnings.push(l),
    proof !== undefined,
  );
  if (newTests !== undefined) data.new_tests = newTests;
  const res = await appendEvent(
    root,
    { kind: REPORT_KIND, actor: berth, data },
    o,
  );
  await markRetroDue(input.state, root, berth, res.record.ts, data, o);
  await markProof(root, berth, res.record.ts, data, o);
  // Herdr's pane gets the mapped state and the line as its message, when inside Herdr and
  // the installed herdr has the command (task P20.SS3.SH1.T1). Never fails the report.
  const pane = o.pane === undefined ? createPaneReporter(process.env) : o.pane;
  if (pane !== null) await pane.report(input.state, input.line);
  // A needs-decision report with options is a decision on the Decisions page, held now on this machine the way
  // `fleetctl hold` holds one; a `resolved` report closes the decision it raised (task P10.SS1.SH1.T121).
  const decision: Pick<ReportResult, "held" | "closed" | "holdWarning"> = {};
  if (
    (ASKING_STATES.includes(input.state) && options !== undefined) ||
    input.state === RESOLVED
  ) {
    try {
      const { holdReportedDecisions } = await import("./reported-decisions.ts");
      const r = await holdReportedDecisions(root, {
        platform: o.platform,
        home: o.home,
        mirrorDir: o.mirrorDir,
      });
      if (r.held.length > 0) decision.held = r.held;
      if (r.closed.length > 0) decision.closed = r.closed;
    } catch (e) {
      decision.holdWarning = `the decision was not held: ${(e as Error).message}`;
    }
  }
  const berthTask =
    berth !== undefined &&
    berth.startsWith(BERTH_PREFIX) &&
    berth.length > BERTH_PREFIX.length
      ? berth.slice(BERTH_PREFIX.length)
      : undefined;
  // Every report from a berth pushes its branch to origin, so no work lives only on this
  // machine (P8.SS1.SH1.T67). A failed push is a warning; the record has already landed.
  const pushed: Pick<
    ReportResult,
    | "pushed"
    | "pushWarning"
    | "landing"
    | "landingWarning"
    | "onMain"
    | "held"
    | "closed"
    | "holdWarning"
    | "heredocWrites"
    | "tryItWarnings"
  > = {
    ...decision,
    ...(onMain === undefined ? {} : { onMain }),
    ...(tryItWarnings.length === 0 ? {} : { tryItWarnings }),
  };
  if (berthTask !== undefined && o.push !== false) {
    try {
      const top = git(
        normalizePath(o.cwd ?? ".", {
          platform: o.platform ?? (process.platform as Platform),
          home: o.home,
        }),
        ["rev-parse", "--show-toplevel"],
      );
      if (top !== undefined) {
        const p = await pushBerthOnReport(top, berthTask);
        if (p.pushed !== undefined) {
          pushed.pushed = p.pushed;
          await appendEvent(
            root,
            {
              kind: "berth.push",
              actor: berth,
              data: {
                task: berthTask,
                branch: p.pushed,
                sha: git(top, ["rev-parse", "HEAD"]) ?? "",
                by: "report",
              },
            },
            o,
          );
        }
        if (p.warning !== undefined) pushed.pushWarning = p.warning;
      }
    } catch (e) {
      pushed.pushWarning = `could not push to origin: ${(e as Error).message}`;
    }
  }
  // The edit check (task P10.SS1.SH1.T148): a finished berth with no enforced guard hook has its
  // transcript read for files written through a heredoc. Flags, never fails the report.
  if (input.state === "done" && berthTask !== undefined) {
    try {
      const { scanBerthForHeredocWrites, HEREDOC_FLAGGED_EVENT } = await import(
        "./heredoc-report.ts"
      );
      const dirs: HeredocScanDirs | null =
        o.heredocScan !== undefined
          ? o.heredocScan
          : {
              ...(o.transcripts === null
                ? {}
                : { claudeProjects: o.transcripts ?? defaultProjectsDir() }),
              ...(o.transcripts === null
                ? {}
                : { codexSessions: join(homedir(), ".codex", "sessions") }),
            };
      const flags =
        dirs === null ? [] : scanBerthForHeredocWrites(workFolder(o), dirs);
      if (flags.length > 0) {
        pushed.heredocWrites = flags.map(
          (f) =>
            `the edit rule (no file written through a shell heredoc): ${f.reason}: ${f.command.replace(/\s+/g, " ")} (${f.source})`,
        );
        await appendEvent(
          root,
          {
            kind: HEREDOC_FLAGGED_EVENT,
            actor: berth,
            data: {
              task: berthTask,
              count: flags.length,
              flags: flags.slice(0, 5),
            },
          },
          o,
        );
      }
    } catch {
      // the check is a flag on the report, not a reason to fail it
    }
  }
  // A catch-up worker's done, failed or blocked is taken up by the landing queue now, not at the
  // watcher's next look (bug B37). Never fails the report.
  if (
    berthTask !== undefined &&
    (input.state === "done" ||
      input.state === "failed" ||
      input.state === "blocked")
  ) {
    try {
      const { catchupReported, landingOnMain } = await import("./land.ts");
      const state = await (onMain === undefined
        ? catchupReported
        : landingOnMain)(root, berthTask, {
        platform: o.platform,
        home: o.home,
        ...o.land,
      });
      if (state !== undefined) pushed.landing = state;
    } catch (e) {
      pushed.landingWarning = `the landing was not resumed: ${(e as Error).message}`;
    }
  }
  // A finished report from a task's berth leaves the task ready for the owner's review. It
  // never sets done: only the owner's acceptance leads there.
  const task = input.state === "done" ? berthTask : undefined;
  if (task === undefined) return { ...res, root, ...pushed };
  const popts = { platform: o.platform, home: o.home };
  try {
    if (readPlan(root, popts) === undefined) return { ...res, root, ...pushed };
    const marked = await markReady(root, task, popts);
    // The run's finish, tokens, models, tools and tests, recorded now (task P10.SS1.SH1.T84). Never fails the report.
    try {
      await recordDetail(
        root,
        task,
        asRecorded(
          finishedRun(
            res.record,
            o.transcripts === null
              ? undefined
              : {
                  dir: o.transcripts ?? defaultProjectsDir(),
                  folder: workFolder(o),
                },
            readLedger(ledgerPath(root, o)).records,
          ),
        ),
        popts,
      );
    } catch {
      // the detail is a record of the run, not a reason to fail the report
    }
    return marked.item.status === "review"
      ? { ...res, root, ...pushed, ready: task }
      : { ...res, root, ...pushed };
  } catch (e) {
    return { ...res, root, ...pushed, planError: (e as Error).message };
  }
}
