// `fleetctl install ui` (plan task 100): install the FleetCommand layout and mods into the
// Herdr home, the folder herdr-app reads (`~/.config/herdr-app`, `HERDR_APP_HOME` picks
// another). The package ships with the program — beside the compiled binary, or the source
// tree when run from it — and holds `layouts/`, `mods/` and `themes/`, laid out like the
// Herdr home. Nothing is ever overwritten: a taken name is refused (`--force` replaces
// it), each mod's own `keys.json` is merged into the home's `keys.json`, and a key the
// person already uses is asked about before it is replaced. `herdr-app check` runs on
// every mod the call installed. Standard library only; every path goes through ./paths.ts.
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import {
  type FileProbe,
  fsIsFile,
  joinPath,
  normalizePath,
  type Platform,
  programInvocation,
  resolveProgram,
} from "./paths.ts";

export const UI_INSTALL_USAGE =
  "Usage: fleetctl install ui [--ui-dir <dir>] [--home <dir>] [--force] [--json]";

/** The environment variable that picks another Herdr home (herdr-app's own). */
export const HERDR_APP_HOME_ENV = "HERDR_APP_HOME";
/** The environment variable that names the `herdr-app` program (tests, unusual installs). */
export const HERDR_APP_PATH_ENV = "HERDR_APP_PATH";
/** The environment variable that names the UI package in place of the one beside the program. */
export const FLEETCTL_UI_DIR_ENV = "FLEETCTL_UI_DIR";

/** One package category: a folder of the package, copied folder for folder into the home. */
export type UiCategory = "layouts" | "mods" | "themes";

/** The package categories, in install order. */
export const UI_CATEGORIES: readonly UiCategory[] = [
  "layouts",
  "mods",
  "themes",
];

/** What one install did to the home for an entry. */
export type UiInstallState = "installed" | "kept" | "replaced";

/** One file or folder the install copied, refused, or replaced. */
export interface UiCopyEntry {
  category: UiCategory;
  /** The entry's own name (a layout or theme file name, a mod's folder name). */
  name: string;
  state: UiInstallState;
  /** The package path the copy came from. */
  from: string;
  /** The home path the copy went to. */
  to: string;
  /** The mod's `herdr-app check` result, for a mod the call installed. */
  check?: { code: number; lines: string[] };
}

/** The home's `keys.json`: section -> binding -> action. */
export type KeyMap = Record<string, Record<string, unknown>>;

/** One key the merge touched, and what it did. */
export interface KeyMove {
  section: string;
  key: string;
  /** The binding before, when there was one. */
  before?: unknown;
  /** The binding after the merge. */
  after: unknown;
}

/** The result of merging one mod's `keys.json` into the home's. */
export interface KeyMergeResult {
  /** The merged map, ready to write. */
  keys: KeyMap;
  /** True when the home's `keys.json` needs writing. */
  changed: boolean;
  added: KeyMove[];
  replaced: KeyMove[];
  /** A key the person already used with another action that stayed theirs. */
  kept: KeyMove[];
}

export class InstallError extends Error {}

/** The file, in an installed mod's folder, naming the fleetctl the mod runs. */
export const FLEETCTL_FILE = "fleetctl.json";

/** How to start the fleetctl that is running now: the program and its leading arguments. */
export interface FleetctlInvocation {
  command: string;
  args: string[];
}

/**
 * The fleetctl that is running now, as a program and leading arguments a mod can start without
 * PATH: run from the source tree, the runtime with the full path of `cli.ts`; a compiled binary
 * (whose source folder is virtual), the binary itself.
 */
export function fleetctlInvocation(opts: {
  platform?: Platform;
  home?: string;
  srcDir?: string;
  execPath?: string;
  isFile?: FileProbe;
}): FleetctlInvocation | undefined {
  const p = scopeOf(opts);
  const isFile = opts.isFile ?? fsIsFile(p.platform);
  if (opts.execPath === undefined || opts.execPath.trim() === "")
    return undefined;
  const command = normalizePath(opts.execPath, p);
  if (opts.srcDir !== undefined && opts.srcDir.trim() !== "") {
    const cli = joinPath(p, normalizePath(opts.srcDir, p), "cli.ts");
    if (isFile(cli)) return { command, args: [cli] };
  }
  return { command, args: [] };
}

