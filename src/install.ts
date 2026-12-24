// `fleetctl install ui` (plan task 100): install the FleetCommand layout and mods into the
// Herdr home, the folder herdr-app reads (`~/.config/herdr-app`, `HERDR_APP_HOME` picks
// another). The package ships with the program — beside the compiled binary, or the source
// tree when run from it — and holds `layouts/`, `mods/` and `themes/`, laid out like the
// Herdr home. Running it again upgrades FleetCommand's own copies (the mod, which carries the
// fleetctl file only this command writes, and every entry still as an earlier install left it,
// per the home's fleetcommand-ui.json); anything else under a taken name is the person's and is
// refused (`--force` replaces it). Each mod's own `keys.json` is merged into the home's
// `keys.json`, and a key the person already uses is asked about before it is replaced.
// `herdr-app check` runs on every mod the call wrote. Standard library only.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join as hostJoin, posix, win32 } from "node:path";
import type { IconHooks } from "./insignia-cli.ts";
import {
  type FileProbe,
  fsIsFile,
  joinPath,
  normalizePath,
  type Platform,
  programInvocation,
  resolveProgram,
} from "./paths.ts";
import type { ReaHooks } from "./rea.ts";
import {
  FLEET_LAYOUT,
  FLEET_LAYOUTS,
  SWITCH_COMMAND,
  type SwitchWindow,
  shownLayout,
} from "./window-layout.ts";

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

/** What one install did to the home for an entry: `current` already is the package's copy,
 * `upgraded` was FleetCommand's own older copy and now is the package's, `kept` is the
 * person's (or was changed by hand) and was left alone. */
export type UiInstallState =
  | "installed"
  | "kept"
  | "replaced"
  | "upgraded"
  | "current";

/** The file, in the Herdr home, recording what `install ui` put there and its content digest,
 * so a later install can tell FleetCommand's own copy (upgraded) from the person's (kept). */
export const UI_MANIFEST_FILE = "fleetcommand-ui.json";

/** In the package root: the sha256 of every version of every file FleetCommand's own entries
 * ever held (see scripts/generate-ui-history.ts), keyed by forward-slash package path. */
export const UI_HISTORY_FILE = "ui-history.json";

/** Earlier file digests of FleetCommand's own entries, keyed by package path
 * (`layouts/fleet-view.json`, `mods/fleet-view/lib.js`). */
export type UiHistory = Record<string, string[]>;

/** The manifest: entry key (`layouts/fleet-view.json`, `mods/fleet-view`) -> content digest. */
export type UiManifest = Record<string, string>;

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
/** A mod's build id, written for the home's copy: main.js loads the mod's views again only when it changed. */
export const BUILD_ID_FILE = "buildid.js";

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
  if (opts.execPath === undefined || opts.execPath.trim() === "")
    return undefined;
  const command = normalizePath(opts.execPath, p);
  if (opts.srcDir !== undefined && opts.srcDir.trim() !== "") {
    const cli = joinPath(p, normalizePath(opts.srcDir, p), "cli.ts");
    // cli.ts is a script the runtime reads, not a program: it needs no execute bit.
    const exists = opts.isFile ?? ((f: string) => existsSync(f));
    if (exists(cli)) return { command, args: [cli] };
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

/** The states in which an install wrote the entry. */
const CHANGED_STATES: ReadonlySet<UiInstallState> = new Set([
  "installed",
  "replaced",
  "upgraded",
]);

/** The manifest key of one entry: its category and name, forward-slash. */
export function manifestKey(entry: UiCopyEntry): string {
  return `${entry.category}/${entry.name}`;
}

/** A mod folder's top-level names that belong to the home, not the package: the fleetctl
 * file and the build id install writes and what the app generates there (dot names such as `.gen`). */
function isHomeOwnedModName(name: string): boolean {
  return (
    name === FLEETCTL_FILE || name === BUILD_ID_FILE || name.startsWith(".")
  );
}

/** A mod folder's files as sorted forward-slash relative paths, without home-owned names. */
export function modFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d).sort()) {
      if (rel === "" && isHomeOwnedModName(name)) continue;
      const full = hostJoin(d, name);
      const r = rel === "" ? name : `${rel}/${name}`;
      if (statSync(full).isDirectory()) walk(full, r);
      else out.push(r);
    }
  };
  walk(dir, "");
  return out.sort();
}

/** The content digest of one entry (a file, or a mod folder without its home-owned names);
 * undefined where it is not there or cannot be read. */
