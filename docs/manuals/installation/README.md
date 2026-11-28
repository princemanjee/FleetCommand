# Installing and Managing FleetCommand on Mac and Windows

This manual walks you through installing FleetCommand on a Mac and on a Windows PC, linking a second machine, upgrading with one command, checking your install with `fleetctl doctor`, and uninstalling cleanly.

In FleetCommand, each computer is a **Sector** that runs its own independent fleet. Each fleet has its own `fleetctl` program, its own Fleet Home folder, its own commissioned repositories (**Spacedocks**), and its own supervisor agent (**First Mate**). You can run FleetCommand on one machine or connect a Mac and a PC so you can command both fleets from one window.

Mac-only and PC-only steps are separated under **On a Mac** and **On Windows (PC)** headings throughout this manual.

## Table of Contents

- [Overview of an Install](#overview-of-an-install)
- [Prerequisites](#prerequisites)
  - [Required Programs](#required-programs)
  - [Optional Programs](#optional-programs)
  - [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files)
- [Installing FleetCommand](#installing-fleetcommand)
  - [Choosing an Install Method](#choosing-an-install-method)
  - [On a Mac](#on-a-mac)
  - [On Windows (PC)](#on-windows-pc)
- [Adding the Second Machine](#adding-the-second-machine)
- [Upgrading FleetCommand (`bun run upgrade`)](#upgrading-fleetcommand-bun-run-upgrade)
- [Checking the Install (`fleetctl doctor`)](#checking-the-install-fleetctl-doctor)
- [Uninstalling FleetCommand](#uninstalling-fleetcommand)
- [Troubleshooting](#troubleshooting)
- [Next Steps](#next-steps)
- [Index](#index)

## Overview of an Install

Setting up a machine follows four stages: install the required tools, put `fleetctl` on your `PATH`, install the FleetView screens into Herdr, and verify the install.

```mermaid
flowchart TD
    A["1. Install prerequisites (Git 2.20+, Herdr, Agent harness, Bun)"] --> B["2. Install fleetctl (build from source or copy release binary)"]
    B --> C["3. Start Herdr and check herdr-core (fleetctl hc status)"]
    C --> D["4. Install FleetView UI (fleetctl install ui)"]
    D --> E["5. Commission a repository and check health (fleetctl doctor)"]
    E --> F{"Add a second machine?"}
    F -- Yes --> G["Enable SSH and link Sectors (hc machine add / fleetctl sector import)"]
    F -- No --> H["Ready to launch a First Mate (fleetctl hq)"]
    G --> H
```

## Prerequisites

Install these programs on every machine (Sector) that will run a fleet. Check each one before you install FleetCommand so you catch missing tools early.

### Required Programs

| Program | What it is for | Requirement | Check command |
| --- | --- | --- | --- |
| **Git** | Manages repositories and isolated agent worktrees (**Berths**) | Git 2.20 or newer | `git --version` |
| **Herdr** (`herdr-app` and `hc`) | Desktop window (`herdr-app`) and terminal server (`herdr-core`, controlled with `hc`) | Installed from `https://herdr.dev` with `hc` on `PATH` | `hc --version` and `herdr-app --version` |
| **Agent harness** | Runs your AI agents (**First Mate**, **Admiral**, **Captain**, **Commander**, **Fighter**) | At least one supported harness, installed and signed in: Claude Code (`claude`, default), OpenAI Codex CLI (`codex`), Antigravity (`agy`), or OpenCode 2.x (`opencode`) | `claude --version` (or `codex --version`, `agy --version`, `opencode --version`) |
| **`fleetctl`** | FleetCommand command-line tool | Built from source with **Bun**, or copied as a prebuilt release binary | `fleetctl --version` |

> **Why Git 2.20 or newer?** `fleetctl` creates isolated `git worktree` folders (**Berths**) for each agent and checks the Git version during `fleetctl doctor`. Older versions of Git are rejected.

### Optional Programs

You do not need these for a basic single-machine install, but several workflows use them:

| Program | When you need it | Requirement | Check command |
| --- | --- | --- | --- |
| **Bun** | Building from source, running `bun run upgrade`, or running tests | Current Bun release (`https://bun.sh`) | `bun --version` |
| **GitHub CLI (`gh`)** | Cloning the private FleetCommand repository and running `fleetctl pr` commands | Signed in to GitHub (`gh auth login`) | `gh --version` |
| **Node.js and npm** | Running REA (**Assimilation**) tasks (`rea-agents`, pinned at `6.5.0`) | Node `22.19+`, `24.11+`, or `26+` (Node 25 is not supported) | `node --version` and `npm --version` |
| **Free REA tools** | Reverse-engineering analysis during Assimilation tasks | JDK (Temurin), Ghidra, Frida (`frida-tools`), and JADX; `fleetctl install ui` and `fleetctl upgrade` try to install missing free ones via Homebrew, `winget`, or `pip` | `fleetctl doctor` |
| **SSH server** | Connecting a second machine (Sector) to your fleet | Remote Login on macOS or OpenSSH Server (`sshd`) on Windows | See [Adding the Second Machine](#adding-the-second-machine) |

> **Note on REA failures:** If Node.js, npm, or a free REA tool is missing, `fleetctl install ui` and `fleetctl upgrade` print a plain message and finish the rest of the install. Missing REA tools never block normal FleetCommand use.

### Where FleetCommand Stores Its Files

FleetCommand keeps its files in three places. Knowing these paths helps when you check, move, or remove an install.

```mermaid
flowchart LR
    subgraph Root["Fleet Root (your repositories folder)"]
        FC["FleetCommand/.fleet/home<br/>Fleet Home: settings.json, spacedocks.json,<br/>secrets.json (metadata only), mirror/, first-mate/"]
        Repo["&lt;Any Spacedock&gt;/.fleet/<br/>Charter (ops.toml), plan, ledger,<br/>inbox, reports, spacedock/ Berths"]
    end
    subgraph Herdr["Herdr Home (~/.config/herdr-app)"]
        UI["layouts/fleet-view*.json<br/>mods/fleet-view/<br/>themes/<br/>keys.json, fleetcommand-ui.json"]
    end
    subgraph OS["Operating System Secret Store"]
        Sec["macOS Keychain / Windows Credential Manager<br/>Actual secret values (service: fleetctl)"]
    end
    FC -. mirrors charter and ledger .-> Repo
    UI -. runs fleetctl.json .-> FC
    FC -. reads secret values at run time .-> OS
```

- **Fleet Home:** By default, `<fleet root>/FleetCommand/.fleet/home` (ignored by Git). On a Mac, the default fleet root is `~/Documents/GitHub`. On Windows, it is `W:\Code\Github` if a `FleetCommand` checkout lives there, or `~/Documents/GitHub`, or whatever folder `FLEET_ROOT` names.
- **Older Fleet Home locations (legacy fallback):** If a Fleet Home already exists at `~/Library/Application Support/FleetCommand` (Mac) or `%LOCALAPPDATA%\FleetCommand` (Windows) and no Fleet Home exists inside the repository yet, `fleetctl` keeps reading the old folder until you run `fleetctl fleet move-home`.
- **Override for isolated testing:** Set the `FLEET_HOME` environment variable to point `fleetctl` at any temporary folder. Run `fleetctl fleet home` at any time to see the active path.
- **Herdr Home:** `~/.config/herdr-app` on both Mac and Windows. Override it with `HERDR_APP_HOME` or `--home <dir>`.
- **OS Secret Store:** Secret values stay in macOS Keychain or Windows Credential Manager under the service `fleetctl`. `secrets.json` in the Fleet Home holds metadata only, never secret values.

## Installing FleetCommand

### Choosing an Install Method

Pick the method that fits your setup:

1. **Setup script (fastest for a new machine):** Run `scripts/new-machine.sh` on a Mac or `scripts/new-machine.ps1` on Windows. Each script installs missing tools, clones FleetCommand, builds the binary, and installs the FleetView UI. It is safe to run more than once because each step skips tools that are already installed.
2. **Manual build from source (recommended if you pull updates with Git):** Clone the repository, run `bun install`, build with `bun run release`, place the binary on your `PATH`, and run `fleetctl install ui`.
3. **Prebuilt release folder (no Bun required on the target machine):** Copy the release binary for your operating system together with the `layouts/`, `mods/`, `themes/`, and `assets/` folders from `dist/`, add the binary to your `PATH`, and run `fleetctl install ui`.

### On a Mac

These steps target Apple Silicon Macs (`macos-arm64`) using `zsh` in Terminal.

#### Option 1: Automated Setup Script (Mac)

1. Install **Herdr** from `https://herdr.dev` and open it once so `herdr-app` and `hc` are registered on your Mac.
2. Open **Terminal** as the user who will run your agents.
3. Run the Mac setup script from your copy of the repository (or a copy of `scripts/new-machine.sh`):

   ```zsh
   zsh scripts/new-machine.sh
   ```

   **What the script does, in order:**
   - Checks for Xcode Command Line Tools (`xcode-select -p`) and Homebrew (`brew`). If Command Line Tools are not installed yet, macOS opens the installer dialog; finish it and run the script again.
   - Installs `git`, `gh`, and `node` (Node 26 via Homebrew), plus `bun` (`https://bun.sh/install`) and Claude Code (`https://claude.ai/install.sh`).
   - Checks that Herdr is installed (`/Applications/Herdr.app`, `/Applications/FleetCommand.app`, or `herdr-app` on `PATH`).
   - Turns on **Remote Login (SSH)** so your other machines can connect (`sudo systemsetup -setremotelogin on`; asks for your Mac password once).
   - Signs you in to GitHub with `gh auth login --web --git-protocol https` and runs `gh auth setup-git`.
   - Clones or updates FleetCommand in `~/Documents/GitHub/FleetCommand`, runs `bun install`, runs `bun run upgrade`, and prints `fleetctl --version`.
4. When the script finishes, run `claude` once in Terminal and complete sign-in.

#### Option 2: Manual Install from Source (Mac)

1. Install Homebrew if you do not have it, then install the required tools:

   ```zsh
   brew install git gh node
   curl -fsSL https://bun.sh/install | bash
   curl -fsSL https://claude.ai/install.sh | bash
   ```

   Install **Herdr** from `https://herdr.dev` and open it once.
2. Open a new Terminal window so `~/.bun/bin` and `~/.local/bin` are on your `PATH`.
3. Sign in to GitHub and clone FleetCommand into your repositories folder:

   ```zsh
   gh auth login --web --git-protocol https
   gh auth setup-git
   mkdir -p ~/Documents/GitHub
   git clone <fleetcommand-repo-url> ~/Documents/GitHub/FleetCommand
   cd ~/Documents/GitHub/FleetCommand
   ```

4. Install dependencies, compile the release binary, and verify it:

   ```zsh
   bun install
   bun run release && bun run release:verify
   ```

   You should see `dist/fleetctl-macos-arm64` built alongside `dist/layouts/`, `dist/mods/`, `dist/themes/`, and `dist/assets/`.
5. Copy the binary to a folder on your `PATH` (for example `~/.local/bin`) and make it executable:

   ```zsh
   mkdir -p ~/.local/bin
   cp dist/fleetctl-macos-arm64 ~/.local/bin/fleetctl
   chmod +x ~/.local/bin/fleetctl
   ```

   Add `~/.local/bin` to your `~/.zshrc` if it is not already on `PATH`:

   ```zsh
   export PATH="$HOME/.local/bin:$PATH"
   ```

#### Option 3: Install from a Prebuilt Release Folder (Mac)

If another machine already ran `bun run release`, you do not need Bun on this Mac:

1. Copy `dist/fleetctl-macos-arm64` together with `dist/layouts/`, `dist/mods/`, `dist/themes/`, and `dist/assets/` into one folder on the Mac (for example `~/fleetctl-release/`).
2. Place the binary on your `PATH` and mark it executable:

   ```zsh
   mkdir -p ~/.local/bin
   cp ~/fleetctl-release/fleetctl-macos-arm64 ~/.local/bin/fleetctl
   chmod +x ~/.local/bin/fleetctl
   ```

3. Run `fleetctl install ui --ui-dir ~/fleetctl-release` in step 6 below so `fleetctl` finds the UI folders.

#### Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)

1. Check that `fleetctl` resolves to FleetCommand and that no unrelated `fleetctl` sits ahead of it on `PATH`:

   ```zsh
   which -a fleetctl
   fleetctl --version
   ```

   You should see one version line such as `0.1.0 (abc1234 2026-11-28)`.
2. Open **Herdr** (which starts `herdr-core` automatically) or start the core from Terminal, then confirm `fleetctl` can reach it:

   ```zsh
   hc server start
   fleetctl hc status
   ```

   `fleetctl hc status` prints a line like `herdr-core 0.1.22 (<host>): <N> live, <N> finished` and exits `0`.
3. Install the FleetView layout, mod, themes, keybindings, Starfleet insignia, and pinned REA package:

   ```zsh
   cd ~/Documents/GitHub/FleetCommand
   fleetctl install ui
   ```

   **What you should see:**
   - Layouts (`fleet-view`, `fleet-view-lcars`), the `fleet-view` mod, and themes (`fleet-view-nightdrive`, `hyper-view-dark`, `hyper-view-light`, `lcars-colours`) are installed into `~/.config/herdr-app/`. Existing files you edited or that belong to HyperView are kept untouched unless you pass `--force`.
   - Missing keybindings are merged into `~/.config/herdr-app/keys.json`. If a key conflicts with a binding you already set, `fleetctl` asks before replacing it.
   - `herdr-app check` runs automatically on the installed `fleet-view` mod.
   - On macOS, `fleetctl` updates the Herdr app bundle's `.icns` icon and display name to **FleetCommand** (backing up the originals in `<fleet home>/insignia/backups/` and re-signing ad hoc). If Herdr is open right now, `fleetctl` does not close it; a small background helper waits until you quit Herdr and applies the icon and name so they appear next time you open it.
   - `fleetctl` installs or checks REA (`rea-agents@6.5.0`) and any missing free analysis tools, and checks whether a local oMLX provider answers.
4. Switch the Herdr window to the **fleet-view** layout by pressing `Ctrl+Shift+L` and choosing `fleet-view`, or by running:

   ```zsh
   herdr-app do layout.switch --name fleet-view
   ```

   You should now see the FleetCommand sidebar, activity bar, and main workspace inside the Herdr window.

<!-- MAC-SHOT: img/mac-fleetview-dashboard.png -->

5. **(Optional) Install `hp` compatibility shims:** If you have scripts or agents that still call HyperView's `hp` command, install the shims beside `fleetctl`:

   ```zsh
   fleetctl hp install
   ```

   This writes `hp` (for `zsh` and Bash) and `hp.cmd` into `fleetctl`'s folder (pass `--dir <folder>` to pick another folder on `PATH`).

### On Windows (PC)

These steps target 64-bit Windows (`windows-x64`) using **PowerShell**.

#### Option 1: Automated Setup Script (Windows)

1. Install **Herdr** from `https://herdr.dev` and open it once so `%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe` and `hc` are installed.
2. Open **PowerShell as Administrator** (right-click PowerShell and choose **Run as administrator**) as the user who will run your agents. Administrator rights are needed so the script can install and start the Windows OpenSSH Server (`sshd`).
3. Run the Windows setup script:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\new-machine.ps1
   ```

   **What the script does, in order:**
   - Uses `winget` to install Git (`Git.Git`), GitHub CLI (`GitHub.cli`), Node.js (`OpenJS.NodeJS`), and Bun (`Oven-sh.Bun`), refreshing your `Path` after each install.
   - Installs Claude Code via `https://claude.ai/install.ps1`.
   - Checks that Herdr is installed (`%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe` or `herdr-app` on `PATH`).
   - Installs and starts the **OpenSSH Server (`sshd`)** service set to start automatically (skipped with a warning if PowerShell is not elevated).
   - Signs you in to GitHub (`gh auth login --web --git-protocol https`) and runs `gh auth setup-git`.
   - Clones or updates FleetCommand, runs `bun install`, runs `bun run upgrade`, and prints `fleetctl --version`.
4. When the script finishes, run `claude` once in PowerShell and complete sign-in.

#### Option 2: Manual Install from Source (Windows)

1. Install Git, GitHub CLI, Node.js, Bun, and Claude Code in PowerShell:

   ```powershell
   winget install --id Git.Git -e --accept-source-agreements --accept-package-agreements
   winget install --id GitHub.cli -e --accept-source-agreements --accept-package-agreements
   winget install --id OpenJS.NodeJS -e --accept-source-agreements --accept-package-agreements
   winget install --id Oven-sh.Bun -e --accept-source-agreements --accept-package-agreements
   Invoke-RestMethod https://claude.ai/install.ps1 | Invoke-Expression
   ```

   Install **Herdr** from `https://herdr.dev` and open it once.
2. Open a new PowerShell window so your updated `PATH` takes effect.
3. Sign in to GitHub and clone FleetCommand into your repositories folder (for example `W:\Code\Github\FleetCommand` or `$HOME\Documents\GitHub\FleetCommand`):

   ```powershell
   gh auth login --web --git-protocol https
   gh auth setup-git
   git clone <fleetcommand-repo-url> W:\Code\Github\FleetCommand
   Set-Location W:\Code\Github\FleetCommand
   ```

4. Install dependencies, compile the Windows binary, and verify it:

   ```powershell
   bun install
   bun run release; bun run release:verify
   ```

   You should see `dist\fleetctl-windows-x64.exe` (already carrying the Starfleet insignia icon) alongside `dist\layouts\`, `dist\mods\`, `dist\themes\`, and `dist\assets\`.
5. Copy the binary to a folder on your user `PATH`, such as `%LOCALAPPDATA%\Programs\fleetctl\`:

   ```powershell
   $binDir = "$env:LOCALAPPDATA\Programs\fleetctl"
   New-Item -ItemType Directory -Force -Path $binDir | Out-Null
   Copy-Item dist\fleetctl-windows-x64.exe "$binDir\fleetctl.exe"
   ```

   Then add `$binDir` to your User `PATH` in Windows Settings (or run `.\dist\fleetctl-windows-x64.exe upgrade --to "$binDir\fleetctl.exe"`, which adds the folder to your Windows User `PATH` automatically).

#### Option 3: Install from a Prebuilt Release Folder (Windows)

If another machine already built `dist/`, you do not need Bun on the Windows PC:

1. Copy `dist\fleetctl-windows-x64.exe` together with `dist\layouts\`, `dist\mods\`, `dist\themes\`, and `dist\assets\` into one folder on the PC (for example `W:\fleetctl-release\`).
2. Run the binary's own upgrade command to place `fleetctl.exe` on your User `PATH` and install the UI in one step:

   ```powershell
   Set-Location W:\fleetctl-release
   .\fleetctl-windows-x64.exe upgrade --to "$env:LOCALAPPDATA\Programs\fleetctl\fleetctl.exe"
   ```

   Open a new PowerShell window so it picks up the updated User `PATH`.

#### Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Windows)

1. Confirm `fleetctl` resolves to FleetCommand and no other `fleetctl` comes first on `PATH`:

   ```powershell
   where.exe fleetctl
   fleetctl --version
   ```

   You should see one path ending in `fleetctl.exe` and a version line such as `0.1.0 (abc1234 2026-11-28)`.
2. Open **Herdr** (which starts `herdr-core` automatically) or start the core from PowerShell, then confirm `fleetctl` can reach it:

   ```powershell
   hc server start
   fleetctl hc status
   ```

3. If you did not run `upgrade` already, install the FleetView UI from your FleetCommand folder:

   ```powershell
   Set-Location W:\Code\Github\FleetCommand
   fleetctl install ui
   ```

   **What you should see on Windows:**
   - Layouts, the `fleet-view` mod, themes, and keybindings are installed into `%USERPROFILE%\.config\herdr-app\`, and `herdr-app check` passes.
   - `fleetctl` updates the icon inside `herdr-app.exe` to the Starfleet insignia (backing up the original once in `<fleet home>\insignia\backups\`), renames Start-menu and desktop shortcuts to **FleetCommand**, and sets their icon to the insignia. If Herdr is open, the `herdr-app.exe` icon swap waits in a detached helper until you close Herdr; shortcuts update right away.
   - `fleetctl` installs or checks REA (`rea-agents@6.5.0`) and free analysis tools (JDK and JADX via `winget`, Frida via `pip`; `winget` has no Ghidra package, so doctor notes where to download Ghidra by hand if you want it).
4. Switch the Herdr window to **fleet-view** with `Ctrl+Shift+L` -> `fleet-view`, or run:

   ```powershell
   herdr-app do layout.switch --name fleet-view
   ```

TODO-PC-SHOT pc-fleetview-dashboard.png

5. **(Optional) Install `hp` compatibility shims:**

   ```powershell
   fleetctl hp install
   ```

   This writes `hp.cmd` (for PowerShell and `cmd.exe`) and `hp` (for Git Bash) beside `fleetctl.exe`.
