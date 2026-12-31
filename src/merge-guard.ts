// The two guards `fleetctl ship merge` puts in front of a merge (plan task P8.SS1.SH1.T54):
// a branch may not quietly change the rules it is checked by (biome.json, tsconfig.json, the
// package.json scripts, and each present ecosystem's lint and test configs, decision D19) unless
// its Task names the file, and the merged tree must pass the
// repository's check (the charter's `verify.check`, else the package.json `check` script).
// Workers had reported done after deleting biome.json or setting biome `root: false`; these
// guards catch both before anything moves.
// The check worktree lives under the repository's own `.fleet/`, never in the system temp
// folder (owner rule: nothing runs on C: or in the profile).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, win32 } from "node:path";
import {
  type CheckWatch,
  endDeadChecks,
  liveCheckDirs,
  watchCheck,
} from "./check-procs.ts";
import {
  type FileProbe,
  fsIsFile,
  type Platform,
  resolveProgram,
  whichAll,
} from "./paths.ts";
import { sampleParents } from "./process-tree.ts";
import { installFolders } from "./program-path.ts";
import { forkPoint } from "./fork-point.ts";
import { readMergeTree } from "./merge-tree.ts";
import { TEST_LOCK_HELD_ENV, takeTestLock, testLockPath } from "./test-lock.ts";
import {
  checkSettings,
  findPassedRun,
  RECORD_ENV,
  runTools,
  SKIP_PASSED_ENV,
  SKIPPED_WORD,
  treeOfCommit,
} from "./test-passed.ts";
import { parseToml } from "./toml.ts";
import { lowerPriority } from "./work-priority.ts";

/** Files whose change alters how a branch is checked, in every repository. Matched by name at any depth. */
export const GUARDED_CONFIGS = ["biome.json", "biome.jsonc", "tsconfig.json"];

/** Build and hook files every repository may have that run its check (D19). */
const ANY_ECOSYSTEM = ["Makefile", "justfile", ".pre-commit-config.yaml"];

/**
 * The guarded defaults of each ecosystem (D19): an ecosystem's files are guarded when the merge
 * base holds one of its marker files or one of its guarded files, at any depth. Names match the
 * file name (not the folder), case aside; `*` stands for any run of characters.
 * `pyproject.toml` and `setup.cfg` mark Python here but are not guarded whole: only their
 * tool sections are, wherever they sit (see `toolSectionsAt`).
 */
export const ECOSYSTEMS: {
  name: string;
  markers: string[];
  guarded: string[];
}[] = [
  {
    name: "JavaScript and TypeScript",
    markers: ["package.json"],
    guarded: [
      "eslint.config.*",
      ".eslintrc*",
      "vitest.config.*",
      "jest.config.*",
    ],
  },
  {
    name: "Python",
    markers: ["pyproject.toml", "setup.cfg", "setup.py", "requirements.txt"],
    guarded: [
      "ruff.toml",
      ".ruff.toml",
      "pytest.ini",
      "tox.ini",
      "mypy.ini",
      ".flake8",
    ],
  },
  {
    name: "Go",
    markers: ["go.mod"],
    guarded: [".golangci.yml", ".golangci.yaml"],
  },
  {
    name: "Rust",
    markers: ["Cargo.toml"],
    guarded: ["clippy.toml", "rustfmt.toml", ".rustfmt.toml"],
  },
];

/** Whether file name `name` matches pattern `pattern` (`*` is any run of characters), case aside. */
function nameMatches(name: string, pattern: string): boolean {
  const re = [...pattern.toLowerCase()]
    .map((c) => (c === "*" ? ".*" : /[a-z0-9]/.test(c) ? c : `\\${c}`))
    .join("");
  return new RegExp(`^${re}$`).test(name.toLowerCase());
}

/**
 * The guarded file-name patterns at merge base `rev`: the built-in set, the any-ecosystem
 * build files, and the defaults of each ecosystem whose files are present at `rev`.
 */
function guardedPatterns(files: readonly string[]): string[] {
  const names = files.map((p) => basename(p));
  const present = (pattern: string) =>
    names.some((n) => nameMatches(n, pattern));
  const out = [...GUARDED_CONFIGS, ...ANY_ECOSYSTEM];
  for (const e of ECOSYSTEMS)
    if ([...e.markers, ...e.guarded].some(present)) out.push(...e.guarded);
  return out;
}

/** Every file at `rev`, repository-relative with `/` separators, or the git error. */
function filesAt(
  root: string,
  rev: string,
): { ok: true; files: string[] } | { ok: false; err: string } {
  const ls = git(root, ["ls-tree", "-r", "--name-only", "-z", rev]);
  if (ls.status !== 0)
    return { ok: false, err: ls.err || `git ls-tree exited ${ls.status}` };
  return { ok: true, files: ls.out.split("\0").filter((p) => p !== "") };
}

function git(
  cwd: string,
  args: string[],
): { status: number; out: string; err: string } {
  const r = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: r.status ?? 1,
    out: r.stdout ?? "",
    err: (r.stderr ?? "").trim(),
  };
}

/** The `scripts` of package.json at `rev:path`, or undefined where there is no such file. */
function scriptsAt(
  root: string,
  rev: string,
  path: string,
): Record<string, unknown> | undefined {
  const r = git(root, ["show", `${rev}:${path}`]);
  if (r.status !== 0) return undefined;
  try {
    const s = (JSON.parse(r.out) as { scripts?: unknown }).scripts;
    return s !== null && typeof s === "object"
      ? (s as Record<string, unknown>)
      : {};
  } catch {
    // A package.json that no longer parses has lost its scripts.
    return { "(unreadable package.json)": true };
  }
}

function sameScripts(
  a: Record<string, unknown> | undefined,
  b: Record<string, unknown> | undefined,
): boolean {
  const norm = (s: Record<string, unknown> | undefined) =>
    JSON.stringify(
      Object.entries(s ?? {}).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
    );
  return norm(a) === norm(b);
}

/** `value` as JSON with every table's keys sorted, so key order is not a change. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([x], [y]) =>
            x < y ? -1 : x > y ? 1 : 0,
          ),
        )
      : v,
  );
}

/**
 * The keys of a packaging tool's table that hold dependencies, groups, the version or package
 * metadata, not checking rules (D19): a dependency-only change in a Poetry, PDM or Hatch project
 * merges. They are dropped from `[tool.poetry]`, `[tool.pdm]`, `[tool.hatch]` and from each
 * Hatch environment; what is left (scripts, environment scripts, plugins) stays guarded.
 */
const PACKAGING_KEYS = new Set([
  "name",
  "version",
  "description",
  "authors",
  "maintainers",
  "license",
  "license-files",
  "readme",
  "homepage",
  "repository",
  "documentation",
  "keywords",
  "classifiers",
  "urls",
  "packages",
  "include",
  "exclude",
  "extras",
  "source",
  "package-mode",
  "requires-poetry",
  "requires-plugins",
  "metadata",
  "build",
  "publish",
  "resolution",
  "distribution",
  "dependencies",
  "dev-dependencies",
  "extra-dependencies",
  "optional-dependencies",
  "group",
]);
const PACKAGING_TOOLS = ["poetry", "pdm", "hatch"];

