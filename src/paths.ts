// Path and program resolution layer (plan task P2.SS2.SH1.T1).
//
// Pure functions: the platform, home folder, PATH, PATHEXT and the file probe are
// all parameters, so the Windows rules run on macOS and the reverse. Only the
// default file probe (`fsIsFile`) touches the disk. Standard library only.
import { statSync } from "node:fs";
import { posix, win32 } from "node:path";

export type Platform = "win32" | "darwin" | "linux";

export interface PathOptions {
  platform: Platform;
  /** Home folder used to expand a leading `~`. */
  home?: string;
}

/** The Windows MAX_PATH limit; absolute paths at or past it need the `\\?\` prefix. */
export const WINDOWS_MAX_PATH = 260;

const DRIVE_RE = /^[A-Za-z]:/;
const GIT_BASH_DRIVE_RE = /^\/([A-Za-z])(?=\/|$)/;

function flavor(platform: Platform) {
  return platform === "win32" ? win32 : posix;
}

function stripQuotes(input: string): string {
  return input.length >= 2 && input.startsWith('"') && input.endsWith('"')
    ? input.slice(1, -1)
    : input;
}

/**
 * Normalise a user-supplied path to the native form of `platform`.
 *
 * On win32: `W:/x`, `W:\x` and the Git Bash form `/w/x` all become `W:\x`; `~` expands
 * to `home`; separators collapse; a path already carrying `\\?\` is left alone.
 * On posix: `~` expands to `home`, separators collapse, backslashes are kept
 * (they are legal filename characters there).
 * Spaces are preserved, and one pair of surrounding double quotes is removed.
 * Relative paths stay relative.
 */
export function normalizePath(input: string, opts: PathOptions): string {
  let p = stripQuotes(input.trim());
  if (p === "") return p;
  const f = flavor(opts.platform);
  const win = opts.platform === "win32";

  if (win && (p.startsWith("\\\\?\\") || p.startsWith("\\\\.\\"))) return p;

  if (p === "~" || p.startsWith("~/") || (win && p.startsWith("~\\"))) {
    if (opts.home === undefined)
      throw new Error("cannot expand ~: no home folder given");
    p = opts.home + p.slice(1);
  }

  if (win) {
    const m = GIT_BASH_DRIVE_RE.exec(p);
    if (m) p = `${(m[1] as string).toUpperCase()}:${p.slice(2) || "\\"}`;
    else if (DRIVE_RE.test(p)) p = (p[0] as string).toUpperCase() + p.slice(1);
  }

  return f.normalize(p);
}

/** Git Bash / MSYS form of a path: `W:\x` -> `/w/x`. Non-Windows input is returned normalised. */
export function toGitBashPath(input: string, opts: PathOptions): string {
  const n = normalizePath(input, opts);
  if (opts.platform !== "win32") return n;
  const m = /^([A-Za-z]):(.*)$/.exec(n);
  const body = (m ? (m[2] as string) : n).replace(/\\/g, "/");
  return m ? `/${(m[1] as string).toLowerCase()}${body}` : body;
}

/** Forward-slash spelling of a path, safe to put in config files and to compare. */
const RESERVED_DEVICE_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * True when Windows cannot hold a file or folder of this name: a device name (`CON`, `PRN`,
 * `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`) with or without an extension, or a name ending in
 * a dot or a space. Other platforms accept every such name, so they answer false.
 */
export function isReservedWindowsName(
  name: string,
  platform: Platform = process.platform as Platform,
): boolean {
  if (platform !== "win32") return false;
  if (/[. ]$/.test(name)) return true;
  return RESERVED_DEVICE_RE.test((name.split(".")[0] ?? "").replace(/ +$/, ""));
}

/** Drop a leading UTF-8 byte order mark that Windows editors and PowerShell 5 write. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function toForwardSlashes(input: string): string {
  return input.replace(/\\/g, "/");
}

/**
 * Prefix an absolute Windows path with `\\?\` so it can pass MAX_PATH. Paths shorter than
 * the limit, relative paths, already-prefixed paths and every non-win32 path come back
 * normalised but otherwise unchanged; pass `force` to prefix regardless of length.
 */
export function toLongPath(
  input: string,
  opts: PathOptions,
  force = false,
): string {
  if (opts.platform !== "win32") return input;
  const n = normalizePath(input, opts);
  if (n.startsWith("\\\\?\\") || n.startsWith("\\\\.\\")) return n;
  if (!force && n.length < WINDOWS_MAX_PATH) return n;
  if (n.startsWith("\\\\")) return `\\\\?\\UNC\\${n.slice(2)}`;
  if (DRIVE_RE.test(n) && n[2] === "\\") return `\\\\?\\${n}`;
  return n;
}

/** Join segments with the platform's separator and normalise the result. */
export function joinPath(opts: PathOptions, ...segments: string[]): string {
  return flavor(opts.platform).join(...segments);
}

