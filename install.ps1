# FleetCommand: one-line installer for Windows (PC).
#
# PowerShell:
#   irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex
#
# Command Prompt fallback (when security software blocks irm | iex):
#   curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd
#
# Local run / options:
#   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 [-DryRun | --dry-run] [-Download | --download | -Clone | --clone]
#
# Environment overrides (useful with irm | iex):
#   FLEET_DRY_RUN=1              Print every step and change nothing.
#   FLEET_INSTALL_MODE=download  Force release download (or 'clone' to build with Bun).
#   FLEET_INSTALL_DIR=<path>     Override the clone folder (default: <USERPROFILE>\Code\FleetCommand).
#   FLEET_REPO=<owner/repo>      Override the GitHub repository (default: princemanjee/FleetCommand).
#
# Installs the full suite: Herdr app and core (through Herdr's own installers), Git, GitHub CLI,
# Node.js, Bun (when building from source), FleetCommand (fleetctl and FleetView), and the agent
# programs Claude Code, Codex, OpenCode and Antigravity. Never signs in or stores a key; ends with
# a sign-in checklist. Safe to run again: each step skips what is already installed.
#
# On Windows on ARM it also installs the x64 Visual C++ runtime and runs Herdr's installers as
# AMD64 (Herdr has an x64 build only, which Windows runs under emulation). Every winget call names
# the winget source, so a broken Microsoft Store source (msstore) cannot stop the install.
param(
  [switch]$DryRun,
  [switch]$Download,
  [switch]$Clone,
  [switch]$Help,
  [Parameter(ValueFromRemainingArguments = $true)]
  [string[]]$ExtraArgs
)

