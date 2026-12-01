// The two guards `fleetctl ship merge` puts in front of a merge (plan task P8.SS1.SH1.T54):
// a branch may not quietly change the rules it is checked by (biome.json, tsconfig.json, the
// package.json scripts, and each present ecosystem's lint and test configs, decision D19) unless
// its Task names the file, and the merged tree must pass the
// repository's check (the charter's `verify.check`, else the package.json `check` script).
// Workers had reported done after deleting biome.json or setting biome `root: false`; these
// guards catch both before anything moves.
// The check worktree lives under the repository's own `.fleet/`, never in the system temp
// folder (owner rule: nothing runs on C: or in the profile).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join } from "node:path";
import { parseToml } from "./toml.ts";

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
function guardedPatterns(root: string, rev: string): string[] {
  const names = filesAt(root, rev).map((p) => basename(p));
  const present = (pattern: string) =>
    names.some((n) => nameMatches(n, pattern));
  const out = [...GUARDED_CONFIGS, ...ANY_ECOSYSTEM];
  for (const e of ECOSYSTEMS)
    if ([...e.markers, ...e.guarded].some(present)) out.push(...e.guarded);
  return out;
}

/** Every file at `rev`, repository-relative with `/` separators. */
function filesAt(root: string, rev: string): string[] {
  const ls = git(root, ["ls-tree", "-r", "--name-only", "-z", rev]);
  return ls.out.split("\0").filter((p) => p !== "");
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
      for (const step of checkSteps(body)) {
        const words = stepWords(step);
        const at = words.indexOf("run");
        if (at < 0) continue;
        const name = words.slice(at + 1).find((w) => !w.startsWith("-"));
        const target = name === undefined ? undefined : scripts[name];
        if (name === undefined || seen.has(name) || typeof target !== "string")
          continue;
        seen.add(name);
        out.push(target);
        next.push(target);
      }
    level = next;
  }
  return out;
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
  const mb = git(root, ["merge-base", base, tip]);
  const from = mb.status === 0 ? mb.out.trim() : base;
  const d = git(root, [
    "diff",
    "--name-status",
    "--no-renames",
    "-z",
    from,
    tip,
  ]);
  if (d.status !== 0) return [`could not read the branch's changes: ${d.err}`];
  const parts = d.out.split("\0").filter((p) => p !== "");
  const guarded = guardedPatterns(root, from);
  // The check is the charter's `verify.check`, else the package.json `check` script, as
  // runRepoCheck runs it; the files it runs through package.json scripts are guarded too.
  const scripts = scriptsAt(root, from, "package.json") ?? {};
  const check =
    charterCheck !== undefined && charterCheck.trim() !== ""
      ? charterCheck
      : typeof scripts.check === "string"
        ? scripts.check
        : undefined;
  const files = filesAt(root, from);
  const runs = new Set(
    checkScriptBodies(check, scripts)
      .flatMap((body) => checkScriptFiles(body, files))
      .map((f) => f.toLowerCase()),
  );
  const found: string[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const status = parts[i] as string;
    const path = parts[i + 1] as string;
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
      if (sameScripts(scriptsAt(root, from, path), scriptsAt(root, tip, path)))
        continue;
      if (!named(taskText, path)) found.push(`${verb} the scripts in ${path}`);
    } else if (SECTION_GUARDED.includes(name)) {
      if (toolSectionsAt(root, from, path) === toolSectionsAt(root, tip, path))
        continue;
      if (!named(taskText, path))
        found.push(`${verb} the tool sections in ${path}`);
    }
  }
  return found;
}

export type CheckOutcome =
  | { ran: false }
  | { ran: true; ok: true; steps: string[] }
  | { ran: true; ok: false; step: string; code: number; output: string };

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
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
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
 * What a failed step printed, for the refusal: the failing tests, each named with its file and,
 * for a hook or file-level failure, its error (these can sit far above the end of a long test
 * run), first, then the last lines of the output.
 */
export function failureOutput(text: string, n = 30): string {
  const fails = testFailures(text);
  const end = tail(text, n);
  if (fails.length === 0) return end;
  return `failing tests:\n${fails.join("\n")}\n\n${end}`;
}

/** The folder a Task's check worktree lives in: under the repository's own `.fleet/`. */
export function checkDir(root: string, task: string): string {
  return join(root, ".fleet", "merge-check", task);
}

/** Remove a check worktree and its folder, and forget it in git. */
function dropWorktree(root: string, dir: string): void {
  git(root, ["worktree", "remove", "--force", dir]);
  rmSync(dir, { recursive: true, force: true });
  git(root, ["worktree", "prune"]);
}

/**
 * Run the repository's check on `commit`'s tree in a worktree at
 * `<root>/.fleet/merge-check/<task>`, one `&&` step at a time through Bun's shell (so a step
 * reads the same in PowerShell, Git Bash and zsh). The check is the charter's `verify.check`
 * when given (`charterCheck`), so a fleet can pick a faster one; otherwise the `check` script
 * of the tree's package.json. The worktree sits inside the repository, never in the system
 * temp folder or the profile, so its packages are found in the repository's own node_modules
 * by the usual walk up the folders. A tree with neither runs nothing. The worktree is removed
 * afterwards, and a leftover from an interrupted run is removed first.
 */
export function runRepoCheck(
  root: string,
  commit: string,
  task: string,
  charterCheck?: string,
): CheckOutcome {
  let script: unknown = charterCheck;
  if (script === undefined || String(script).trim() === "") {
    const pkg = git(root, ["show", `${commit}:package.json`]);
    if (pkg.status !== 0) return { ran: false };
    try {
      script = (JSON.parse(pkg.out) as { scripts?: Record<string, unknown> })
        .scripts?.check;
    } catch {
      return {
        ran: true,
        ok: false,
        step: "read package.json",
        code: 1,
        output: "package.json does not parse",
      };
    }
  }
  if (typeof script !== "string" || script.trim() === "") return { ran: false };

  const dir = checkDir(root, task);
  if (existsSync(dir)) dropWorktree(root, dir);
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
    rmSync(dir, { recursive: true, force: true });
    return {
      ran: true,
      ok: false,
      step: "make the check worktree",
      code: add.status,
      output: add.err,
    };
  }
  try {
    const steps = checkSteps(script);
    const env = { ...process.env };
    delete env.FLEET_UI_TESTS;
    for (const step of steps) {
      const r = spawnSync("bun", ["exec", step], {
        cwd: dir,
        encoding: "utf8",
        env,
        windowsHide: true,
        maxBuffer: 256 * 1024 * 1024,
      });
      if (r.error !== undefined)
        return {
          ran: true,
          ok: false,
          step,
          code: 1,
          output: `could not start bun: ${r.error.message}`,
        };
      if (r.status !== 0)
        return {
          ran: true,
          ok: false,
          step,
          code: r.status ?? 1,
          output: failureOutput(`${r.stdout ?? ""}\n${r.stderr ?? ""}`),
        };
    }
    return { ran: true, ok: true, steps };
  } finally {
    dropWorktree(root, dir);
  }
}