/** `table` without its packaging keys, or undefined when it is not a table. */
function withoutPackaging(table: unknown): Record<string, unknown> | undefined {
  if (table === null || typeof table !== "object" || Array.isArray(table))
    return undefined;
  return Object.fromEntries(
    Object.entries(table as Record<string, unknown>).filter(
      ([k]) => !PACKAGING_KEYS.has(k),
    ),
  );
}

/** pyproject.toml's `[tool]` table with the packaging tools' dependency and metadata keys left out. */
function checkingTools(tool: unknown): Record<string, unknown> {
  const t =
    withoutPackaging(tool) === undefined
      ? {}
      : { ...(tool as Record<string, unknown>) };
  for (const name of PACKAGING_TOOLS) {
    const kept = withoutPackaging(t[name]);
    if (kept === undefined) continue;
    if (name === "hatch") {
      const envs = withoutPackaging(kept.envs);
      if (envs !== undefined)
        kept.envs = Object.fromEntries(
          Object.entries(envs).map(([k, v]) => [k, withoutPackaging(v) ?? v]),
        );
    }
    if (Object.keys(kept).length === 0) delete t[name];
    else t[name] = kept;
  }
  return t;
}

/**
 * The tool sections of a Python multi-purpose file at `rev:path`, as comparable text (D19):
 * the `[tool.*]` tables of pyproject.toml, less the packaging tools' dependency and metadata
 * keys, and the `[flake8]`, `[tool:pytest]` and `[mypy*]` sections of setup.cfg. A missing
 * file has none, the way a missing package.json has no scripts, so adding or deleting a
 * metadata-only file is not a change. A file that no longer parses has lost its tool
 * sections, so it reads as a change.
 */
function toolSectionsAt(root: string, rev: string, path: string): string {
  const r = git(root, ["show", `${rev}:${path}`]);
  if (r.status !== 0) return canonical({});
  if (basename(path).toLowerCase() === "pyproject.toml") {
    try {
      return canonical(checkingTools(parseToml(r.out).tool));
    } catch {
      return "(unreadable pyproject.toml)";
    }
  }
  return canonical(setupCfgToolSections(r.out));
}

/** Whether a setup.cfg section (its name, lower case) configures a check tool. */
function isToolSection(name: string): boolean {
  return name === "flake8" || name === "tool:pytest" || name.startsWith("mypy");
}

/**
 * The tool sections of setup.cfg text: each section name (lower case) to its non-blank,
 * non-comment lines, trimmed, in order. Sections are read the way configparser reads them.
 */
function setupCfgToolSections(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let current: string[] | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const header = raw.match(/^\[([^\]]+)\]/);
    if (header) {
      const name = (header[1] as string).trim().toLowerCase();
      if (isToolSection(name) && out[name] === undefined) out[name] = [];
      current = out[name];
      continue;
    }
    const line = raw.trim();
    if (current === undefined || line === "" || /^[#;]/.test(line)) continue;
    current.push(line);
  }
  return out;
}

/** Files guarded only in their tool sections, not whole (D19). */
const SECTION_GUARDED = ["pyproject.toml", "setup.cfg"];

/**
 * Whether `path` (repository-relative, `/` separators) matches one of the charter's
 * `[verify] guarded` entries. An entry without a `/` is a file name or name glob matched at
 * any depth, as the built-in names are; an entry with a `/` is matched against the whole path.
 * Case is ignored, as it is for the built-in names.
 */
function charterGuarded(path: string, entries: readonly string[]): boolean {
  const p = path.toLowerCase();
  return entries.some((e) => {
    const g = e.toLowerCase();
    return new Bun.Glob(g).match(g.includes("/") ? p : basename(p));
  });
}

/** The words of one check step, quotes removed, split on spaces outside quotes. */
function stepWords(step: string): string[] {
  const words: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (const c of step) {
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
      else cur += c;
    } else if (c === '"' || c === "'") quote = c;
    else if (/\s/.test(c)) {
      if (cur !== "") words.push(cur);
      cur = "";
    } else cur += c;
  }
  if (cur !== "") words.push(cur);
  return words;
}

/** The make programs whose default makefile is a file at the repository root. */
const MAKE_PROGRAMS = ["make", "gmake"];
const MAKEFILES = ["GNUmakefile", "makefile", "Makefile"];

/**
 * The repository files the charter's `verify.check` runs (`files` is every file at the merge
 * base, repository-relative with `/` separators): each word of a step, or the value after a
 * word's `=`, that names one of those files (a check script, `make -f build/ci.mk`), and the
 * root makefile behind a `make` step. A step that runs only an outside program names none.
 */
export function checkScriptFiles(
  script: string | undefined,
  files: readonly string[],
): string[] {
  if (script === undefined || script.trim() === "") return [];
  const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
  const out = new Set<string>();
  const add = (word: string) => {
    let p = word.replaceAll("\\", "/");
    while (p.startsWith("./")) p = p.slice(2);
    const f = byLower.get(p.toLowerCase());
    if (f !== undefined) out.add(f);
  };
  for (const step of checkSteps(script)) {
    const words = stepWords(step);
    for (const w of words) {
      add(w);
      const eq = w.indexOf("=");
      if (eq >= 0) add(w.slice(eq + 1));
    }
    const program = basename((words[0] ?? "").replaceAll("\\", "/"))
      .toLowerCase()
      .replace(/\.exe$/, "");
    if (MAKE_PROGRAMS.includes(program))
      for (const m of MAKEFILES) if (files.includes(m)) out.add(m);
  }
  return [...out];
}

/** How deep `run <script>` references are followed through package.json scripts. */
const MAX_SCRIPT_DEPTH = 8;

const PACKAGE_MANAGERS = new Set(["bun", "npm", "pnpm", "yarn"]);
const BUN_BUILTINS = new Set([
  "run",
  "test",
  "x",
  "repl",
  "exec",
  "install",
  "i",
  "add",
  "a",
  "remove",
  "rm",
  "update",
  "link",
  "unlink",
  "pm",
  "build",
  "init",
  "create",
  "upgrade",
  "completions",
  "discord",
  "help",
  "outdated",
  "publish",
  "patch",
  "patch-commit",
  "audit",
  "why",
  "info",
  "ci",
  "c",
  "dev",
]);

