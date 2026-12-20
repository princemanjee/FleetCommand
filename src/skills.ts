// Skills in Berths (task P18.SS4.SH1.T1): resolve skills named on Tasks and agent cards from
// the owner's skills library and copy them into the Berth's skills folder at dispatch.
// Standard library only; every path goes through ./paths.ts.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join as hostJoin } from "node:path";
import { getFleetHome, readFleetSettings } from "./fleet-home.ts";
import {
  isReservedWindowsName,
  joinPath,
  normalizePath,
  type Platform,
} from "./paths.ts";
import type { PlanItem } from "./plan-store.ts";
import { EMBEDDED_SKILLS } from "./skills-embedded.ts";
import { type RosterAgent, readRoster } from "./roster.ts";

/** The required skill descriptor file inside each skill folder. */
export const SKILL_DESCRIPTOR = "SKILL.md";

/** Environment variable that overrides the owner's skills library folder(s). */
export const SKILLS_DIR_ENV = "FLEET_SKILLS_DIR";

/** Default relative path inside a Berth for copied skills when a Ship Class names none. */
export const DEFAULT_BERTH_SKILLS_DIR = ".claude/skills";

/** Safe single-folder skill name: letters, digits, ".", "_" and "-", starting with a letter or digit. */
const SAFE_SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export class SkillError extends Error {}

/** True when `name` is a safe single-folder skill name (no path traversal, slashes or whitespace). */
export function isValidSkillName(
  name: unknown,
  platform: Platform = process.platform as Platform,
): name is string {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name.length <= 128 &&
    name !== "." &&
    name !== ".." &&
    SAFE_SKILL_NAME.test(name) &&
    !isReservedWindowsName(name, platform)
  );
}

/** Validate one skill name, throwing SkillError with a clear reason if invalid. */
export function checkSkillName(
  name: string,
  platform: Platform = process.platform as Platform,
): string {
  if (!isValidSkillName(name, platform))
    throw new SkillError(
      `invalid skill name "${name}": use letters, digits, "-", "_" and "." with no path separators`,
    );
  return name;
}

/**
 * Parse a comma-separated `--skills` flag into deduplicated, validated skill names.
 * When `allowNone` is true, `"none"` clears the list to `[]`.
 */
