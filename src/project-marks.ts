// Dated marks for projects (task P34.SS4.SH1.T1), as the member list keeps them for machines
// (src/fleet-roster.ts): each removal and each registration of a project is a mark, the newer one
// wins on every machine, and `fleetctl sector sync` carries the marks. So a removal reaches every
// machine, a machine that was off cannot bring the project back, and registering it again later
// wins in turn. Only a machine's list of projects changes: no folder is touched, and a project is
// never added to a machine that did not have it. Standard library only.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import {
  isTemporaryProject,
  readFleetSettings,
  readSpacedockRegistry,
  registryKey,
  type SpacedockEntry,
  writeSpacedockRegistry,
} from "./fleet-home.ts";
import { joinPath, type Platform } from "./paths.ts";
import { toPortable } from "./portable-path.ts";
import { refuseRealWrite } from "./test-guard.ts";

export const PROJECT_MARKS_FILE = "project-marks.json";

export interface ProjectMark {
  /** The folder as every machine writes it (src/portable-path.ts). */
  path: string;
  name: string;
  removed: boolean;
  /** Only the project at `path`: the machine that removed it still had another of this name. */
  exact?: boolean;
  changed_ms: number;
  changed_by: string;
}

interface Store {
  marks: ProjectMark[];
  /** The entries taken off this machine's list, for a later registration to put back. */
  held: SpacedockEntry[];
}

const here = { platform: process.platform as Platform };

function storeFile(homeDir: string): string {
  return joinPath(here, homeDir, PROJECT_MARKS_FILE);
}

function isMark(v: unknown): v is ProjectMark {
  const m = v as Partial<ProjectMark> | null;
  return (
    typeof m?.path === "string" &&
    typeof m.name === "string" &&
    typeof m.removed === "boolean" &&
    typeof m.changed_ms === "number" &&
    typeof m.changed_by === "string"
  );
}

function readStore(homeDir: string): Store {
  try {
    const s = JSON.parse(readFileSync(storeFile(homeDir), "utf8"));
    return {
      marks: Array.isArray(s.marks) ? s.marks.filter(isMark) : [],
      held: Array.isArray(s.held) ? s.held : [],
    };
  } catch {
    return { marks: [], held: [] };
  }
}

function writeStore(homeDir: string, s: Store): void {
  refuseRealWrite(storeFile(homeDir), "the real fleet home");
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(
    storeFile(homeDir),
    `${JSON.stringify({ schema_version: 1, ...s }, null, 2)}\n`,
  );
}

/** Every mark this machine knows, to send to another. */
export function readProjectMarks(homeDir: string): ProjectMark[] {
  return readStore(homeDir).marks;
}

const fold = (s: string) => s.toLowerCase();
const portable = (e: SpacedockEntry, homeDir: string) =>
  toPortable(String(e.path), { fleetHome: homeDir });
/**
 * A name and folder name: what is left to know a project by where machines lay folders out
 * differently. The folder name is read as text: a portable `~/…` path cannot be normalised here.
 */
const label = (name: string, path: string) =>
  fold(`${name}\n${path.split(/[\\/]/).filter(Boolean).pop() ?? ""}`);
const newer = (a: ProjectMark, b: ProjectMark) =>
  a.changed_ms !== b.changed_ms
    ? a.changed_ms > b.changed_ms
    : a.changed_by !== b.changed_by
      ? a.changed_by > b.changed_by
      : a.removed && !b.removed;

/** The marks with this one in place of an older mark for the same folder. */
function withMark(marks: ProjectMark[], mark: ProjectMark): ProjectMark[] {
  const have = marks.find((m) => fold(m.path) === fold(mark.path));
  if (have !== undefined && !newer(mark, have)) return marks;
  return [...marks.filter((m) => m !== have), mark];
}