/** Split a command line on shell control operators (`&&`, `||`, `;`, `|`, `&`) outside quotes. */
function commandSegments(script: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (let i = 0; i < script.length; i++) {
    const c = script[i] as string;
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
      cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (
      (c === "&" && script[i + 1] === "&") ||
      (c === "|" && script[i + 1] === "|")
    ) {
      out.push(cur.trim());
      cur = "";
      i++;
    } else if (c === ";" || c === "|" || c === "&") {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  out.push(cur.trim());
  return out.filter((s) => s !== "");
}

/** Package.json script names invoked by `body` (via `<pm> run <name>`, `npm test`, etc.). */
function referencedScripts(
  body: string,
  scripts: Record<string, unknown>,
): string[] {
  const out: string[] = [];
  for (const seg of commandSegments(body)) {
    const words = stepWords(seg);
    let i = 0;
    while (i < words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i] ?? ""))
      i++;
    if (i >= words.length) continue;
    const prog = basename((words[i] as string).replaceAll("\\", "/"))
      .toLowerCase()
      .replace(/\.(exe|cmd|bat)$/, "");
    if (!PACKAGE_MANAGERS.has(prog)) continue;
    const rest = words.slice(i + 1);
    const dd = rest.indexOf("--");
    const args = dd >= 0 ? rest.slice(0, dd) : rest;
    const runAt = args.findIndex((w) => w === "run" || w === "run-script");
    let name: string | undefined;
    if (runAt >= 0) {
      name = args.slice(runAt + 1).find((w) => !w.startsWith("-"));
    } else {
      const sub = args.find((w) => !w.startsWith("-"));
      if (sub !== undefined) {
        if (prog !== "bun" && (sub === "test" || sub === "start")) name = sub;
        else if (
          (prog === "yarn" ||
            prog === "pnpm" ||
            (prog === "bun" && !BUN_BUILTINS.has(sub))) &&
          !/[/\\.]/.test(sub)
        )
          name = sub;
      }
    }
    if (name !== undefined && typeof scripts[name] === "string") out.push(name);
  }
  return out;
}

/**
 * The check and every package.json script body it reaches: a step that runs `<pm> run <name>`
 * (bun, npm, pnpm or yarn) brings in that script's body, and so on to a depth limit, each
 * script once, so scripts that run each other end the search.
 */
export function checkScriptBodies(
  check: string | undefined,
  scripts: Record<string, unknown>,
): string[] {
  if (check === undefined || check.trim() === "") return [];
  const out = [check];
  const seen = new Set<string>();
  let level = [check];
  for (let depth = 0; depth < MAX_SCRIPT_DEPTH && level.length > 0; depth++) {
    const next: string[] = [];
    for (const body of level)
      for (const name of referencedScripts(body, scripts)) {
        const target = scripts[name];
        if (seen.has(name) || typeof target !== "string") continue;
        seen.add(name);
        out.push(target);
        next.push(target);
      }
    level = next;
  }
  return out;
}

/**
 * If `check` reaches a package.json script cycle (such as `a -> b -> a` or `check -> check`),
 * return the cycle as an ordered list of script names ending where it repeats; otherwise
 * return `undefined` (bug B22). `entryName` names the script `check` itself came from (such as
 * `"check"` when reading `package.json`'s `scripts.check`).
 */
export function scriptCycle(
  check: string | undefined,
  scripts: Record<string, unknown>,
  entryName?: string,
): string[] | undefined {
  if (check === undefined || check.trim() === "") return undefined;
  const visited = new Set<string>();
  const stack: string[] = entryName === undefined ? [] : [entryName];

  const visitHook = (hookName: string): string[] | undefined => {
    const hook = scripts[hookName];
    if (typeof hook !== "string") return undefined;
    const at = stack.indexOf(hookName);
    if (at >= 0) return [...stack.slice(at), hookName];
    if (visited.has(hookName)) return undefined;
    stack.push(hookName);
    const c = visit(hook);
    stack.pop();
    if (c !== undefined) return c;
    visited.add(hookName);
    return undefined;
  };

  const visit = (body: string): string[] | undefined => {
    for (const name of referencedScripts(body, scripts)) {
      const at = stack.indexOf(name);
      if (at >= 0) return [...stack.slice(at), name];
      if (visited.has(name)) continue;
      const target = scripts[name];
      if (typeof target !== "string") continue;
      stack.push(name);
      const pre = visitHook(`pre${name}`);
      if (pre !== undefined) return pre;
      const inner = visit(target);
      if (inner !== undefined) return inner;
      const post = visitHook(`post${name}`);
      if (post !== undefined) return post;
      stack.pop();
      visited.add(name);
    }
    return undefined;
  };

  if (entryName !== undefined) {
    const pre = visitHook(`pre${entryName}`);
    if (pre !== undefined) return pre;
  }
  const inner = visit(check);
  if (inner !== undefined) return inner;
  if (entryName !== undefined) {
    const post = visitHook(`post${entryName}`);
    if (post !== undefined) return post;
  }
  return undefined;
}

/** Whether the Task's description (or title) names `path` or its file name. */
function named(text: string, path: string): boolean {
  const t = text.toLowerCase();
  return (
    t.includes(path.toLowerCase()) || t.includes(basename(path).toLowerCase())
  );
}

/**
 * The guarded changes `tip` makes since it left `base`, one line each, leaving out those the
 * Task's text names. Empty when the branch leaves the checking rules alone. `charterList` is
 * the charter's `[verify] guarded` list, which adds to the built-in guarded files and never
 * replaces them (D19). `charterCheck` is the charter's `verify.check`: each repository file a
 * step of it runs (see `checkScriptFiles`) is guarded too.
 */
