// Fleet lessons (plan task P15.SS3.SH1.T1): corrections become rules kept in the ledger
// (`memory.lesson`, `memory.lesson_removed`, `memory.lesson_proposed`), retained in Hindsight
// (Mac service reached directly or over the Sector link, with an offline queue) and filed as
// MemPalace drawers. Lessons are precedents, never permission (ADR 0004). Standard library only.
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import {
  type FleetHomeOptions,
  getFleetHome,
  listSpacedocks,
} from "./fleet-home.ts";
import {
  deleteWithQueue,
  type HindsightMemoryItem,
  type HindsightOptions,
  type HindsightRecallResult,
  isHindsightEnabled,
  listHindsightDocuments,
  recallFromHindsight,
  retainWithQueue,
} from "./hindsight.ts";
import {
  appendEvent,
  type LedgerOptions,
  type LedgerRecord,
  ledgerPath,
  makeRecord,
  readLedger,
  withLedgerLock,
} from "./ledger.ts";
import {
  isLibraryLessonId,
  type LibraryLoad,
  type LibraryOptions,
  loadLibraryLessons,
} from "./library-lessons.ts";
import { nameFor, readRecord } from "./memory-alpha.ts";
import { spacedockNameOf } from "./memory-filing.ts";
import {
  fileEntry as fileRemoteMemoryEntry,
  type QueueEntry as MemoryQueueEntry,
  type RemoteOptions as MemoryRemoteOptions,
} from "./memory-remote.ts";
import { joinPath, type Platform } from "./paths.ts";
import { holdsSecret } from "./secrets-check.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const LESSON_SCOPES = ["fleet", "project", "task"] as const;
export type LessonScope = (typeof LESSON_SCOPES)[number];

export const LESSON_KIND = "memory.lesson";
export const LESSON_REMOVED_KIND = "memory.lesson_removed";
export const LESSON_PROPOSED_KIND = "memory.lesson_proposed";
export const FLEET_LESSONS_LEDGER = "lessons.jsonl";

export class LessonError extends Error {}

/**
 * The short list (task P32.SS1.SH2.T8): the lessons and template lines of the retros of P30 and P31 as ten rules.
 * A retro looks here before it proposes a rule, and an epic retro counts a mistake under the rule that covers it,
 * however each retro worded it. These are the fleet's own; none of the owner's rule pack is changed.
 */
