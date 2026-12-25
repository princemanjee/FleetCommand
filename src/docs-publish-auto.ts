// The docs update can publish itself (task P10.SS1.SH1.T153), when `[docs] auto_publish = true` in
// `.fleet/ops.toml`. Then, when a merge to the default branch changes the manuals' sources, the publish
// (`bun run pages:publish`, built where Docker answers: src/docs-publish-run.ts) starts at once, in the
// background, with no decision opened. The Ship's Log (the ledger) gets one `docs.publish` line carrying the
// commit; the First Mate is woken only when the publish fails (`docs.publish_failed`, once).
//
// One publish per merge: a merge while one runs does not start a second; it sets a queued mark once, and
// the running job publishes the tip again when it finishes (only if the manuals changed since). A failed
// commit is not retried until the branch moves, so a broken publish wakes once, not on every look.
//
// Absent or `false`, the owner is asked (src/docs-publish.ts): automatic publishing is not approved by
// default (task P10.SS1.SH1.T228).
import { spawn } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { loadCharter } from "./charter.ts";
import {
  closeDocsQuestions,
  DOCS_SOURCE,
  type DocsSyncResult,
  LATER_OPTION,
  openDocsQuestion,
  PUBLISH_OPTION,
  pendingDocsChanges,
  publishesDocs,
  publishTip,
  raisesDocsDecision,
  syncDocsDecision,
  writePublished,
} from "./docs-publish.ts";
import {
  type PublishOutcome,
  type PublishPlace,
  type PushHere,
  publishPlaces,
  publishWhereDockerAnswers,
  pushStagedHere,
} from "./docs-publish-run.ts";
import { appendEvent } from "./ledger.ts";
import { ADMIRAL, say } from "./mailbox.ts";
import { type PlanOptions, readPlan } from "./plan-store.ts";
import { temporaryFolder } from "./proof-source.ts";
import { selfCommand } from "./self-command.ts";

/** The Ship's Log line for a docs update that published. */
export const DOCS_PUBLISH_EVENT = "docs.publish";
/** The record that wakes the First Mate: a publish that failed (src/wake-queue.ts). */
export const DOCS_PUBLISH_FAILED_EVENT = "docs.publish_failed";

/** A publish marked running for longer than this is taken to be dead (its machine rebooted). */
const STALE_MS = 3 * 60 * 60 * 1000;

export interface AutoState {
  state: "running" | "failed";
  /** The commit being published, or the one that failed. */
  commit: string;
  pid?: number;
  at: string;
  /** A merge came while this publish ran: publish again afterwards. */
  queued?: boolean;
}

/** Whether a merge that changes the manuals publishes without asking: the charter's `[docs] auto_publish`. */
export function autoPublishOn(root: string, o: PlanOptions = {}): boolean {
  try {
    return loadCharter(root, o).charter.docs?.auto_publish ?? false;
  } catch {
    return false; // no readable charter: ask, as before
  }
}

export function autoStatePath(root: string): string {
  return join(root, ".fleet", "pages", "auto-publish.json");
}

export function readAutoState(root: string): AutoState | undefined {
  try {
    const v = JSON.parse(readFileSync(autoStatePath(root), "utf8"));
    return typeof v?.commit === "string" &&
      (v.state === "running" || v.state === "failed")
      ? v
      : undefined;
  } catch {
    return undefined;
  }
}

function writeAutoState(root: string, s: AutoState): void {
  mkdirSync(join(root, ".fleet", "pages"), { recursive: true });
  writeFileSync(autoStatePath(root), `${JSON.stringify(s, null, 2)}\n`);
}

function clearAutoState(root: string): void {
  rmSync(autoStatePath(root), { force: true });
}

function alive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Starts the background publish job; returns its process id when known. */
export type AutoStarter = (root: string, commit: string) => number | undefined;

/** This same fleetctl as `fleetctl hold auto-publish-docs --commit <sha>`, output to `.fleet/pages/publish.log`. */
export const spawnAutoPublish: AutoStarter = (root, commit) => {
  const dir = join(root, ".fleet", "pages");
  mkdirSync(dir, { recursive: true });
  const fd = openSync(join(dir, "publish.log"), "w");
  try {
    const [program, ...lead] = selfCommand();
    const child = spawn(
      program as string,
      [
        ...lead,
        "hold",
        "auto-publish-docs",
        "--root",
        root,
        "--commit",
        commit,
      ],
      {
        cwd: root,
        detached: true,
        windowsHide: true,
        stdio: ["ignore", fd, fd],
      },
    );
    child.on("error", () => {});
    child.unref();
    return child.pid;
  } finally {
    closeSync(fd);
  }
};