export function configTampering(
  root: string,
  base: string,
  tip: string,
  taskText: string,
  charterList: readonly string[] = [],
  charterCheck?: string,
): string[] {
  const from = forkPoint(root, base, tip) ?? base;
  /** Each changed path, with the two sides it is read on. */
  const changes: {
    status: string;
    path: string;
    before: string;
    after: string;
  }[] = [];
  const list = (before: string, after: string): string | undefined => {
    const d = git(root, [
      "diff",
      "--name-status",
      "--no-renames",
      "-z",
      before,
      after,
    ]);
    if (d.status !== 0) return d.err;
    const known = new Set(changes.map((c) => c.path));
    const parts = d.out.split("\0").filter((p) => p !== "");
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const path = parts[i + 1] as string;
      if (!known.has(path))
        changes.push({ status: parts[i] as string, path, before, after });
    }
    return undefined;
  };
  let failed = list(from, tip);
  // Never less than the merge brings into `base`: what its tree differs in counts too. git can settle the merge
  // bases another way than the fork above (one side changed a file the other deleted). A conflict has no such tree.
  const merged = git(root, [
    "merge-tree",
    "--write-tree",
    "--no-messages",
    base,
    tip,
  ]);
  if (merged.status === 0)
    failed ??= list(base, readMergeTree(merged.out).tree);
  if (failed !== undefined)
    return [`could not read the branch's changes: ${failed}`];
  const filesRes = filesAt(root, from);
  if (!filesRes.ok)
    return [`could not read the repository's files: ${filesRes.err}`];
  const files = filesRes.files;
  const guarded = guardedPatterns(files);
  // The check is the charter's `verify.check`, else the package.json `check` script, as
  // runRepoCheck runs it; the files it runs through package.json scripts are guarded too.
  const hasPkg = files.some((f) => f.toLowerCase() === "package.json");
  const pkgScripts = hasPkg ? scriptsAt(root, from, "package.json") : {};
  if (hasPkg && pkgScripts === undefined)
    return [`could not read package.json at ${from}`];
  const scripts = pkgScripts ?? {};
  const check =
    charterCheck !== undefined && charterCheck.trim() !== ""
      ? charterCheck
      : typeof scripts.check === "string"
        ? scripts.check
        : undefined;
  const runs = new Set(
    checkScriptBodies(check, scripts)
      .flatMap((body) => checkScriptFiles(body, files))
      .map((f) => f.toLowerCase()),
  );
  const found: string[] = [];
  for (const { status, path, before, after } of changes) {
    const name = basename(path).toLowerCase();
    const verb =
      status === "D" ? "deletes" : status === "A" ? "adds" : "changes";
    if (
      guarded.some((g) => nameMatches(name, g)) ||
      charterGuarded(path, charterList) ||
      runs.has(path.toLowerCase())
    ) {
      if (!named(taskText, path)) found.push(`${verb} ${path}`);
    } else if (name === "package.json") {
      if (
        sameScripts(scriptsAt(root, before, path), scriptsAt(root, after, path))
      )
        continue;
      if (!named(taskText, path)) found.push(`${verb} the scripts in ${path}`);
    } else if (SECTION_GUARDED.includes(name)) {
      if (
        toolSectionsAt(root, before, path) === toolSectionsAt(root, after, path)
      )
        continue;
      if (!named(taskText, path))
        found.push(`${verb} the tool sections in ${path}`);
    }
  }
  return found;
}

export type CheckOutcome =
  | { ran: false }
  | {
      ran: true;
      ok: true;
      steps: string[];
      /** What a passing step said it left out, such as a test run this exact tree already passed (task P30.SS1.SH1.T71). */
      notes?: string[];
    }
  | {
      ran: true;
      ok: false;
      step: string;
      code: number;
      output: string;
      /** The failing tests, one line each, led by their file (task P31.SS1.SH1.T32). */
      tests?: string[];
      /** The failing test files, when the whole output accounts for every failure ({@link failedTestFiles}). */
      files?: string[];
      timedOut?: boolean;
      /** The machine could not run the check at all; the tree was never judged. */
      machine?: boolean;
      cancelled?: boolean;
    };

/** Default per-step time limit for `runRepoCheck` (30 minutes). */
export const DEFAULT_CHECK_TIMEOUT_MS = 30 * 60 * 1000;

/** Maximum buffered output kept per stream (stdout / stderr) from one check step. */
const MAX_STEP_OUTPUT_BYTES = 16 * 1024 * 1024;

export interface RunCheckOptions {
  /** Per-step time limit in milliseconds; defaults to `DEFAULT_CHECK_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** The owner's home folder for the install folders on the step's PATH; default os.homedir(). */
  home?: string;
  /** How sh and Git are looked for on Windows (see `checkEnv`); default the disk. */
  isFile?: FileProbe;
  /** Stop after this step; a check that does not have it runs nothing. */
  until?: string;
  /** Where the lines of a check that waits for its test place go; default standard error. */
  log?: (line: string) => void;
}

/** How often a landing check that waits for its test place says so. */
export const CHECK_WAIT_SAY_MS = 5 * 60_000;

/**
 * The command that installs exactly what a tree's own lockfile names (task P30.SS1.SH1.T49), or
 * undefined for a tree with no lockfile beside its package.json. The first lockfile found wins.
 */
export function installStep(
  files: readonly string[],
  yarnLock: () => string = () => "",
): string | undefined {
  const has = (f: string) => files.includes(f);
  if (!has("package.json")) return undefined;
  if (has("bun.lock") || has("bun.lockb"))
    return "bun install --frozen-lockfile";
  if (has("pnpm-lock.yaml")) return "pnpm install --frozen-lockfile";
  if (has("yarn.lock"))
    // Yarn 2 and later mark their lockfile, and name the flag differently.
    return /^__metadata:/m.test(yarnLock())
      ? "yarn install --immutable"
      : "yarn install --frozen-lockfile";
  if (has("package-lock.json") || has("npm-shrinkwrap.json")) return "npm ci";
  return undefined;
}

/** The environment of the install: no prompts, development packages in, no git hooks set up. */
function installEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // A worktree shares the repository's git config, so a hook installer would change the main folder.
  const out: NodeJS.ProcessEnv = { ...env, CI: "true", HUSKY: "0" };
  delete out.NODE_ENV;
  return out;
}

/** Split a script on `&&` outside quotes, so each step can be named when it fails. */
export function checkSteps(script: string): string[] {
  const steps: string[] = [];
  let cur = "";
  let quote: string | undefined;
  for (let i = 0; i < script.length; i++) {
    const c = script[i] as string;
    if (quote !== undefined) {
      if (c === quote) quote = undefined;
      cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === "&" && script[i + 1] === "&") {
      steps.push(cur.trim());
      cur = "";
      i++;
    } else cur += c;
  }
  steps.push(cur.trim());
  return steps.filter((s) => s !== "");
}

/** The lines of a failed step that name an error, so a refusal shows them even when the last lines do not (B35). */
export function errorLines(text: string, max = 40): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line !== "" && ERROR_LINE.test(line) && !out.includes(line))
      out.push(line);
  }
  return out.slice(0, max);
}

const ERROR_LINE =
  /\b(error|fatal|exception|unhandled|could not|cannot|not found|no such file|enoent)\b/i;

/** The last `n` lines of `text`. */
function tail(text: string, n: number): string {
  const lines = text.replace(/\s+$/, "").split(/\r?\n/);
  return lines.slice(-n).join("\n");
}

/** Bun's per-file header in a test run, e.g. `test\foo.test.ts:`. */
const FILE_HEADER = /^(\S.*\.(?:test|spec)\.[cm]?[jt]sx?):\s*$/;

/**
 * The failures in a Bun test run, one line each, each led by the file it is in. A test that is
 * not a test at all (Bun's `(unnamed)`: a beforeAll/afterAll hook or code outside any test that
 * threw) and an "Unhandled error between tests" (an import or file-level throw) carry the
 * error itself, since their name alone says nothing (bug B2).
 */
