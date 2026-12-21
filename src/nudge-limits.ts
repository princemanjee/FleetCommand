// Nudge limits in code (ADR 0004, ticket 03): `fleetctl inbox send` refuses a repeat First Mate
// nudge when the Commander's stop fingerprint (normalized terminal screen hash plus latest report
// since dispatch) matches the stop of its last nudge. Each refusal appends
// `supervisor.left_for_owner` with the reason and turns the stop into a held decision on the
// Decisions page (with `noAuto: true`, so auto-approve never answers it). Standard library only.
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { loadCharter } from "./charter.ts";
import { type DecisionOption, recommendedReasons } from "./decision-options.ts";
import {
  LABEL_ROLE,
  LABEL_SPACEDOCK,
  LABEL_TASK,
  spacedockNameOf,
} from "./dispatch.ts";
import type { HcClient } from "./herdr/client.ts";
import { createTerminalOps } from "./herdr/terminal.ts";
import { holdTask } from "./hold.ts";
import { type InboxCore, type InboxOptions, inboxPath } from "./inbox.ts";
import { ledgerPath, readLedger, withLedgerLock } from "./ledger.ts";
import { joinPath, type Platform } from "./paths.ts";
import { PlanError, readPlan } from "./plan-store.ts";
import { MAX_LINE } from "./report.ts";
import { appendSupervisorNote } from "./supervisor-log.ts";
import { taskHistory } from "./teardown.ts";

/** File under `.fleet/ledger/inbox/<task>/` recording the last First Mate nudge's stop fingerprint. */
export const LAST_NUDGE_FILE = "last-nudge.json";
/** Prefix of `hold.source` for a decision held by the repeat-nudge guard. */
export const NUDGE_LIMIT_SOURCE_PREFIX = "nudge-limit:";
/** Lock anchor matching src/inbox.ts so writes serialize with inbox message writes. */
const LOCK_ANCHOR = "0000.msg";

const FIRST_MATE_SENDERS = new Set([
  "supervisor",
  "first-mate",
  "firstmate",
  "fm",
]);

/** Whether an inbox `from` value represents the First Mate / supervisor. */
export function isFirstMateSender(from: string): boolean {
  return FIRST_MATE_SENDERS.has(from.trim().toLowerCase());
}

/** Semantic summary of a Commander's latest report (excluding record id/timestamp). */
export interface StopReportSnapshot {
  state: string;
  line: string;
  key: string | null;
}

/** Fingerprint of how a Commander stopped: terminal screen hash plus latest report. */
export interface StopFingerprint {
  /** Combined SHA-256 hex digest of dispatchId, screenHash and lastReport. */
  hash: string;
  /** SHA-256 hex digest of the normalized terminal screen, or null when unreadable/empty. */
  screenHash: string | null;
  /** Latest report since the Commander's last dispatch, or null when none. */
  lastReport: StopReportSnapshot | null;
  /** Latest ship.dispatch ledger record id for this task, or null when none. */
  dispatchId: string | null;
}

/** Persisted record of the last First Mate nudge sent to a Commander. */
export interface LastNudgeRecord {
  task: string;
  at: string;
  num: number;
  line: string;
  from: string;
  fingerprint: StopFingerprint;
}

/** Normalize screen text before hashing: unify line endings and trim trailing whitespace. */
export function normalizeScreen(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

/** SHA-256 hex digest of normalized screen text, or null when the screen is empty. */
export function hashScreenText(text: string): string | null {
  const norm = normalizeScreen(text);
  if (norm === "") return null;
  return createHash("sha256").update(norm).digest("hex");
}

/**
 * Build a deterministic stop fingerprint from screen text, latest report and dispatch id.
 * Returns null when neither a non-empty screen nor a report exists (no observable stop).
 */
export function buildStopFingerprint(input: {
  screenText?: string | null;
  lastReport?: StopReportSnapshot | null;
  dispatchId?: string | null;
}): StopFingerprint | null {
  const screenHash =
    input.screenText === undefined || input.screenText === null
      ? null
      : hashScreenText(input.screenText);
  const lastReport = input.lastReport ?? null;
  const dispatchId = input.dispatchId ?? null;
  if (screenHash === null && lastReport === null) return null;
  const hash = createHash("sha256")
    .update(JSON.stringify({ dispatchId, screenHash, lastReport }))
    .digest("hex");
  return { hash, screenHash, lastReport, dispatchId };
}

/** Compare nudge text ignoring case and whitespace differences. */
export function sameNudgeText(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return norm(a) === norm(b);
}

/** True when two stop fingerprints are both present and identical. */
export function sameStopFingerprint(
  a: StopFingerprint | null | undefined,
  b: StopFingerprint | null | undefined,
): boolean {
  return a != null && b != null && a.hash === b.hash;
}

function plat(o: InboxOptions): Platform {
  return o.platform ?? (process.platform as Platform);
}

/** Path to `<repo>/.fleet/ledger/inbox/<task>/last-nudge.json`. */
export function lastNudgePath(
  root: string,
  task: string,
  o: InboxOptions = {},
): string {
  const p = { platform: plat(o), home: o.home };
  return joinPath(p, inboxPath(root, task, o), LAST_NUDGE_FILE);
}

/** Read the last First Mate nudge record for `task`, or null when missing or unreadable. */
export function readLastNudge(
  root: string,
  task: string,
  o: InboxOptions = {},
): LastNudgeRecord | null {
  const file = lastNudgePath(root, task, o);
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(
      readFileSync(file, "utf8"),
    ) as Partial<LastNudgeRecord>;
    if (
      typeof raw.task !== "string" ||
      typeof raw.at !== "string" ||
      typeof raw.num !== "number" ||
      typeof raw.line !== "string" ||
      typeof raw.from !== "string" ||
      raw.fingerprint === undefined ||
      raw.fingerprint === null ||
      typeof raw.fingerprint.hash !== "string"
    ) {
      return null;
    }
    return raw as LastNudgeRecord;
  } catch {
    return null;
  }
}