interface PathScope {
  platform: Platform;
  home: string;
}

function scopeOf(opts: { platform?: Platform; home?: string }): PathScope {
  return {
    platform: opts.platform ?? (process.platform as Platform),
    home: opts.home ?? homedir(),
  };
}

/** A path's parent folder in the target platform's path rules. */
function dirnameOf(path: string, platform: Platform): string {
  const f = platform === "win32" ? win32 : posix;
  return f.dirname(normalizePath(path, { platform }));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Structural JSON value equality, independent of object key order. */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    return a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    return keysA.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

/** The layout and mod package folder, or undefined where there is none.
 * `uiDir` (a flag or `FLEETCTL_UI_DIR`) wins and is authoritative; then the source tree
 * when this runs from `src/` and holds a package category; then the folder beside the
 * compiled binary. The folder must hold at least one category (`layouts/`, `mods/`, `themes/`). */
export function uiPackageRoot(opts: {
  platform?: Platform;
  home?: string;
  uiDir?: string;
  /** `import.meta.dir` of the running program. */
  srcDir?: string;
  /** `process.execPath` of the running program. */
  execPath?: string;
  /** The folder probe (tests run the Windows rules on macOS). */
  isDir?: (path: string) => boolean;
}): string | undefined {
  const p = scopeOf(opts);
  const isDir =
    opts.isDir ??
    ((path: string) => {
      try {
        return existsSync(path) && statSync(path).isDirectory();
      } catch {
        return false;
      }
    });
  const hasCategory = (root: string): boolean =>
    UI_CATEGORIES.some((c) => isDir(joinPath(p, root, c)));

  if (opts.uiDir !== undefined && opts.uiDir.trim() !== "") {
    const root = normalizePath(opts.uiDir, p);
    return hasCategory(root) ? root : undefined;
  }
  if (opts.srcDir !== undefined && opts.srcDir.includes("src")) {
    const root = dirnameOf(opts.srcDir, p.platform);
    if (hasCategory(root)) return root;
  }
  if (opts.execPath !== undefined) {
    const beside = dirnameOf(opts.execPath, p.platform);
    if (hasCategory(beside)) return beside;
  }
  return undefined;
}

/** Where herdr-app reads its home: `--home`, else `HERDR_APP_HOME`, else `~/.config/herdr-app`. */
export function herdrHomeDir(opts: {
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  herdrHome?: string;
}): string {
  const p = scopeOf(opts);
  const env = opts.env ?? process.env;
  const override = opts.herdrHome ?? env[HERDR_APP_HOME_ENV];
  if (override !== undefined && override.trim() !== "") {
    return normalizePath(override, p);
  }
  return joinPath(p, p.home, ".config", "herdr-app");
}

/** The copy plan for one package into one home: every layout and theme file, every mod folder. */
export function uiCopyPlan(
  root: string,
  home: string,
  opts: { platform?: Platform; home?: string },
): UiCopyEntry[] {
  const p = scopeOf(opts);
  const entries: UiCopyEntry[] = [];
  for (const category of UI_CATEGORIES) {
    const fromDir = joinPath(p, root, category);
    if (!existsSync(fromDir)) continue;
    for (const name of readdirSync(fromDir).sort()) {
      const from = joinPath(p, fromDir, name);
      const st = statSync(from);
      if (category === "mods") {
        if (!st.isDirectory()) continue;
      } else {
        if (!st.isFile() || !name.endsWith(".json")) continue;
      }
      entries.push({
        category,
        name,
        state: "kept",
        from,
        to: joinPath(p, home, category, name),
      });
    }
  }
  return entries;
}

/**
 * Copy the plan's entries into the home. An entry whose home path is taken is refused and
 * left byte for byte (`state: "kept"`); with `force` it is removed and the package's copy
 * takes its place (`state: "replaced"`). Returns the entries with their final states.
 */
export function applyCopyPlan(
  entries: UiCopyEntry[],
  opts: { force?: boolean; platform?: Platform },
): UiCopyEntry[] {
  const platform = opts.platform ?? (process.platform as Platform);
  return entries.map((entry) => {
    // A mod's fleetctl.json names one machine's fleetctl: never copied, written for the home below.
    const filter = (src: string) =>
      !(
        entry.category === "mods" &&
        normalizePath(src, { platform }) ===
          normalizePath(joinPath({ platform }, entry.from, FLEETCTL_FILE), {
            platform,
          })
      );
    if (!existsSync(entry.to)) {
      mkdirSync(dirnameOf(entry.to, platform), { recursive: true });
      cpSync(entry.from, entry.to, {
        recursive: entry.category === "mods",
        filter,
      });
      return { ...entry, state: "installed" };
    }
    if (!opts.force) return { ...entry, state: "kept" };
    rmSync(entry.to, { recursive: true, force: true });
    cpSync(entry.from, entry.to, {
      recursive: entry.category === "mods",
      filter,
    });
    return { ...entry, state: "replaced" };
  });
}

/**
 * Merge one mod's `keys.json` into the home's `keys.json`. Adds every section and key the
 * home does not have yet; a key the person already bound to the same action stays; a key
 * bound to another action goes to `decide`, whose answer replaces it or keeps it.
 */
export function mergeKeys(
  current: KeyMap | undefined,
  incoming: KeyMap,
  decide: (
    section: string,
    key: string,
    before: unknown,
    after: unknown,
  ) => "replace" | "keep",
): KeyMergeResult {
  const keys: KeyMap = {};
  for (const [section, bindings] of Object.entries(current ?? {})) {
    keys[section] = { ...bindings };
  }
  const added: KeyMove[] = [];
  const replaced: KeyMove[] = [];
  const kept: KeyMove[] = [];
  for (const [section, bindings] of Object.entries(incoming)) {
    if (keys[section] === undefined) keys[section] = {};
    const target = keys[section] as Record<string, unknown>;
    for (const [key, after] of Object.entries(bindings)) {
      const before = target[key];
      if (before === undefined) {
        target[key] = after;
        added.push({ section, key, after });
      } else if (deepEqual(before, after)) {
        // The same binding: nothing moves.
      } else if (decide(section, key, before, after) === "replace") {
        target[key] = after;
        replaced.push({ section, key, before, after });
      } else {
        kept.push({ section, key, before, after });
      }
    }
  }
  return {
    keys,
    changed: added.length > 0 || replaced.length > 0,
    added,
    replaced,
    kept,
  };
}

/** Read one `keys.json`; undefined where the file is not there. Throws on bad JSON or shape. */
export function readKeyMap(file: string): KeyMap | undefined {
  if (!existsSync(file)) return undefined;
  const map = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!isPlainObject(map)) {
    throw new InstallError("keys.json is not a JSON object of sections");
  }
  for (const [section, bindings] of Object.entries(map)) {
    if (!isPlainObject(bindings)) {
      throw new InstallError(
        `keys.json section "${section}" is not a JSON object of bindings`,
      );
    }
  }
  return map as KeyMap;
}

