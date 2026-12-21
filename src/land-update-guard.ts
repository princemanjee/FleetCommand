// Task P10.SS1.SH1.T142: a landing's machine-update step (`sectors: git pull --ff-only && bun run
// upgrade`) ran `git pull` straight in each machine's checkout. On the Mac that checkout was on the
// owner's own branch with his uncommitted work, so the pull failed, the step came back with an empty
// message, and a merge already on origin's main was left stuck.
//
// Now the update runs inside a guard. It runs in the machine's checkout only when that checkout is
// on main with nothing uncommitted (untracked files count). Otherwise it runs in the machine's clean
// copy (on a Mac or Linux machine `~/fc-release-check`), when that copy is itself on main and clean,
// with FLEETCTL_CLEAN_COPY=1 so `bun run upgrade` accepts it. With neither, nothing is touched: the
// guard prints why and exits UPDATE_SKIP_EXIT, and the machine is reported degraded with that reason.
// The guard only reads the owner's checkout (`git --no-optional-locks status`, no index refresh).

import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { sameFolder } from "./clones.ts";
import type { SectorOs } from "./sector-names.ts";
import { posixQuote } from "./verify-sectors.ts";
import { psFolder, psQuote, windowsShellArgv } from "./windows-path.ts";

/** The only branch a machine is updated from. */
export const UPDATE_BRANCH = "main";
/** Set by the guard when it updates from a clean copy; `bun run upgrade` then accepts that copy. */
export const CLEAN_COPY_ENV = "FLEETCTL_CLEAN_COPY";
/** The line the guard prints when it updated nothing, followed by why. */
export const UPDATE_SKIP_MARK = "fleet-update: skipped:";
/** The line the guard prints when it updates from a clean copy. */
export const UPDATE_COPY_MARK = "fleet-update: using the clean copy";
/** The guard's exit code when it updated nothing. */
export const UPDATE_SKIP_EXIT = 75;

/** The clean copies an update falls back to, by system; on the Mac the one used for releases. */
export const CLEAN_COPIES: Record<SectorOs, readonly string[]> = {
  macos: ["~/fc-release-check"],
  linux: ["~/fc-release-check"],
  windows: [],
};