/** The newest mark that speaks of this entry, `among` being every entry this machine knows. */
function markFor(
  e: SpacedockEntry,
  marks: ProjectMark[],
  among: SpacedockEntry[],
  homeDir: string,
): ProjectMark | undefined {
  const path = fold(portable(e, homeDir));
  const mine = label(e.name, String(e.path));
  const alone =
    among.filter((x) => label(x.name, String(x.path)) === mine).length === 1;
  return marks
    .filter(
      (m) =>
        fold(m.path) === path ||
        (alone && m.exact !== true && label(m.name, m.path) === mine),
    )
    .reduce<ProjectMark | undefined>(
      (best, m) => (best === undefined || newer(m, best) ? m : best),
      undefined,
    );
}

/**
 * Mark what a change of this machine's list did: a project that left it was removed, one that
 * joined it was registered. A temporary project in a real fleet home is never marked.
 */
export function noteRegistryChange(
  homeDir: string,
  before: SpacedockEntry[],
  after: SpacedockEntry[],
): void {
  const key = (e: SpacedockEntry) => registryKey(String(e.path), here);
  const had = new Set(before.map(key));
  const has = new Set(after.map(key));
  const real = (e: SpacedockEntry) =>
    !isTemporaryProject(String(e.path), homeDir);
  const gone = before.filter((e) => !has.has(key(e)) && real(e));
  const joined = after.filter((e) => !had.has(key(e)) && real(e));
  if (gone.length === 0 && joined.length === 0) return;

  const store = readStore(homeDir);
  const by = readFleetSettings(homeDir)?.fleet_name ?? hostname();
  const mark = (e: SpacedockEntry, removed: boolean) => {
    const path = portable(e, homeDir);
    const last = markFor(e, store.marks, after, homeDir)?.changed_ms ?? 0;
    const twin = after.some(
      (x) => label(x.name, String(x.path)) === label(e.name, String(e.path)),
    );
    store.marks = withMark(store.marks, {
      path,
      name: e.name,
      removed,
      ...(removed && twin ? { exact: true } : {}),
      changed_ms: Math.max(Date.now(), last + 1),
      changed_by: by,
    });
    store.held = store.held.filter(
      (x) => fold(portable(x, homeDir)) !== fold(path),
    );
    if (removed) store.held.push(e);
  };
  for (const e of gone) mark(e, true);
  for (const e of joined) mark(e, false);
  writeStore(homeDir, store);
}

/**
 * Merge another machine's marks into this one's and bring this machine's list in line: a removed
 * project leaves it, and one registered again returns when its folder is here. Returns what was
 * done, a line each.
 */
export function mergeProjectMarks(
  homeDir: string,
  incoming: unknown,
): string[] {
  const store = readStore(homeDir);
  for (const m of Array.isArray(incoming) ? incoming.filter(isMark) : [])
    store.marks = withMark(store.marks, m);

  const entries = readSpacedockRegistry(homeDir);
  const known = [...entries, ...store.held];
  const done: string[] = [];
  const kept: SpacedockEntry[] = [];
  const held: SpacedockEntry[] = [];
  for (const e of entries) {
    const m = markFor(e, store.marks, known, homeDir);
    // An entry made after the removal is the newer fact, marked or not.
    const since = Date.parse(e.registered_at ?? "") || 0;
    if (m?.removed === true && m.changed_ms >= since) {
      held.push(e);
      done.push(`took ${e.name} off the list of projects (its folder stays)`);
    } else kept.push(e);
  }
  for (const e of store.held) {
    const m = markFor(e, store.marks, known, homeDir);
    if (m?.removed === false && existsSync(String(e.path))) {
      kept.push({ ...e, registered_at: new Date(m.changed_ms).toISOString() });
      done.push(`put ${e.name} back on the list of projects`);
    } else held.push(e);
  }
  if (done.length > 0) writeSpacedockRegistry(homeDir, kept, { marks: false });
  writeStore(homeDir, { marks: store.marks, held });
  return done;
}