/** The `herdr-app` program: `HERDR_APP_PATH`, then PATH, then the platform's install spots. */
export function findHerdrApp(opts: {
  platform?: Platform;
  home?: string;
  env?: Record<string, string | undefined>;
  /** Include the platform's documented install spots; a test that proves a missing program turns it off. */
  includeDefault?: boolean;
  /** File probe (tests run the Windows and macOS rules on any system). */
  isFile?: FileProbe;
}): string | undefined {
  const p = scopeOf(opts);
  const env = opts.env ?? process.env;
  const isFile = opts.isFile ?? fsIsFile(p.platform);

  const explicit = env[HERDR_APP_PATH_ENV];
  if (explicit !== undefined && explicit.trim() !== "") {
    const normalized = normalizePath(explicit, p);
    if (isFile(normalized)) return normalized;
  }

  const onPath = resolveProgram("herdr-app", {
    platform: p.platform,
    pathEnv: env.PATH ?? "",
    pathExt: env.PATHEXT,
    isFile,
  });
  if (onPath !== undefined) return onPath;

  if (opts.includeDefault !== false) {
    const defaults: string[] = [];
    if (p.platform === "win32") {
      if (env.LOCALAPPDATA) {
        defaults.push(
          joinPath(
            p,
            env.LOCALAPPDATA,
            "Programs",
            "herdr-app",
            "herdr-app.exe",
          ),
        );
      }
      defaults.push(joinPath(p, p.home, ".local", "bin", "herdr-app.exe"));
    } else if (p.platform === "darwin") {
      defaults.push(
        joinPath(p, p.home, ".local", "bin", "herdr-app"),
        joinPath(
          p,
          p.home,
          "Applications",
          "Herdr.app",
          "Contents",
          "MacOS",
          "Herdr",
        ),
        "/Applications/Herdr.app/Contents/MacOS/Herdr",
        "/Applications/herdr-app.app/Contents/MacOS/herdr-app",
      );
    } else {
      defaults.push(joinPath(p, p.home, ".local", "bin", "herdr-app"));
    }
    for (const c of defaults) {
      if (isFile(c)) return c;
    }
  }
  return undefined;
}