export interface AutoResult {
  outcome: "started" | "queued" | "running" | "failed-before" | "none";
  commit?: string;
}

export type SyncOptions = PlanOptions & {
  start?: string;
  /** Whether this machine publishes; by default raisesDocsDecision(). Tests pass it. */
  raises?: boolean;
  /** Whether this is a Linux test container; by default isFleetContainer(). Tests pass it. */
  container?: boolean;
  /** Starts the publish job (tests); the detached `fleetctl hold auto-publish-docs` by default. */
  autoStart?: AutoStarter;
};

async function recordFailure(
  root: string,
  commit: string,
  line: string,
  o: PlanOptions,
): Promise<void> {
  await appendEvent(
    root,
    {
      kind: DOCS_PUBLISH_FAILED_EVENT,
      actor: "fleetctl",
      data: { state: "failed", line, commit },
    },
    o,
  );
}

// The owner's answer holds until the owner changes it (task P30.SS2.SH5.T6). Until then each answer covered
// only the changes listed at that moment, so the next manuals merge asked the same question again (four
// times on 25 Dec). "Publish" now publishes later changes with no question, "Not now" leaves them counted.
/** In the outcome of a publish a stop held back, so it is not read as a failure of that commit. */
const STOPPED_MARK = "Not published:";
export const UNSETTLED_LINE =
  "Not published: the owner answered in words; nothing is published until fleetctl hold docs-answer says what they mean.";
export const STANDING_ANSWERS = ["publish", "not-now", "ask"] as const;
export type StandingAnswer = (typeof STANDING_ANSWERS)[number];

/** Where `fleetctl hold docs-answer` keeps a change to the standing answer. */
function standingPath(root: string): string {
  return join(root, ".fleet", "pages", "standing-answer.json");
}

/**
 * The owner's standing answer: the latest of the owner's own answers to the docs question and a later
 * `fleetctl hold docs-answer`. An answer the First Mate recorded counts only when `hold answer` quoted the
 * owner's words; a proof window's counts only on a throwaway repository in the temporary folder, as its
 * answering does. An answer in words only is `unsettled`: nothing is published or asked until the First Mate,
 * woken with the words (src/answer-wakes.ts), sets what they mean with `fleetctl hold docs-answer`. `id` names
 * the decision the answer was given on, absent when `docs-answer` set it.
 */
function latestStanding(
  root: string,
  o: PlanOptions,
): { answer: StandingAnswer | "unsettled"; at: string; id?: string } {
  let found: ReturnType<typeof latestStanding> = { answer: "ask", at: "" };
  for (const i of readPlan(root, o)?.items ?? []) {
    const a = i.hold?.answer;
    if (i.hold?.source?.startsWith(DOCS_SOURCE) !== true) continue;
    const owners =
      a?.by === "fleet-admiral" ||
      a?.quoted === true ||
      (a?.by === "proof" && temporaryFolder(root));
    if (a === undefined || !owners || a.at < found.at) continue;
    const answer = a.chosen?.includes(PUBLISH_OPTION)
      ? "publish"
      : a.chosen?.includes(LATER_OPTION)
        ? "not-now"
        : "unsettled";
    found = { answer, at: a.at, id: i.id };
  }
  try {
    const v = JSON.parse(readFileSync(standingPath(root), "utf8"));
    if (STANDING_ANSWERS.includes(v?.answer) && String(v.at) >= found.at)
      return { answer: v.answer, at: v.at };
  } catch {
    // never changed by hand
  }
  return found;
}

export function standingAnswer(
  root: string,
  o: PlanOptions = {},
): StandingAnswer | "unsettled" | "deferred" {
  // A question put off stops publishing until it is answered.
  const deferred = readPlan(root, o)?.items.some(
    (i) =>
      i.hold?.source?.startsWith(DOCS_SOURCE) === true &&
      i.hold.state === "deferred",
  );
  return deferred ? "deferred" : latestStanding(root, o).answer;
}

/**
 * Why nothing may be published now, or undefined: the question is deferred, the owner's answer is in words
 * only, or it is "Not now" (which `[docs] auto_publish` overrides, as before).
 */
export function publishStopped(
  root: string,
  o: PlanOptions = {},
): string | undefined {
  const s = standingAnswer(root, o);
  if (s === "unsettled") return UNSETTLED_LINE;
  if (s === "deferred") return `${STOPPED_MARK} the question is deferred.`;
  if (s === "not-now" && !autoPublishOn(root, o))
    return `${STOPPED_MARK} the standing answer is Not now.`;
  return undefined;
}