export function isAbsolutePath(input: string, opts: PathOptions): boolean {
  const p = normalizePath(input, { ...opts, home: opts.home ?? "~" });
  return flavor(opts.platform).isAbsolute(p);
}

// ---------------------------------------------------------------------------
// Program resolution

export type FileProbe = (absolutePath: string) => boolean;

export interface ResolveOptions {
  platform: Platform;
  /** The PATH value to search (never read from the process here). */
  pathEnv: string;
  /** The PATHEXT value (win32 only); defaults to the usual Windows list. */
  pathExt?: string;
  /** Does an executable file exist here? Defaults to a real disk check. */
  isFile?: FileProbe;
}

export const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

/** Real disk probe: a file, and on posix with an execute bit set. */
export function fsIsFile(platform: Platform): FileProbe {
  return (p) => {
    try {
      const s = statSync(p);
      if (!s.isFile()) return false;
      return platform === "win32" ? true : (s.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  };
}

function parseExts(pathExt: string | undefined): string[] {
  const raw =
    pathExt === undefined || pathExt.trim() === "" ? DEFAULT_PATHEXT : pathExt;
  return raw
    .split(";")
    .map((e) => e.trim())
    .filter((e) => e !== "")
    .map((e) => (e.startsWith(".") ? e : `.${e}`));
}

/** Candidate file names for one directory: on win32 the bare name if it already has a PATHEXT extension, then name + each extension. */
export function candidateNames(
  name: string,
  opts: Pick<ResolveOptions, "platform" | "pathExt">,
): string[] {
  if (opts.platform !== "win32") return [name];
  const exts = parseExts(opts.pathExt);
  const lower = name.toLowerCase();
  const hasExt = exts.some((e) => lower.endsWith(e.toLowerCase()));
  return hasExt
    ? [name, ...exts.map((e) => name + e)]
    : exts.map((e) => name + e);
}

/**
 * All matches for a program name, in PATH order. A name containing a separator is checked
 * directly (no PATH search). On win32 PATHEXT decides what counts, so `.cmd` shims resolve
 * and a bare `foo` never matches an extensionless `foo` file. Returns native paths.
 */
export function whichAll(name: string, opts: ResolveOptions): string[] {
  const isFile = opts.isFile ?? fsIsFile(opts.platform);
  const f = flavor(opts.platform);
  const win = opts.platform === "win32";
  const sep = win ? ";" : ":";
  const names = candidateNames(name, opts);
  const hasDir = win ? /[\\/]/.test(name) : name.includes("/");
  const dirs = hasDir
    ? [""]
    : opts.pathEnv
        .split(sep)
        .map(stripQuotes)
        .filter((d) => d !== "");
  const found: string[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const n of names) {
      const full = dir === "" ? n : f.join(dir, n);
      const key = win ? full.toLowerCase() : full;
      if (seen.has(key)) continue;
      if (isFile(full)) {
        seen.add(key);
        found.push(full);
      }
    }
  }
  return found;
}

/** First match for a program name, or undefined. See {@link whichAll}. */
export function resolveProgram(
  name: string,
  opts: ResolveOptions,
): string | undefined {
  return whichAll(name, opts)[0];
}

/** True when the resolved file is a Windows shim that must be run through cmd.exe. */
export function needsShell(resolved: string, platform: Platform): boolean {
  return platform === "win32" && /\.(cmd|bat)$/i.test(resolved);
}

// ---------------------------------------------------------------------------
// Starting a program with an argument list

export interface Invocation {
  command: string;
  args: string[];
  /** Pass to `spawn`: the arguments are already a finished Windows command line. */
  windowsVerbatimArguments?: boolean;
}

const CMD_META_RE = /([()\][%!^"`<>&|;, *?])/g;

/** Quote one argument for a .cmd/.bat shim run through cmd.exe (the cross-spawn rule: C runtime quoting, then caret-escape cmd's metacharacters). */
export function quoteForCmd(arg: string): string {
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  a = `"${a}"`;
  return a.replace(CMD_META_RE, "^$1");
}

/**
 * How to start `resolved` with `args` so every argument arrives unchanged. A real program
 * is started directly with the list (Node quotes it). A Windows .cmd/.bat shim can only be
 * started through cmd.exe, which cannot carry a line break or a NUL inside an argument, so
 * such an argument is refused rather than silently cut: pass it on stdin or in a file.
 * Never use `shell: true`, which joins the arguments unquoted.
 */
export function programInvocation(
  resolved: string,
  args: readonly string[],
  platform: Platform,
  comSpec: string = process.env.ComSpec ?? "cmd.exe",
): Invocation {
  if (!needsShell(resolved, platform))
    return { command: resolved, args: [...args] };
  for (const a of args)
    if (/[\r\n\0]/.test(a))
      throw new Error(
        "an argument with a line break cannot be passed to a .cmd or .bat program; give it on stdin or in a file",
      );
  const line = [
    resolved.replace(CMD_META_RE, "^$1"),
    ...args.map(quoteForCmd),
  ].join(" ");
  return {
    command: comSpec,
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}