/** Run `herdr-app check` on one mod folder: an argument list, never a shell line. */
export function checkMod(
  program: string,
  modFolder: string,
  opts: { timeoutMs?: number; platform?: Platform } = {},
): { code: number | null; lines: string[] } {
  const platform = opts.platform ?? (process.platform as Platform);
  const inv = programInvocation(program, ["check", modFolder], platform);
  const r = spawnSync(inv.command, inv.args, {
    encoding: "utf8",
    windowsHide: true,
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    timeout: opts.timeoutMs ?? 60_000,
  });
  const lines = [
    ...(r.stdout ?? "").split(/\r?\n/),
    ...(r.stderr ?? "").split(/\r?\n/),
  ]
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (r.error && lines.length === 0) lines.push(r.error.message);
  return { code: r.status, lines };
}

export interface InstallOptions {
  out: (line: string) => void;
  err: (line: string) => void;
  platform?: Platform;
  /** The home folder `~` expands to (default: the running user's). */
  home?: string;
  /** The environment to read (default: the process's). */
  env?: Record<string, string | undefined>;
  /** Name the package folder in place of the one beside the program. */
  uiDir?: string;
  /** Name the Herdr home in place of `HERDR_APP_HOME` or its default. */
  herdrHome?: string;
  /** Replace taken names and keys the person already uses, without asking. */
  force?: boolean;
  /** Print one JSON object instead of lines. */
  json?: boolean;
  /** `import.meta.dir` of the running program. */
  srcDir?: string;
  /** `process.execPath` of the running program. */
  execPath?: string;
  /** How `herdr-app check` runs; tests pass a stand-in. */
  check?: (
    program: string,
    modFolder: string,
  ) => { code: number | null; lines: string[] };
  /** How a key the person already uses is asked about; true replaces it. */
  ask?: (question: string) => boolean;
  /** Look for `herdr-app` in its documented install spot (default: yes). */
  includeDefault?: boolean;
  /** How the `herdr-app` program is found; tests point it at a fake. */
  herdrApp?: (opts: {
    platform?: Platform;
    home?: string;
    env?: Record<string, string | undefined>;
    includeDefault?: boolean;
  }) => string | undefined;
}

/** Parse `fleetctl install`'s arguments. */
export function parseInstallArgs(args: string[]):
  | {
      sub: "ui";
      uiDir?: string;
      herdrHome?: string;
      force: boolean;
      json: boolean;
    }
  | undefined {
  if (args[0] !== "ui") return undefined;
  const r: {
    sub: "ui";
    uiDir?: string;
    herdrHome?: string;
    force: boolean;
    json: boolean;
  } = { sub: "ui", force: false, json: false };
  for (let i = 1; i < args.length; i++) {
    const a = args[i] as string;
    const [key, inline] = a.split(/=(.*)/s, 2) as [string, string?];
    if (a === "--force") r.force = true;
    else if (a === "--json") r.json = true;
    else if (key === "--ui-dir" || key === "--home") {
      const v = inline ?? args[++i];
      if (v === undefined) return undefined;
      if (key === "--ui-dir") r.uiDir = v;
      else r.herdrHome = v;
    } else return undefined;
  }
  return r;
}