export function testFailures(text: string): string[] {
  const out: string[] = [];
  let file: string | undefined;
  let lastError: string | undefined;
  let unhandled = false;
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    // Bun lists the failures again at its end, under the last file's header: the same test and time.
    if (/^\(fail\).*\[[\d.]+m?s\]$/.test(line)) {
      if (seen.has(line)) continue;
      seen.add(line);
    }
    const header = raw.match(FILE_HEADER);
    if (header) {
      file = (header[1] as string).replaceAll("\\", "/");
      lastError = undefined;
      unhandled = false;
      continue;
    }
    const at = file === undefined ? "" : `${file}: `;
    if (/^#\s*Unhandled error/i.test(line)) {
      unhandled = true;
      continue;
    }
    const err = line.match(/^error: (.*)$/);
    if (err) {
      lastError = err[1] as string;
      if (unhandled) {
        out.push(`${at}unhandled error outside any test: ${lastError}`);
        unhandled = false;
      }
      continue;
    }
    if (/^\(fail\)/.test(line)) {
      if (/\(unnamed\)/.test(line)) {
        const why = lastError === undefined ? "" : ` - error: ${lastError}`;
        out.push(
          `${at}${line} (a beforeAll/afterAll hook or file-level code threw)${why}`,
        );
      } else out.push(`${at}${line}`);
      lastError = undefined;
    }
  }
  return [...new Set(out)];
}

/**
 * The test files a failed step's whole output names as failing (task P31.SS1.SH1.T32), so plain main can be tried
 * with those alone. Undefined when the output does not account for every failure: no totals, a failure under no
 * file or with no name, or a failure `bun run test` (scripts/test-all.ts) says is not one test file's. A file that
 * test-all says failed first and passed after is not one that failed.
 */
export function failedTestFiles(text: string): string[] | undefined {
  const files = new Set<string>();
  const plain = (f: string) => f.replaceAll("\\", "/").replace(/^\.\//, "");
  let file: string | undefined;
  let recap = false;
  let seen = 0;
  let counted = 0;
  const passedAfter: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith("=== ") || line.startsWith("bun test ")) {
      file = undefined;
      recap = false;
      continue;
    }
    const total = /^\s*(\d+) fail$/.exec(line);
    if (total) {
      counted += Number(total[1]);
      recap = false;
      continue;
    }
    // Bun's list at the end names every failure a second time.
    if (/^\d+ tests? (failed|skipped|todo):$/.test(line)) recap = true;
    const passed = /^NOTE: (\S+) failed first and passed after \(/.exec(line);
    if (passed) passedAfter.push(plain(passed[1] as string));
    if (
      line.startsWith("FAILED: ") &&
      !/ failed again, run (alone|after the files before it) \(/.test(line) &&
      !/^FAILED: group .* failed \(exit code \d+, [1-9]\d* failing tests\)$/.test(
        line,
      )
    )
      return undefined;
    const header = FILE_HEADER.exec(line);
    if (header) file = plain(header[1] as string);
    else if (
      !recap &&
      (/^\s*\(fail\)/.test(line) || /^# Unhandled error/i.test(line))
    ) {
      if (file === undefined || line.includes("(unnamed)")) return undefined;
      files.add(file);
      seen++;
    }
  }
  if (counted === 0 || seen < counted) return undefined;
  for (const f of passedAfter) files.delete(f);
  return files.size === 0 ? undefined : [...files].sort();
}

/** A script that runs test files and takes their names after it: one `bun test`, or `bun run test`'s runner. */
const TAKES_FILES =
  /^bun (test(\s+--[\w-]+(=\S+)?(\s+\d+)?)*|(run )?(\.\/)?scripts\/test-all\.ts)$/;

/**
 * The check of `commit` that runs the steps before `step` as they are and then `step` with only the test files of
 * `files` that `commit` has (task P31.SS1.SH1.T32). Undefined where that cannot be done: the step is not a test
 * run that takes file names, `commit` has none of the files, or a name would not pass through a command line.
 */
export function onlyTheFiles(
  root: string,
  commit: string,
  charterCheck: string | undefined,
  step: string,
  files: string[],
): { script: string; step: string; files: string[] } | undefined {
  let scripts: Record<string, unknown> = {};
  try {
    const pkg = git(root, ["show", `${commit}:package.json`]);
    if (pkg.status === 0)
      scripts =
        (JSON.parse(pkg.out) as { scripts?: Record<string, unknown> })
          .scripts ?? {};
  } catch {
    return undefined;
  }
  const whole = charterCheck?.trim() ? charterCheck : scripts.check;
  if (typeof whole !== "string") return undefined;
  const steps = checkSteps(whole);
  const at = steps.indexOf(step);
  if (at < 0) return undefined;
  const named = /^bun run ([\w:.-]+)$/.exec(step)?.[1];
  const runs = named === undefined ? step : scripts[named];
  if (typeof runs !== "string" || !TAKES_FILES.test(runs.trim()))
    return undefined;
  const here = files.filter(
    (f) =>
      /^[\w.@+/-]+$/.test(f) &&
      git(root, ["cat-file", "-e", `${commit}:${f}`]).status === 0,
  );
  if (here.length === 0) return undefined;
  const only = `${step} ${here.map((f) => `./${f}`).join(" ")}`;
  return {
    script: [...steps.slice(0, at), only].join(" && "),
    step: only,
    files: here,
  };
}

/** A line Bun prints for a test that did not fail; its name can hold any word, "error" too. */
const NOT_FAILED = /^\s*\((?:pass|skip|todo)\)/;

/** How many failing tests are shown with their own output, and how many lines of each. */
const MAX_SHOWN_FAILURES = 5;

/**
 * What each failing test printed itself: Bun puts a test's output and its error above its `(fail)`
 * line, so it is the lines since the test or file before it. The last `n` lines of each.
 */
function failingTestOutput(text: string, n: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let own: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^\(fail\)/.test(line)) {
      const said = own.join("\n").replace(/^\s*\n/, "");
      if (said.trim() !== "" && !seen.has(line))
        out.push(`${line}\n${tail(said, n)}`);
      seen.add(line);
      own = [];
    } else if (NOT_FAILED.test(line) || FILE_HEADER.test(raw)) own = [];
    else own.push(raw);
  }
  return out;
}

/**
 * What a failed step printed, for the refusal: the failing tests, each named with its file and,
 * for a hook or file-level failure, its error (these can sit far above the end of a long test
 * run), then what those tests printed themselves, then the last lines of the output. With no failing
 * test, the lines that name an error come first. Lines of tests that passed are not among them.
 */
export function failureOutput(text: string, n = 30): string {
  const fails = testFailures(text);
  const rest = text.split(/\r?\n/).filter((l) => !NOT_FAILED.test(l));
  const end = tail(fails.length > 0 ? rest.join("\n") : text, n);
  const blocks: string[] = [];
  if (fails.length > 0) {
    blocks.push(`failing tests:\n${fails.join("\n")}`);
    const own = failingTestOutput(text, n);
    blocks.push(...own.slice(0, MAX_SHOWN_FAILURES));
    if (own.length > MAX_SHOWN_FAILURES)
      blocks.push(
        `(the output of ${own.length - MAX_SHOWN_FAILURES} more failing tests is not shown)`,
      );
  } else {
    const errors = errorLines(rest.join("\n")).filter((l) => !end.includes(l));
    if (errors.length > 0) blocks.push(`error lines:\n${errors.join("\n")}`);
  }
  if (blocks.length === 0) return end;
  blocks.push(end);
  return blocks.join("\n\n");
}

