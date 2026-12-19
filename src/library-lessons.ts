// Lessons from the PRM library (plan task P15.SS3.SH1.T3). The owner keeps his rules and lessons in his
// library, a git repository on every Sector (PC, Mac, ROG). Three of its pages are read as standing
// lessons, next to the lessons the fleet already keeps (ledgers, Hindsight, the lesson scan):
//   - `skills/prm-rules/rule-pack.md`: every item under a numbered section (`## 3. Finishing ...`);
//   - `wiki/projects/*-retrospective.md`: every item under a lessons section ("Lessons", "Keep doing",
//     "Change next time");
//   - `wiki/FAILURE-LOG.md`: every paragraph or item under "The pattern".
// Each becomes a fleet-scoped lesson whose id starts `lib:` and names its page and place
// (`lib:rule-pack:3.2`, `lib:retro:fleetcommand:4`, `lib:failure-log:pattern:1`) and whose source is
// `library:<page>#<section>`. The pages are read on every load, so an edit to a page changes the lesson
// and a removed item removes it. FleetCommand only reads them: nothing here writes to the library, and
// `fleetctl lesson rm` and the lesson scan leave a library lesson alone (a change goes to the library).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Lesson } from "./lessons.ts";

export const LIBRARY_ID_PREFIX = "lib:";
export const LIBRARY_SOURCE_PREFIX = "library:";
export const LIBRARY_ENV = "FLEETCTL_PRM_LIBRARY";
export const NO_LIBRARY_ENV = "FLEETCTL_NO_LIBRARY";
export const RULE_PACK_PAGE = "skills/prm-rules/rule-pack.md";
export const RETRO_DIR = "wiki/projects";
export const FAILURE_LOG_PAGE = "wiki/FAILURE-LOG.md";

export interface LibraryOptions {
  home?: string;
  platform?: string;
  env?: Record<string, string | undefined>;
  /** The library's folder; default: `FLEETCTL_PRM_LIBRARY`, then the usual places on this Sector. */
  libraryRoot?: string;
}

export interface LibraryLoad {
  lessons: Lesson[];
  /** The library folder read, when one was found. */
  root?: string;
  /** False when the library is turned off (`FLEETCTL_NO_LIBRARY=1`) and no folder was named. */
  expected: boolean;
  /** True when the folder was found and read. */
  reachable: boolean;
  error?: string;
}

/** True for a lesson that comes from the PRM library (read-only from FleetCommand's side). */
export function isLibraryLessonId(id: string): boolean {
  return id.startsWith(LIBRARY_ID_PREFIX);
}

function looksLikeLibrary(dir: string): boolean {
  return (
    existsSync(join(dir, ...RULE_PACK_PAGE.split("/"))) ||
    existsSync(join(dir, ...FAILURE_LOG_PAGE.split("/")))
  );
}

/** The places the library is cloned on the owner's Sectors, in the order they are tried. */
export function libraryCandidates(o: LibraryOptions = {}): string[] {
  const home = o.home ?? homedir();
  const platform = o.platform ?? process.platform;
  const out: string[] = [];
  if (platform === "win32") out.push("W:\\Code\\GitHub\\PRMLLMLibrary");
  out.push(
    join(home, "Documents", "GitHub", "PRMLLMLibrary"),
    join(home, "Code", "GitHub", "PRMLLMLibrary"),
    join(home, "GitHub", "PRMLLMLibrary"),
  );
  return out;
}

/** The library's folder on this Sector, or undefined when it is turned off or not found. */
export function findLibraryRoot(o: LibraryOptions = {}): {
  root?: string;
  expected: boolean;
} {
  if (o.libraryRoot !== undefined)
    return { root: o.libraryRoot, expected: true };
  const env = o.env ?? process.env;
  const named = env[LIBRARY_ENV]?.trim();
  if (named !== undefined && named !== "")
    return { root: named, expected: true };
  if (env[NO_LIBRARY_ENV] === "1") return { expected: false };
  for (const c of libraryCandidates(o))
    if (looksLikeLibrary(c)) return { root: c, expected: true };
  return { expected: true };
}

export interface MarkdownItem {
  /** The heading of the section the item sits in, without the `#` marks. */
  heading: string;
  /** A bold label line above the item inside its section (`**Keep**`), when there is one. */
  label?: string;
  /** The item's text as written, lines joined with a space. */
  text: string;
}

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
// A top-level item starts at the margin (one space allowed); a more indented one belongs to the item above.
const BULLET = /^( ?)(?:[-*+]|\d+[.)])\s+(.*)$/;
const LABEL = /^\*\*([^*]+?)\*\*:?\s*$/;

/**
 * The items under the sections whose heading `wanted` accepts: each list item (with its wrapped and
 * nested lines) or, where the section has plain paragraphs, each paragraph. A deeper heading stays in
 * its section; a heading as deep or shallower ends it. Front matter, code blocks and tables are skipped.
 */