function writeAtomic(file: string, text: string): void {
  mkdirSync(joinPath({ platform: process.platform as Platform }, file, ".."), {
    recursive: true,
  });
  const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      // nothing to clean up
    }
    throw e;
  }
}

/** Persist the last First Mate nudge record under the task inbox's ledger lock. */
export async function writeLastNudge(
  root: string,
  task: string,
  record: LastNudgeRecord,
  o: InboxOptions = {},
): Promise<void> {
  const p = { platform: plat(o), home: o.home };
  const dir = inboxPath(root, task, o);
  const file = joinPath(p, dir, LAST_NUDGE_FILE);
  await withLedgerLock(joinPath(p, dir, LOCK_ANCHOR), o, () => {
    writeAtomic(file, `${JSON.stringify(record, null, 2)}\n`);
  });
}

/** Best-effort read of the Commander's terminal screen text via herdr-core; null when unavailable. */
async function readCommanderScreen(
  root: string,
  task: string,
  core: () => Promise<InboxCore>,
  platform: Platform,
): Promise<string | null> {
  let spacedock: string;
  try {
    spacedock = spacedockNameOf(
      loadCharter(root, { platform }).charter,
      root,
      platform,
    );
  } catch {
    return null;
  }
  let c: InboxCore | undefined;
  try {
    c = await core();
    const { terminals } = await c.client.call("terminal.list", {
      labels: {
        [LABEL_TASK]: task,
        [LABEL_SPACEDOCK]: spacedock,
        [LABEL_ROLE]: "commander",
      },
      all: true,
    });
    const agent =
      terminals.find((t) => t.state !== "finished") ?? terminals.at(-1);
    if (agent === undefined) return null;
    const read = await createTerminalOps(c.client as HcClient).read(
      agent.address,
    );
    return typeof read.text === "string" ? read.text : null;
  } catch {
    return null;
  } finally {
    c?.close();
  }
}

/**
 * Read the Commander's current stop fingerprint: terminal screen hash (when reachable) plus
 * its latest report in the ledger since its last dispatch. Returns null when neither exists.
 */
export async function readStopFingerprint(
  root: string,
  task: string,
  core: () => Promise<InboxCore>,
  o: InboxOptions = {},
): Promise<StopFingerprint | null> {
  const platform = plat(o);
  let lastReport: StopReportSnapshot | null = null;
  let dispatchId: string | null = null;
  try {
    const records = readLedger(ledgerPath(root, o)).records;
    const history = taskHistory(records, task, platform);
    dispatchId = history.dispatch?.id ?? null;
    const last = history.reports.at(-1);
    if (last !== undefined) {
      lastReport = {
        state: last.state,
        line: last.line,
        key: last.key ?? null,
      };
    }
  } catch {
    // unreadable ledger leaves report snapshot null
  }
  const screenText = await readCommanderScreen(root, task, core, platform);
  return buildStopFingerprint({ screenText, lastReport, dispatchId });
}

