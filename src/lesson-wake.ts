// The lessons block in the First Mate's wake text (plan task P15.SS3.SH1.T1, TG4). The first wake of a
// session, and the first after its context is compacted, carries the full set of active lessons; later
// wakes carry only what changed since the last delivered block: `+` new, `~` changed, `-` removed, keyed
// by each lesson's content hash. An unchanged set adds nothing. What was last delivered is kept in
// `<fleet home>/watcher/wake/lessons-sent.json`; `fleetctl wake compact` (the First Mate's SessionStart
// hook) deletes it, so the next wake carries the full set again. Lessons are precedents, never permission.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { getFleetHome } from "./fleet-home.ts";
import {
  type Lesson,
  type LessonStoreOptions,
  lessonContentHash,
  loadActiveLessons,
} from "./lessons.ts";
import { isLibraryLessonId } from "./library-lessons.ts";
import { joinPath, type Platform } from "./paths.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const LESSONS_SENT_FILE = "lessons-sent.json";
/** A lesson's text in the wake is cut to this many characters. */
const MAX_LESSON_CHARS = 300;
const LESSONS_HEAD = "precedents, never permission";

const PLAT = { platform: process.platform as Platform };

interface SentState {
  v: 1;
  /** lesson id -> content hash, as last delivered. */
  hashes: Record<string, string>;
}

export function lessonsSentPath(fleetHome: string): string {
  return joinPath(PLAT, fleetHome, "watcher", "wake", LESSONS_SENT_FILE);
}

/** What was last delivered, or undefined when nothing was (a new session or one just compacted). */
export function readLessonsSent(
  fleetHome: string,
): Record<string, string> | undefined {
  const file = lessonsSentPath(fleetHome);
  if (!existsSync(file)) return undefined;
  try {
    const s = JSON.parse(readFileSync(file, "utf8")) as Partial<SentState>;
    if (s.v !== 1 || s.hashes === null || typeof s.hashes !== "object")
      return undefined;
    return { ...s.hashes };
  } catch {
    return undefined;
  }
}

function writeLessonsSent(
  fleetHome: string,
  hashes: Record<string, string>,
): void {
  const file = lessonsSentPath(fleetHome);
  mkdirSync(joinPath(PLAT, file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  refuseRealWrite(tmp, "the real fleet home");
  writeFileSync(tmp, `${JSON.stringify({ v: 1, hashes } as SentState)}\n`);
  renameSync(tmp, file);
}

/** Forget what was delivered: the next wake carries the full set (`fleetctl wake compact`). */
export function resetLessonsSent(fleetHome: string): void {
  rmSync(lessonsSentPath(fleetHome), { force: true });
}

function lessonText(l: Lesson): string {
  const t = l.meaning.replace(/\s+/g, " ").trim();
  const cut =
    t.length > MAX_LESSON_CHARS ? `${t.slice(0, MAX_LESSON_CHARS - 1)}…` : t;
  return `${l.id} [${l.scope}/${l.target}] ${cut}`;
}

export interface LessonsDelta {
  /** True when nothing was delivered before: the block is the full set. */
  full: boolean;
  added: Lesson[];
  changed: Lesson[];
  removed: string[];
  /** The state to keep once this block is delivered. */
  next: Record<string, string>;
}

/**
 * Compare the active lessons with what was last delivered. `keepUnseen` keeps ids that are missing from
 * `lessons` (not counted as removed) unless they are in `removedIds`: used when Hindsight could not be
 * reached, so a lesson known only there is not reported gone.
 */
export function lessonsDelta(
  lessons: readonly Lesson[],
  sent: Record<string, string> | undefined,
  o: {
    keepUnseen?: boolean | ((id: string) => boolean);
    removedIds?: ReadonlySet<string>;
  } = {},
): LessonsDelta {
  const next: Record<string, string> = {};
  for (const l of lessons) next[l.id] = lessonContentHash(l);
  if (sent === undefined)
    return { full: true, added: [...lessons], changed: [], removed: [], next };
  const added: Lesson[] = [];
  const changed: Lesson[] = [];
  for (const l of lessons) {
    const before = sent[l.id];
    if (before === undefined) added.push(l);
    else if (before !== next[l.id]) changed.push(l);
  }
  const removed: string[] = [];
  for (const [id, hash] of Object.entries(sent)) {
    if (next[id] !== undefined) continue;
    const keep =
      typeof o.keepUnseen === "function"
        ? o.keepUnseen(id)
        : o.keepUnseen === true;
    if (keep && o.removedIds?.has(id) !== true) {
      next[id] = hash;
      continue;
    }
    removed.push(id);
  }
  return { full: false, added, changed, removed, next };
}

/** The block's text on one line, or "" when there is nothing to say. */
export function formatLessonsBlock(d: LessonsDelta): string {
  if (d.full) {
    if (d.added.length === 0) return "";
    return `Lessons (${LESSONS_HEAD}; the full set, ${d.added.length}): ${d.added.map(lessonText).join(" | ")}.`;
  }
  const lines = [
    ...d.added.map((l) => `+ ${lessonText(l)}`),
    ...d.changed.map((l) => `~ ${lessonText(l)}`),
    ...d.removed.map((id) => `- ${id}`),
  ];
  if (lines.length === 0) return "";
  return `Lessons changed (${LESSONS_HEAD}): ${lines.join(" | ")}.`;
}

export interface LessonsWakeBlock {
  text: string;
  /** Record the block as delivered; call only after the wake reached the First Mate. */
  commit: () => void;
}

/**
 * The lessons block for the next wake: every active lesson from the local ledgers and Hindsight, compared
 * with what was last delivered. Never throws: a failure gives an empty block that commits nothing.
 */
export async function lessonsWakeBlock(
  o: LessonStoreOptions & {
    load?: typeof loadActiveLessons;
  } = {},
): Promise<LessonsWakeBlock> {
  const none: LessonsWakeBlock = { text: "", commit: () => {} };
  let home: string;
  try {
    home = getFleetHome(o);
  } catch {
    return none;
  }
  try {
    const got = await (o.load ?? loadActiveLessons)({
      ...o,
      allSpacedocks: true,
    });
    // A source that could not be read this time keeps what it last gave: a lesson known only to
    // Hindsight, or a PRM library lesson while the library folder is out of reach, is not reported gone.
    const hindsightDown =
      got.hindsightExpected === true && !got.hindsightReachable;
    const libraryDown =
      got.libraryExpected === true && got.libraryReachable !== true;
    const delta = lessonsDelta(got.lessons, readLessonsSent(home), {
      keepUnseen: (id) => (isLibraryLessonId(id) ? libraryDown : hindsightDown),
      removedIds: got.removedIds,
    });
    return {
      text: formatLessonsBlock(delta),
      commit: () => writeLessonsSent(home, delta.next),
    };
  } catch {
    return none;
  }
}