/**
 * The push from this machine of what another one built, asked again right before it: a stop given during the
 * build publishes nothing. A machine that builds and pushes by itself cannot be asked.
 */
export function guardedPush(
  root: string,
  push: PushHere,
  o: PlanOptions = {},
): PushHere {
  return async (staged) => {
    const why = publishStopped(root, o);
    return why === undefined ? push(staged) : { code: 1, output: why };
  };
}

const HELD_MEANS = {
  publish: `"${PUBLISH_OPTION}": later manuals changes publish with no question`,
  "not-now": `"${LATER_OPTION}": nothing is published or asked`,
  unsettled: "words only: nothing is published until you set what they mean",
  ask: "",
};

/**
 * The first look after the upgrade says once in the First Mate chat which older answer now holds: it starts to
 * act without anyone answering again.
 */
async function tellStandingOnce(root: string, o: PlanOptions): Promise<void> {
  const mark = join(root, ".fleet", "pages", "standing-told.json");
  if (existsSync(mark) || readPlan(root, o) === undefined) return;
  const s = latestStanding(root, o);
  if (s.id !== undefined && s.answer !== "ask")
    await say(
      root,
      "first-mate",
      ADMIRAL,
      `Docs update: the owner's answer of ${s.at.slice(0, 10)} (${s.id}) now holds. ${HELD_MEANS[s.answer]}. To change it: fleetctl hold docs-answer publish|not-now|ask.`,
      { ...o, input: `docs-standing-${s.id}` },
    );
  mkdirSync(join(root, ".fleet", "pages"), { recursive: true });
  writeFileSync(mark, `${JSON.stringify({ at: s.at })}\n`);
}

/** Change the standing answer; "not-now" also closes the question when one is open. */
export async function setStandingAnswer(
  root: string,
  answer: StandingAnswer,
  o: PlanOptions = {},
): Promise<void> {
  mkdirSync(join(root, ".fleet", "pages"), { recursive: true });
  const at = (o.planNow?.() ?? new Date()).toISOString();
  writeFileSync(standingPath(root), `${JSON.stringify({ answer, at })}\n`);
  if (answer === "not-now")
    await closeDocsQuestions(
      root,
      o,
      "the standing answer was changed to Not now",
    );
}

/**
 * The publish an answered question started (src/docs-publish-run.ts) keeps its state on that decision:
 * one still running, or one that failed at this very commit, means no second publish now.
 */
function answeredPublish(
  root: string,
  tip: string,
  o: PlanOptions,
): "running" | "failed-before" | undefined {
  for (const i of readPlan(root, o)?.items ?? []) {
    const p = i.hold?.publish;
    if (i.hold?.source?.startsWith(DOCS_SOURCE) !== true || !p) continue;
    if (p.state === "running" && Date.now() - Date.parse(p.at) < STALE_MS)
      return "running";
    if (
      p.state === "failed" &&
      p.commit === tip &&
      !p.line.includes(STOPPED_MARK)
    )
      return "failed-before";
  }
  return undefined;
}

/**
 * Keep the docs update true to the default branch after a merge (or a look at the plan): with
 * `[docs] auto_publish` on or the owner's standing "Publish", start the publish; after "Not now", ask
 * nothing; with no answer of the owner's, keep the one decision.
 */