function clipSingleLine(text: string, max: number): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 3)}...` : one;
}

function repeatNudgeOptions(): DecisionOption[] {
  return [
    {
      text: "Send guidance to the Commander",
      recommended: true,
      reason:
        "The First Mate already nudged this stop and was refused from nudging it again; give your own words to steer the Commander.",
    },
    {
      text: "Pause and leave the task blocked",
      recommended: false,
      reason:
        "Keep the Commander stopped until you inspect its terminal and decide what to do.",
    },
    {
      text: "Tear down and retry fresh",
      recommended: false,
      reason:
        "Discard this stuck run once any needed commits are safe, and dispatch a fresh Commander.",
    },
  ];
}

/** The `hold.source` of the held decision for one Commander stop. */
export function nudgeLimitSource(
  task: string,
  fingerprint: StopFingerprint,
): string {
  return `${NUDGE_LIMIT_SOURCE_PREFIX}${task}:${fingerprint.hash.slice(0, 12)}`;
}

/**
 * True when the Fleet Admiral answered the held decision for this exact stop after `since` (the
 * last nudge): the First Mate may then relay the answer even though the stop has not changed.
 */
export function ownerAnsweredStop(
  root: string,
  task: string,
  fingerprint: StopFingerprint,
  since: string,
  o: InboxOptions = {},
): boolean {
  const source = nudgeLimitSource(task, fingerprint);
  let items: ReturnType<typeof readPlan> | undefined;
  try {
    items = readPlan(root, { platform: plat(o), home: o.home });
  } catch {
    return false;
  }
  const after = Date.parse(since);
  return (items?.items ?? []).some(
    (i) =>
      i.hold?.state === "answered" &&
      i.hold.origin === task &&
      i.hold.source === source &&
      i.hold.answer !== undefined &&
      !(Date.parse(i.hold.answer.at) <= after),
  );
}

export interface RepeatNudgeRefusal {
  /** Held decision id created or reused on the Decisions page, when the task is in a plan. */
  decisionId?: string;
  /** True when an existing open decision for this exact stop was reused. */
  reused: boolean;
  /** Why a held decision could not be created (e.g., no plan or task not in plan). */
  holdError?: string;
  /** Ledger record id of the appended `supervisor.left_for_owner` entry. */
  eventId: string;
  /** Single-line reason recorded in `supervisor.left_for_owner`. */
  why: string;
  /** Mirror warning from appending the ledger event, if any. */
  mirrorError?: string;
}

export interface RefuseRepeatNudgeOptions extends InboxOptions {
  mirrorDir?: string | null;
  machine?: string;
}

/**
 * Enforce the repeat-nudge refusal: create (or reuse) a held decision for the owner on `task`
 * (never auto-approved) and append `supervisor.left_for_owner` to the ledger with the reason.
 */
export async function refuseRepeatNudge(
  root: string,
  input: {
    task: string;
    line: string;
    prev: LastNudgeRecord;
    fingerprint: StopFingerprint;
  },
  o: RefuseRepeatNudgeOptions = {},
): Promise<RepeatNudgeRefusal> {
  const platform = plat(o);
  const { task, line, prev, fingerprint } = input;
  const source = nudgeLimitSource(task, fingerprint);
  const planOpts = { platform, home: o.home, machine: o.machine };

  let decisionId: string | undefined;
  let reused = false;
  let holdError: string | undefined;

  const existing = readPlan(root, planOpts)?.items.find(
    (i) =>
      i.hold !== undefined &&
      i.hold.state !== "answered" &&
      i.hold.origin === task &&
      i.hold.source === source,
  );

  if (existing !== undefined) {
    decisionId = existing.id;
    reused = true;
  } else {
    const options = repeatNudgeOptions();
    const prompt = `Commander ${task} stopped the same way after a nudge; how should it proceed?`;
    const details: string[] = [
      `Last nudge (${prev.at}): "${clipSingleLine(prev.line, 160)}"`,
      `Refused repeat nudge: "${clipSingleLine(line, 160)}"`,
    ];
    if (fingerprint.lastReport !== null) {
      details.push(
        `Last report: ${fingerprint.lastReport.state} — ${clipSingleLine(fingerprint.lastReport.line, 160)}`,
      );
    }
    if (fingerprint.screenHash !== null) {
      details.push(`Screen hash: ${fingerprint.screenHash.slice(0, 12)}`);
    }
    const reasons = `${recommendedReasons(options)} ${details.join(". ")}.`;
    try {
      const held = await holdTask(
        root,
        {
          origin: task,
          prompt,
          options,
          reasons,
          noAuto: true,
          source,
        },
        planOpts,
      );
      decisionId = held.id;
    } catch (e) {
      if (e instanceof PlanError) {
        holdError = e.message;
      } else {
        throw e;
      }
    }
  }

  const prevSummary = clipSingleLine(prev.line, 120);
  const rawWhy =
    decisionId !== undefined
      ? `refused repeat nudge: Commander stopped the same way as last nudge ("${prevSummary}"); held decision ${decisionId} for owner`
      : `refused repeat nudge: Commander stopped the same way as last nudge ("${prevSummary}"); left for owner (${holdError ?? "no held decision"})`;
  const why = clipSingleLine(rawWhy, MAX_LINE);

  const note = await appendSupervisorNote(
    root,
    {
      verb: "left_for_owner",
      task,
      why,
    },
    {
      platform,
      home: o.home,
      ...(o.mirrorDir === undefined ? {} : { mirrorDir: o.mirrorDir }),
    },
  );

  return {
    ...(decisionId === undefined ? {} : { decisionId }),
    reused,
    ...(holdError === undefined ? {} : { holdError }),
    eventId: note.record.id,
    why,
    ...(note.mirrorError === undefined
      ? {}
      : { mirrorError: note.mirrorError }),
  };
}