/** What a check stopped by `fleetctl land cancel` says. */
export const CHECK_CANCELLED = "the landing was cancelled";

/**
 * The environment a check step runs in (B35). A merge started over ssh, or by a service, gets a
 * PATH of only `/usr/bin:/bin:/usr/sbin:/sbin`, where bun and node are not, so the folders an
 * interactive shell adds (Homebrew, `~/.bun/bin`, `/usr/local/bin`, see `installFolders`) are
 * appended on POSIX.
 *
 * On Windows a process not started from Git Bash often has Git's `cmd` folder on PATH but not its
 * `usr\bin`, where `sh` is, so a test that starts `sh` failed in every landing the watcher ran
 * (task P30.SS1.SH1.T116). With no `sh` on PATH, the `usr\bin` of the Git that git.exe on PATH
 * belongs to goes at its end, so no program of Windows' own is hidden by one of Git's.
 */
export function checkEnv(
  base: NodeJS.ProcessEnv,
  platform: string = process.platform,
  home: string = homedir(),
  isFile: FileProbe = fsIsFile(platform as Platform),
): NodeJS.ProcessEnv {
  const env = { ...base };
  if (platform === "win32") {
    if (!shMissing(env, platform, isFile)) return env;
    const key = pathKey(env);
    const pathEnv = env[key] ?? "";
    const dir = gitShFolder(pathEnv, isFile);
    if (dir !== undefined) env[key] = `${pathEnv.replace(/;+$/, "")};${dir}`;
    return env;
  }
  const dirs = (env.PATH ?? "").split(":").filter((d) => d !== "");
  for (const d of installFolders(home)) if (!dirs.includes(d)) dirs.push(d);
  env.PATH = dirs.join(":");
  return env;
}

/** The name PATH has in `env`: Windows often spells it `Path`, and a copy of the environment keeps that. */
function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
}

/** The `usr\bin` with sh.exe of the first Git for Windows that a git.exe on `pathEnv` belongs to. */
function gitShFolder(pathEnv: string, isFile: FileProbe): string | undefined {
  const opts = { platform: "win32" as const, pathEnv, pathExt: ".EXE", isFile };
  // git.exe is in the install's `cmd` or `bin`, or one deeper in its `mingw64\bin`.
  for (const exe of whichAll("git", opts))
    for (const up of ["..", "..\\.."]) {
      const dir = win32.join(win32.dirname(exe), up, "usr", "bin");
      if (isFile(win32.join(dir, "sh.exe"))) return dir;
    }
  return undefined;
}

/** True on Windows when no `sh` is on the PATH of `env`. */
export function shMissing(
  env: NodeJS.ProcessEnv,
  platform: string = process.platform,
  isFile: FileProbe = fsIsFile(platform as Platform),
): boolean {
  if (platform !== "win32") return false;
  const pathEnv = env[pathKey(env)] ?? "";
  return (
    resolveProgram("sh", { platform, pathEnv, pathExt: ".EXE", isFile }) ===
    undefined
  );
}

/** What a failed check says first on a Windows machine where no `sh` could be found. */
export const NO_SH =
  "sh is not on this machine's search path, and no git.exe on that path belongs to a Git for Windows that has it (usr\\bin\\sh.exe), so whatever starts sh fails here on any branch; install Git for Windows or put its usr\\bin on the path, then land again";

/** The program a check step starts bun with: its full path on POSIX, found on the step's PATH. */
function bunProgram(env: NodeJS.ProcessEnv): string {
  if (process.platform === "win32") return "bun";
  return (
    resolveProgram("bun", {
      platform: process.platform as Platform,
      pathEnv: env.PATH ?? "",
    }) ?? "bun"
  );
}

/**
 * A new folder for one run of a Task's check worktree, under the repository's own `.fleet/`:
 * `<task>+<unique>`, never one used before, so a leftover that cannot be removed is in nobody's way.
 * No task name holds a `+`, and a file URL keeps it as it is; Bun 1.5 writes a `~` there as `%7E`,
 * which broke a test that read its own folder from `import.meta.url` (task P30.SS1.SH1.T49).
 */
export function checkDir(root: string, task: string): string {
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return join(root, ".fleet", "merge-check", `${task}+${unique}`);
}

/**
 * Remove a check worktree and its folder, and forget it in git. Best-effort: on Windows a folder
 * some process still holds cannot be removed (EBUSY), which never fails a landing.
 */
function dropWorktree(root: string, dir: string): void {
  git(root, ["worktree", "remove", "--force", dir]);
  try {
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  } catch {
    // left for a later run to remove
  }
  git(root, ["worktree", "prune"]);
}

/** End what dead checks of `task` left running, and remove their folders where possible. */
function dropLeftovers(root: string, task: string): void {
  endDeadChecks(root, task);
  const home = join(root, ".fleet", "merge-check");
  const inUse = liveCheckDirs(root, task);
  let names: string[];
  try {
    names = readdirSync(home);
  } catch {
    return;
  }
  for (const name of names) {
    // `<task>` and `<task>~<unique>` are the names of older versions.
    if (![`${task}+`, `${task}~`].some((p) => name.startsWith(p)))
      if (name !== task) continue;
    if (name.includes(".procs.json") || name.endsWith(".cancel")) continue;
    const dir = join(home, name);
    if (!inUse.has(dir)) dropWorktree(root, dir);
  }
}

/** Remove every trial copy `.fleet/merge-check/<task>+<id>` of a Task that no live check uses (P30.SS2.SH5.T15). */
export function dropTrialCopies(root: string, task: string): void {
  dropLeftovers(root, task);
}

/** Whether a `git` process is running on this machine; undefined when that cannot be told. */
function gitRunning(): boolean | undefined {
  const win = process.platform === "win32";
  const r = win
    ? spawnSync(
        "tasklist",
        ["/FI", "IMAGENAME eq git.exe", "/NH", "/FO", "CSV"],
        { encoding: "utf8", windowsHide: true },
      )
    : spawnSync("pgrep", ["-x", "git"], {
        encoding: "utf8",
        windowsHide: true,
      });
  if (r.error !== undefined || r.stdout === null) return undefined;
  if (win) return r.status === 0 ? /"git\.exe"/i.test(r.stdout) : undefined;
  return r.status === 0 ? true : r.status === 1 ? false : undefined;
}

/** What `dropStaleIndexLock` asks of the machine; a test gives its own. */
export interface LockDeps {
  /** Whether a git process runs now; undefined when that cannot be told. */
  gitRunning?: () => boolean | undefined;
  /** The time now, in ms. */
  now?: () => number;
}