export function entryDigest(path: string, isMod: boolean): string | undefined {
  try {
    if (!existsSync(path) || statSync(path).isDirectory() !== isMod)
      return undefined;
    const h = createHash("sha256");
    if (!isMod) return h.update(readFileSync(path)).digest("hex");
    for (const rel of modFiles(path)) {
      h.update(`${rel}\n`);
      h.update(readFileSync(hostJoin(path, ...rel.split("/"))));
      h.update("\n");
    }
    return h.digest("hex");
  } catch {
    return undefined;
  }
}

/** True when every file of the entry holds a version FleetCommand itself shipped for that path. */
function heldShippedVersions(entry: UiCopyEntry, history: UiHistory): boolean {
  const key = manifestKey(entry);
  const shipped = (path: string, file: string): boolean => {
    const list = history[path];
    if (list === undefined) return false;
    try {
      const bytes = readFileSync(file);
      const hash = (b: Buffer): string =>
        createHash("sha256").update(b).digest("hex");
      if (list.includes(hash(bytes))) return true;
      // A copy made on Windows may carry CRLF where the history recorded LF; only the line
      // endings are forgiven, any other difference still blocks.
      if (!bytes.includes(13)) return false;
      const lf = Buffer.from(
        bytes.toString("latin1").replace(/\r\n/g, "\n"),
        "latin1",
      );
      return list.includes(hash(lf));
    } catch {
      return false;
    }
  };
  if (entry.category !== "mods") return shipped(key, entry.to);
  let files: string[];
  try {
    files = modFiles(entry.to);
  } catch {
    return false;
  }
  return (
    files.length > 0 &&
    files.every((rel) =>
      shipped(`${key}/${rel}`, hostJoin(entry.to, ...rel.split("/"))),
    )
  );
}

/** Read the package's history; empty where there is none or it is malformed. */
export function readUiHistory(file: string): UiHistory {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isPlainObject(v)) return {};
    const out: UiHistory = {};
    for (const [k, list] of Object.entries(v))
      if (Array.isArray(list))
        out[k] = list.filter((d): d is string => typeof d === "string");
    return out;
  } catch {
    return {};
  }
}

/** Read the home's manifest; empty where there is none or it is not a JSON object of strings. */
export function readUiManifest(file: string): UiManifest {
  try {
    const v = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!isPlainObject(v)) return {};
    const out: UiManifest = {};
    for (const [k, d] of Object.entries(v))
      if (typeof d === "string") out[k] = d;
    return out;
  } catch {
    return {};
  }
}

/**
 * What an install will do with each entry, without touching the home. A free name is
 * installed; with `force` a taken one is replaced. Otherwise a taken entry that already holds
 * the package's content is `current`; FleetCommand's own older copy is `upgraded` (a mod folder
 * holding the fleetctl file only `install ui` writes, an entry still holding what the
 * manifest says an earlier install put there, or one holding a version FleetCommand itself
 * shipped, as the package's history lists, such as a copy made before the installer existed);
 * anything else is the person's and is kept.
 */
export function decideCopyPlan(
  entries: UiCopyEntry[],
  opts: { force?: boolean; manifest?: UiManifest; history?: UiHistory },
): UiCopyEntry[] {
  const manifest = opts.manifest ?? {};
  const history = opts.history ?? {};
  return entries.map((entry): UiCopyEntry => {
    if (!existsSync(entry.to)) return { ...entry, state: "installed" };
    if (opts.force) return { ...entry, state: "replaced" };
    const isMod = entry.category === "mods";
    const have = entryDigest(entry.to, isMod);
    if (have !== undefined && have === entryDigest(entry.from, isMod))
      return { ...entry, state: "current" };
    const ours =
      (isMod && existsSync(hostJoin(entry.to, FLEETCTL_FILE))) ||
      (have !== undefined && manifest[manifestKey(entry)] === have) ||
      heldShippedVersions(entry, history);
    return { ...entry, state: ours ? "upgraded" : "kept" };
  });
}

/**
 * Carry out the decided entries (see `decideCopyPlan`, which runs first when `decided` is not
 * set). `installed` and `replaced` copy the package's entry in (a replaced one is removed
 * first); `upgraded` writes the package's files over the old copy, in place so the app (which
 * reloads a mod when a file is saved) never finds it missing, and removes files the package no
 * longer has, keeping a mod's home-owned names; `current` and `kept` leave it byte for byte.
 */
