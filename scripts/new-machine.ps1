# FleetCommand: set up a new Windows machine as a fleet.
# Run in PowerShell as the user who will run the agents, from an elevated window
# (Run as administrator) so the SSH server can be switched on:
#   powershell -ExecutionPolicy Bypass -File new-machine.ps1 [-Download | -Clone]
# -Download installs the latest published release (no Bun needed).
# -Clone clones the repository and builds it with Bun (for contributors).
# With neither, a PC that already has the clone keeps it; otherwise it asks (download by default).
# Safe to run again: each step skips what is already there.
param([switch]$Download, [switch]$Clone)
$ErrorActionPreference = 'Stop'
function Have($c) { [bool](Get-Command $c -ErrorAction SilentlyContinue) }
function Step($m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
    [Environment]::GetEnvironmentVariable('Path', 'User') + ";$HOME\.bun\bin;$HOME\.local\bin"
}
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)
$repo = 'princemanjee/FleetCommand'
$dir = "$HOME\Code\FleetCommand"

if ($Download -and $Clone) { Write-Host 'Pick one: -Download or -Clone.'; exit 2 }
$mode = if ($Download) { 'download' } elseif ($Clone) { 'clone' } elseif (Test-Path "$dir\.git") { 'clone' }
  elseif ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
    $a = Read-Host 'Install FleetCommand from a [d]ownload (no Bun) or a [c]lone (for contributors)? [d]'
    if ($a -match '^[cC]') { 'clone' } else { 'download' }
  } else { 'download' }

Step 'Programs (Git, GitHub CLI, Node 26, and Bun for a clone)'
$programs = @(@('git', 'Git.Git'), @('gh', 'GitHub.cli'), @('node', 'OpenJS.NodeJS'))
if ($mode -eq 'clone') { $programs += , @('bun', 'Oven-sh.Bun') }
foreach ($p in $programs) {
  if (Have $p[0]) { Write-Host "$($p[0]): already installed" }
  else { winget install --id $p[1] -e --silent --accept-source-agreements --accept-package-agreements; Refresh-Path }
}

Step 'Claude Code'
if (Have 'claude') { Write-Host 'claude: already installed' }
else { Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression; Refresh-Path }

Step 'Herdr'
$herdrApp = "$env:LOCALAPPDATA\Programs\herdr-app\herdr-app.exe"
if (-not (Test-Path $herdrApp) -and -not (Have 'herdr-app')) {
  Write-Host 'Herdr is not installed. Install it from https://herdr.dev, open it once, then run this script again.' -ForegroundColor Yellow
  Start-Process 'https://herdr.dev'
  exit 1
}
Write-Host 'herdr-app: installed'

Step 'SSH server, so your other machines can reach this one'
if ($admin) {
  $cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server*'
  if ($cap.State -ne 'Installed') { Add-WindowsCapability -Online -Name $cap.Name | Out-Null }
  Set-Service sshd -StartupType Automatic
  Start-Service sshd
  Write-Host 'sshd: running'
} else {
  Write-Host 'Not elevated: skipped the SSH server. Run this again as administrator to switch it on.' -ForegroundColor Yellow
}

Step 'GitHub sign-in (FleetCommand is a private repository)'
gh auth status 2>$null | Out-Null
if ($LASTEXITCODE -ne 0) { gh auth login --web --git-protocol https }
gh auth setup-git

if ($mode -eq 'clone') {
  Step 'FleetCommand (clone)'
  if (Test-Path "$dir\.git") { git -C $dir pull --ff-only }
  else { New-Item -ItemType Directory -Force (Split-Path $dir) | Out-Null; git clone "https://github.com/$repo.git" $dir }
  Push-Location $dir
  bun install
  bun run upgrade
  Pop-Location
} else {
  Step 'FleetCommand (download)'
  $archive = 'fleetctl-windows-x64.zip'
  $tag = gh release list --repo $repo --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName'
  if (-not $tag) { Write-Host 'No FleetCommand release is published yet. Run this again with -Clone.' -ForegroundColor Yellow; exit 1 }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) "fleetcommand-$([guid]::NewGuid())"
  New-Item -ItemType Directory -Force $tmp | Out-Null
  gh release download $tag --repo $repo --pattern $archive --pattern SHA256SUMS --dir $tmp
  if ($LASTEXITCODE -ne 0) { Write-Host "Could not download $archive ($tag)." -ForegroundColor Yellow; exit 1 }
  $line = Get-Content "$tmp\SHA256SUMS" | Where-Object { $_.EndsWith("  $archive") } | Select-Object -First 1
  $want = if ($line) { $line.Split(' ')[0] } else { '' }
  $got = (Get-FileHash "$tmp\$archive" -Algorithm SHA256).Hash
  if ($want -ne $got) {
    Write-Host "The download of $archive ($tag) does not match its checksum; nothing was installed." -ForegroundColor Yellow
    exit 1
  }
  # The unpacked release (binary and UI package) stays here, outside the fleet home
  # (%LOCALAPPDATA%\FleetCommand); fleetctl itself goes to Programs\fleetctl.
  $rel = "$env:LOCALAPPDATA\Programs\fleetctl-release"
  if (Test-Path $rel) { Remove-Item -Recurse -Force $rel }
  Expand-Archive "$tmp\$archive" -DestinationPath $rel
  Remove-Item -Recurse -Force $tmp
  $bin = "$env:LOCALAPPDATA\Programs\fleetctl"
  New-Item -ItemType Directory -Force $bin | Out-Null
  & "$rel\fleetctl-windows-x64.exe" upgrade --to "$bin\fleetctl.exe"
  if ($LASTEXITCODE -ne 0) { exit 1 }
}
Refresh-Path
fleetctl --version

Step 'Done on this machine. Two things left:'
Write-Host "1. Run 'claude' once here and sign in."
Write-Host "2. On your PC, connect it (this also copies Herdr's hc here if needed):"
Write-Host "     hc machine add $env:USERNAME@$($env:COMPUTERNAME).local --install"
Write-Host "   If you sign in here as an administrator, Windows reads SSH keys from"
Write-Host "   C:\ProgramData\ssh\administrators_authorized_keys: put the PC's and the Mac's public keys there."
