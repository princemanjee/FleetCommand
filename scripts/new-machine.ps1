# FleetCommand: set up a new Windows machine as a fleet.
# Run in PowerShell as the user who will run the agents, from an elevated window
# (Run as administrator) so the SSH server can be switched on:
#   powershell -ExecutionPolicy Bypass -File new-machine.ps1
# Safe to run again: each step skips what is already there.
$ErrorActionPreference = 'Stop'
function Have($c) { [bool](Get-Command $c -ErrorAction SilentlyContinue) }
function Step($m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' +
    [Environment]::GetEnvironmentVariable('Path', 'User') + ";$HOME\.bun\bin;$HOME\.local\bin"
}
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)

Step 'Programs (Git, GitHub CLI, Node 24, Bun)'
foreach ($p in @(@('git', 'Git.Git'), @('gh', 'GitHub.cli'), @('node', 'OpenJS.NodeJS.24'), @('bun', 'Oven-sh.Bun'))) {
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

Step 'FleetCommand'
$dir = "$HOME\Code\FleetCommand"
if (Test-Path "$dir\.git") { git -C $dir pull --ff-only }
else { New-Item -ItemType Directory -Force (Split-Path $dir) | Out-Null; git clone https://github.com/princemanjee/FleetCommand.git $dir }
Push-Location $dir
bun install
bun run upgrade
Pop-Location
Refresh-Path
fleetctl --version

Step 'Done on this machine. Two things left:'
Write-Host "1. Run 'claude' once here and sign in."
Write-Host "2. On your PC, connect it (this also copies Herdr's hc here if needed):"
Write-Host "     hc machine add $env:USERNAME@$($env:COMPUTERNAME).local --install"
Write-Host "   If you sign in here as an administrator, Windows reads SSH keys from"
Write-Host "   C:\ProgramData\ssh\administrators_authorized_keys: put the PC's and the Mac's public keys there."
