// Bug B41: a command FleetCommand runs on a Windows Sector over SSH (or through a herdr-core that
// started before the install) gets the PATH its server started with. Windows sshd hands every
// session the PATH it had when the service started, so user PATH entries added later (WinGet\Links
// for bun, Programs\fleetctl, herdr-core, herdr-app) are missing and `bun` or `fleetctl` "is not
// recognized". Every remote PowerShell line FleetCommand builds starts with PATH_REFRESH, which
// reads the machine and user PATH from the registry first, the way a new sign-in would.
//
// The shell is Windows PowerShell (`powershell.exe`), which every Windows has; PowerShell 7 (`pwsh`)
// is not installed on every Sector (rog has none). Windows PowerShell has no `&&`, so a step's
// `a && b` is run as two guarded steps. Pure functions only.

/** The PowerShell statement that puts the machine and user PATH from the registry first. */
export const PATH_REFRESH =
  "$env:Path = (@([Environment]::GetEnvironmentVariable('Path','Machine'), [Environment]::GetEnvironmentVariable('Path','User'), $env:Path) | Where-Object { $_ }) -join ';'";

/** A single-quoted PowerShell string. */
export function psQuote(s: string): string {
  return `'${s.replaceAll("'", "''")}'`;
}

/**
 * The PowerShell statements that run `steps` in order and stop at the first that fails, exiting
 * with its code. A program that cannot be found leaves `$LASTEXITCODE` as it was, so `$?` is read
 * too and such a step exits 1: a missing `bun` never passes as success (B41).
 */
export function psGuardedSteps(steps: string[]): string {
  return steps
    .flatMap((s) => s.split("&&"))
    .map((s) => s.trim())
    .filter((s) => s !== "")
    .map(
      (s) =>
        `${s}; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }; if ($LASTEXITCODE) { exit $LASTEXITCODE }`,
    )
    .join("; ");
}

/** The program and arguments that run a PowerShell `script` on a Windows Sector, PATH loaded first. */
export function windowsShellArgv(script: string): string[] {
  return [
    "powershell",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-Command",
    `$ProgressPreference = 'SilentlyContinue'; ${PATH_REFRESH}; ${script}`,
  ];
}

/** The script that runs `steps` in `dir` on a Windows Sector, stopping at the first that fails. */
export function windowsStepsScript(dir: string, steps: string[]): string {
  const guarded = psGuardedSteps(steps);
  return `Set-Location -LiteralPath ${psFolder(dir)} -ErrorAction Stop; ${guarded === "" ? "" : `${guarded}; `}exit 0`;
}

/** A folder as a PowerShell expression; a leading `~` is the user's home there. */
export function psFolder(dir: string): string {
  if (dir === "~") return "$HOME";
  const m = /^~[\\/](.*)$/.exec(dir);
  return m === null
    ? psQuote(dir)
    : `(Join-Path $HOME ${psQuote(m[1] as string)})`;
}

/** Where the Windows installer clones FleetCommand when FLEET_INSTALL_DIR is not set. */
export const WINDOWS_INSTALL_CHECKOUT = "~\\Code\\FleetCommand";

/** The script that prints the full path of `program` on a Windows Sector (PATH loaded), else exits 1. */
export function windowsWhichScript(program: string): string {
  return `$c = Get-Command ${psQuote(program)} -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1; if ($null -eq $c) { exit 1 }; [Console]::Out.Write($c.Source); exit 0`;
}