/** A lock younger than this may belong to a git that is just starting. */
export const LOCK_MIN_AGE_MS = 2 * 60_000;

/**
 * Remove the `index.lock` a stopped fast-forward left in the checkout `dir`. git writes no pid into it, so it is
 * removed only when it is older than two minutes and the machine says no git process is running; when that cannot
 * be told the lock stays. True when one was removed (P30.SS2.SH5.T15).
 */
export function dropStaleIndexLock(dir: string, deps: LockDeps = {}): boolean {
  const p = git(dir, [
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "index.lock",
  ]);
  if (p.status !== 0) return false;
  const lock = p.out.trim();
  if (!existsSync(lock)) return false;
  try {
    const age = (deps.now ?? Date.now)() - statSync(lock).mtimeMs;
    if (age < LOCK_MIN_AGE_MS) return false;
  } catch {
    return false;
  }
  if ((deps.gitRunning ?? gitRunning)() !== false) return false;
  try {
    rmSync(lock, { force: true });
    return true;
  } catch {
    return false;
  }
}

function formatTimeout(ms: number): string {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms >= 1_000 && ms % 1_000 === 0) return `${ms / 1_000}s`;
  return `${ms}ms`;
}

interface StepResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: string;
}

/**
 * Run one check step through Bun's shell with a hard time limit, killing the whole process
 * tree on timeout, on normal exit (if a step left stray children behind), or if the parent
 * process exits mid-step (bug B22).
 */