export function applyCopyPlan(
  entries: UiCopyEntry[],
  opts: {
    force?: boolean;
    platform?: Platform;
    manifest?: UiManifest;
    decided?: boolean;
  },
): UiCopyEntry[] {
  const platform = opts.platform ?? (process.platform as Platform);
  const plan = opts.decided ? entries : decideCopyPlan(entries, opts);
  return plan.map((entry) => {
    // A mod's fleetctl.json names one machine's fleetctl: never copied, written for the home below.
    const filter = (src: string) =>
      !(
        entry.category === "mods" &&
        normalizePath(src, { platform }) ===
          normalizePath(joinPath({ platform }, entry.from, FLEETCTL_FILE), {
            platform,
          })
      );
    const recursive = entry.category === "mods";
    if (entry.state === "installed") {
      mkdirSync(dirnameOf(entry.to, platform), { recursive: true });
      cpSync(entry.from, entry.to, { recursive, filter });
    } else if (entry.state === "replaced") {
      rmSync(entry.to, { recursive: true, force: true });
      cpSync(entry.from, entry.to, { recursive, filter });
    } else if (entry.state === "upgraded") {
      if (!recursive) cpSync(entry.from, entry.to, { force: true });
      else {
        // An older copy has no build id: main.js imports it, so it is there before main.js is written.
        const id = hostJoin(entry.from, BUILD_ID_FILE);
        const idTo = hostJoin(entry.to, BUILD_ID_FILE);
        if (existsSync(id) && !existsSync(idTo)) cpSync(id, idTo);
        // Only files whose bytes differ are written: every saved file reloads the live mod.
        for (const rel of modFiles(entry.from)) {
          const src = hostJoin(entry.from, ...rel.split("/"));
          const dst = hostJoin(entry.to, ...rel.split("/"));
          if (!sameFile(src, dst)) {
            mkdirSync(dirnameOf(dst, platform), { recursive: true });
            cpSync(src, dst, { force: true });
            // Windows keeps the source's modified time on a copy; stamp it now so the app sees a new file.
            const now = new Date();
            utimesSync(dst, now, now);
          }
        }
        const wanted = new Set(modFiles(entry.from));
        for (const rel of modFiles(entry.to))
          if (!wanted.has(rel))
            rmSync(joinPath({ platform }, entry.to, ...rel.split("/")), {
              force: true,
            });
        removeEmptyFolders(entry.to, true);
      }
    }
    return entry;
  });
}

/** True when both files exist and hold the same bytes. */
function sameFile(a: string, b: string): boolean {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
}

/** Write a text file unless it already holds exactly this text. */
function writeIfChanged(file: string, text: string): void {
  try {
    if (readFileSync(file, "utf8") === text) return;
  } catch {
    // Not there yet.
  }
  writeFileSync(file, text, "utf8");
}