export function parseSkillNames(
  raw: string,
  opts: { allowNone?: boolean; platform?: Platform } = {},
): string[] {
  const trimmed = raw.trim();
  if (trimmed === "" || (opts.allowNone && trimmed === "none")) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const name = part.trim();
    if (name === "") continue;
    checkSkillName(name, opts.platform);
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** Environment variable that names the built-in skills folder in place of the one that ships with fleetctl. */
export const BUILTIN_SKILLS_DIR_ENV = "FLEET_BUILTIN_SKILLS_DIR";

/**
 * The built-in skills folder shipped with fleetctl: the repo's `skills/` when running from the
 * source tree, else a `skills/` folder beside the compiled binary. Undefined where there is none.
 */
export function builtinSkillsDir(
  o: {
    env?: Record<string, string | undefined>;
    srcDir?: string;
    execPath?: string;
  } = {},
): string | undefined {
  const env = o.env ?? process.env;
  const named = env[BUILTIN_SKILLS_DIR_ENV];
  if (named !== undefined && named.trim() !== "") {
    return isDir(named.trim()) ? named.trim() : undefined;
  }
  const srcDir = o.srcDir ?? import.meta.dir;
  if (srcDir.includes("src")) {
    const fromSource = hostJoin(dirname(srcDir), "skills");
    if (isDir(fromSource)) return fromSource;
  }
  const beside = hostJoin(dirname(o.execPath ?? process.execPath), "skills");
  if (isDir(beside)) return beside;
  return extractEmbeddedSkills(
    hostJoin(getFleetHome({ env }), "builtin-skills"),
  );
}

/**
 * Write the built-in skills held inside the program to `dir` (`<dir>/<name>/SKILL.md`), so an
 * installed binary with no `skills/` folder beside it still has them (task P20.SS4.SH1.T2).
 * Files that already match are left alone; folders of skills this build no longer ships are
 * removed. Undefined when the folder cannot be written.
 */
export function extractEmbeddedSkills(
  dir: string,
  skills: ReadonlyArray<readonly [string, string]> = EMBEDDED_SKILLS,
): string | undefined {
  try {
    mkdirSync(dir, { recursive: true });
    const keep = new Set(skills.map(([name]) => name));
    for (const entry of readdirSync(dir)) {
      if (!keep.has(entry))
        rmSync(hostJoin(dir, entry), { recursive: true, force: true });
    }
    for (const [name, text] of skills) {
      const file = hostJoin(dir, name, SKILL_DESCRIPTOR);
      const same = existsSync(file) && readFileSync(file, "utf8") === text;
      if (same) continue;
      mkdirSync(hostJoin(dir, name), { recursive: true });
      writeFileSync(file, text);
    }
    return dir;
  } catch {
    return undefined;
  }
}

export interface SkillsLibraryOptions {
  /** The built-in skills folder, searched last; `null` leaves it out; default: the one shipped with fleetctl. */
  builtinDir?: string | null;
  /** Explicit skills library folder(s); overrides env, fleet setting and defaults. */
  skillsDir?: string | string[];
  platform?: Platform;
  home?: string;
  fleetHome?: string;
  env?: Record<string, string | undefined>;
}

/**
 * The owner's skills library folders to search, in priority order:
 * 1. Explicit `skillsDir` option (if given).
 * 2. `FLEET_SKILLS_DIR` environment variable (delimited by `;` on Windows, `:` elsewhere).
 * 3. `skills_dir` in the fleet home's `settings.json`.
 * 4. Standard user skills folders: `~/.agents/skills`, `~/.claude/skills`, `<fleet home>/skills`.
 * The built-in skills folder that ships with fleetctl is always searched last, so the owner's
 * own copy of a skill wins over a built-in of the same name.
 */
export function skillsLibraryDirs(o: SkillsLibraryOptions = {}): string[] {
  const platform = o.platform ?? (process.platform as Platform);
  const home = o.home ?? homedir();
  const env = o.env ?? process.env;
  const p = { platform, home };
  const dedupe = (list: string[]): string[] => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of list) {
      const t = raw.trim();
      if (t === "") continue;
      const n = normalizePath(t, p);
      const k = platform === "linux" ? n : n.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(n);
    }
    return out;
  };

  const builtin: string[] = [];
  if (o.builtinDir !== null) {
    const b = o.builtinDir ?? builtinSkillsDir({ env });
    if (b !== undefined) builtin.push(b);
  }

  if (o.skillsDir !== undefined) {
    const list = Array.isArray(o.skillsDir) ? o.skillsDir : [o.skillsDir];
    return dedupe([...list, ...builtin]);
  }

  const fromEnv = env[SKILLS_DIR_ENV];
  if (fromEnv !== undefined && fromEnv.trim() !== "") {
    const sep = platform === "win32" ? ";" : ":";
    return dedupe([...fromEnv.split(sep), ...builtin]);
  }

  const fleetHome = o.fleetHome ?? getFleetHome({ platform, home, env });
  const configured = readFleetSettings(fleetHome)?.skills_dir;
  if (configured !== undefined && configured.trim() !== "") {
    return dedupe([configured, ...builtin]);
  }

  return dedupe([
    joinPath(p, home, ".agents", "skills"),
    joinPath(p, home, ".claude", "skills"),
    joinPath(p, fleetHome, "skills"),
    ...builtin,
  ]);
}

/** One skill requested by one or more sources (e.g. `task P1.SS1.SH1.T1`, `agent card builder`). */
export interface NamedSkillRef {
  name: string;
  sources: string[];
}

/** Merge skill references by name, preserving first-seen order and deduplicating sources. */
export function mergeSkillRefs(
  entries: ReadonlyArray<{ name: string; source: string }>,
): NamedSkillRef[] {
  const byName = new Map<string, NamedSkillRef>();
  for (const e of entries) {
    const cur = byName.get(e.name);
    if (cur === undefined)
      byName.set(e.name, { name: e.name, sources: [e.source] });
    else if (!cur.sources.includes(e.source)) cur.sources.push(e.source);
  }
  return [...byName.values()];
}

