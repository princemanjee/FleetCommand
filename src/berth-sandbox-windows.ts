// The Berth sandbox on Windows (task P9.SS2.SH3.T10; decision D26, ADR 0002 decision 3).
// The Fleet Admiral chose a separate Windows account for Commanders: with the setting on, the
// PC starts every Commander as one low-rights local account, `FleetCommander`, which may write
// only to the Berths, the repositories' git folders and the ledger. The boundary is the
// account's file permissions, set once by an administrator with `fleetctl sandbox setup
// --apply`; nothing here changes a permission at launch.
//
// How a Commander starts as that account and keeps its terminal: `ssh -tt` to this PC's own
// loopback address with a key only the owner can read, which Windows' OpenSSH server accepts
// for that account from 127.0.0.1 only. The program and its arguments go in a launch file in
// the repository's git folder (the brief is longer than cmd.exe takes on a command line);
// the environment goes on the command line, never in a file. Standard library only.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join, win32 } from "node:path";

/** The one local account every sandboxed Commander runs as. */
export const COMMANDER_ACCOUNT = "FleetCommander";

/** Windows' own OpenSSH client (not Git's), so the key and known-hosts rules are Windows'. */
export const WINDOWS_SSH = "C:\\Windows\\System32\\OpenSSH\\ssh.exe";

/** The key that signs the owner in as the account, under the owner's own `.ssh`. */
export function commanderKeyPath(home: string = homedir()): string {
  return `${winPath(home)}\\.ssh\\fleet-commander_ed25519`;
}

/** Where the OpenSSH server reads the account's one key from (outside its profile). */
export const AUTHORIZED_KEYS =
  "C:\\ProgramData\\ssh\\fleet-commander_authorized_keys";

/** cmd.exe refuses a command line longer than this. */
const CMD_LIMIT = 8191;

const winPath = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "");

/** A string as a PowerShell single-quoted literal. */
export function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

