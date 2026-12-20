// Finding a class's program when the core cannot (bug B21, task P10.SS1.SH1.T25). A Sector's
// herdr-core is started by the system (launchd on a Mac), so its PATH is only
// `/usr/bin:/bin:/usr/sbin:/sbin` and a bare `claude`, `agy` or `opencode` cannot start there:
// they live in `~/.local/bin` and `/opt/homebrew/bin`. The program is looked for, in order, on
// this process's PATH, on the PATH the owner's login shell sets, and in the known install
// folders; the full path is then given to the core, with a PATH the harness can use to find
// fleetctl, bun and git. Standard library only.
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { type Platform, resolveProgram } from "./paths.ts";

/** Folders a harness, fleetctl or bun is installed in off a system PATH (POSIX). */
export function installFolders(home: string): string[] {
  return [
    `${home}/.local/bin`,
    `${home}/.bun/bin`,
    `${home}/.opencode/bin`,
    `${home}/.npm-global/bin`,
    `${home}/.claude/local`,
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
  ];
}

const START = "__FLEETCTL_PATH_START__";
const END = "__FLEETCTL_PATH_END__";

/**
 * The PATH the owner's login shell sets (`$SHELL -ilc`), or null when it cannot be read in 5
 * seconds. Markers fence it off from anything the shell's start files print.
 */
export function loginShellPath(
  shell: string | undefined = process.env.SHELL,
): string | null {
  const sh = shell !== undefined && shell !== "" ? shell : "/bin/zsh";
  try {
    const r = spawnSync(
      sh,
      ["-ilc", `printf '%s%s%s' '${START}' "$PATH" '${END}'`],
      {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    const out = String(r.stdout ?? "");
    const a = out.indexOf(START);
    const b = out.indexOf(END, a);
    if (a < 0 || b < 0) return null;
    const path = out.slice(a + START.length, b);
    return path === "" ? null : path;
  } catch {
    return null;
  }
}

export interface FindProgramDeps {
  platform?: Platform | string;
  /** This process's PATH. Default process.env.PATH. */
  pathEnv?: string;
  /** The owner's home folder. Default os.homedir(). */
  home?: string;
  /** The PATH the login shell sets, or null. Default loginShellPath(). */
  loginPath?: () => string | null;
  /** Whether a path is a runnable file. Default: the file system. */
  isFile?: (path: string) => boolean;
}

export interface FoundProgram {
  /** The program's full path, or null when it is nowhere. */
  path: string | null;
  /** The PATH searched, joined: given to the harness so it finds fleetctl, bun and git too. */
  pathEnv: string;
  /** The folders searched, in order, for a message that names them. */
  searched: string[];
}

/**
 * Find `program` on this process's PATH, the login shell's PATH and the install folders, in
 * that order. A name with a `/` is checked as it is.
 */
export function findProgram(
  program: string,
  deps: FindProgramDeps = {},
): FoundProgram {
  const platform = (deps.platform ?? process.platform) as Platform;
  const home = deps.home ?? homedir();
  const sep = platform === "win32" ? ";" : ":";
  const parts = (s: string | null | undefined) =>
    (s ?? "").split(sep).filter((d) => d !== "");
  const dirs: string[] = [];
  const add = (list: string[]) => {
    for (const d of list) if (!dirs.includes(d)) dirs.push(d);
  };
  const first = parts(deps.pathEnv ?? process.env.PATH);
  add(first);
  const opts = (pathEnv: string) => ({
    platform,
    pathEnv,
    ...(deps.isFile === undefined ? {} : { isFile: deps.isFile }),
  });
  let path = resolveProgram(program, opts(dirs.join(sep))) ?? null;
  if (platform !== "win32") {
    // Asked even when the program is on this PATH: the harness needs the owner's full PATH.
    add(parts((deps.loginPath ?? (() => loginShellPath()))()));
    add(installFolders(home));
    if (path === null)
      path = resolveProgram(program, opts(dirs.join(sep))) ?? null;
  }
  return { path, pathEnv: dirs.join(sep), searched: dirs };
}