/** Remove folders left empty inside a mod folder (never its home-owned names or itself). */
function removeEmptyFolders(dir: string, top: boolean): boolean {
  let empty = true;
  for (const name of readdirSync(dir)) {
    const full = hostJoin(dir, name);
    if (top && isHomeOwnedModName(name)) empty = false;
    else if (statSync(full).isDirectory() && removeEmptyFolders(full, false))
      rmSync(full, { recursive: true, force: true });
    else empty = false;
  }
  return empty && !top;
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

/** What `install ui` says when there is no Herdr app to put FleetView into: that FleetView was
 *  not installed, and how to add it (T98; the Linux release's first `upgrade` met this). */
export function noHerdrAppLines(platform: Platform): string[] {
  const getApp =
    platform === "win32"
      ? "irm https://releases.herdr.dev/app/install.ps1 | iex"
      : "curl -fsSL https://releases.herdr.dev/app/install.sh | sh";
  return [
    `fleetctl install ui: no herdr-app program (set ${HERDR_APP_PATH_ENV} or put it on PATH), so FleetView was not installed`,
    `  FleetView runs in the Herdr app. Install it with: ${getApp}${platform === "linux" ? " (it needs its desktop libraries; the Installation Guide lists them)" : ""}`,
    "  then run: fleetctl install ui",
  ];
}

/** B40: on a PC reached over ssh (fleetctl sector add) there is no desktop, and `herdr-app check`
 *  stops with "cannot open windows while headless". That says nothing about the mod: it was not
 *  checked, not failed. */
export function noDesktopCheck(r: {
  code: number | null;
  lines: string[];
}): boolean {
  return (
    r.code !== 0 &&
    r.lines.some((l) => /cannot open windows while headless/i.test(l))
  );
}

/** Run `herdr-app check` on one mod folder: an argument list, never a shell line. */
export function checkMod(
  program: string,
  modFolder: string,
  opts: {
    timeoutMs?: number;
    platform?: Platform;
    /** The environment the check runs in (default: the process's); a test names its own Herdr home here. */
    env?: Record<string, string | undefined>;
  } = {},
): { code: number | null; lines: string[] } {
  const platform = opts.platform ?? (process.platform as Platform);
  const inv = programInvocation(program, ["check", modFolder], platform);
  const r = spawnSync(inv.command, inv.args, {
    encoding: "utf8",
    windowsHide: true,
    windowsVerbatimArguments: inv.windowsVerbatimArguments,
    timeout: opts.timeoutMs ?? 60_000,
    ...(opts.env === undefined ? {} : { env: opts.env }),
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
  /** Put the Starfleet insignia on the install (ticket 34); the command line passes the real
   * hooks, a library caller or test passes none and nothing outside the Herdr home is touched. */
  icons?: IconHooks;
  /** Install REA at the pinned version (REA ticket 01); the command line passes the real hook, a
   * library caller or test passes none. A failed step is reported and never fails the install. */
  rea?: ReaHooks;
  /** Switch the running window to FleetView when it shows another layout; the command line passes
   * the real one, a library caller or test passes none and no window is touched. */
  window?: SwitchWindow;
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
  const manifestFile = joinPath(p, home, UI_MANIFEST_FILE);
  const manifest = readUiManifest(manifestFile);
  const plan = decideCopyPlan(uiCopyPlan(root, home, opts), {
    force,
    manifest,
    history: readUiHistory(joinPath(p, root, UI_HISTORY_FILE)),
  });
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

  // Require herdr-app before touching the home whenever a mod will be installed, replaced or upgraded.
  const willInstallMod = plan.some(
    (e) => e.category === "mods" && CHANGED_STATES.has(e.state),
  );
  let program: string | undefined;
  if (willInstallMod) {
    program = (opts.herdrApp ?? findHerdrApp)({
      ...opts,
      includeDefault: opts.includeDefault,
    });
    if (program === undefined) {
      for (const line of noHerdrAppLines(p.platform)) opts.err(line);
      return 1;
    }
  }

  const entries = applyCopyPlan(plan, {
    force,
    platform: p.platform,
    decided: true,
  });

  // The build id last, once every other file of the mod is in: its change is what makes the app load the new views.
  for (const entry of entries) {
    if (entry.category !== "mods" || entry.state === "kept") continue;
    if (!existsSync(hostJoin(entry.from, BUILD_ID_FILE))) continue;
    const id = entryDigest(entry.from, true);
    if (id !== undefined && existsSync(entry.to))
      writeIfChanged(
        joinPath(p, entry.to, BUILD_ID_FILE),
        `// Written by fleetctl install ui: a hash of this mod's files.\nexport const BUILD_ID = "${id.slice(0, 16)}";\n`,
      );
  }

  // Tell every mod of the package which fleetctl installed it, by full path, so the app finds it
  // even when fleetctl is not on the PATH the app was started with. Written for an up-to-date mod
  // too, so it always names the fleetctl in use; never into a mod folder that is not FleetCommand's.
  const invocation = fleetctlInvocation(opts);
  let fleetctlFor: string | undefined;
  let pointed = false;
  if (invocation !== undefined) {
    for (const entry of entries) {
      if (entry.category !== "mods" || entry.state === "kept") continue;
      if (!existsSync(entry.to)) continue;
      pointed = true;
      // Unchanged content is not written again: a saved file reloads the live mod.
      writeIfChanged(
        joinPath(p, entry.to, FLEETCTL_FILE),
        `${JSON.stringify(invocation, null, 2)}
`,
      );
    }
    fleetctlFor = [invocation.command, ...invocation.args].join(" ");
  }

  // Merge the keys of every mod this call installed, replaced or upgraded (an upgrade can bring
  // new keys), asking before a key the person already uses is replaced.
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
    if (!CHANGED_STATES.has(entry.state)) continue;
    const modKey = modKeys.find((m) => m.mod === entry.name);
    if (modKey === undefined) continue;
    const merged = mergeKeys(keys, modKey.map, decide);
    keys = merged.keys;
    keysChanged = keysChanged || merged.changed;
    keyAdded.push(...merged.added);
    keyReplaced.push(...merged.replaced);
    keyKept.push(...merged.kept);
  }

  // The check runs on every mod this call installed, replaced or upgraded, through `herdr-app check`.
  const toCheck = entries.filter(
    (e) => e.category === "mods" && CHANGED_STATES.has(e.state),
  );
  if (toCheck.length > 0 && program !== undefined) {
    for (const entry of toCheck) {
      const result = opts.check
        ? opts.check(program, entry.to)
        : checkMod(program, entry.to, { platform: p.platform });
      entry.check = noDesktopCheck(result)
        ? {
            code: 0,
            lines: [
              `mod ${displayNameOf(entry)}: not checked: herdr-app cannot run its check without a desktop (an ssh session). Run fleetctl install ui at that machine's desktop to check it.`,
            ],
          }
        : { code: result.code ?? -1, lines: result.lines };
    }
  }
  const failed = entries.find(
    (e) => e.check !== undefined && e.check.code !== 0,
  );

  // Record what is now FleetCommand's own copy, so the next install upgrades it and keeps the rest.
  const nextManifest: UiManifest = { ...manifest };
  for (const e of entries) {
    if (e.state === "kept") continue;
    const d = entryDigest(e.to, e.category === "mods");
    if (d !== undefined) nextManifest[manifestKey(e)] = d;
  }
  if (JSON.stringify(nextManifest) !== JSON.stringify(manifest)) {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      manifestFile,
      `${JSON.stringify(nextManifest, null, 2)}
`,
      "utf8",
    );
  }

  if (failed === undefined && keysChanged) {
    mkdirSync(home, { recursive: true });
    writeFileSync(
      joinPath(p, home, "keys.json"),
      `${JSON.stringify(keys, null, 2)}\n`,
      "utf8",
    );
  }

  // The insignia on herdr-app and its shortcuts: waits (never closes) while Herdr is open.
  // A failed icon swap is reported by the insignia itself and never fails the install.
  if (opts.icons !== undefined && failed === undefined) {
    const herdrApp =
      program ??
      (opts.herdrApp ?? findHerdrApp)({
        ...opts,
        includeDefault: opts.includeDefault,
      });
    opts.icons.install({
      herdrApp,
      uiRoot: root,
      quiet: json,
    });
  }

  // FleetView in place is not FleetView on screen: a window on Herdr's own layout is switched,
  // also when the FleetView mod there is the person's own copy (kept).
  // A window that cannot be reached is a line, never a failed install.
  let windowLine: string | undefined;
  if (
    opts.window !== undefined &&
    failed === undefined &&
    entries.some((e) => e.category === "mods" && e.name === "fleet-view") &&
    existsSync(joinPath(p, home, "layouts", `${FLEET_LAYOUT}.json`))
  ) {
    const shown = shownLayout(home);
    if (!FLEET_LAYOUTS.includes(shown)) {
      const app =
        program ??
        (opts.herdrApp ?? findHerdrApp)({
          ...opts,
          includeDefault: opts.includeDefault,
        });
      const r =
        app === undefined
          ? { code: -1, lines: ["no herdr-app program"] }
          : opts.window(app, home);
      windowLine =
        r.code === 0
          ? `window: switched from layout ${shown} to ${FLEET_LAYOUT}`
          : `window: still on layout ${shown} (${r.lines[0] ?? "herdr-app did not answer"}); with Herdr open, run: ${SWITCH_COMMAND}`;
    }
  }

  // REA comes with the install; its failure is a line, never a failed install.
  const reaStep =
    opts.rea !== undefined && failed === undefined
      ? opts.rea.install()
      : undefined;

  if (json) {
    opts.out(
      JSON.stringify(
        {
          home,
          rea: reaStep ?? null,
          window: windowLine ?? null,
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
    else if (e.state === "upgraded") opts.out(`${label} ${shown}: upgraded`);
    else if (e.state === "current") opts.out(`${label} ${shown}: up to date`);
    else opts.out(`${label} ${shown}: installed`);
  }
  if (windowLine !== undefined) opts.out(windowLine);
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
  if (fleetctlFor !== undefined && !pointed)
    opts.out(
      "fleetctl: not recorded, because no FleetCommand mod was installed or upgraded (a kept mod is not FleetCommand's to change)",
    );
  else if (fleetctlFor !== undefined)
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
  if (reaStep !== undefined) for (const line of reaStep.lines) opts.out(line);
  return failed === undefined ? 0 : 1;
}