/** One argument quoted the way Windows programs split a command line (CommandLineToArgvW). */
export function winQuoteArg(a: string): string {
  if (a !== "" && !/[\s"]/.test(a)) return a;
  let out = '"';
  let slashes = 0;
  for (const ch of a) {
    if (ch === "\\") {
      slashes++;
      continue;
    }
    if (ch === '"') {
      out += `${"\\".repeat(slashes * 2 + 1)}"`;
    } else {
      out += "\\".repeat(slashes) + ch;
    }
    slashes = 0;
  }
  return `${out}${"\\".repeat(slashes * 2)}"`;
}

/** What a Windows boundary carries beyond the folders: how to start as the account. */
export interface WindowsLaunch {
  account: string;
  /** The owner's private key for the account. */
  key: string;
  /** Where launch files are written (the repository's git folder, which the account can read). */
  launchDir: string;
  /** Program folders put first on the account's PATH (fleetctl, bun, the harnesses). */
  path: string[];
}

export interface WindowsLaunchDeps {
  writeFile?: (path: string, text: string) => void;
  /** Finds a program on the owner's PATH. Default Bun.which. */
  which?: (program: string) => string | null;
  id?: () => string;
}

function defaultWrite(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  // A byte-order mark, so Windows PowerShell 5.1 reads a non-ASCII brief as UTF-8.
  writeFileSync(path, `\uFEFF${text}`, "utf8");
}

/**
 * The argument list that starts `argv` in `cwd` as the Commander account. The launch file
 * holds the program and arguments (no secret: the brief); `env` (which can hold a route's
 * key) goes only in the encoded command, never in a file.
 */
export function windowsSandboxedArgv(
  argv: readonly string[],
  w: WindowsLaunch,
  launch: { cwd: string; env: Record<string, string> },
  deps: WindowsLaunchDeps = {},
): string[] {
  const [prog, ...args] = argv;
  if (prog === undefined) throw new Error("nothing to start");
  const which = deps.which ?? ((p: string) => Bun.which(p));
  // A bare program name is found on the owner's PATH, because the account's PATH may not
  // have it; `fleetctl sandbox setup` let the account read the owner's program folders.
  const exe = /[\\/]/.test(prog) ? prog : (which(prog) ?? prog);
  const file = `${winPath(w.launchDir)}\\${(deps.id ?? randomUUID)()}.ps1`;
  const body = [
    "# Written by fleetctl dispatch for one Commander start; it removes itself.",
    "Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue",
    `Set-Location -LiteralPath ${psQuote(winPath(launch.cwd))}`,
    `$p = Start-Process -FilePath ${psQuote(exe)}${
      args.length === 0
        ? ""
        : ` -ArgumentList ${psQuote(args.map(winQuoteArg).join(" "))}`
    } -NoNewWindow -Wait -PassThru`,
    "exit $p.ExitCode",
    "",
  ].join("\r\n");
  (deps.writeFile ?? defaultWrite)(file, body);
  const env: Record<string, string> = {
    ...launch.env,
    // Git refuses a folder another user owns unless told to trust it; this scope is the
    // command's own (it is not a file and reaches no other user).
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "safe.directory",
    GIT_CONFIG_VALUE_0: "*",
  };
  const script = [
    ...Object.entries(env).map(([k, v]) => `$env:${k} = ${psQuote(v)}`),
    ...(w.path.length === 0
      ? []
      : [
          `$env:PATH = ${psQuote(`${w.path.map(winPath).join(";")};`)} + $env:PATH`,
        ]),
    `& ${psQuote(file)}`,
    "exit $LASTEXITCODE",
  ].join("; ");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const remote = `powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
  if (remote.length > CMD_LIMIT)
    throw new Error(
      `the Commander's environment is too long to pass to the ${w.account} account (${remote.length} characters; cmd.exe takes ${CMD_LIMIT})`,
    );
  return [
    WINDOWS_SSH,
    "-tt",
    "-i",
    w.key,
    "-o",
    "IdentitiesOnly=yes",
    "-o",
    "BatchMode=yes",
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    "LogLevel=ERROR",
    `${w.account}@localhost`,
    remote,
  ];
}

/** Whether the account and its key are in place; null when ready, else why not. */
export type WindowsReadiness = () => string | null;

export function windowsReadiness(home: string = homedir()): string | null {
  const key = commanderKeyPath(home);
  if (!existsSync(key))
    return `the ${COMMANDER_ACCOUNT} account is not set up on this PC (no key at ${key}); an administrator runs \`fleetctl sandbox setup\` once`;
  const r = spawnSync("net", ["user", COMMANDER_ACCOUNT], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0)
    return `the ${COMMANDER_ACCOUNT} account does not exist on this PC; an administrator runs \`fleetctl sandbox setup\` once`;
  return null;
}

/** The program folders a Commander needs: fleetctl's, bun's, git's and each harness's. */
export const COMMANDER_PROGRAMS = [
  "fleetctl",
  "bun",
  "git",
  "claude",
  "codex",
  "agy",
  "opencode",
  "gemini",
] as const;

export function programFolders(
  which: (p: string) => string | null = (p) => Bun.which(p),
): string[] {
  const out: string[] = [];
  for (const p of COMMANDER_PROGRAMS) {
    const found = which(p);
    if (found === null) continue;
    const d = winPath(win32.dirname(found));
    if (!out.some((o) => o.toLowerCase() === d.toLowerCase())) out.push(d);
  }
  return out;
}

export interface SetupInput {
  /** The Spacedocks' repository roots. */
  repos: string[];
  /** The owner's home folder (the key goes in its `.ssh`). */
  home: string;
  /** The owner's account name (the only one left able to read the key). */
  owner: string;
  /** Program folders to let the account read and run. */
  programs: string[];
}

/** Whether `p` is inside `root` (case folded, Windows separators). */
function inside(p: string, root: string): boolean {
  const a = winPath(p).toLowerCase();
  const b = winPath(root).toLowerCase();
  return a === b || a.startsWith(`${b}\\`);
}

/** The command a person runs by hand when every route to OpenSSH Server fails (bug B39). */
export const OPENSSH_MANUAL =
  "dism.exe /Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0";

/**
 * Bug B39: the PowerShell function that turns on Windows' OpenSSH Server without ever throwing.
 * It tries Add-WindowsCapability for exactly one capability name, then dism.exe, then winget's
 * Microsoft.OpenSSH.Preview; waits for the sshd service to exist before Set-Service and
 * Start-Service; with -OpenFirewall, adds the port 22 rule when it is missing. It returns ''
 * when sshd is set to Automatic and running, otherwise what failed and the command to run by
 * hand. `scripts/install.ps1` holds the same lines (indented two spaces); a test keeps them equal.
 */
export const OPENSSH_SERVER_FUNCTION: readonly string[] =
  `function Install-FleetOpenSshServer {
  # Bug B39: every route is tried in turn and nothing here throws. Returns '' when sshd is set to
  # Automatic and running; otherwise what failed and the exact command to run by hand.
  param([switch]$OpenFirewall, [int]$WaitSeconds = 60)
  $manual = 'dism.exe /Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0'
  $tried = @()
  function Wait-FleetSshd {
    for ($i = 0; $i -le $WaitSeconds; $i++) {
      if (Get-Service -Name 'sshd' -ErrorAction SilentlyContinue) { return $true }
      if ($i -lt $WaitSeconds) { Start-Sleep -Seconds 1 }
    }
    return $false
  }
  $have = [bool](Get-Service -Name 'sshd' -ErrorAction SilentlyContinue)
  if (-not $have) {
    # 1. The DISM cmdlets, for exactly one capability name. Under PowerShell 7 they can fail
    # to load ("Class not registered"); the next route needs no module.
    try {
      $caps = @(Get-WindowsCapability -Online -Name 'OpenSSH.Server*' -ErrorAction Stop)
      $pick = @($caps | Where-Object { [string]$_.Name -like 'OpenSSH.Server~~~~*' } | Sort-Object -Property Name -Descending)
      if ($pick.Count -eq 0) { $pick = $caps }
      if ($pick.Count -eq 0) { throw 'Windows offers no OpenSSH.Server capability' }
      $name = [string]$pick[0].Name
      if ([string]$pick[0].State -ne 'Installed') {
        Write-Host "sshd: installing $name with Add-WindowsCapability"
        Add-WindowsCapability -Online -Name $name -ErrorAction Stop | Out-Null
      }
      $have = Wait-FleetSshd
      if (-not $have) { $tried += "Add-WindowsCapability: $name is installed but no sshd service appeared" }
    } catch {
      $tried += "Add-WindowsCapability: $($_.Exception.Message)"
    }
  }
  if (-not $have) {
    # 2. dism.exe itself. 3010 means installed, restart later.
    if (Get-Command 'dism.exe' -ErrorAction SilentlyContinue) {
      Write-Host "sshd: trying $manual"
      try {
        $global:LASTEXITCODE = 0
        & dism.exe /Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0 /NoRestart | Out-Host
        $code = $LASTEXITCODE
        if ($code -eq 0 -or $code -eq 3010) {
          $have = Wait-FleetSshd
          if (-not $have) { $tried += 'dism.exe: finished but no sshd service appeared' }
        } elseif ($code -eq -2146498220 -or $code -eq -2146498224) {
          $tried += "dism.exe: exit code $code (Features on Demand cannot be downloaded: 0x800f0954 or 0x800f0950; WSUS, group policy, the Windows Update service or a metered connection)"
        } else {
          $tried += "dism.exe: exit code $code"
        }
      } catch {
        $tried += "dism.exe: $($_.Exception.Message)"
      }
    } else {
      $tried += 'dism.exe: not found'
    }
  }
  if (-not $have) {
    # 3. The OpenSSH release from winget, which needs no Features on Demand.
    if (Get-Command 'winget' -ErrorAction SilentlyContinue) {
      Write-Host 'sshd: trying winget install --id Microsoft.OpenSSH.Preview'
      try {
        $global:LASTEXITCODE = 0
        & winget install --id Microsoft.OpenSSH.Preview -e --source winget --accept-source-agreements --accept-package-agreements | Out-Host
        $code = $LASTEXITCODE
        if ($code -eq 0) {
          $have = Wait-FleetSshd
          if (-not $have) { $tried += 'winget: finished but no sshd service appeared' }
        } else {
          $tried += "winget: exit code $code"
        }
      } catch {
        $tried += "winget: $($_.Exception.Message)"
      }
    } else {
      $tried += 'winget: not found'
    }
  }
  if (-not $have) {
    return ('could not install OpenSSH Server. Tried: ' + ($tried -join '; ') + '. Run this in an elevated PowerShell, then run this again: ' + $manual)
  }
  try {
    $svc = Get-Service -Name 'sshd' -ErrorAction Stop
    if ([string]$svc.StartType -ne 'Automatic') { Set-Service -Name 'sshd' -StartupType Automatic -ErrorAction Stop }
    if ([string]$svc.Status -ne 'Running') {
      Start-Service -Name 'sshd' -ErrorAction Stop
      Write-Host 'sshd: running'
    } else {
      Write-Host 'sshd: already running (skipped)'
    }
  } catch {
    return ("OpenSSH Server is installed but sshd would not start ($($_.Exception.Message)). Run this in an elevated PowerShell: Set-Service sshd -StartupType Automatic; Start-Service sshd")
  }
  if ($OpenFirewall) {
    try {
      $rule = @(Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP', 'sshd' -ErrorAction SilentlyContinue)
      if ($rule.Count -eq 0) {
        New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -ErrorAction Stop | Out-Null
        Write-Host 'sshd: opened the firewall for port 22'
      } elseif (-not @($rule | Where-Object { [string]$_.Enabled -eq 'True' }).Count) {
        $rule | Enable-NetFirewallRule -ErrorAction Stop
        Write-Host 'sshd: turned on the firewall rule for port 22'
      }
    } catch {
      Write-Host "WARNING: sshd is running but the firewall rule for port 22 could not be added ($($_.Exception.Message)). Run this in an elevated PowerShell: New-NetFirewallRule -Name OpenSSH-Server-In-TCP -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22" -ForegroundColor Yellow
    }
  }
  return ''
}`.split("\n");

/**
 * The one-time administrator script (Windows PowerShell 5.1). It creates the account, turns
 * on the OpenSSH server with a loopback-only key for the account, and sets the account's
 * rights on each repository: read everywhere in it, write nowhere except the Berths
 * (`.fleet\spacedock`), the git folder and the ledger (`.fleet\ledger`). It can be run again.
 */
export function setupScript(input: SetupInput): string {
  const A = COMMANDER_ACCOUNT;
  const key = commanderKeyPath(input.home);
  const lines: string[] = [
    "# FleetCommand: one-time setup of the Commander account (task P9.SS2.SH3.T10, decision D26).",
    "# Run as administrator in Windows PowerShell. Safe to run again.",
    "$ErrorActionPreference = 'Stop'",
    `$Account = ${psQuote(A)}`,
    "function Invoke-Icacls { & icacls.exe @args | Out-Null; if ($LASTEXITCODE -ne 0) { throw ('icacls ' + ($args -join ' ') + ' failed') } }",
    "",
    "# 1. The account: a standard local user in Users only, with a random password nobody keeps.",
    "if (-not (Get-LocalUser -Name $Account -ErrorAction SilentlyContinue)) {",
    "  $bytes = New-Object byte[] 32",
    "  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)",
    "  $pw = ConvertTo-SecureString ([Convert]::ToBase64String($bytes) + 'a1!A') -AsPlainText -Force",
    "  New-LocalUser -Name $Account -Password $pw -PasswordNeverExpires -AccountNeverExpires -UserMayNotChangePassword -Description 'FleetCommand Commanders (low rights)' | Out-Null",
    "  Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $Account",
    "}",
    "",
    "# 2. Windows' OpenSSH server, so a Commander can start as the account in a terminal.",
    "#    Every route is tried (bug B39); the steps below need sshd, so if all fail it stops here.",
    ...OPENSSH_SERVER_FUNCTION,
    "$sshFailure = Install-FleetOpenSshServer",
    "if ($sshFailure) { throw ('OpenSSH Server: ' + $sshFailure) }",
    "",
    "# 3. The owner's key for the account, readable by the owner only.",
    `$Key = ${psQuote(key)}`,
    "New-Item -ItemType Directory -Force -Path (Split-Path $Key) | Out-Null",
    "if (-not (Test-Path -LiteralPath $Key)) {",
    `  Start-Process -FilePath "$env:WINDIR\\System32\\OpenSSH\\ssh-keygen.exe" -ArgumentList ('-q -t ed25519 -N "" -C fleet-commander -f "' + $Key + '"') -NoNewWindow -Wait`,
    "}",
    `Invoke-Icacls $Key /inheritance:r /grant:r ${psQuote(`${input.owner}:F`)} 'SYSTEM:F'`,
    "",
    "# 4. The server takes that key for the account from this PC only, and no password.",
    `$Auth = ${psQuote(AUTHORIZED_KEYS)}`,
    "$pub = (Get-Content -LiteralPath ($Key + '.pub') -Raw).Trim()",
    `Set-Content -LiteralPath $Auth -Value ('from="127.0.0.1,::1" ' + $pub) -Encoding ascii`,
    "Invoke-Icacls $Auth /inheritance:r /grant:r 'SYSTEM:F' '*S-1-5-32-544:F' ($Account + ':R')",
    '$Conf = "$env:ProgramData\\ssh\\sshd_config"',
    "if (-not (Select-String -LiteralPath $Conf -Pattern ('^Match User ' + $Account + '$') -Quiet)) {",
    "  Add-Content -LiteralPath $Conf -Value ('', ('Match User ' + $Account), ('    AuthorizedKeysFile ' + $Auth.Replace('\\', '/')), '    PasswordAuthentication no') -Encoding ascii",
    "  Restart-Service sshd",
    "}",
    "",
    "# 5. Each repository: read all of it, write only the Berths, the git folder and the ledger.",
    "$Repos = @(",
    ...input.repos.map(
      (r, i) =>
        `  ${psQuote(winPath(r))}${i === input.repos.length - 1 ? "" : ","}`,
    ),
    ")",
    "foreach ($Repo in $Repos) {",
    "  Invoke-Icacls $Repo /grant ($Account + ':(OI)(CI)RX')",
    "  Invoke-Icacls $Repo /deny ($Account + ':(OI)(CI)(W,D,DC)')",
    "  foreach ($d in @('.git', '.fleet\\spacedock', '.fleet\\ledger')) {",
    "    $p = Join-Path $Repo $d",
    "    if ($d -ne '.git') { New-Item -ItemType Directory -Force -Path $p | Out-Null }",
    "    if (Test-Path -LiteralPath $p) { Invoke-Icacls $p /grant ($Account + ':(OI)(CI)M') }",
    "  }",
    "}",
  ];
  // Only the owner's own folders need it: Program Files and the system are readable already.
  const programs = input.programs.filter((p) => inside(p, input.home));
  lines.push(
    "",
    "# 6. The programs a Commander runs from the owner's folders: read and run, never write.",
  );
  for (const p of programs)
    lines.push(
      `Invoke-Icacls ${psQuote(winPath(p))} /grant ($Account + ':(OI)(CI)RX')`,
    );
  lines.push(
    "",
    "Write-Output ('Set up: ' + $Account + '. Sign each harness in again as that account, then run: fleetctl sandbox on')",
    "",
  );
  return lines.join("\r\n");
}

export interface SetupDeps {
  /** Whether this process runs as administrator. Default: `net session` succeeds. */
  isAdmin?: () => boolean;
  /** Runs the script as administrator; returns its exit code. Default: powershell.exe. */
  runScript?: (script: string) => number;
  owner?: string;
  home?: string;
  which?: (p: string) => string | null;
}

export function defaultIsAdmin(): boolean {
  return (
    spawnSync("net", ["session"], { windowsHide: true, stdio: "ignore" })
      .status === 0
  );
}

function defaultRunScript(script: string): number {
  // The script holds no secret (the password is made and dropped inside it), so it can be a
  // temporary file; a long script would not fit on a command line.
  const dir = mkdtempSync(join(tmpdir(), "fleetctl-sandbox-setup-"));
  const file = join(dir, "setup.ps1");
  try {
    defaultWrite(file, script);
    const r = spawnSync(
      "powershell.exe",
      ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file],
      { stdio: "inherit", windowsHide: true },
    );
    return r.status ?? 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function defaultOwner(): string {
  return userInfo().username;
}

export { defaultRunScript };