export async function syncDocs(
  root: string,
  o: SyncOptions = {},
): Promise<DocsSyncResult | AutoResult> {
  // Only the plan home publishes (tasks P10.SS1.SH1.T157, T175); other machines and containers take the decision path,
  // which does nothing there (or closes a container's own).
  if (!publishesDocs(root) || !(o.raises ?? raisesDocsDecision()))
    return syncDocsDecision(root, o);
  await tellStandingOnce(root, o);
  const standing = standingAnswer(root, o);
  const auto = autoPublishOn(root, o);
  if (!auto && standing === "ask") return syncDocsDecision(root, o);
  // Words not settled yet stop every publish; after "Not now" nothing is asked. A question already open
  // is still kept up to date.
  if (publishStopped(root, o) !== undefined) {
    const plan = readPlan(root, o);
    return plan !== undefined && openDocsQuestion(plan) !== undefined
      ? syncDocsDecision(root, o)
      : { outcome: "none" };
  }
  const pending = pendingDocsChanges(root, o);
  if (pending === undefined) return { outcome: "none" };
  const { tip } = pending;
  const at = (o.planNow?.() ?? new Date()).toISOString();
  const st = readAutoState(root);
  if (st?.state === "running") {
    const fresh = Date.now() - Date.parse(st.at) < STALE_MS;
    if (fresh && alive(st.pid)) {
      // One publish at a time; a merge that came after it started queues one more, once.
      if (st.commit === tip) return { outcome: "running", commit: tip };
      if (st.queued !== true) writeAutoState(root, { ...st, queued: true });
      return { outcome: "queued", commit: tip };
    }
  }
  const answered = answeredPublish(root, tip, o);
  if (answered !== undefined) return { outcome: answered, commit: tip };
  // A failed commit already woke the First Mate; it is tried again only when the branch has moved.
  if (st?.state === "failed" && st.commit === tip)
    return { outcome: "failed-before", commit: tip };
  writeAutoState(root, { state: "running", commit: tip, pid: process.pid, at });
  try {
    const pid = (o.autoStart ?? spawnAutoPublish)(root, tip);
    writeAutoState(root, {
      state: "running",
      commit: tip,
      ...(pid === undefined ? {} : { pid }),
      at,
    });
  } catch (e) {
    writeAutoState(root, { state: "failed", commit: tip, at });
    await recordFailure(
      root,
      tip,
      `docs update not published (${tip.slice(0, 7)}): the publish could not start: ${e instanceof Error ? e.message : String(e)}`,
      o,
    );
  }
  return { outcome: "started", commit: tip };
}

export interface AutoRunDeps extends PlanOptions {
  places?: { places: PublishPlace[]; skipped: string[] };
  pushHere?: PushHere;
  note?: (l: string) => void;
  now?: () => Date;
}

/**
 * The background job: publish `commit` where Docker answers, write one line on the Ship's Log (the commit
 * and where it was built), or wake the First Mate once if it failed. A merge that queued while it ran
 * gets its own publish afterwards (only when the manuals changed since); never more than one at a time.
 */
export async function runAutoPublish(
  root: string,
  commit: string,
  o: AutoRunDeps = {},
): Promise<PublishOutcome> {
  const now = () => o.now?.() ?? new Date();
  let current = commit;
  for (;;) {
    const why = publishStopped(root, o);
    if (why !== undefined) {
      clearAutoState(root);
      return {
        ok: false,
        status: {
          state: "failed",
          line: why,
          at: now().toISOString(),
          commit: current,
        },
      };
    }
    const prior = readAutoState(root);
    writeAutoState(root, {
      state: "running",
      commit: current,
      pid: process.pid,
      at: now().toISOString(),
      ...(prior?.queued === true ? { queued: true } : {}),
    });
    const { places, skipped } = o.places ?? publishPlaces(root);
    const r = await publishWhereDockerAnswers(places, current, {
      skipped,
      now,
      pushHere: guardedPush(root, o.pushHere ?? pushStagedHere(root), o),
      ...(o.note === undefined ? {} : { note: o.note }),
    });
    if (!r.ok && publishStopped(root, o) !== undefined) {
      // Stopped, not failed: nothing to report, and the same commit publishes once that is lifted.
      clearAutoState(root);
      return r;
    }
    if (!r.ok) {
      writeAutoState(root, {
        state: "failed",
        commit: current,
        at: now().toISOString(),
      });
      await recordFailure(
        root,
        current,
        `docs update not published (${current.slice(0, 7)}): ${r.status.line}`,
        o,
      );
      // Only a failure asks the owner (task P30.SS1.SH1.T20): the one decision, opened or brought up to date.
      await syncDocsDecision(root, { ...o, raises: true });
      return r;
    }
    writePublished(root, current, now());
    await closeDocsQuestions(
      root,
      o,
      `published automatically (${current.slice(0, 7)}); nothing left to ask`,
    );
    // Said once per commit in the First Mate's chat.
    await say(
      root,
      "first-mate",
      ADMIRAL,
      `Docs update published (${current.slice(0, 7)}).`,
      { ...o, input: `docs-publish-${current}` },
    );
    await appendEvent(
      root,
      {
        kind: DOCS_PUBLISH_EVENT,
        actor: "fleetctl",
        data: {
          commit: current,
          line: `docs update published (${current.slice(0, 7)}): ${r.status.line}`,
          ...(r.status.where === undefined ? {} : { where: r.status.where }),
        },
      },
      o,
    );
    const after = readAutoState(root);
    clearAutoState(root);
    if (after?.queued !== true) return r;
    // A merge came while this ran: publish the tip as it stands, if the manuals changed since.
    const next = pendingDocsChanges(root, o);
    const tip = publishTip(root);
    if (next === undefined || tip === undefined || tip === current) return r;
    current = tip;
  }
}