export const SHORT_RULES: readonly {
  /** The mistake, in words. */
  mistake: string;
  rule: string;
  /** What a line about this mistake, or a fix for it, says. */
  match: RegExp;
}[] = [
  {
    mistake: "A Try it step named no command or was not run.",
    rule: "Write each Try it step as a command, run it and put its output in the proof; name a step not run with its reason, and report the Task part done.",
    match: /\btry[- ]it\b|\bnames? no command\b/i,
  },
  {
    mistake:
      "A check ran on an older commit or another machine than the one delivered.",
    rule: "Run checks on the final head, again after any merge, and name the commit and each machine checked and not checked.",
    match:
      /\bfinal head\b|\bafter (?:the|a) merg|\bnot repeated\b|\bnot on (?:the )?delivered\b|\bonly (?:tried )?on a (?:Mac|PC)\b/i,
  },
  {
    mistake:
      "Work outside the Task's own files or branch was changed or merged in.",
    rule: "Change only the files the Task names; ask before going further, and report other faults instead of mending them or merging their branches.",
    match:
      /\boutside (?:the |its )?(?:(?:Task'?s? )?(?:listed )?(?:files|list|scope))|\bother Tasks'|\bmerge bundle\b/i,
  },
  {
    mistake: "A file was edited through a shell heredoc or script.",
    rule: "Edit files with the edit tool or a patch file, never a shell heredoc or script.",
    match: /\bheredoc\b|\bhere-string\b/i,
  },
  {
    mistake: "A cause or a mend was claimed without the fault being shown.",
    rule: "Show the fault on the old path, with data like the real case, before calling a mend proven; otherwise write 'by reading' or 'not proven'.",
    match:
      /\b(?:unproven|not proven|did not prove|without evidence|labelled proven|no cause found)\b|\bcause\b[^.]*\b(?:unknown|inferred|not (?:known|found|shown))\b/i,
  },
  {
    mistake: "A window was run beside another check, or left on screen.",
    rule: "Run one window check on a machine at a time, keep its windows hidden, close every one you open and remove your leftovers.",
    match:
      /\b(?:left (?:\d+ )?(?:running|open)|still on screen|back on screen|on the owner's screen)\b|\b(?:another|a second)\b[^.]*\b(?:window|whole) check\b/i,
  },
  {
    mistake: "A picture went unread, or a fault seen was left with no Task.",
    rule: "Read every picture edge to edge, and give each fault seen, inside the Task or outside it, a fix or a Task.",
    match: /\bunread\b|\bnot looked into\b|\bleft unmended\b/i,
  },
  {
    mistake: "Done, a commit or a push was reported before it was true.",
    rule: "Report done only after every started check has ended and git shows the commit, with its docs and changelog text, on the remote.",
    match:
      /\breported (?:(?:the )?Task )?(?:as )?done\b|\bdone was reported\b|\breported\b[^.]*\bas pushed\b/i,
  },
  {
    mistake: "A test or trial reached a real program, browser or fleet home.",
    rule: "Stub real programs, links, the browser and Finder in tests and trials, and keep them off the real fleet home.",
    match: /\breal (?:fleet home|Preview|browser|Codex|Claude)\b/i,
  },
  {
    mistake: "A count or list was wrong, or two places disagreed.",
    rule: "Show a count or list only after a good read, from one shared function, and name why a read failed.",
    match: /\bdisagreed?\b|\bempty read\b|\bwrong counts?\b/i,
  },
];

/** What the retros of P30 and P31 proposed that is on no short rule, and why. */
export const DROPPED_RULES: readonly string[] = [
  "Run the full check before reporting ready: it contradicts the standing rule that the landing runs it.",
  "Access roles, default deny and keys through fleetctl secret: the iam template and the secrets rule say it.",
  "A security review reports only, with file and line: the security-review template says it.",
  "Judge a temporary home by the fleet home rule, not HOME: a fact of one piece of code.",
  "Fields every team chat line must carry: a matter of one page's format.",
  "Never keep a program's prompt as the owner's words: a behaviour of one feature, not a way of working.",
  "Show the answer at the press, before the save: a design choice of one page.",
  "Mend a wrong text where it is made, not in the view: said by one retro.",
  "Sweep every shell's command families for a secret removal, and never settle equal-dated secrets by text: one feature each.",
];

/** The short rules a line is about, by their words. */
export const shortRulesFor = (text: string): typeof SHORT_RULES =>
  SHORT_RULES.filter((r) => r.match.test(text));

/** One saved rule (or proposed rule) for the First Mate. */
export interface Lesson {
  id: string;
  scope: LessonScope;
  target: string;
  words: string;
  meaning: string;
  source: string;
  created: string;
}

export interface AddLessonInput {
  id?: string;
  scope: LessonScope;
  target?: string;
  words: string;
  meaning?: string;
  source?: string;
  created?: string;
  actor?: string;
}

export interface MemPalaceFileOutcome {
  status: "filed" | "queued" | "skipped" | "error";
  id?: string;
  wing?: string;
  room?: string;
  waiting?: number;
  reason?: string;
}

export interface HindsightSyncStatus {
  status: "retained" | "deleted" | "queued" | "skipped" | "error";
  id?: string;
  waiting?: number;
  reason?: string;
}

export interface AddLessonResult {
  lesson: Lesson;
  record: LedgerRecord;
  hindsight: HindsightSyncStatus;
  mempalace: MemPalaceFileOutcome;
}

export interface RemoveLessonResult {
  id: string;
  record: LedgerRecord;
  hindsight: HindsightSyncStatus;
}

export interface LessonStoreOptions
  extends FleetHomeOptions,
    LedgerOptions,
    HindsightOptions {
  /** Commissioned repository root; when omitted, fleet-level lessons live in `<fleetHome>/ledger/lessons.jsonl`. */
  root?: string;
  /** Disable Hindsight sync for this call (default true when enabled). */
  syncHindsight?: boolean;
  /** Disable MemPalace drawer filing for this call (default true when hub configured). */
  syncMemPalace?: boolean;
  /** Memory Alpha remote options (token, openTunnel, etc.) for MemPalace drawer filing. */
  memoryRemote?: MemoryRemoteOptions;
  /** Test seam for filing the MemPalace drawer. */
  fileMemPalace?: (
    drawer: MemoryQueueEntry["args"],
  ) => Promise<MemPalaceFileOutcome>;
  /** Override current time (tests). */
  now?: () => Date;
}

function native(): { platform: Platform } {
  return { platform: process.platform as Platform };
}

/** Generate a short unique lesson id (`L-<8 hex>`). */
export function newLessonId(): string {
  return `L-${randomBytes(4).toString("hex")}`;
}

/** Stable SHA-256 content hash for a lesson's semantic fields (used for wake deltas). */
export function lessonContentHash(
  lesson: Pick<Lesson, "scope" | "target" | "words" | "meaning">,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        lesson.scope,
        lesson.target,
        lesson.words,
        lesson.meaning,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

/** Path to the fleet-level lessons ledger (`<fleetHome>/ledger/lessons.jsonl`). */
export function fleetLessonsLedgerPath(o: FleetHomeOptions = {}): string {
  return joinPath(native(), getFleetHome(o), "ledger", FLEET_LESSONS_LEDGER);
}

function normalizeScope(scope: string): LessonScope {
  if (!(LESSON_SCOPES as readonly string[]).includes(scope)) {
    throw new LessonError(
      `invalid lesson scope "${scope}"; expected one of: ${LESSON_SCOPES.join(", ")}`,
    );
  }
  return scope as LessonScope;
}

function cleanText(value: string, label: string): string {
  const trimmed = value.replace(/\r\n/g, "\n").trim();
  if (trimmed === "") throw new LessonError(`${label} must not be empty`);
  return trimmed;
}

/** Validate and build a Lesson object from user/caller input. */
export function buildLesson(
  input: AddLessonInput,
  o: {
    root?: string;
    fleetHome?: string;
    home?: string;
    now?: () => Date;
  } = {},
): Lesson {
  const scope = normalizeScope(input.scope);
  const words = cleanText(input.words, "words");
  const meaning =
    input.meaning !== undefined && input.meaning.trim() !== ""
      ? cleanText(input.meaning, "meaning")
      : words;
  let target = input.target?.trim() ?? "";
  if (target === "") {
    if (scope === "fleet") target = "fleet";
    else if (scope === "project" && o.root !== undefined)
      target = spacedockNameOf(o.root, {
        fleetHome: o.fleetHome,
        home: o.home,
      });
    else
      throw new LessonError(
        `${scope}-scoped lesson needs a --target (${scope === "project" ? "project name" : "task id"})`,
      );
  }
  const source = (input.source ?? "owner").trim() || "owner";
  const created =
    input.created ?? (o.now ?? (() => new Date()))().toISOString();
  const id = (input.id?.trim() || newLessonId()).replace(/\s+/g, "-");
  if (isLibraryLessonId(id))
    throw new LessonError(
      `"${id}" is a PRM library lesson id: library lessons are read from the library's pages; change the page in the library instead`,
    );
  if (holdsSecret(words) || holdsSecret(meaning))
    throw new LessonError(
      "the lesson holds what looks like a secret (a key, token or password); a secret never goes in a lesson",
    );
  return { id, scope, target, words, meaning, source, created };
}

/** Parse a Lesson out of a ledger record's `data` object; undefined if malformed. */
export function lessonFromData(
  data: Record<string, unknown> | undefined,
  fallbackId?: string,
  fallbackCreated?: string,
): Lesson | undefined {
  if (data === undefined) return undefined;
  const id =
    typeof data.id === "string" && data.id.trim() !== ""
      ? data.id.trim()
      : typeof data.lesson_id === "string" && data.lesson_id.trim() !== ""
        ? data.lesson_id.trim()
        : fallbackId;
  const scope = data.scope;
  const target = data.target;
  const words = data.words;
  const meaning = data.meaning;
  const source = data.source;
  const created =
    typeof data.created === "string" && data.created !== ""
      ? data.created
      : fallbackCreated;
  if (
    typeof id !== "string" ||
    id === "" ||
    typeof scope !== "string" ||
    !(LESSON_SCOPES as readonly string[]).includes(scope) ||
    typeof target !== "string" ||
    target === "" ||
    typeof words !== "string" ||
    words === "" ||
    typeof meaning !== "string" ||
    meaning === "" ||
    typeof source !== "string" ||
    typeof created !== "string"
  )
    return undefined;
  return {
    id,
    scope: scope as LessonScope,
    target,
    words,
    meaning,
    source,
    created,
  };
}

// ---------------------------------------------------------------------------
// Hindsight & MemPalace formatting

/** Format a lesson as a Hindsight MemoryItem for retain(). */
export function lessonToHindsightItem(lesson: Lesson): HindsightMemoryItem {
  const body =
    lesson.meaning === lesson.words
      ? `[${lesson.scope}/${lesson.target}] ${lesson.meaning}`
      : `[${lesson.scope}/${lesson.target}] ${lesson.meaning} — Words: ${lesson.words}`;
  return {
    content: body,
    context: `fleet-lesson:${lesson.scope}:${lesson.target}`,
    document_id: lesson.id,
    timestamp: lesson.created,
    tags: ["lesson", `scope:${lesson.scope}`, `target:${lesson.target}`],
    metadata: {
      lesson_id: lesson.id,
      scope: lesson.scope,
      target: lesson.target,
      words: lesson.words,
      meaning: lesson.meaning,
      source: lesson.source,
      created: lesson.created,
    },
  };
}

/** Format a lesson as a MemPalace drawer (`wing`, `room`, `content`). */
export function lessonToMemPalaceDrawer(
  lesson: Lesson,
  projectName?: string,
): MemoryQueueEntry["args"] {
  const wing =
    lesson.scope === "fleet"
      ? "fleet-lessons"
      : lesson.scope === "project"
        ? nameFor(lesson.target, "lessons")
        : nameFor(projectName ?? "fleet", "lessons");
  const room =
    lesson.scope === "fleet"
      ? "fleet"
      : lesson.scope === "project"
        ? "project"
        : nameFor(lesson.target, "lesson");
  const content = [
    `Lesson: ${lesson.id}`,
    `Log Channel: Lesson`,
    `Scope: ${lesson.scope}`,
    `Target: ${lesson.target}`,
    `Source: ${lesson.source}`,
    `Created: ${lesson.created}`,
    `Entry: lesson:${lesson.id}`,
    "",
    `Words: ${lesson.words}`,
    `Meaning: ${lesson.meaning}`,
  ].join("\n");
  return {
    wing,
    room,
    content,
    source_file: `lesson:${lesson.id}`,
    added_by: "fleetctl",
  };
}

async function appendFleetLessonRecord(
  kind: string,
  data: Record<string, unknown>,
  actor: string | undefined,
  o: LessonStoreOptions,
): Promise<LedgerRecord> {
  if (o.root !== undefined) {
    const res = await appendEvent(
      o.root,
      { kind, ...(actor === undefined ? {} : { actor }), data },
      o,
    );
    return res.record;
  }
  const file = fleetLessonsLedgerPath(o);
  const record = makeRecord(
    { kind, ...(actor === undefined ? {} : { actor }), data },
    (o.now ?? (() => new Date()))(),
  );
  await withLedgerLock(file, o, () => {
    mkdirSync(joinPath(native(), file, ".."), { recursive: true });
    refuseRealWrite(file, "the real fleet home");
    appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
  });
  return record;
}

async function fileLessonDrawer(
  lesson: Lesson,
  o: LessonStoreOptions,
): Promise<MemPalaceFileOutcome> {
  if (o.syncMemPalace === false) return { status: "skipped" };
  const projectName =
    o.root !== undefined
      ? spacedockNameOf(o.root, { fleetHome: o.fleetHome, home: o.home })
      : undefined;
  const drawer = lessonToMemPalaceDrawer(lesson, projectName);
  if (o.fileMemPalace !== undefined) return o.fileMemPalace(drawer);
  const memOpts: MemoryRemoteOptions = {
    fleetHome: o.fleetHome,
    home: o.home,
    platform: o.platform,
    env: o.env,
    ...o.memoryRemote,
  };
  let rec: ReturnType<typeof readRecord>;
  try {
    rec = readRecord(memOpts);
  } catch {
    return { status: "skipped", reason: "no Memory Alpha settings" };
  }
  const hasRoute = (rec as { route?: unknown }).route !== undefined;
  if (
    rec.hub === undefined &&
    !hasRoute &&
    o.memoryRemote?.openTunnel === undefined
  ) {
    return {
      status: "skipped",
      wing: drawer.wing,
      room: drawer.room,
      reason: "no Memory Alpha hub configured",
    };
  }
  try {
    const out = await fileRemoteMemoryEntry(drawer, memOpts);
    return {
      status: out.filed ? "filed" : "queued",
      id: out.id,
      wing: drawer.wing,
      room: drawer.room,
      waiting: out.waiting,
      ...(out.stopped === undefined ? {} : { reason: out.stopped }),
    };
  } catch (e) {
    return {
      status: "error",
      wing: drawer.wing,
      room: drawer.room,
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

async function syncLessonToHindsight(
  lesson: Lesson,
  o: LessonStoreOptions,
): Promise<HindsightSyncStatus> {
  if (o.syncHindsight === false || !isHindsightEnabled(o)) {
    return {
      status: "skipped",
      reason: "Hindsight disabled or not configured",
    };
  }
  try {
    const out = await retainWithQueue(lessonToHindsightItem(lesson), o);
    return {
      status: out.sent ? "retained" : "queued",
      id: out.id,
      waiting: out.waiting,
      ...(out.stopped === undefined ? {} : { reason: out.stopped }),
    };
  } catch (e) {
    return {
      status: "error",
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

async function deleteLessonFromHindsight(
  id: string,
  o: LessonStoreOptions,
): Promise<HindsightSyncStatus> {
  if (o.syncHindsight === false || !isHindsightEnabled(o)) {
    return {
      status: "skipped",
      reason: "Hindsight disabled or not configured",
    };
  }
  try {
    const out = await deleteWithQueue(id, o);
    return {
      status: out.sent ? "deleted" : "queued",
      id: out.id,
      waiting: out.waiting,
      ...(out.stopped === undefined ? {} : { reason: out.stopped }),
    };
  } catch (e) {
    return {
      status: "error",
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}

// ---------------------------------------------------------------------------
// CRUD operations

/**
 * Add an active lesson: appends `memory.lesson` to the ledger, retains it in Hindsight
 * (queuing offline if down), and files it as a MemPalace drawer.
 */
export async function addLesson(
  input: AddLessonInput,
  o: LessonStoreOptions = {},
): Promise<AddLessonResult> {
  const lesson = buildLesson(input, o);
  const record = await appendFleetLessonRecord(
    LESSON_KIND,
    lesson as unknown as Record<string, unknown>,
    input.actor ?? lesson.source,
    o,
  );
  const [hindsight, mempalace] = await Promise.all([
    syncLessonToHindsight(lesson, o),
    fileLessonDrawer(lesson, o),
  ]);
  return { lesson, record, hindsight, mempalace };
}

/**
 * Record a proposed lesson in the ledger (`memory.lesson_proposed`). Does not become an active
 * rule in Hindsight or the wake block until accepted/added.
 */
export async function recordProposedLesson(
  input: AddLessonInput,
  o: LessonStoreOptions = {},
): Promise<{ lesson: Lesson; record: LedgerRecord }> {
  const lesson = buildLesson(input, o);
  const record = await appendFleetLessonRecord(
    LESSON_PROPOSED_KIND,
    lesson as unknown as Record<string, unknown>,
    input.actor ?? lesson.source,
    o,
  );
  return { lesson, record };
}

/**
 * Remove a lesson (active or proposed): appends `memory.lesson_removed` to the ledger and
 * deletes its document from Hindsight (queuing offline if down).
 */
export async function removeLesson(
  id: string,
  o: LessonStoreOptions & { reason?: string; actor?: string } = {},
): Promise<RemoveLessonResult> {
  const cleanId = id.trim();
  if (cleanId === "") throw new LessonError("a lesson id is required");
  if (isLibraryLessonId(cleanId))
    throw new LessonError(
      `${cleanId} comes from the PRM library and is read-only here: remove or change it on its library page, and the next read follows`,
    );
  const data: Record<string, unknown> = { id: cleanId };
  if (o.reason !== undefined && o.reason.trim() !== "")
    data.reason = o.reason.trim();
  const record = await appendFleetLessonRecord(
    LESSON_REMOVED_KIND,
    data,
    o.actor ?? "owner",
    o,
  );
  const hindsight = await deleteLessonFromHindsight(cleanId, o);
  return { id: cleanId, record, hindsight };
}

export interface LessonState {
  active: Lesson[];
  proposed: Lesson[];
  removedIds: Set<string>;
}

/** Reduce ledger records (in order) into active lessons, proposed lessons and removed ids. */
export function reduceLessonRecords(
  records: readonly LedgerRecord[],
): LessonState {
  const ordered = [...records].sort(
    (a, b) => a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id),
  );
  const activeMap = new Map<string, Lesson>();
  const proposedMap = new Map<string, Lesson>();
  const removedIds = new Set<string>();

  for (const r of ordered) {
    if (r.kind === LESSON_KIND) {
      const lesson = lessonFromData(r.data, undefined, r.ts);
      if (lesson === undefined) continue;
      activeMap.set(lesson.id, lesson);
      proposedMap.delete(lesson.id);
      removedIds.delete(lesson.id);
    } else if (r.kind === LESSON_REMOVED_KIND) {
      const id = typeof r.data?.id === "string" ? r.data.id.trim() : "";
      if (id === "") continue;
      activeMap.delete(id);
      proposedMap.delete(id);
      removedIds.add(id);
    } else if (r.kind === LESSON_PROPOSED_KIND) {
      const lesson = lessonFromData(r.data, undefined, r.ts);
      if (lesson === undefined) continue;
      if (!activeMap.has(lesson.id) && !removedIds.has(lesson.id)) {
        proposedMap.set(lesson.id, lesson);
      }
    }
  }

  const byCreated = (a: Lesson, b: Lesson) =>
    a.created.localeCompare(b.created) || a.id.localeCompare(b.id);
  return {
    active: [...activeMap.values()].sort(byCreated),
    proposed: [...proposedMap.values()].sort(byCreated),
    removedIds,
  };
}

/** Collect all local lesson ledger records from a spacedock root (or across the whole fleet). */
export function collectLocalLessonRecords(
  o: Pick<
    LessonStoreOptions,
    "root" | "fleetHome" | "home" | "platform" | "env"
  > & {
    allSpacedocks?: boolean;
  } = {},
): LedgerRecord[] {
  const files = new Set<string>();
  if (o.root !== undefined) {
    files.add(ledgerPath(o.root, o));
  }
  const fleetFile = fleetLessonsLedgerPath(o);
  if (existsSync(fleetFile)) files.add(fleetFile);
  if (o.root === undefined || o.allSpacedocks === true) {
    for (const s of listSpacedocks(o)) {
      if (!s.exists) continue;
      files.add(ledgerPath(s.path, o));
    }
  }
  const out: LedgerRecord[] = [];
  for (const f of files) {
    if (!existsSync(f)) continue;
    for (const rec of readLedger(f).records) {
      if (
        rec.kind === LESSON_KIND ||
        rec.kind === LESSON_REMOVED_KIND ||
        rec.kind === LESSON_PROPOSED_KIND
      ) {
        out.push(rec);
      }
    }
  }
  return out;
}

/** List local lessons (active and proposed) from the ledger(s), with optional scope/target filters. */
export function listLocalLessons(
  o: Pick<
    LessonStoreOptions,
    "root" | "fleetHome" | "home" | "platform" | "env"
  > & {
    scope?: LessonScope;
    target?: string;
    allSpacedocks?: boolean;
  } = {},
): LessonState {
  const state = reduceLessonRecords(collectLocalLessonRecords(o));
  const match = (l: Lesson) =>
    (o.scope === undefined || l.scope === o.scope) &&
    (o.target === undefined || l.target === o.target);
  return {
    active: state.active.filter(match),
    proposed: state.proposed.filter(match),
    removedIds: state.removedIds,
  };
}

/** Parse a Lesson out of a Hindsight RecallResult (from metadata). */
export function lessonFromRecallResult(
  r: HindsightRecallResult,
): Lesson | undefined {
  const meta = r.metadata ?? undefined;
  if (meta !== undefined) {
    const parsed = lessonFromData(
      meta,
      r.document_id ?? r.id,
      r.mentioned_at ?? undefined,
    );
    if (parsed !== undefined) return parsed;
  }
  // Fallback: reconstruct from context `fleet-lesson:<scope>:<target>` and text
  if (
    typeof r.context === "string" &&
    r.context.startsWith("fleet-lesson:") &&
    typeof r.text === "string" &&
    r.text.trim() !== ""
  ) {
    const parts = r.context.split(":");
    const scope = parts[1];
    const target = parts.slice(2).join(":");
    if (
      scope &&
      (LESSON_SCOPES as readonly string[]).includes(scope) &&
      target
    ) {
      return {
        id: r.document_id ?? r.id,
        scope: scope as LessonScope,
        target,
        words: r.text.trim(),
        meaning: r.text.trim(),
        source: "hindsight",
        created: r.mentioned_at ?? new Date(0).toISOString(),
      };
    }
  }
  return undefined;
}

/**
 * Fetch active lessons from Hindsight (via document listing, falling back to recall).
 * Returns an empty list if Hindsight is disabled or unreachable.
 */
export async function fetchHindsightLessons(
  o: HindsightOptions & { query?: string } = {},
): Promise<{ lessons: Lesson[]; reachable: boolean; error?: string }> {
  if (!isHindsightEnabled(o)) return { lessons: [], reachable: false };
  try {
    const byId = new Map<string, Lesson>();
    if (o.query !== undefined && o.query.trim() !== "") {
      const res = await recallFromHindsight(o.query, {
        ...o,
        tags: ["lesson"],
        tagsMatch: "any_strict",
      });
      for (const r of res.results) {
        const l = lessonFromRecallResult(r);
        if (l !== undefined) byId.set(l.id, l);
      }
      return { lessons: [...byId.values()], reachable: true };
    }
    // Full snapshot: list documents first (fast, exact metadata, zero LLM cost)
    try {
      const docs = await listHindsightDocuments({ ...o, limit: 1000 });
      for (const d of docs.items) {
        const meta =
          (d.document_metadata as Record<string, unknown> | null | undefined) ??
          (
            d.retain_params as
              | { metadata?: Record<string, unknown> }
              | null
              | undefined
          )?.metadata;
        const l = lessonFromData(meta ?? undefined, d.id, d.created_at);
        if (l !== undefined) byId.set(l.id, l);
      }
    } catch {
      // Fallback to recall if a minimal server only implements /memories/recall
      const res = await recallFromHindsight("fleet lessons and rules", {
        ...o,
        tags: ["lesson"],
        tagsMatch: "any_strict",
      });
      for (const r of res.results) {
        const l = lessonFromRecallResult(r);
        if (l !== undefined) byId.set(l.id, l);
      }
    }
    return { lessons: [...byId.values()], reachable: true };
  } catch (e) {
    return {
      lessons: [],
      reachable: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

/**
 * Collect the merged set of active lessons across local ledgers, the PRM library's pages (task
 * P15.SS3.SH1.T3) AND Hindsight (when enabled and reachable). Local removals
 * (`memory.lesson_removed`) filter out matching Hindsight ids; a library lesson is never filtered by
 * them, since it is changed only on its library page.
 */
export async function loadActiveLessons(
  o: LessonStoreOptions & {
    scope?: LessonScope;
    target?: string;
    allSpacedocks?: boolean;
    includeHindsight?: boolean;
    /** Read the PRM library's lessons too (default true; `FLEETCTL_NO_LIBRARY=1` turns it off). */
    includeLibrary?: boolean;
    /** Where the library is, and a test seam for reading it. */
    library?: LibraryOptions;
    loadLibrary?: (o: LibraryOptions) => LibraryLoad;
  } = {},
): Promise<{
  lessons: Lesson[];
  /** True when Hindsight was to be read (enabled and asked for). */
  hindsightExpected: boolean;
  hindsightReachable: boolean;
  hindsightError?: string;
  /** True when the PRM library was to be read (asked for and not turned off). */
  libraryExpected: boolean;
  libraryReachable: boolean;
  libraryRoot?: string;
  libraryError?: string;
  /** Ids removed in the local ledgers. */
  removedIds: Set<string>;
}> {
  const local = listLocalLessons(o);
  const byId = new Map<string, Lesson>();
  for (const l of local.active) byId.set(l.id, l);

  let lib: LibraryLoad = { lessons: [], expected: false, reachable: false };
  if (o.includeLibrary !== false) {
    lib = (o.loadLibrary ?? loadLibraryLessons)({
      home: o.home,
      platform: o.platform,
      env: o.env,
      ...(o.library ?? {}),
    });
    for (const l of lib.lessons) {
      if (o.scope !== undefined && l.scope !== o.scope) continue;
      if (o.target !== undefined && l.target !== o.target) continue;
      byId.set(l.id, l);
    }
  }

  let hindsightReachable = false;
  let hindsightError: string | undefined;
  const hindsightExpected =
    o.includeHindsight !== false && isHindsightEnabled(o);
  if (hindsightExpected) {
    const remote = await fetchHindsightLessons(o);
    hindsightReachable = remote.reachable;
    hindsightError = remote.error;
    for (const l of remote.lessons) {
      if (local.removedIds.has(l.id) || isLibraryLessonId(l.id)) continue;
      if (o.scope !== undefined && l.scope !== o.scope) continue;
      if (o.target !== undefined && l.target !== o.target) continue;
      if (!byId.has(l.id)) byId.set(l.id, l);
    }
  }
  const lessons = [...byId.values()].sort(
    (a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id),
  );
  return {
    lessons,
    hindsightExpected,
    hindsightReachable,
    ...(hindsightError === undefined ? {} : { hindsightError }),
    libraryExpected: lib.expected,
    libraryReachable: lib.reachable,
    ...(lib.root === undefined ? {} : { libraryRoot: lib.root }),
    ...(lib.error === undefined ? {} : { libraryError: lib.error }),
    removedIds: local.removedIds,
  };
}

/** Promote a proposed lesson (by id) into an active lesson. */
export async function approveProposedLesson(
  id: string,
  o: LessonStoreOptions & {
    scope?: LessonScope;
    target?: string;
    meaning?: string;
  } = {},
): Promise<AddLessonResult> {
  const cleanId = id.trim();
  const state = listLocalLessons({ ...o, allSpacedocks: true });
  const prop = state.proposed.find((p) => p.id === cleanId);
  if (prop === undefined)
    throw new LessonError(`no proposed lesson with id "${cleanId}"`);
  return addLesson(
    {
      id: prop.id,
      scope: o.scope ?? prop.scope,
      target: o.target ?? prop.target,
      words: prop.words,
      meaning: o.meaning ?? prop.meaning,
      source: prop.source,
    },
    o,
  );
}
