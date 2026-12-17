// Bug B39 (task P2.SS1.SH1.T64): the Windows installer crashed at the OpenSSH Server step. The
// step is now one PowerShell function, Install-FleetOpenSshServer, shared by scripts/install.ps1
// and the Berth sandbox setup script. These tests pin that both hold the same function, and
// run it with every cmdlet and program mocked, one test per fallback. Nothing on this machine
// is changed. The behaviour tests need PowerShell (powershell.exe on a PC, pwsh elsewhere)
// and pass without running where there is none.

import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OPENSSH_MANUAL,
  OPENSSH_SERVER_FUNCTION,
  setupScript,
} from "../src/berth-sandbox-windows.ts";

const root = join(import.meta.dir, "..");
const winInstall = readFileSync(join(root, "scripts", "install.ps1"), "utf8");

describe("the OpenSSH Server step's two copies (bug B39)", () => {
  test("install.ps1 holds the shared function word for word", () => {
    const indented = OPENSSH_SERVER_FUNCTION.map((l) => (l ? `  ${l}` : l));
    expect(winInstall).toContain(indented.join("\n"));
  });

  test("install.ps1 calls it with the firewall rule, records a failure and goes on", () => {
    // The old unguarded calls are gone: the cmdlets appear only inside the function.
    expect(winInstall.match(/Get-WindowsCapability -Online/g)).toHaveLength(1);
    expect(winInstall).toContain(
      "$sshFailure = Install-FleetOpenSshServer -OpenFirewall",
    );
    expect(winInstall).toContain(
      "$failedSteps += 'SSH server (OpenSSH Server)'",
    );
    const step5 = winInstall.slice(
      winInstall.indexOf("# 5. OpenSSH Server"),
      winInstall.indexOf("# 6. Sign-in checklist"),
    );
    expect(step5).not.toContain("Fail ");
    expect(step5).toContain("Step 'Summary'");
    expect(step5).toContain("FAILED: $failed");
  });

  test("the sandbox setup script holds the same function and stops with its message", () => {
    const script = setupScript({
      owner: "owner",
      home: "C:\\Users\\owner",
      repos: ["W:\\Code\\Proj"],
      programs: [],
    });
    expect(script).toContain(OPENSSH_SERVER_FUNCTION.join("\r\n"));
    expect(script).toContain("$sshFailure = Install-FleetOpenSshServer\r\n");
    expect(script).toContain(
      "if ($sshFailure) { throw ('OpenSSH Server: ' + $sshFailure) }",
    );
    // No unguarded capability calls left outside the function.
    expect(script.match(/Get-WindowsCapability -Online/g)).toHaveLength(1);
    // The account is reached over loopback only, so the sandbox opens no firewall port.
    expect(script).not.toContain("Install-FleetOpenSshServer -OpenFirewall");
  });

  test("the manual command is the one the function prints", () => {
    expect(OPENSSH_SERVER_FUNCTION.join("\n")).toContain(`'${OPENSSH_MANUAL}'`);
  });
});

/** The PowerShell on this machine, or null. */
function powershell(): string | null {
  const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
  const r = spawnSync(shell, ["-NoProfile", "-Command", "exit 0"], {
    windowsHide: true,
  });
  return r.error === undefined && r.status === 0 ? shell : null;
}
const PS = powershell();