/** One line from standard input (the answer to a key question); false where there is none. */
function askFromStdin(question: string): boolean {
  process.stdout.write(`${question} `);
  const buf = Buffer.alloc(256);
  let n = 0;
  try {
    n = readSync(0, buf, 0, buf.length, null);
  } catch {
    return false;
  }
  const line = buf.subarray(0, n).toString("utf8").trim().toLowerCase();
  return line === "y" || line === "yes";
}

function displayNameOf(entry: UiCopyEntry): string {
  return entry.category === "mods"
    ? entry.name
    : entry.name.replace(/\.json$/, "");
}

/** Run `fleetctl install`; returns the exit code. */
export function runInstallCommand(
  args: string[],
  opts: InstallOptions,
): number {
  const parsed = parseInstallArgs(args);
  if (parsed === undefined) {
    opts.err(UI_INSTALL_USAGE);
    return 1;
  }
  const force = parsed.force || opts.force === true;
  const json = parsed.json || opts.json === true;
  const env = opts.env ?? process.env;
  const p = scopeOf(opts);
  const root = uiPackageRoot({
    ...opts,
    uiDir: parsed.uiDir ?? env[FLEETCTL_UI_DIR_ENV] ?? opts.uiDir,
  });
  if (root === undefined) {
    opts.err(
      "fleetctl install ui: no layout and mod package found (pass --ui-dir <dir>, or run from the source tree or beside the binary)",
    );
    return 1;
  }
  const home = herdrHomeDir({
    ...opts,
    herdrHome: parsed.herdrHome ?? opts.herdrHome,
  });

  // Validate every keys file before anything is copied, so a bad one changes nothing.
  let homeKeys: KeyMap | undefined;
  try {
    homeKeys = readKeyMap(joinPath(p, home, "keys.json"));
  } catch (e) {
    opts.err(
      `fleetctl install ui: keys.json: ${e instanceof Error ? e.message : String(e)}`,
    );
    return 1;
  }
  const plan = uiCopyPlan(root, home, opts);
  const modKeys: { mod: string; map: KeyMap }[] = [];
  for (const entry of plan) {
    if (entry.category !== "mods") continue;
    const keysFile = joinPath(p, entry.from, "keys.json");
    if (!existsSync(keysFile)) continue;
    try {
      const map = readKeyMap(keysFile);
      if (map !== undefined) modKeys.push({ mod: entry.name, map });
    } catch (e) {
      opts.err(
        `fleetctl install ui: ${entry.name}/keys.json: ${e instanceof Error ? e.message : String(e)}`,
      );
      return 1;
    }
  }

  // Require herdr-app before touching the home whenever a mod will be installed or replaced.
  const willInstallMod = plan.some(
    (e) => e.category === "mods" && (!existsSync(e.to) || force),
  );
  let program: string | undefined;
  if (willInstallMod) {
    program = (opts.herdrApp ?? findHerdrApp)({
      ...opts,
      includeDefault: opts.includeDefault,
    });
    if (program === undefined) {
      opts.err(
        `fleetctl install ui: no herdr-app program (set ${HERDR_APP_PATH_ENV} or put it on PATH)`,
      );
      return 1;
    }
  }

  const entries = applyCopyPlan(plan, { force, platform: p.platform });

  // Tell every mod of the package which fleetctl installed it, by full path, so the app finds it
  // even when fleetctl is not on the PATH the app was started with. Written for a kept mod too:
  // it is FleetCommand's own small file, not the person's, and it must name the fleetctl in use.
  const invocation = fleetctlInvocation(opts);
  let fleetctlFor: string | undefined;
  if (invocation !== undefined) {
    for (const entry of entries) {
      if (entry.category !== "mods" || !existsSync(entry.to)) continue;
      writeFileSync(
        joinPath(p, entry.to, FLEETCTL_FILE),
        `${JSON.stringify(invocation, null, 2)}
`,
        "utf8",
      );
    }
    fleetctlFor = [invocation.command, ...invocation.args].join(" ");
  }

  // Merge the keys of every mod this call installed or replaced, asking before a key the
  // person already uses is replaced.
  const ask =
    opts.ask ??
    ((question: string) =>
      process.stdin.isTTY === true ? askFromStdin(question) : false);
  const decide = (
    section: string,
    key: string,
    before: unknown,
    after: unknown,
  ): "replace" | "keep" => {
    if (force) return "replace";
    return ask(
      `replace keys.json binding ${section} "${key}" (yours: ${JSON.stringify(before)}, the mod wants ${JSON.stringify(after)})? [y/N]`,
    )
      ? "replace"
      : "keep";
  };
  let keys = homeKeys;
  let keysChanged = false;
  const keyAdded: KeyMove[] = [];
  const keyReplaced: KeyMove[] = [];
  const keyKept: KeyMove[] = [];
  for (const entry of entries) {
    if (entry.category !== "mods") continue;
    if (entry.state !== "installed" && entry.state !== "replaced") continue;
    const modKey = modKeys.find((m) => m.mod === entry.name);
    if (modKey === undefined) continue;
    const merged = mergeKeys(keys, modKey.map, decide);
    keys = merged.keys;
    keysChanged = keysChanged || merged.changed;
    keyAdded.push(...merged.added);
    keyReplaced.push(...merged.replaced);
    keyKept.push(...merged.kept);
  }

  // The check runs on every mod this call installed or replaced, through `herdr-app check`.
  const toCheck = entries.filter(
    (e) =>
      e.category === "mods" &&
      (e.state === "installed" || e.state === "replaced"),
  );
  if (toCheck.length > 0 && program !== undefined) {
    for (const entry of toCheck) {
      const result = opts.check
        ? opts.check(program, entry.to)
        : checkMod(program, entry.to, { platform: p.platform });
      entry.check = { code: result.code ?? -1, lines: result.lines };
    }
  }
  const failed = entries.find(
    (e) => e.check !== undefined && e.check.code !== 0,
  );

  if (failed === undefined && keysChanged) {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      joinPath(p, home, "keys.json"),
      `${JSON.stringify(keys, null, 2)}\n`,
      "utf8",
    );
  }

  if (json) {
    opts.out(
      JSON.stringify(
        {
          home,
          source: root,
          fleetctl: invocation ?? null,
          entries: entries.map((e) => ({
            category: e.category,
            name: e.name,
            state: e.state,
            check: e.check === undefined ? undefined : e.check.code,
          })),
          keys: {
            added: keyAdded.map((k) => `${k.section}:${k.key}`),
            replaced: keyReplaced.map((k) => `${k.section}:${k.key}`),
            kept: keyKept.map((k) => `${k.section}:${k.key}`),
          },
        },
        null,
        2,
      ),
    );
    return failed === undefined ? 0 : 1;
  }

  for (const e of entries) {
    const label =
      e.category === "layouts"
        ? "layout"
        : e.category === "mods"
          ? "mod"
          : "theme";
    const shown = displayNameOf(e);
    if (e.state === "kept")
      opts.out(
        `${label} ${shown}: already present, kept (use --force to replace it)`,
      );
    else if (e.state === "replaced") opts.out(`${label} ${shown}: replaced`);
    else opts.out(`${label} ${shown}: installed`);
  }
  if (modKeys.length > 0) {
    if (keyAdded.length > 0)
      opts.out(`keys: added ${keyAdded.length} binding(s)`);
    for (const k of keyKept)
      opts.out(
        `keys: kept your binding ${k.section} "${k.key}" (the mod wants ${JSON.stringify(k.after)})`,
      );
    if (keyReplaced.length > 0)
      opts.out(`keys: replaced ${keyReplaced.length} binding(s)`);
    if (
      keyAdded.length === 0 &&
      keyKept.length === 0 &&
      keyReplaced.length === 0
    )
      opts.out("keys: no changes");
  }
  if (fleetctlFor !== undefined)
    opts.out(`fleetctl: the screens run ${fleetctlFor}`);
  else
    opts.out(
      "fleetctl: could not tell which program this is; the screens run fleetctl from PATH (put it on PATH and restart Herdr)",
    );
  for (const e of entries) {
    if (e.check === undefined) continue;
    for (const line of e.check.lines) opts.out(line);
    if (e.check.code !== 0)
      opts.err(`fleetctl install ui: mod check failed: ${e.name}`);
  }
  return failed === undefined ? 0 : 1;
}