function shSingle(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/** The POSIX shell script that runs `command` in `dir`, or a clean copy, or nothing (see the header). */
export function posixUpdateScript(
  dir: string,
  command: string,
  copies: readonly string[],
): string {
  const b = UPDATE_BRANCH;
  const why =
    `fc_why() { ` +
    `[ -d "$1" ] || { echo "$2 is not there"; return; }; ` +
    `git -C "$1" rev-parse --git-dir >/dev/null 2>&1 || { echo "$2 is not a git checkout"; return; }; ` +
    `b=$(git -C "$1" symbolic-ref --quiet --short HEAD 2>/dev/null); ` +
    `[ "$b" = '${b}' ] || { echo "$2 is on \${b:-a detached HEAD}, not ${b}"; return; }; ` +
    `[ -z "$(git --no-optional-locks -C "$1" status --porcelain 2>/dev/null)" ] || echo "$2 has uncommitted changes"; ` +
    `}`;
  const run =
    `fc_run() { cd "$1" || { echo "fleet-update: cannot enter $2" >&2; exit 1; }; ` +
    `( ${command} ); rc=$?; ` +
    `[ $rc -eq 0 ] || echo "fleet-update: the update exited $rc in $2" >&2; exit $rc; }`;
  const parts = [
    'export PATH="$HOME/.bun/bin:$PATH"',
    why,
    run,
    `w=$(fc_why ${posixQuote(dir)} ${shSingle(dir)}); [ -z "$w" ] && fc_run ${posixQuote(dir)} ${shSingle(dir)}`,
    'why="$w"',
  ];
  for (const c of copies)
    parts.push(
      `w=$(fc_why ${posixQuote(c)} ${shSingle(c)}); if [ -z "$w" ]; then echo "${UPDATE_COPY_MARK} ${c.replaceAll('"', "")} ($why)"; export ${CLEAN_COPY_ENV}=1; fc_run ${posixQuote(c)} ${shSingle(c)}; fi; why="$why; $w"`,
    );
  parts.push(
    `echo "${UPDATE_SKIP_MARK} $why; nothing was updated"`,
    `exit ${UPDATE_SKIP_EXIT}`,
  );
  return parts.join("; ");
}

/** The Windows PowerShell script that does the same as posixUpdateScript. */
export function windowsUpdateScript(
  dir: string,
  command: string,
  copies: readonly string[],
): string {
  const b = UPDATE_BRANCH;
  const why =
    "function Get-FcWhy($p, $label) { " +
    `if (-not (Test-Path -LiteralPath $p)) { return "$label is not there" }; ` +
    "git -C $p rev-parse --git-dir *> $null; " +
    `if ($LASTEXITCODE) { return "$label is not a git checkout" }; ` +
    "$b = git -C $p symbolic-ref --quiet --short HEAD 2>$null; " +
    `if ($b -ne '${b}') { if (-not $b) { $b = 'a detached HEAD' }; return "$label is on $b, not ${b}" }; ` +
    "$s = git --no-optional-locks -C $p status --porcelain 2>$null; " +
    `if ($s) { return "$label has uncommitted changes" }; ` +
    "return '' }";
  const steps = command
    .split("&&")
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map(
      (s) =>
        `${s}; if ((-not $?) -or $LASTEXITCODE) { $c = if ($LASTEXITCODE) { $LASTEXITCODE } else { 1 }; [Console]::Error.WriteLine("fleet-update: the update exited $c in $label"); exit $c }`,
    )
    .join("; ");
  const run = `function Invoke-FcUpdate($p, $label) { Set-Location -LiteralPath $p -ErrorAction Stop; ${steps}; exit 0 }`;
  const parts = [
    why,
    run,
    `$d = ${psFolder(dir)}; $w = Get-FcWhy $d ${psQuote(dir)}; if (-not $w) { Invoke-FcUpdate $d ${psQuote(dir)} }`,
    "$why = $w",
  ];
  for (const c of copies)
    parts.push(
      `$d = ${psFolder(c)}; $w = Get-FcWhy $d ${psQuote(c)}; if (-not $w) { Write-Output ("${UPDATE_COPY_MARK} " + ${psQuote(c)} + " ($why)"); $env:${CLEAN_COPY_ENV} = '1'; Invoke-FcUpdate $d ${psQuote(c)} }; $why = "$why; $w"`,
    );
  parts.push(
    `Write-Output "${UPDATE_SKIP_MARK} $why; nothing was updated"`,
    `exit ${UPDATE_SKIP_EXIT}`,
  );
  return parts.join("; ");
}

/** The program and arguments that run the guarded update on a machine of system `os`. */
export function updateArgv(
  os: SectorOs,
  dir: string,
  command: string,
  copies: readonly string[] = CLEAN_COPIES[os],
): string[] {
  if (os === "windows")
    return windowsShellArgv(windowsUpdateScript(dir, command, copies));
  return [
    os === "macos" ? "zsh" : "bash",
    "-lc",
    posixUpdateScript(dir, command, copies),
  ];
}

/** herdr-core's name for a system ("macOS", "Windows", "Linux") as a SectorOs. */
export function sectorOsFromName(os: string): SectorOs {
  const o = os.toLowerCase();
  if (o.startsWith("win")) return "windows";
  if (o.startsWith("mac") || o === "darwin") return "macos";
  return "linux";
}

/**
 * One machine's guarded run as a SectorRun: a run the guard skipped is `skipped`, its output the
 * plain reason the machine is degraded; any other run is returned as it came.
 */
export function readUpdateRun(
  sector: string,
  code: number,
  output: string,
): { sector: string; code: number; output: string; skipped?: boolean } {
  if (code === UPDATE_SKIP_EXIT) {
    const line = output
      .split(/\r?\n/)
      .find((l) => l.trim().startsWith(UPDATE_SKIP_MARK));
    if (line !== undefined)
      return {
        sector,
        code: 0,
        output: `degraded, not updated: ${line.trim().slice(UPDATE_SKIP_MARK.length).trim()}`,
        skipped: true,
      };
  }
  return { sector, code, output };
}

/** A failed run's message: the last lines of its output, never empty. */
export function failureText(output: string, code: number, lines = 6): string {
  const t = output.trim().split(/\r?\n/).slice(-lines).join("\n").trim();
  return t !== ""
    ? t
    : `it printed nothing (exit ${code}); look at that machine's checkout and run the update there by hand`;
}

/**
 * Why `dir` is not a clean copy to upgrade from (not on main, or with uncommitted changes), or
 * null when it is. Used by `bun run upgrade` and `fleetctl upgrade` to accept a copy that is not
 * the registered checkout only when FLEETCTL_CLEAN_COPY=1 and it is clean on main.
 */
export function cleanCopyProblem(dir: string): string | null {
  const g = (args: string[]) =>
    spawnSync("git", ["--no-optional-locks", "-C", dir, ...args], {
      encoding: "utf8",
      windowsHide: true,
    });
  const head = g(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const branch = head.status === 0 ? head.stdout.trim() : "";
  if (branch !== UPDATE_BRANCH)
    return `${dir} is on ${branch === "" ? "a detached HEAD" : branch}, not ${UPDATE_BRANCH}`;
  const st = g(["status", "--porcelain"]);
  if (st.status !== 0) return `${dir} is not a git checkout`;
  if (st.stdout.trim() !== "") return `${dir} has uncommitted changes`;
  return null;
}

/** Whether `dir` is one of the known clean copies (`~/fc-release-check` on a Mac or Linux machine). */
export function isKnownCleanCopy(
  dir: string,
  home: string = homedir(),
): boolean {
  return Object.values(CLEAN_COPIES)
    .flat()
    .some((c) => sameFolder(dir, c.replace(/^~(?=[\\/])/, home)));
}

/**
 * Whether a stray copy may be upgraded from: clean on main, and either FLEETCTL_CLEAN_COPY=1 or it
 * is the machine's own clean copy (T167: the Mac's `~/fc-release-check` needs no env var).
 */
export function cleanCopyAllowed(
  dir: string,
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): boolean {
  return (
    (env[CLEAN_COPY_ENV] === "1" || isKnownCleanCopy(dir, home)) &&
    cleanCopyProblem(dir) === null
  );
}