/** Stand-ins for every cmdlet and program the function calls; each call is logged. */
const MOCKS = `$ErrorActionPreference = 'Stop'
$cfg = $env:FLEET_TEST_SSH | ConvertFrom-Json
$script:log = @()
$script:exists = ($cfg.svc -ne 'none')
$script:pending = $false
$script:polls = [int]$cfg.appearAfter
$script:status = if ($cfg.svc -eq 'running') { 'Running' } else { 'Stopped' }
$script:startType = if ($cfg.svc -eq 'running') { 'Automatic' } else { 'Manual' }
function Note([string]$s) { $script:log += $s }
function Mark-Installed { $script:pending = $true }
function Get-Service {
  [CmdletBinding()] param([string]$Name)
  if (-not $script:exists -and $script:pending) {
    if ($script:polls -le 0) { $script:exists = $true } else { $script:polls-- }
  }
  if ($script:exists) { return [pscustomobject]@{ Name = 'sshd'; Status = $script:status; StartType = $script:startType } }
  if ($ErrorActionPreference -ne 'SilentlyContinue') { throw "Cannot find any service with service name 'sshd'." }
}
function Get-WindowsCapability {
  [CmdletBinding()] param([switch]$Online, [string]$Name)
  Note "Get-WindowsCapability $Name"
  if ($cfg.capsThrow) { throw $cfg.capsThrow }
  foreach ($c in $cfg.caps) { [pscustomobject]@{ Name = $c.Name; State = $c.State } }
}
function Add-WindowsCapability {
  [CmdletBinding()] param([switch]$Online, [object]$Name)
  Note ('Add-WindowsCapability ' + $Name.GetType().Name + ' ' + ($Name -join ','))
  if ($cfg.addThrow) { throw $cfg.addThrow }
  Mark-Installed
  [pscustomobject]@{ RestartNeeded = $false }
}
function dism.exe {
  Note ('dism.exe ' + ($args -join ' '))
  'Deployment Image Servicing and Management tool'
  if ($cfg.dism -eq 0 -or $cfg.dism -eq 3010) { Mark-Installed }
  $global:LASTEXITCODE = [int]$cfg.dism
}
function winget {
  Note ('winget ' + ($args -join ' '))
  'Found OpenSSH Preview'
  if ($cfg.winget -eq 0) { Mark-Installed }
  $global:LASTEXITCODE = [int]$cfg.winget
}
function Start-Sleep { [CmdletBinding()] param([int]$Seconds) Note 'sleep' }
function Set-Service {
  [CmdletBinding()] param([string]$Name, [string]$StartupType)
  Note ("Set-Service $Name $StartupType exists=" + $script:exists)
  $script:startType = $StartupType
}
function Start-Service {
  [CmdletBinding()] param([string]$Name)
  Note ("Start-Service $Name exists=" + $script:exists)
  if ($cfg.startThrow) { throw $cfg.startThrow }
  $script:status = 'Running'
}
function Get-NetFirewallRule {
  [CmdletBinding()] param([string[]]$Name)
  Note 'Get-NetFirewallRule'
  if ($cfg.firewall -eq 'present') { [pscustomobject]@{ Name = 'OpenSSH-Server-In-TCP'; Enabled = 'True' } }
  elseif ($cfg.firewall -eq 'disabled') { [pscustomobject]@{ Name = 'OpenSSH-Server-In-TCP'; Enabled = 'False' } }
}
function New-NetFirewallRule {
  [CmdletBinding()] param([string]$Name, [string]$DisplayName, [string]$Enabled, [string]$Direction, [string]$Protocol, [string]$Action, [string]$LocalPort)
  Note "New-NetFirewallRule $Name $Direction $Protocol $Action $LocalPort"
}
function Enable-NetFirewallRule {
  [CmdletBinding()] param([Parameter(ValueFromPipeline = $true)]$InputObject)
  process { Note 'Enable-NetFirewallRule' }
}
`;

const CALL = `
$threw = ''
try {
  if ($cfg.openFirewall) { $r = Install-FleetOpenSshServer -OpenFirewall -WaitSeconds 3 }
  else { $r = Install-FleetOpenSshServer -WaitSeconds 3 }
} catch { $threw = $_.Exception.Message }
$type = if ($null -eq $r) { 'null' } else { $r.GetType().Name }
Write-Output ('RESULT:' + (ConvertTo-Json -Compress -InputObject @{ result = [string]$r; type = $type; threw = $threw; log = @($script:log) }))
`;

interface Scenario {
  svc: "running" | "stopped" | "none";
  caps?: { Name: string; State: string }[];
  capsThrow?: string;
  addThrow?: string;
  dism?: number;
  winget?: number;
  appearAfter?: number;
  startThrow?: string;
  firewall?: "present" | "missing" | "disabled";
  openFirewall?: boolean;
}

const ONE_CAP = [{ Name: "OpenSSH.Server~~~~0.0.1.0", State: "NotPresent" }];
const FOD_BLOCKED = -2146498220; // 0x800f0954