/**
 * Every skill a Task needs at dispatch: the skills named on the Task itself plus, when the Task
 * has an `assignee` matching an agent card in the roster, that agent card's skills.
 */
export function collectTaskSkills(
  item: Pick<PlanItem, "id" | "skills" | "assignee">,
  opts: { fleetHome?: string; roster?: readonly RosterAgent[] } = {},
): NamedSkillRef[] {
  const entries: Array<{ name: string; source: string }> = [];
  for (const name of item.skills ?? []) {
    entries.push({ name, source: `task ${item.id}` });
  }
  if (item.assignee !== undefined && item.assignee !== "") {
    const roster = opts.roster ?? readRoster(opts.fleetHome);
    const card = roster.find((a) => a.name === item.assignee);
    if (card !== undefined) {
      for (const name of card.skills ?? []) {
        entries.push({ name, source: `agent card ${card.name}` });
      }
    }
  }
  return mergeSkillRefs(entries);
}

/** A skill located in the owner's skills library and ready to copy or lint. */
export interface ResolvedSkill {
  name: string;
  sources: string[];
  /** Folder in the owner's library (`<library>/<name>`). */
  sourceDir: string;
  /** Descriptor file inside `sourceDir` (`<library>/<name>/SKILL.md`). */
  skillFile: string;
}