export function markdownItems(
  md: string,
  wanted: (heading: string) => boolean,
): MarkdownItem[] {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, n) => n > 0 && l.trim() === "---");
    if (end > 0) i = end + 1;
  }
  const items: MarkdownItem[] = [];
  let section: { heading: string; level: number } | undefined;
  let label: string | undefined;
  let cur: string[] | undefined;
  let fence = false;
  const flush = () => {
    if (cur !== undefined && section !== undefined) {
      const text = cur.join(" ").replace(/\s+/g, " ").trim();
      if (text !== "")
        items.push({
          heading: section.heading,
          ...(label === undefined ? {} : { label }),
          text,
        });
    }
    cur = undefined;
  };
  for (; i < lines.length; i++) {
    const line = lines[i] as string;
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      flush();
      continue;
    }
    if (fence) continue;
    const h = HEADING.exec(line);
    if (h !== null) {
      flush();
      const level = (h[1] as string).length;
      const heading = (h[2] as string).trim();
      if (section !== undefined && level > section.level) continue;
      section = wanted(heading) ? { heading, level } : undefined;
      label = undefined;
      continue;
    }
    if (section === undefined) continue;
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (
      /^\s*\|/.test(line) ||
      /^\s*---+\s*$/.test(line) ||
      /^\s*<!--.*-->\s*$/.test(line)
    ) {
      flush();
      continue;
    }
    const lab = LABEL.exec(line.trim());
    if (lab !== null) {
      flush();
      label = (lab[1] as string).trim();
      continue;
    }
    const b = BULLET.exec(line);
    if (b !== null) {
      flush();
      cur = [b[2] as string];
      continue;
    }
    if (cur === undefined) cur = [];
    cur.push(line.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, ""));
  }
  flush();
  return items;
}

function plain(text: string): string {
  return text
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function mtime(file: string): string {
  try {
    return statSync(file).mtime.toISOString();
  } catch {
    return new Date(0).toISOString();
  }
}

function lessonOf(
  id: string,
  page: string,
  section: string,
  text: string,
  created: string,
  prefix?: string,
): Lesson {
  const meaning = plain(prefix === undefined ? text : `${prefix}: ${text}`);
  return {
    id,
    scope: "fleet",
    target: "fleet",
    words: text,
    meaning,
    source: `${LIBRARY_SOURCE_PREFIX}${page}#${section}`,
    created,
  };
}

/** The rule pack's items: `lib:rule-pack:<section number>.<n>`, one per item of a numbered section. */
export function rulePackLessons(md: string, created: string): Lesson[] {
  const numbered = /^(\d+)\.\s+/;
  const counts = new Map<string, number>();
  return markdownItems(md, (h) => numbered.test(h)).map((it) => {
    const num = (numbered.exec(it.heading) as RegExpExecArray)[1] as string;
    const n = (counts.get(num) ?? 0) + 1;
    counts.set(num, n);
    return lessonOf(
      `${LIBRARY_ID_PREFIX}rule-pack:${num}.${n}`,
      RULE_PACK_PAGE,
      it.heading,
      it.text,
      created,
    );
  });
}

const RETRO_LESSONS = /\blessons?\b|keep doing|change next time/i;

/** A retrospective's lessons: `lib:retro:<project>:<n>`, labelled "Keep" or "Change" where the page says so. */
export function retrospectiveLessons(
  project: string,
  page: string,
  md: string,
  created: string,
): Lesson[] {
  return markdownItems(md, (h) => RETRO_LESSONS.test(h)).map((it, i) => {
    const bare = it.heading.replace(/^\d+\.\s+/, "");
    const prefix = it.label ?? bare;
    return lessonOf(
      `${LIBRARY_ID_PREFIX}retro:${project}:${i + 1}`,
      page,
      it.heading,
      it.text,
      created,
      prefix,
    );
  });
}

/** The failure log's Pattern section: `lib:failure-log:pattern:<n>`, one per paragraph or item. */
export function failurePatternLessons(md: string, created: string): Lesson[] {
  return markdownItems(md, (h) =>
    /^(the\s+)?pattern$/i.test(h.replace(/^\d+\.\s+/, "")),
  ).map((it, i) =>
    lessonOf(
      `${LIBRARY_ID_PREFIX}failure-log:pattern:${i + 1}`,
      FAILURE_LOG_PAGE,
      it.heading,
      it.text,
      created,
    ),
  );
}

function readPage(
  root: string,
  page: string,
): { md: string; created: string } | undefined {
  const file = join(root, ...page.split("/"));
  if (!existsSync(file)) return undefined;
  return { md: readFileSync(file, "utf8"), created: mtime(file) };
}

/**
 * Read the library's lessons from its pages as they are now. Never throws and never writes: a missing
 * library gives no lessons with `reachable: false`; a missing page is skipped.
 */
export function loadLibraryLessons(o: LibraryOptions = {}): LibraryLoad {
  const found = findLibraryRoot(o);
  if (found.root === undefined)
    return { lessons: [], expected: found.expected, reachable: false };
  const root = found.root;
  if (!existsSync(root))
    return {
      lessons: [],
      root,
      expected: true,
      reachable: false,
      error: `${root} does not exist`,
    };
  try {
    const lessons: Lesson[] = [];
    const pack = readPage(root, RULE_PACK_PAGE);
    if (pack !== undefined)
      lessons.push(...rulePackLessons(pack.md, pack.created));
    const retroDir = join(root, ...RETRO_DIR.split("/"));
    if (existsSync(retroDir)) {
      for (const name of readdirSync(retroDir).sort()) {
        const m = /^(.+)-retrospective\.md$/i.exec(name);
        if (m === null) continue;
        const page = `${RETRO_DIR}/${name}`;
        const got = readPage(root, page);
        if (got !== undefined)
          lessons.push(
            ...retrospectiveLessons(
              (m[1] as string).toLowerCase(),
              page,
              got.md,
              got.created,
            ),
          );
      }
    }
    const log = readPage(root, FAILURE_LOG_PAGE);
    if (log !== undefined)
      lessons.push(...failurePatternLessons(log.md, log.created));
    return { lessons, root, expected: true, reachable: true };
  } catch (e) {
    return {
      lessons: [],
      root,
      expected: true,
      reachable: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