function run(s: Scenario): {
  result: string;
  type: string;
  threw: string;
  log: string[];
  out: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "fleet-openssh-test-"));
  try {
    const file = join(dir, "harness.ps1");
    writeFileSync(
      file,
      `${MOCKS}\n${OPENSSH_SERVER_FUNCTION.join("\n")}\n${CALL}`,
    );
    const r = spawnSync(
      PS as string,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        file,
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        env: {
          ...process.env,
          FLEET_TEST_SSH: JSON.stringify({
            appearAfter: 0,
            firewall: "present",
            dism: 1,
            winget: 1,
            ...s,
          }),
        },
      },
    );
    const line = r.stdout.split(/\r?\n/).find((l) => l.startsWith("RESULT:"));
    if (line === undefined)
      throw new Error(`no result:\n${r.stdout}\n${r.stderr}`);
    return { ...JSON.parse(line.slice("RESULT:".length)), out: r.stdout };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe.skipIf(PS === null)(
  "Install-FleetOpenSshServer with the cmdlets mocked (bug B39)",
  () => {
    test("already running and automatic: nothing is installed or changed", () => {
      const r = run({ svc: "running" });
      expect(r).toMatchObject({ result: "", type: "String", threw: "" });
      expect(r.log).toEqual([]);
      expect(r.out).toContain("sshd: already running (skipped)");
    });

    test("route 1: Add-WindowsCapability gets exactly one name when Windows offers two", () => {
      const r = run({
        svc: "none",
        caps: [
          { Name: "OpenSSH.Server~~~~0.0.1.0", State: "NotPresent" },
          { Name: "OpenSSH.ServerExtras~~~~0.0.1.0", State: "NotPresent" },
        ],
      });
      expect(r).toMatchObject({ result: "", type: "String", threw: "" });
      expect(r.log).toContain(
        "Add-WindowsCapability String OpenSSH.Server~~~~0.0.1.0",
      );
      expect(r.log.some((l) => l.startsWith("dism.exe"))).toBe(false);
      expect(r.log).toContain("Set-Service sshd Automatic exists=True");
      expect(r.log).toContain("Start-Service sshd exists=True");
    });

    test("route 2: the DISM cmdlets fail to load under PowerShell 7, dism.exe installs it", () => {
      const r = run({
        svc: "none",
        capsThrow: "Class not registered",
        dism: 0,
      });
      expect(r).toMatchObject({ result: "", threw: "" });
      expect(r.log).toContain(
        "dism.exe /Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0 /NoRestart",
      );
      expect(r.log.some((l) => l.startsWith("winget"))).toBe(false);
      expect(r.log).toContain("Start-Service sshd exists=True");
    });

    test("route 2: a dism.exe exit of 3010 (restart later) counts as installed", () => {
      const r = run({
        svc: "none",
        addThrow: "0x800f0954",
        caps: ONE_CAP,
        dism: 3010,
      });
      expect(r.result).toBe("");
      expect(r.log.some((l) => l.startsWith("winget"))).toBe(false);
    });

    test("route 3: Features on Demand blocked (0x800f0954), winget installs OpenSSH", () => {
      const r = run({
        svc: "none",
        caps: ONE_CAP,
        addThrow: "Add-WindowsCapability failed. Error code = 0x800f0954",
        dism: FOD_BLOCKED,
        winget: 0,
      });
      expect(r).toMatchObject({ result: "", threw: "" });
      expect(r.log).toContain(
        "winget install --id Microsoft.OpenSSH.Preview -e --source winget --accept-source-agreements --accept-package-agreements",
      );
      expect(r.log).toContain("Start-Service sshd exists=True");
    });

    test("every route fails: no throw, the error names each route and the manual command, sshd untouched", () => {
      const r = run({
        svc: "none",
        caps: ONE_CAP,
        addThrow: "0x800f0950",
        dism: FOD_BLOCKED,
        winget: 1,
      });
      expect(r.threw).toBe("");
      expect(r.type).toBe("String");
      expect(r.result).toContain("could not install OpenSSH Server");
      expect(r.result).toContain("Add-WindowsCapability: 0x800f0950");
      expect(r.result).toContain("0x800f0954");
      expect(r.result).toContain("winget: exit code 1");
      expect(r.result).toContain(OPENSSH_MANUAL);
      expect(r.log.some((l) => l.startsWith("Set-Service"))).toBe(false);
      expect(r.log.some((l) => l.startsWith("Start-Service"))).toBe(false);
    });

    test("waits for the sshd service to exist before Set-Service and Start-Service", () => {
      const r = run({ svc: "none", caps: ONE_CAP, appearAfter: 2 });
      expect(r.result).toBe("");
      const sleeps = r.log.filter((l) => l === "sleep").length;
      expect(sleeps).toBe(2);
      expect(
        r.log.indexOf("Set-Service sshd Automatic exists=True"),
      ).toBeGreaterThan(r.log.lastIndexOf("sleep"));
    });

    test("a capability that says installed but brings no service falls through to dism.exe", () => {
      const r = run({
        svc: "none",
        caps: [{ Name: "OpenSSH.Server~~~~0.0.1.0", State: "Installed" }],
        dism: 0,
      });
      expect(r.result).toBe("");
      expect(r.log.some((l) => l.startsWith("Add-WindowsCapability"))).toBe(
        false,
      );
      expect(r.log.some((l) => l.startsWith("dism.exe"))).toBe(true);
    });

    test("sshd that will not start: no throw, a message with the command to run", () => {
      const r = run({
        svc: "stopped",
        startThrow: "Cannot start service sshd",
      });
      expect(r.threw).toBe("");
      expect(r.result).toContain(
        "sshd would not start (Cannot start service sshd)",
      );
      expect(r.result).toContain("Start-Service sshd");
    });

    test("-OpenFirewall adds the port 22 rule when it is missing", () => {
      const r = run({
        svc: "running",
        firewall: "missing",
        openFirewall: true,
      });
      expect(r.result).toBe("");
      expect(r.log).toContain(
        "New-NetFirewallRule OpenSSH-Server-In-TCP Inbound TCP Allow 22",
      );
    });

    test("-OpenFirewall turns on a rule that is there but off, and leaves a working one alone", () => {
      const off = run({
        svc: "running",
        firewall: "disabled",
        openFirewall: true,
      });
      expect(off.log).toContain("Enable-NetFirewallRule");
      const on = run({
        svc: "running",
        firewall: "present",
        openFirewall: true,
      });
      expect(on.log).toEqual(["Get-NetFirewallRule"]);
    });

    test("without -OpenFirewall the firewall is not touched", () => {
      const r = run({ svc: "running", firewall: "missing" });
      expect(r.log).toEqual([]);
    });
  },
);