& {
  param(
    [bool]$OptDryRun,
    [bool]$OptDownload,
    [bool]$OptClone,
    [bool]$OptHelp,
    [string[]]$Rest
  )

  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  $isDryRun = $OptDryRun
  $isDownload = $OptDownload
  $isClone = $OptClone
  $showHelp = $OptHelp

  # The clone, the unpacked release and the fleetctl this run made and has not finished (task
  # P30.SS1.SH1.T56). An install that stops takes them away, so no half-made copy is left; what was
  # there before the run is never listed. Emptied once FleetCommand is installed.
  $halfMade = New-Object 'System.Collections.Generic.List[string]'

  function Test-Absent([string]$Path) {
    (-not (Test-Path -LiteralPath $Path)) -or
      ((Test-Path -LiteralPath $Path -PathType Container) -and -not (Get-ChildItem -LiteralPath $Path -Force | Select-Object -First 1))
  }

  function Undo-HalfMade {
    if (-not $halfMade.Count) { return }
    $ErrorActionPreference = 'Continue'
    # A folder that is some program's current folder cannot be removed, so step out of it first.
    $here = (Get-Location).Path
    Set-Location -LiteralPath $env:SystemRoot
    foreach ($made in @($halfMade)) {
      [void]$halfMade.Remove($made)
      if (-not (Test-Path -LiteralPath $made)) { continue }
      if (Test-Path -LiteralPath $made -PathType Container) {
        # rd takes away a link inside node_modules, never what the link points to.
        & cmd.exe /d /c rd /s /q $made 2>&1 | Out-Null
      } else {
        Remove-Item -LiteralPath $made -Force -ErrorAction SilentlyContinue
      }
      if (Test-Path -LiteralPath $made) {
        Write-Host "Could not remove the half-made copy: $made" -ForegroundColor Yellow
      } else {
        Write-Host "Removed the half-made copy: $made" -ForegroundColor Yellow
      }
    }
    if (Test-Path -LiteralPath $here) { Set-Location -LiteralPath $here }
  }

  # An error no step caught ends the install through here.
  trap { Undo-HalfMade; break }

  function Fail([string]$Message, [string]$NextStep = '', [int]$Code = 1) {
    Write-Host "ERROR: $Message" -ForegroundColor Red
    if ($NextStep) { Write-Host "Next step: $NextStep" -ForegroundColor Yellow }
    Undo-HalfMade
    if ($PSCommandPath) { exit $Code }
    throw $Message
  }

  if ($Rest) {
    foreach ($arg in $Rest) {
      switch ($arg) {
        '--dry-run'  { $isDryRun = $true }
        '--download' { $isDownload = $true }
        '--clone'    { $isClone = $true }
        '--help'     { $showHelp = $true }
        '-h'         { $showHelp = $true }
        '-?'         { $showHelp = $true }
        default      { Fail "Unknown option: $arg" 'Use -DryRun (--dry-run), -Download (--download), or -Clone (--clone).' 2 }
      }
    }
  }

  if ($env:FLEET_DRY_RUN -eq '1' -or $env:FLEET_DRY_RUN -eq 'true') { $isDryRun = $true }
  if ($env:FLEET_INSTALL_MODE -eq 'download') { $isDownload = $true }
  elseif ($env:FLEET_INSTALL_MODE -eq 'clone') { $isClone = $true }
  elseif ($env:FLEET_INSTALL_MODE) {
    Fail "Unknown FLEET_INSTALL_MODE: $($env:FLEET_INSTALL_MODE)" "Set FLEET_INSTALL_MODE to 'download' or 'clone'." 2
  }

  if ($showHelp) {
    Write-Host 'FleetCommand Windows installer'
    Write-Host 'Usage: powershell -ExecutionPolicy Bypass -File install.ps1 [-DryRun|--dry-run] [-Download|--download|-Clone|--clone]'
    Write-Host '  -DryRun,   --dry-run   Print every step in order and change nothing.'
    Write-Host '  -Download, --download  Install from the latest published GitHub release (no Bun needed).'
    Write-Host '  -Clone,    --clone     Clone the repository and build with Bun.'
    if ($PSCommandPath) { exit 0 }
    return
  }

  if ($isDownload -and $isClone) {
    Fail 'Pick one mode: -Download (--download) or -Clone (--clone).' 'Run the installer again with only one mode flag.' 2
  }

  $userHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
  $localAppData = if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $userHome 'AppData\Local' }
  $repo = if ($env:FLEET_REPO) { $env:FLEET_REPO } else { 'princemanjee/FleetCommand' }
  $dir = if ($env:FLEET_INSTALL_DIR) { $env:FLEET_INSTALL_DIR } else { Join-Path $userHome 'Code\FleetCommand' }
  $failedSteps = @()
  $psExe = if ($PSVersionTable.PSEdition -eq 'Core') { 'pwsh' } else { 'powershell.exe' }

  $herdrAppUrl = 'https://releases.herdr.dev/app/install.ps1'
  $herdrCoreUrl = 'https://releases.herdr.dev/core/install.ps1'
  $claudeUrl = 'https://claude.ai/install.ps1'
  $antigravityUrl = 'https://antigravity.google/cli/install.ps1'

  function Have([string]$Cmd) {
    [bool](Get-Command $Cmd -ErrorAction SilentlyContinue)
  }

  function Step([string]$Title) {
    Write-Host "`n== $Title" -ForegroundColor Cyan
  }

  function Refresh-Path {
    if ($isDryRun) { return }
    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $extra = @(
      (Join-Path $userHome '.bun\bin'),
      (Join-Path $userHome '.local\bin'),
      (Join-Path $localAppData 'Programs\herdr-app'),
      (Join-Path $localAppData 'Programs\herdr-core'),
      (Join-Path $localAppData 'Programs\fleetctl'),
      (Join-Path $localAppData 'agy\bin'),
      (Join-Path $localAppData 'Microsoft\WindowsApps')
    )
    if ($env:APPDATA) { $extra += (Join-Path $env:APPDATA 'npm') }
    $env:Path = "$machinePath;$userPath;$($extra -join ';')"
  }

  function Run-Cmd([string]$Exe, [string[]]$CmdArgs, [string]$FailMsg, [string]$NextStep) {
    $display = if ($CmdArgs -and $CmdArgs.Count -gt 0) { "$Exe $($CmdArgs -join ' ')" } else { $Exe }
    if ($isDryRun) {
      Write-Host "[dry-run] would run: $display"
      return
    }
    if (-not (Have $Exe) -and -not (Test-Path $Exe)) {
      Fail "$FailMsg ($Exe not found on PATH)." $NextStep
    }
    $global:LASTEXITCODE = 0
    & $Exe @CmdArgs
    if ($LASTEXITCODE -ne 0) {
      Fail "$FailMsg (exit code $LASTEXITCODE)." $NextStep
    }
  }

  function Install-WingetPackage([string]$CmdName, [string]$PackageId, [string]$Label) {
    if (Have $CmdName) {
      Write-Host "${CmdName}: already installed (skipped)"
      return
    }
    $wingetArgs = @('install', '--id', $PackageId, '-e', '--source', 'winget', '--silent', '--accept-source-agreements', '--accept-package-agreements')
    if ($isDryRun) {
      Write-Host "[dry-run] would install $Label via: winget $($wingetArgs -join ' ')"
      return
    }
    if (-not (Have 'winget')) {
      Fail "winget is required to install $Label ($PackageId), but was not found on PATH." "Install App Installer from the Microsoft Store or install $Label manually, then run this installer again."
    }
    $global:LASTEXITCODE = 0
    & winget @wingetArgs
    if ($LASTEXITCODE -ne 0) {
      Fail "Failed to install $Label ($PackageId) with winget (exit code $LASTEXITCODE)." "Check your network connection or install $Label manually, then run this installer again."
    }
    Refresh-Path
  }

  function Invoke-RemoteInstaller([string]$Label, [string]$Url, [string]$NextStep, [string]$AsArch = '') {
    if ($isDryRun) {
      $asNote = if ($AsArch) { " (with PROCESSOR_ARCHITECTURE=$AsArch)" } else { '' }
      Write-Host "[dry-run] would install $Label via $Url$asNote"
      return
    }
    $tmpFile = Join-Path ([IO.Path]::GetTempPath()) "fleetcommand-$Label-$([guid]::NewGuid()).ps1"
    try {
      if (Have 'curl.exe') {
        $global:LASTEXITCODE = 0
        & curl.exe --fail --silent --show-error --location --connect-timeout 30 --proto =https --tlsv1.2 --output $tmpFile -- $Url
        if ($LASTEXITCODE -ne 0) {
          Fail "Could not download the $Label installer from $Url (exit code $LASTEXITCODE)." $NextStep
        }
      } else {
        try {
          Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $tmpFile
        } catch {
          Fail "Could not download the $Label installer from $Url ($($_.Exception.Message))." $NextStep
        }
      }
      $global:LASTEXITCODE = 0
      if ($AsArch) {
        # Set inside the new process: Windows on ARM gives every process it starts its own
        # PROCESSOR_ARCHITECTURE, so a value set here would not reach the installer.
        $quoted = $tmpFile.Replace("'", "''")
        & $psExe -NoProfile -ExecutionPolicy Bypass -Command ('$env:PROCESSOR_ARCHITECTURE = ''' + $AsArch + '''; & ''' + $quoted + '''; if ($?) { exit 0 }; if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1')
      } else {
        & $psExe -NoProfile -ExecutionPolicy Bypass -File $tmpFile
      }
      if ($LASTEXITCODE -ne 0) {
        Fail "The $Label installer from $Url failed (exit code $LASTEXITCODE)." $NextStep
      }
    } finally {
      if (Test-Path $tmpFile) { Remove-Item -Force $tmpFile -ErrorAction SilentlyContinue }
    }
    Refresh-Path
  }

  function Find-LatestReleaseTag {
    if (-not (Have 'gh')) { return '' }
    # B40: Windows PowerShell 5.1 turns a native program's stderr into an error record even under
    # 2>$null, so with 'Stop' a gh that is not signed in (401) ended the whole install over ssh.
    # A failed lookup only means "no release found": the install goes on in clone mode.
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = 0
    $out = & gh release list --repo $repo --exclude-drafts --limit 1 --json tagName --jq '.[0].tagName' 2>$null
    if ($LASTEXITCODE -ne 0 -or -not $out) { return '' }
    return ([string]($out | Select-Object -First 1)).Trim()
  }

  # The processor Windows itself runs on. PROCESSOR_ARCHITECTURE in an x64 PowerShell on Windows on
  # ARM says AMD64 (it is emulated), so the machine's own value is read from the registry.
  function Get-NativeArch {
    try {
      $key = 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment'
      return (Get-ItemProperty $key -Name PROCESSOR_ARCHITECTURE -ErrorAction Stop).PROCESSOR_ARCHITECTURE
    } catch {
      return $env:PROCESSOR_ARCHITECTURE
    }
  }

  # The release's build for this processor. Releases up to 0.10.2 have no ARM build; Windows on ARM
  # runs the x64 one under emulation, so that is the fallback.
  function Select-ReleaseBuild {
    param([string]$Tag)
    if ((Get-NativeArch) -ne 'ARM64') { return 'fleetctl-windows-x64' }
    if (-not $Tag -or -not (Have 'gh')) { return 'fleetctl-windows-arm64' }
    $ErrorActionPreference = 'Continue'
    $global:LASTEXITCODE = 0
    $names = @(& gh release view $Tag --repo $repo --json assets --jq '.assets[].name' 2>$null)
    if ($LASTEXITCODE -eq 0 -and $names -notcontains 'fleetctl-windows-arm64.zip') {
      Write-Host "Release $Tag has no fleetctl-windows-arm64.zip; using the x64 build, which Windows on ARM runs under emulation."
      return 'fleetctl-windows-x64'
    }
    return 'fleetctl-windows-arm64'
  }

  # The x64 Visual C++ 2015+ runtime, as its own installer records it.
  function Test-X64VcRuntime {
    foreach ($root in 'HKLM:\SOFTWARE', 'HKLM:\SOFTWARE\WOW6432Node') {
      $key = Get-ItemProperty "$root\Microsoft\VisualStudio\14.0\VC\Runtimes\x64" -ErrorAction SilentlyContinue
      if ($key -and $key.Installed -eq 1) { return $true }
    }
    return $false
  }

  # Herdr's x64 app imports VCRUNTIME140.dll, which a new Windows on ARM does not have.
  function Install-X64VcRuntime {
    if (Test-X64VcRuntime) {
      Write-Host 'Visual C++ runtime (x64): already installed (skipped)'
      return
    }
    $id = 'Microsoft.VCRedist.2015+.x64'
    $wingetArgs = @('install', '--id', $id, '-e', '--source', 'winget', '--silent', '--accept-source-agreements', '--accept-package-agreements')
    if ($isDryRun) {
      Write-Host "[dry-run] would install the Visual C++ runtime (x64) via: winget $($wingetArgs -join ' ')"
      return
    }
    $byHand = "Run this in an elevated PowerShell, then run this installer again: winget install --id $id -e --source winget"
    if (-not (Have 'winget')) {
      Fail "winget is required to install the Visual C++ runtime (x64) ($id), but was not found on PATH." 'Install the x64 runtime from https://aka.ms/vs/17/release/vc_redist.x64.exe, then run this installer again.'
    }
    $global:LASTEXITCODE = 0
    & winget @wingetArgs
    # winget also exits non-zero for "already installed" and "restart to finish".
    $code = $LASTEXITCODE
    if ($code -ne 0 -and -not (Test-X64VcRuntime)) {
      Fail "Failed to install the Visual C++ runtime (x64) ($id) with winget (exit code $code)." $byHand
    }
  }

  if ($isDryRun) {
    Write-Host 'FleetCommand PC installer (dry run: printing every step, changing nothing)' -ForegroundColor Yellow
  }

  # B40: run over ssh (fleetctl sector add) the session's PATH is the machine's alone, without the
  # user's (winget, fleetctl and herdr live there). Load both before looking for any program.
  Refresh-Path

  # 1. Herdr app and core (official Windows installers; skipped when present)
  Step 'Herdr (app and core)'
  $herdrArch = ''
  if ((Get-NativeArch) -eq 'ARM64') {
    Write-Host "Windows on ARM: Herdr has an x64 build only, which runs under Windows' emulation."
    $herdrArch = 'AMD64'
    Install-X64VcRuntime
  }
  $herdrAppExe = if ($env:HERDR_APP_PATH) { $env:HERDR_APP_PATH } else { Join-Path $localAppData 'Programs\herdr-app\herdr-app.exe' }
  if ((Test-Path $herdrAppExe) -or (Have 'herdr-app')) {
    Write-Host 'herdr-app: already installed (skipped)'
  } else {
    Invoke-RemoteInstaller -Label 'herdr-app' -Url $herdrAppUrl -AsArch $herdrArch -NextStep 'Check your network connection or install Herdr from https://herdr.dev, then run this installer again.'
  }

  $herdrCoreExe = Join-Path $localAppData 'Programs\herdr-core\hc.exe'
  $herdrCoreLocalExe = Join-Path $userHome '.local\bin\hc.exe'
  if ((Test-Path $herdrCoreExe) -or (Test-Path $herdrCoreLocalExe) -or (Have 'hc')) {
    Write-Host 'herdr-core (hc): already installed (skipped)'
  } else {
    Invoke-RemoteInstaller -Label 'herdr-core' -Url $herdrCoreUrl -AsArch $herdrArch -NextStep 'Check your network connection or install herdr-core from https://herdr.dev, then run this installer again.'
  }

  # 2. Required base programs (Git, GitHub CLI, Node.js; skipped when present)
  Step 'Core tools (Git, GitHub CLI, Node.js)'
  Install-WingetPackage -CmdName 'git' -PackageId 'Git.Git' -Label 'Git'
  Install-WingetPackage -CmdName 'gh' -PackageId 'GitHub.cli' -Label 'GitHub CLI'
  Install-WingetPackage -CmdName 'node' -PackageId 'OpenJS.NodeJS' -Label 'Node.js'

  # 3. FleetCommand (fleetctl and FleetView): download latest release if one exists, else clone and build with Bun
  $releaseTag = ''
  if ($isDownload) {
    $mode = 'download'
    $releaseTag = Find-LatestReleaseTag
  } elseif ($isClone) {
    $mode = 'clone'
  } elseif (Test-Path (Join-Path $dir '.git')) {
    $mode = 'clone'
    Write-Host "Existing FleetCommand clone found at $dir; using clone mode."
  } else {
    $releaseTag = Find-LatestReleaseTag
    if ($releaseTag) {
      $mode = 'download'
    } else {
      $mode = 'clone'
      Write-Host "No published FleetCommand release found; using clone and build with Bun."
    }
  }

  if ($mode -eq 'clone') {
    Step 'Bun (needed to build from source)'
    Install-WingetPackage -CmdName 'bun' -PackageId 'Oven-sh.Bun' -Label 'Bun'

    Step 'FleetCommand (clone and build: fleetctl and FleetView)'
    if (Test-Path (Join-Path $dir '.git')) {
      Run-Cmd -Exe 'git' -CmdArgs @('-C', $dir, 'pull', '--ff-only') -FailMsg "Could not update FleetCommand at $dir" -NextStep 'Resolve local changes or check your GitHub authentication, then run this installer again.'
    } else {
      if ($isDryRun) {
        Write-Host "[dry-run] would run: git clone https://github.com/$repo.git $dir"
      } else {
        $parent = Split-Path $dir
        if ($parent) { New-Item -ItemType Directory -Force $parent | Out-Null }
        if (Test-Absent $dir) { $halfMade.Add($dir) }
        Run-Cmd -Exe 'git' -CmdArgs @('clone', "https://github.com/$repo.git", $dir) -FailMsg "Could not clone https://github.com/$repo.git" -NextStep "If the repository is private, run 'gh auth login --web --git-protocol https' and 'gh auth setup-git', then run this installer again."
      }
    }

    if ($isDryRun) {
      Write-Host "[dry-run] would run in ${dir}: bun install"
      Write-Host "[dry-run] would run in ${dir}: bun run upgrade"
    } else {
      Push-Location $dir
      try {
        Run-Cmd -Exe 'bun' -CmdArgs @('install') -FailMsg 'bun install failed' -NextStep 'Check your network connection and Bun version, then run this installer again.'
        Run-Cmd -Exe 'bun' -CmdArgs @('run', 'upgrade') -FailMsg 'bun run upgrade failed' -NextStep 'Inspect the error above and run this installer again.'
      } finally {
        Pop-Location
      }
    }
  } else {
    Step 'FleetCommand (download release: fleetctl and FleetView)'
    $build = Select-ReleaseBuild -Tag $releaseTag
    $archive = "$build.zip"
    $rel = Join-Path $localAppData 'Programs\fleetctl-release'
    $bin = Join-Path $localAppData 'Programs\fleetctl'
    $tagLabel = if ($releaseTag) { $releaseTag } else { '<latest>' }

    if ($isDryRun) {
      Write-Host "[dry-run] would run: gh release download $tagLabel --repo $repo --pattern $archive --pattern SHA256SUMS"
      Write-Host "[dry-run] would verify SHA-256 checksum of $archive against SHA256SUMS"
      Write-Host "[dry-run] would unpack $archive into $rel"
      Write-Host "[dry-run] would run: $rel\$build.exe upgrade --to $bin\fleetctl.exe"
    } else {
      if (-not $releaseTag) {
        Fail 'No FleetCommand release is published yet (or gh is not signed in for a private repository).' "Run 'gh auth login --web --git-protocol https' or run this installer again with -Clone (--clone)."
      }
      $tmp = Join-Path ([IO.Path]::GetTempPath()) "fleetcommand-$([guid]::NewGuid())"
      New-Item -ItemType Directory -Force $tmp | Out-Null
      try {
        Run-Cmd -Exe 'gh' -CmdArgs @('release', 'download', $releaseTag, '--repo', $repo, '--pattern', $archive, '--pattern', 'SHA256SUMS', '--dir', $tmp) -FailMsg "Could not download $archive ($releaseTag)" -NextStep "Check your network connection and GitHub access, then run this installer again."
        $line = Get-Content (Join-Path $tmp 'SHA256SUMS') | Where-Object { $_.EndsWith("  $archive") } | Select-Object -First 1
        $want = if ($line) { $line.Split(' ')[0] } else { '' }
        $got = (Get-FileHash (Join-Path $tmp $archive) -Algorithm SHA256).Hash
        if (-not $want -or $want -ne $got) {
          Fail "The download of $archive ($releaseTag) does not match its checksum; nothing was installed." 'Try running the installer again.'
        }
        # The unpacked release (binary and UI package) stays here, outside the fleet home;
        # fleetctl itself goes to Programs\fleetctl.
        if (Test-Absent $rel) { $halfMade.Add($rel) }
        if (Test-Path $rel) { Remove-Item -Recurse -Force $rel }
        Expand-Archive (Join-Path $tmp $archive) -DestinationPath $rel
      } finally {
        if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
      }
      New-Item -ItemType Directory -Force $bin | Out-Null
      if (Test-Absent (Join-Path $bin 'fleetctl.exe')) { $halfMade.Add((Join-Path $bin 'fleetctl.exe')) }
      $unpacked = Join-Path $rel "$build.exe"
      Run-Cmd -Exe $unpacked -CmdArgs @('upgrade', '--to', (Join-Path $bin 'fleetctl.exe')) -FailMsg 'fleetctl upgrade failed' -NextStep 'Inspect the error above and run this installer again.'
    }
  }

  Refresh-Path
  Run-Cmd -Exe 'fleetctl' -CmdArgs @('--version') -FailMsg 'fleetctl --version failed' -NextStep 'Open a new PowerShell window so PATH updates apply, then run fleetctl --version.'
  # FleetCommand is in: a later step that fails leaves it there.
  $halfMade.Clear()

  # 4. Agent programs on the provider routes (Claude Code, Codex, OpenCode, Antigravity)
  Step 'Agent programs (Claude Code, Codex, OpenCode, Antigravity)'
  if (Have 'claude') {
    Write-Host 'claude: already installed (skipped)'
  } else {
    Invoke-RemoteInstaller -Label 'claude' -Url $claudeUrl -NextStep 'Install Claude Code from https://claude.ai/install.ps1 and run this installer again.'
  }

  if (Have 'codex') {
    Write-Host 'codex: already installed (skipped)'
  } else {
    Run-Cmd -Exe 'npm' -CmdArgs @('install', '-g', '@openai/codex') -FailMsg 'Failed to install OpenAI Codex CLI (@openai/codex)' -NextStep 'Ensure Node.js/npm is on PATH, then run: npm install -g @openai/codex'
    Refresh-Path
  }

  if (Have 'opencode') {
    Write-Host 'opencode: already installed (skipped)'
  } else {
    Run-Cmd -Exe 'npm' -CmdArgs @('install', '-g', 'opencode-ai') -FailMsg 'Failed to install OpenCode (opencode-ai)' -NextStep 'Ensure Node.js/npm is on PATH, then run: npm install -g opencode-ai'
    Refresh-Path
  }

  if (Have 'agy') {
    Write-Host 'agy: already installed (skipped)'
  } else {
    Invoke-RemoteInstaller -Label 'antigravity' -Url $antigravityUrl -NextStep 'Install Antigravity CLI from https://antigravity.google/cli/install.ps1 and run this installer again.'
  }

  function Install-FleetOpenSshServer {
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
  }

  # 5. OpenSSH Server (optional; requires elevation). A failure here never ends the install
  # (bug B39): it is printed with the command to run by hand and named in the summary.
  Step 'SSH server (OpenSSH Server)'
  $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
  if ($admin) {
    if ($isDryRun) {
      Write-Host '[dry-run] would ensure OpenSSH Server is installed (Add-WindowsCapability, then dism.exe, then winget), sshd is Automatic and running, and port 22 is open in the firewall'
    } else {
      $sshFailure = Install-FleetOpenSshServer -OpenFirewall
      if ($sshFailure) {
        Write-Host "ERROR: sshd: $sshFailure" -ForegroundColor Red
        $failedSteps += 'SSH server (OpenSSH Server)'
      }
    }
  } else {
    Write-Host 'sshd: skipped (not running as administrator; re-run in an elevated PowerShell to enable OpenSSH Server)' -ForegroundColor Yellow
  }

  Step 'Summary'
  if ($failedSteps.Count -eq 0) {
    Write-Host 'Every step finished.'
  } else {
    foreach ($failed in $failedSteps) { Write-Host "FAILED: $failed (see the error above for the command to run by hand)" -ForegroundColor Red }
    Write-Host 'Every other step finished.'
  }

  # 6. Sign-in checklist (never signs in or stores keys)
  Step 'Sign-in checklist'
  Write-Host 'No accounts were signed in and no keys or credentials were stored.'
  Write-Host 'Complete these sign-ins by hand when ready:'
  Write-Host "  1. GitHub CLI (if needed):  gh auth login --web --git-protocol https && gh auth setup-git"
  Write-Host "  2. Claude Code:             claude"
  Write-Host "  3. OpenAI Codex:            codex"
  Write-Host "  4. OpenCode:                opencode"
  Write-Host "  5. Antigravity:             agy"
  Write-Host ''
  Write-Host 'Next steps:'
  Write-Host '  - Open a new terminal window so updated PATH entries take effect.'
  Write-Host '  - Run: fleetctl doctor'
  Write-Host '  - Run: fleetctl hq'
} -OptDryRun $DryRun.IsPresent -OptDownload $Download.IsPresent -OptClone $Clone.IsPresent -OptHelp $Help.IsPresent -Rest $ExtraArgs