function runStep(
  step: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  watch: CheckWatch,
): Promise<StepResult> {
  return new Promise((resolve) => {
    const posixGroup = process.platform !== "win32";
    const beforePids = new Set(sampleParents()?.keys() ?? []);
    const child = spawn(bunProgram(env), ["exec", step], {
      cwd,
      env,
      detached: posixGroup,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    // Behind the owner's own programs: the step and all it starts (src/work-priority.ts).
    lowerPriority(child.pid);
    if (child.pid !== undefined) watch.step(child.pid);

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outBytes = 0;
    let errBytes = 0;
    const collect = (chunks: Buffer[], buf: Buffer, isErr: boolean) => {
      chunks.push(buf);
      if (isErr) {
        errBytes += buf.length;
        while (errBytes > MAX_STEP_OUTPUT_BYTES && chunks.length > 1)
          errBytes -= (chunks.shift() as Buffer).length;
      } else {
        outBytes += buf.length;
        while (outBytes > MAX_STEP_OUTPUT_BYTES && chunks.length > 1)
          outBytes -= (chunks.shift() as Buffer).length;
      }
    };
    child.stdout?.on("data", (d: Buffer) => collect(outChunks, d, false));
    child.stderr?.on("data", (d: Buffer) => collect(errChunks, d, true));

    const killTree = () => {
      watch.endStrays();
      if (child.pid !== undefined)
        watch.endStep(child.pid, {
          group: posixGroup,
          ignorePids: beforePids,
        });
    };
    process.once("exit", killTree);

    let timedOut = false;
    let settled = false;
    let postKillTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = (res: StepResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (postKillTimer !== undefined) clearTimeout(postKillTimer);
      process.off("exit", killTree);
      resolve(res);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
      child.stdout?.destroy();
      child.stderr?.destroy();
      postKillTimer = setTimeout(() => {
        finish({
          code: 124,
          timedOut: true,
          stdout: Buffer.concat(outChunks).toString("utf8"),
          stderr: Buffer.concat(errChunks).toString("utf8"),
        });
      }, 3_000);
    }, timeoutMs);

    child.on("error", (err) => {
      killTree();
      finish({
        code: 1,
        timedOut: false,
        stdout: "",
        stderr: "",
        error: err.message,
      });
    });

    child.on("close", (code) => {
      killTree();
      finish({
        code: timedOut ? 124 : (code ?? 1),
        timedOut,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
      });
    });
  });
}

/**
 * Run the repository's check on `commit`'s tree in a worktree at
 * `<root>/.fleet/merge-check/<task>+<unique>`, one `&&` step at a time through Bun's shell (so a step
 * reads the same in PowerShell, Git Bash and zsh). The check is the charter's `verify.check`
 * when given (`charterCheck`), so a fleet can pick a faster one; otherwise the `check` script
 * of the tree's package.json. A tree with neither runs nothing. The worktree sits inside the
 * repository, never in the system temp folder or the profile.
 *
 * The packages are the tree's own (task P30.SS1.SH1.T49): a tree with a lockfile gets it installed,
 * frozen, into the worktree before the first step, so what the main folder has installed does not
 * matter and is not changed. Only a tree with no lockfile finds the repository's own node_modules,
 * by the usual walk up the folders.
 *
 * Before starting any process, package.json scripts reachable from the check are searched for
 * cycles (e.g. `a -> b -> a`); a cycle is refused immediately. Each step runs under a time
 * limit (`opts.timeoutMs`, default 30 minutes) and its whole process tree is killed on timeout
 * or exit on Windows and macOS (bug B22). The worktree is removed afterwards, and leftovers of
 * earlier runs are removed first, where they can be: one that cannot never fails the check.
 */
export async function runRepoCheck(
  root: string,
  commit: string,
  task: string,
  charterCheck?: string,
  opts: RunCheckOptions = {},
): Promise<CheckOutcome> {
  let pkgScripts: Record<string, unknown> = {};
  let pkgReadError: string | undefined;
  const pkg = git(root, ["show", `${commit}:package.json`]);
  if (pkg.status === 0) {
    try {
      const parsed = JSON.parse(pkg.out) as { scripts?: unknown };
      if (parsed.scripts !== null && typeof parsed.scripts === "object")
        pkgScripts = parsed.scripts as Record<string, unknown>;
    } catch {
      pkgReadError = "package.json does not parse";
    }
  }

  let script: unknown = charterCheck;
  let fromPackageCheck = false;
  if (script === undefined || String(script).trim() === "") {
    if (pkg.status !== 0) return { ran: false };
    if (pkgReadError !== undefined)
      return {
        ran: true,
        ok: false,
        step: "read package.json",
        code: 1,
        output: pkgReadError,
      };
    script = pkgScripts.check;
    fromPackageCheck = true;
  }
  if (typeof script !== "string" || script.trim() === "") return { ran: false };

  let steps = checkSteps(script);
  const tree = git(root, ["ls-tree", "--name-only", "-z", commit]);
  const install = installStep(
    tree.out.split("\0"),
    () => git(root, ["show", `${commit}:yarn.lock`]).out,
  );
  const entryName = fromPackageCheck ? "check" : undefined;
  for (const step of steps) {
    const cycle = scriptCycle(step, pkgScripts, entryName);
    if (cycle !== undefined)
      return {
        ran: true,
        ok: false,
        step,
        code: 1,
        output: `package.json scripts run each other in a cycle: ${cycle.join(" -> ")}`,
      };
  }
  if (fromPackageCheck) {
    const hookCycle = scriptCycle(script, pkgScripts, "check");
    if (hookCycle !== undefined)
      return {
        ran: true,
        ok: false,
        step: script,
        code: 1,
        output: `package.json scripts run each other in a cycle: ${hookCycle.join(" -> ")}`,
      };
  }

  if (opts.until !== undefined && opts.until === install) steps = [];
  else if (opts.until !== undefined) {
    const last = steps.indexOf(opts.until);
    if (last < 0) return { ran: false };
    steps = steps.slice(0, last + 1);
  }

  const timeoutMs =
    opts.timeoutMs !== undefined && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_CHECK_TIMEOUT_MS;

  const dir = checkDir(root, task);
  dropLeftovers(root, task);
  mkdirSync(join(root, ".fleet", "merge-check"), { recursive: true });
  const add = git(root, [
    "worktree",
    "add",
    "--detach",
    "--quiet",
    dir,
    commit,
  ]);
  if (add.status !== 0) {
    dropWorktree(root, dir);
    return {
      ran: true,
      ok: false,
      step: "make the check worktree",
      code: add.status,
      output: add.err,
      machine: true,
    };
  }
  // One full suite at a time on a machine (task P10.SS1.SH1.T235): the landing check takes the
  // machine's test lock before its timed steps, so waiting for another suite never counts against
  // a step's limit, and tells its own suite the lock is held so it does not wait again.
  const watch = watchCheck(dir, task);
  const cancelled: CheckOutcome = {
    ran: true,
    ok: false,
    step: "cancelled",
    code: 1,
    output: CHECK_CANCELLED,
    cancelled: true,
  };
  let release: (() => void) | undefined;
  let outcome: CheckOutcome;
  let wasCancelled = false;
  try {
    const env = checkEnv(
      process.env,
      process.platform,
      opts.home ?? homedir(),
      opts.isFile,
    );
    delete env.FLEET_UI_TESTS;
    delete env[SKIP_PASSED_ENV];
    delete env[RECORD_ENV];
    // The suite the check runs waits, if it must, as this Task's landing.
    env.FLEET_TEST_TASK = task;
    env.FLEET_TEST_KIND = "landing";
    // No run twice for the same code (task P30.SS1.SH1.T71): when this exact tree passed whole in
    // a landing's check on this machine, with the same tools, steps and settings and within the
    // last day, the landing takes no place in the test queue and tells its suite to stand on that
    // record. The suite looks the record up itself, with what git ignores in its folder (the
    // packages just installed) as well; if it finds none it runs, waiting in the queue as this
    // landing. Only a suite that is handed this mark records a pass: an agent's own run never.
    const settings = checkSettings([install ?? "", ...steps], env);
    env[RECORD_ENV] = settings;
    const held = testLockPath();
    const tree = held === null ? undefined : treeOfCommit(root, commit);
    const passed =
      held === null || tree === undefined
        ? undefined
        : findPassedRun(held, tree, runTools(bunProgram(env), env), {
            settings,
          });
    if (passed !== undefined) env[SKIP_PASSED_ENV] = "1";
    else {
      try {
        // A landing that waits says so (seen on 25 Dec: one waited 28 minutes behind agents' runs
        // in silence and looked hung): a line when it starts to wait and every 5 minutes, and one
        // when it has its place. From the landing run they go to its run log.
        const say =
          opts.log ??
          ((line: string) => {
            console.error(line);
          });
        const stamp = () => new Date().toISOString();
        release = await takeTestLock({
          task,
          kind: "landing",
          root,
          sayMs: CHECK_WAIT_SAY_MS,
          sayOnChange: false,
          log: (line) => say(`${stamp()} landing of ${task}: ${line}`),
          onPlace: (place, waitedMs) => {
            // A landing that did not wait has nothing to say.
            if (waitedMs >= 1_000)
              say(
                `${stamp()} landing of ${task}: testing since ${stamp()} (test place ${place}), after waiting ${Math.round(waitedMs / 60_000)} min`,
              );
          },
        });
      } catch (e) {
        return {
          ran: true,
          ok: false,
          step: "wait for the machine's test lock",
          code: 1,
          output: (e as Error).message,
          machine: true,
        };
      }
      if (held !== null) env[TEST_LOCK_HELD_ENV] = held;
    }
    outcome =
      install === undefined
        ? { ran: true, ok: true, steps: [] }
        : await runSteps([install], dir, installEnv(env), timeoutMs, watch);
    if (outcome.ran && outcome.ok) {
      outcome = await runSteps(steps, dir, env, timeoutMs, watch);
      // Without sh this machine cannot judge the tree: the failure may be sh's absence alone.
      if (
        outcome.ran &&
        !outcome.ok &&
        outcome.timedOut !== true &&
        shMissing(env, process.platform, opts.isFile)
      )
        outcome = {
          ...outcome,
          machine: true,
          output: `${NO_SH}\n${outcome.output}`,
        };
    }
  } finally {
    wasCancelled = watch.close();
    release?.();
    dropWorktree(root, dir);
  }
  return wasCancelled ? cancelled : outcome;
}

/** The check's steps in the worktree `dir`, stopping at the first that fails or on a cancel. */
async function runSteps(
  steps: string[],
  dir: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  watch: CheckWatch,
): Promise<CheckOutcome> {
  const notes: string[] = [];
  for (const step of steps) {
    if (watch.cancelled()) break;
    const r = await runStep(step, dir, env, timeoutMs, watch);
    if (r.code === 0 && !r.timedOut && r.error === undefined)
      for (const line of r.stdout.split(/\r?\n/))
        if (line.startsWith(`${SKIPPED_WORD} `))
          notes.push(line.slice(SKIPPED_WORD.length + 1).trim());
    if (r.error !== undefined)
      return {
        ran: true,
        ok: false,
        step,
        code: 1,
        output: `could not start bun: ${r.error}`,
        machine: true,
      };
    if (r.timedOut) {
      const partial = failureOutput(`${r.stdout}\n${r.stderr}`).trim();
      return {
        ran: true,
        ok: false,
        step,
        code: 124,
        timedOut: true,
        tests: testFailures(`${r.stdout}\n${r.stderr}`),
        output: [
          `step timed out after ${formatTimeout(timeoutMs)}; killed the process tree`,
          partial,
        ]
          .filter(Boolean)
          .join("\n"),
      };
    }
    if (r.code !== 0)
      return {
        ran: true,
        ok: false,
        step,
        code: r.code,
        output: failureOutput(`${r.stdout}\n${r.stderr}`),
        tests: testFailures(`${r.stdout}\n${r.stderr}`),
        files: failedTestFiles(`${r.stdout}\n${r.stderr}`),
      };
  }
  return { ran: true, ok: true, steps, ...(notes.length > 0 ? { notes } : {}) };
}