/** A skill that could not be located or validated in the owner's skills library. */
export interface MissingSkill {
  name: string;
  sources: string[];
  reason: string;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Look up every requested skill in the owner's skills library. Returns the skills found and
 * clear reasons for any that are missing or incomplete.
 */
export function resolveSkillsFromLibrary(
  refs: readonly NamedSkillRef[],
  opts: SkillsLibraryOptions = {},
): { found: ResolvedSkill[]; missing: MissingSkill[]; searched: string[] } {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const p = { platform, home };
  const searched = skillsLibraryDirs(opts);
  const found: ResolvedSkill[] = [];
  const missing: MissingSkill[] = [];

  for (const ref of refs) {
    const who =
      ref.sources.length > 0 ? ` (named by ${ref.sources.join(", ")})` : "";
    if (!isValidSkillName(ref.name, platform)) {
      missing.push({
        name: ref.name,
        sources: ref.sources,
        reason: `invalid skill name "${ref.name}"${who}: use letters, digits, "-", "_" and "." with no path separators`,
      });
      continue;
    }
    let matched: ResolvedSkill | undefined;
    let incompleteDir: string | undefined;
    for (const root of searched) {
      const dir = joinPath(p, root, ref.name);
      if (!isDir(dir)) continue;
      const file = joinPath(p, dir, SKILL_DESCRIPTOR);
      if (isFile(file)) {
        matched = {
          name: ref.name,
          sources: ref.sources,
          sourceDir: dir,
          skillFile: file,
        };
        break;
      }
      if (incompleteDir === undefined) incompleteDir = dir;
    }
    if (matched !== undefined) found.push(matched);
    else if (incompleteDir !== undefined) {
      missing.push({
        name: ref.name,
        sources: ref.sources,
        reason: `skill "${ref.name}"${who} in ${incompleteDir} is missing ${SKILL_DESCRIPTOR}`,
      });
    } else {
      const where =
        searched.length > 0
          ? searched.join(", ")
          : "(no skills library folders)";
      missing.push({
        name: ref.name,
        sources: ref.sources,
        reason: `skill "${ref.name}"${who} not found in skills library (searched: ${where})`,
      });
    }
  }
  return { found, missing, searched };
}

/** A plugin skill name: `plugin:skill`, each half a safe single-folder name. */
export function parsePluginSkillName(
  name: string,
  platform: Platform = process.platform as Platform,
): { plugin: string; skill: string } | undefined {
  const i = name.indexOf(":");
  if (i < 0 || name.indexOf(":", i + 1) >= 0) return undefined;
  const plugin = name.slice(0, i);
  const skill = name.slice(i + 1);
  return isValidSkillName(plugin, platform) && isValidSkillName(skill, platform)
    ? { plugin, skill }
    : undefined;
}

/** How deep under a plugin's `skills/` folder a skill folder is looked for. */
const PLUGIN_SKILL_DEPTH = 6;

function findSkillFolder(
  dir: string,
  skill: string,
  depth: number,
  p: { platform: Platform; home: string },
): string | undefined {
  if (depth > PLUGIN_SKILL_DEPTH) return undefined;
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const subdirs = entries
    .filter((e) => e.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const e of subdirs) {
    if (e.name !== skill) continue;
    const file = joinPath(p, dir, e.name, SKILL_DESCRIPTOR);
    if (isFile(file)) return file;
  }
  for (const e of subdirs) {
    const found = findSkillFolder(
      joinPath(p, dir, e.name),
      skill,
      depth + 1,
      p,
    );
    if (found !== undefined) return found;
  }
  return undefined;
}

function subdirNames(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Find a `plugin:skill` skill's SKILL.md at any depth under the plugin's `skills/` folder, in the
 * plugin cache (`~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/skills/`) or the synced
 * plugin folder (`~/.claude/plugins/synced/<id>/<plugin>/skills/`; a plugin synced twice sits in
 * `<plugin>~g2` and so on). Returns the file, or undefined when no plugin folder holds it.
 */
export function resolvePluginSkill(
  name: string,
  opts: { home?: string; platform?: Platform } = {},
): { skillFile: string; searched: string[] } | undefined {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const p = { platform, home };
  const parsed = parsePluginSkillName(name, platform);
  if (parsed === undefined) return undefined;
  const base = joinPath(p, home, ".claude", "plugins");
  const roots: string[] = [];
  const cache = joinPath(p, base, "cache");
  for (const market of subdirNames(cache)) {
    const pluginDir = joinPath(p, cache, market, parsed.plugin);
    for (const version of subdirNames(pluginDir))
      roots.push(joinPath(p, pluginDir, version, "skills"));
  }
  const synced = joinPath(p, base, "synced");
  for (const id of subdirNames(synced))
    for (const folder of subdirNames(joinPath(p, synced, id)))
      if (folder === parsed.plugin || folder.startsWith(`${parsed.plugin}~`))
        roots.push(joinPath(p, synced, id, folder, "skills"));
  for (const root of roots) {
    const file = findSkillFolder(root, parsed.skill, 0, p);
    if (file !== undefined) return { skillFile: file, searched: roots };
  }
  return undefined;
}

/**
 * Resolve skills named by an agent template. Like `resolveSkillsFromLibrary`, but a
 * `plugin:skill` name is found in the plugin cache and the synced plugin folder.
 */
export function resolveTemplateSkills(
  refs: readonly NamedSkillRef[],
  opts: SkillsLibraryOptions = {},
): { found: string[]; missing: MissingSkill[] } {
  const platform = opts.platform ?? (process.platform as Platform);
  const plain = refs.filter((r) => !r.name.includes(":"));
  const lib = resolveSkillsFromLibrary(plain, opts);
  const found = lib.found.map((f) => f.skillFile);
  const missing = [...lib.missing];
  for (const ref of refs) {
    if (!ref.name.includes(":")) continue;
    const who =
      ref.sources.length > 0 ? ` (named by ${ref.sources.join(", ")})` : "";
    if (parsePluginSkillName(ref.name, platform) === undefined) {
      missing.push({
        name: ref.name,
        sources: ref.sources,
        reason: `invalid plugin skill name "${ref.name}"${who}: use plugin:skill, each half letters, digits, "-", "_" and "."`,
      });
      continue;
    }
    const hit = resolvePluginSkill(ref.name, opts);
    if (hit !== undefined) found.push(hit.skillFile);
    else
      missing.push({
        name: ref.name,
        sources: ref.sources,
        reason: `skill "${ref.name}"${who} not found in the plugin cache or the synced plugin folder`,
      });
  }
  return { found, missing };
}

/** One clear message describing every missing skill for dispatch refusal. */
export function formatMissingSkills(missing: readonly MissingSkill[]): string {
  return missing.map((m) => m.reason).join("; ");
}

/** Where copied skills live inside a Berth for the given Ship Class. */
export function berthSkillsDir(
  berthPath: string,
  opts: {
    skillsDirRel?: string;
    platform?: Platform;
    home?: string;
  } = {},
): string {
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home };
  const rel = opts.skillsDirRel ?? DEFAULT_BERTH_SKILLS_DIR;
  return joinPath(p, berthPath, rel);
}

/** Ensure a copied skill folder inside a Berth is ignored by git so the worktree stays clean. */
function ignoreCopiedSkill(
  destDir: string,
  p: { platform: Platform; home?: string },
): void {
  const gi = joinPath(p, destDir, ".gitignore");
  const existing = existsSync(gi) ? readFileSync(gi, "utf8") : "";
  if (existing.split(/\r?\n/).some((line) => line.trim() === "*")) return;
  const lead = existing === "" || existing.endsWith("\n") ? "" : "\n";
  writeFileSync(gi, `${existing}${lead}*\n`);
}

/**
 * Copy resolved skills from the owner's skills library into the Berth's skills folder.
 * Symlinks inside the library are dereferenced so the Berth is self-contained (including
 * inside a Berth sandbox), and each copied folder carries a local `.gitignore` (`*`) so
 * git status stays clean and skills are never accidentally committed.
 */
export function copySkillsToBerth(
  berthPath: string,
  skills: readonly ResolvedSkill[],
  opts: {
    skillsDirRel?: string;
    platform?: Platform;
    home?: string;
  } = {},
): { dir: string; copied: string[] } {
  const platform = opts.platform ?? (process.platform as Platform);
  const p = { platform, home: opts.home };
  const dir = berthSkillsDir(berthPath, opts);
  if (skills.length === 0) return { dir, copied: [] };
  mkdirSync(dir, { recursive: true });
  const copied: string[] = [];
  for (const s of skills) {
    const dest = joinPath(p, dir, s.name);
    if (existsSync(dest)) rmSync(dest, { recursive: true, force: true });
    cpSync(s.sourceDir, dest, { recursive: true, dereference: true });
    ignoreCopiedSkill(dest, p);
    copied.push(s.name);
  }
  return { dir, copied };
}

/** Where a Task's skill comes from: the folder shipped with fleetctl, the owner's library, or nowhere. */
export type SkillSource = "built-in" | "library" | "missing";

export interface SkillWhere {
  name: string;
  source: SkillSource;
  /** The skill folder that would be copied; absent when the skill is missing. */
  dir?: string;
}

/**
 * Say where each named skill would come from at dispatch, by the same search a dispatch makes:
 * the owner's library first, the built-in folder last.
 */
export function skillSources(
  names: readonly string[],
  opts: SkillsLibraryOptions = {},
): SkillWhere[] {
  const platform = opts.platform ?? (process.platform as Platform);
  const home = opts.home ?? homedir();
  const builtin =
    opts.builtinDir === null
      ? undefined
      : (opts.builtinDir ?? builtinSkillsDir({ env: opts.env }));
  const key = (s: string): string => {
    const n = normalizePath(s, { platform, home });
    return platform === "linux" ? n : n.toLowerCase();
  };
  const builtinKey = builtin === undefined ? undefined : key(builtin);
  const { found, missing } = resolveSkillsFromLibrary(
    names.map((name) => ({ name, sources: [] })),
    opts,
  );
  const byName = new Map<string, SkillWhere>();
  for (const f of found) {
    byName.set(f.name, {
      name: f.name,
      source:
        builtinKey !== undefined && key(dirname(f.sourceDir)) === builtinKey
          ? "built-in"
          : "library",
      dir: f.sourceDir,
    });
  }
  for (const m of missing)
    byName.set(m.name, { name: m.name, source: "missing" });
  return names.map((n) => byName.get(n) ?? { name: n, source: "missing" });
}

/** `fleetctl skills where <name>... [--json]`: say whether each skill is built-in or from the owner's library. */
export function runSkillsWhere(
  args: string[],
  io: { out: (s: string) => void; err: (s: string) => void },
): number {
  const json = args.includes("--json");
  const names = args.filter((a) => a !== "--json");
  if (names.length === 0 || names.some((n) => n.startsWith("--"))) {
    io.err("Usage: fleetctl skills where <name>... [--json]");
    return 2;
  }
  const rows = skillSources(names);
  if (json) io.out(JSON.stringify(rows));
  else
    for (const r of rows)
      io.out(`${r.name}: ${r.source}${r.dir ? ` (${r.dir})` : ""}`);
  return 0;
}
