# Installing and Managing FleetCommand on Mac and Windows

This manual shows you how to install FleetCommand on a Mac and on a Windows PC. It also covers linking a second machine, upgrading with one command, checking your install with `fleetctl doctor`, and uninstalling cleanly.

In FleetCommand, each computer is a **Sector** that runs its own independent fleet. Each fleet has its own `fleetctl` program, its own Fleet Home folder, its own commissioned repositories (**Spacedocks**), and its own supervisor agent (**First Mate**). You can run FleetCommand on one machine, or connect a Mac and a PC to command both fleets from one window.

Mac-only and PC-only steps live under **On a Mac** and **On Windows (PC)** headings throughout this manual.

## Table of Contents

- [Install in One Line](#install-in-one-line)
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
  - [On a Mac](#on-a-mac-1)
  - [On Windows (PC)](#on-windows-pc-1)
- [Upgrading FleetCommand (`bun run upgrade`)](#upgrading-fleetcommand-bun-run-upgrade)
  - [On a Mac](#on-a-mac-3)
  - [On Windows (PC)](#on-windows-pc-3)
- [Checking the Install (`fleetctl doctor`)](#checking-the-install-fleetctl-doctor)
  - [On a Mac](#on-a-mac-4)
  - [On Windows (PC)](#on-windows-pc-4)
- [Uninstalling FleetCommand](#uninstalling-fleetcommand)
  - [On a Mac](#on-a-mac-5)
  - [On Windows (PC)](#on-windows-pc-5)
- [Troubleshooting](#troubleshooting)
- [After Installing: New Screens and Settings](#after-installing-new-screens-and-settings)
- [Next Steps](#next-steps)
- [Index](#index)

## Install in One Line

Most people need only one line. Open a terminal as the user who will run your agents and run the line for your system.

On a Mac, in Terminal:

```sh
curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
```

On Windows (PC), in PowerShell:

```powershell
irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex
```

If security software on the PC blocks `irm | iex`, run this in Command Prompt instead:

```cmd
curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd
```

On Linux, in a terminal, run the Mac's line:

```sh
curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
```

It works on Ubuntu and Debian (`apt-get`), Fedora and Rocky Linux (`dnf`), and Arch (`pacman`). The steps are the Mac's, with three differences:

- It starts with **Git and base tools**: it installs git, tar, unzip and bash when they are missing, with `sudo` and the system's package manager (run it as root on a machine without `sudo`). Herdr's installers need tar, so this step comes first.
- Before the Herdr app, it installs the desktop libraries the app needs (`libxcb`, `fontconfig`, `libxkbcommon`, EGL, Vulkan, Wayland and a font), skipped when they are all installed. The app itself needs a desktop (X11 or Xwayland) to open.
- For `fleetctl` and FleetView it downloads the Linux release for the machine (`fleetctl-linux-x64.tar.gz` when `uname -m` prints `x86_64`, `fleetctl-linux-arm64.tar.gz` for `aarch64`), checks it against the release's `SHA256SUMS` with `sha256sum`, and installs it with no Bun, as on a Mac. It clones `fleetctl` and FleetView into `~/Documents/GitHub/FleetCommand` and builds them with Bun instead when a clone is already there, with `--clone`, when the latest release has no Linux archive (releases before 0.10.2) or on another kind of machine; `--download` stops and says so in those last two cases.
- FleetView runs in the Herdr app, so before installing it the installer checks that the app is in place (`~/.local/bin/herdr-app`). If Herdr's app installer finished without placing it, the install stops and says what to install, rather than leave FleetView out.

Its checklist also names how to let other machines reach this one (start the SSH server) and, on a systemd machine, `sudo loginctl enable-linger <user>` so herdr-core keeps agents running after you log out. Afterwards `fleetctl doctor` checks the install.

Without `sudo`, have the desktop libraries installed first (or run the line as root): every other step installs into your home folder. `fleetctl` goes to `~/.local/bin/fleetctl`; add `~/.local/bin` to your `PATH`, as the checklist says. To update later, run the same line again: it downloads a newer release (or pulls the clone at `~/Documents/GitHub/FleetCommand` and builds it) and installs the new `fleetctl`.

To install a Linux release by hand instead of with the line (from 0.10.2): from the Releases page, download `fleetctl-linux-x64.tar.gz` (Intel and AMD machines) or `fleetctl-linux-arm64.tar.gz` (ARM machines; `uname -m` prints `aarch64`) and `SHA256SUMS` into one folder. Install herdr-core first (`curl -fsSL https://releases.herdr.dev/core/install.sh | sh`), since `fleetctl` runs on it, and the Herdr app with its desktop libraries (`curl -fsSL https://releases.herdr.dev/app/install.sh | sh`; the libraries are listed above), since FleetView runs in it. Without the app, `upgrade` places `fleetctl`, then says FleetView was not installed, how to install the app, and to run `fleetctl install ui` afterwards, and exits 1. Then, with `x64` or `arm64` in place of `<arch>`:

```sh
grep " fleetctl-linux-<arch>.tar.gz$" SHA256SUMS | sha256sum -c -
mkdir -p ~/fleetctl-release ~/.local/bin
tar -xzf fleetctl-linux-<arch>.tar.gz -C ~/fleetctl-release
~/fleetctl-release/fleetctl-linux-<arch> upgrade --to ~/.local/bin/fleetctl
~/.local/bin/fleetctl --version
```

The archive holds `fleetctl` and the FleetView package; its `upgrade` places `fleetctl` and installs FleetView for the Herdr app. Then `fleetctl doctor` checks the install, and the machine joins the fleet like any other ([Adding the Second Machine](#adding-the-second-machine)).

This Linux line is what FleetCommand's own Linux test machines run. Six containers on the project's Mac (Ubuntu LTS on arm64 and x86_64, Debian stable, Fedora, Rocky Linux and Arch) install FleetCommand with it at first start, as a user `fleet` without `sudo`, run it again whenever the project's `main` moves, and run the test suite on each with `bun run linux:test`, which prints one pass or fail line per distribution. See `containers/linux/README.md` in the repository.

The installer installs Herdr's app and core through Herdr's own installers, Git and Bun when they are missing, `fleetctl` and the FleetView UI, and the agent programs Claude Code, Codex, OpenCode and Antigravity. It downloads the newest published release when there is one, and otherwise clones the repository and builds it with Bun. Anything already installed is skipped, so running the line again is safe and is how you repair or update a machine. It never signs in for you and never stores a key: it ends with a checklist of what is left to sign in to.

These are the same files as `scripts/install.sh`, `scripts/install.ps1` and `scripts/install.cmd` in the repository, published to the FleetCommand site. The rest of this manual covers each step and the other ways to install.

The Mac's line (`install.sh`) serves a Mac and Linux; the PC has its own two.

## Overview of an Install

Setting up a machine follows five steps: install the required tools, put `fleetctl` on your `PATH`, start Herdr and check `herdr-core`, install the FleetView screens, and verify the install with `fleetctl doctor`.

```mermaid
flowchart TD
    A["Step 1: Install prerequisites (Git 2.20+, Herdr, Agent harness; Bun only to build)"] --> B["Step 2: Install fleetctl (download a release, build from source or copy a release binary)"]
    B --> C["Step 3: Start Herdr and check herdr-core (fleetctl hc status)"]
    C --> D["Step 4: Install FleetView UI (fleetctl install ui)"]
    D --> E["Step 5: Commission a repository and check health (fleetctl doctor)"]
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
| **Agent harness** | Runs your AI agents (**Orchestrator**, **First Mate**, **Admiral**, **Captain**, **Commander**, **Fighter**) | At least one supported harness, installed and signed in: Claude Code (`claude`, default), OpenAI Codex CLI (`codex`), Antigravity (`agy`), or OpenCode 2.x (`opencode`) | `claude --version` (or `codex --version`, `agy --version`, `opencode --version`) |
| **`fleetctl`** | FleetCommand command-line tool | Downloaded from the Releases page, built from source with **Bun**, or copied as a prebuilt release binary | `fleetctl --version` |

> **Why Git 2.20 or newer?** `fleetctl` creates isolated `git worktree` folders (**Berths**) for each agent and checks the Git version during `fleetctl doctor`. Older versions of Git are rejected.

### Optional Programs

You do not need these for a basic single-machine install, but several workflows use them:

| Program | When you need it | Requirement | Check command |
| --- | --- | --- | --- |
| **Bun** | Building from source, running `bun run upgrade`, or running tests | Current Bun release (`https://bun.sh`) | `bun --version` |
| **GitHub CLI (`gh`)** | Cloning the private FleetCommand repository and running `fleetctl pr` commands | Signed in to GitHub (`gh auth login`) | `gh --version` |
| **Node.js and npm** | Running REA (**Assimilation**) tasks (`rea-agents`, pinned at `6.5.0`) | Node `22.19+`, `24.11+`, or `26+` (Node 25 is not supported) | `node --version` and `npm --version` |
| **Free REA tools** | Reverse-engineering analysis during Assimilation tasks | JDK (Temurin), Ghidra, Frida (`frida-tools`), and JADX; `fleetctl install ui` and `fleetctl upgrade` try to install missing free ones via Homebrew, `winget`, or `pip`. On Linux they run no `brew` or `pip`: each missing one is listed as `skipped on Linux` with where to get it (your distribution's packages, `pipx install frida-tools`) | `fleetctl doctor` |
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
        Sec["FleetCommand keychain file (Mac) / Windows Credential Manager<br/>Actual secret values (service: fleetctl)"]
    end
    FC -. mirrors charter and ledger .-> Repo
    UI -. "runs fleetctl.json" .-> FC
    FC -. reads secret values at run time .-> OS
```

- **Fleet Home:** By default, `<fleet root>/FleetCommand/.fleet/home` (ignored by Git). On a Mac, the default fleet root is `~/Documents/GitHub`. On Windows, it is `W:\Code\Github` if a `FleetCommand` checkout lives there, or `~/Documents/GitHub`, or whatever folder `FLEET_ROOT` names.
- **Older Fleet Home locations (legacy fallback):** If a Fleet Home already exists at `~/Library/Application Support/FleetCommand` (Mac) or `%LOCALAPPDATA%\FleetCommand` (Windows) and no Fleet Home exists inside the repository yet, `fleetctl` keeps reading the old folder until you run `fleetctl fleet move-home`.
- **Override for isolated testing:** Set the `FLEET_HOME` environment variable to point `fleetctl` at any temporary folder. Run `fleetctl fleet home` at any time to see the active path.
- **Herdr Home:** `~/.config/herdr-app` on a Mac and `%USERPROFILE%\.config\herdr-app` on Windows. Override it with `HERDR_APP_HOME` or `--home <dir>`.
- **OS Secret Store:** Secret values stay in Windows Credential Manager on a PC and, on a Mac, in FleetCommand's own keychain file (`~/Library/Application Support/FleetCommand/secrets.keychain-db`, readable only by your user), under the service `fleetctl`. After upgrading a Mac from a build that kept them in the login keychain, run `fleetctl secret migrate` once in Terminal at the Mac. `secrets.json` in the Fleet Home holds metadata only, never secret values.

## Installing FleetCommand

### Choosing an Install Method

Pick the method that fits your setup:

1. **Download (most people; no Bun needed):** Run `scripts/install.sh` (or `scripts/new-machine.sh --download`, which runs it) on a Mac or `scripts/install.ps1 -Download` on Windows (or `scripts/install.cmd --download` from Command Prompt if security software blocks `irm | iex`; `scripts/new-machine.ps1` forwards to `install.ps1`). Each installer installs Herdr's app and core through Herdr's official installers, missing base tools, `fleetctl` and the FleetView UI (checked against the release's `SHA256SUMS`), and the agent programs (`claude`, `codex`, `opencode`, `agy`), ending with a sign-in checklist without signing in or storing keys. Pass `--dry-run` (`-DryRun`) to preview every step without changing anything. Releases carry macOS (Apple silicon), Windows (x64) and Linux (x64 and arm64) archives (Linux from 0.10.2; `install.sh` downloads the Linux one for the machine's `uname -m`); what each release changed is in `CHANGELOG.md`.
2. **Setup script with a clone (for contributors):** Run `scripts/install.sh --clone` or `scripts/install.ps1 -Clone`. The script installs missing tools and Bun, clones FleetCommand, builds the binary, and installs the FleetView UI.
3. **Manual build from source (recommended if you pull updates with Git):** Clone the repository, run `bun install`, build with `bun run release`, place the binary on your `PATH`, and run `fleetctl install ui`.
4. **Prebuilt release folder (no Bun required on the target machine):** Copy the release binary for your operating system together with the `layouts/`, `mods/`, `themes/`, and `assets/` folders from `dist/`, add the binary to your `PATH`, and run `fleetctl install ui`.

The setup scripts are safe to run more than once because each step skips tools that are already installed. Run without an option, a script keeps a FleetCommand clone it finds; otherwise it downloads the release when one is published and clones and builds when none is.

### On a Mac

These steps target Apple Silicon Macs (`macos-arm64`) using `zsh` in Terminal. On an Intel Mac, put `macos-x64` wherever a file name says `macos-arm64`.

#### Option 1: Download a Release (Mac)

1. Save copies of `scripts/new-machine.sh` and `scripts/install.sh` from the repository page into one folder, and open **Terminal** there as the user who will run your agents.
2. Run it with `--download`:

   ```zsh
   zsh new-machine.sh --download
   ```

   It installs Homebrew, the GitHub command line and Node 26, turns on Remote Login and signs you in to GitHub. Then it runs `install.sh`, the installer for the whole suite, which does the rest in this order:
   - **Herdr app** and **Herdr core**, through Herdr's own installers (`https://releases.herdr.dev/app/install.sh` and `.../core/install.sh`); each is skipped when it is already there.
   - **Git**, when missing (Apple's Command Line Tools; finish the install window and run the script again).
   - **`fleetctl` and FleetView.** It finds the newest release (`gh release list`), downloads `fleetctl-macos-arm64.tar.gz` and `SHA256SUMS` (`gh release download`), and stops without installing anything if the archive does not match its checksum. It unpacks the release into `~/.local/share/fleetcommand/release` and runs the release's own `fleetctl-macos-arm64 upgrade --to ~/.local/bin/fleetctl`, which places `fleetctl` and installs the FleetView UI. On an Intel Mac it downloads `fleetctl-macos-x64.tar.gz` instead; with a release that has no Intel archive (0.10.2 and earlier) it clones and builds (Option 2).
   - **The agent programs** Claude Code, Codex, OpenCode and Antigravity, each with its own installer and each skipped when already there.
   - **A checklist** of what is left to sign in to. The installer never signs in for you and never reads or stores a key.
3. Work through the checklist: open Herdr once, then run `claude` (and `codex` and `agy` if you use them) once and complete sign-in.

`install.sh` also runs on its own, on a Mac where the GitHub command line is already signed in: `sh install.sh [--download | --clone]`. With neither option it keeps a clone it finds, downloads the release when one is published, and clones and builds when none is. `sh install.sh --dry-run` prints every step, with each command it would run, and changes nothing. A step that fails stops the install with a `STOPPED at step ...` line and a `What to do:` line; fix that and run it again.

To install the download by hand instead: from the Releases page, download `fleetctl-macos-arm64.tar.gz` and `SHA256SUMS` into one folder, then:

```zsh
grep -F "  fleetctl-macos-arm64.tar.gz" SHA256SUMS | shasum -a 256 -c -
mkdir -p ~/fleetctl-release ~/.local/bin
tar -xzf fleetctl-macos-arm64.tar.gz -C ~/fleetctl-release
~/fleetctl-release/fleetctl-macos-arm64 upgrade --to ~/.local/bin/fleetctl
```

##### If macOS Stops a Browser-Downloaded `fleetctl` (Gatekeeper)

The Mac release is ad hoc signed: it is not signed with an Apple Developer ID and not notarized (decision D24). Gatekeeper checks a program only when it carries the `com.apple.quarantine` mark, which a browser (Safari, Chrome) sets on what it downloads. `curl` and `gh release download` set no mark, so the setup script's download, which uses `gh release download`, runs without a prompt.

If you downloaded the archive with a browser, the first run of `fleetctl-macos-arm64` (or of the `fleetctl` it placed) may be stopped with a message that macOS cannot verify it is free of malware, or may wait with no output. Use one of these, once:

- **Open Anyway.** Open **System Settings > Privacy & Security**, scroll to **Security**, click **Open Anyway** next to the blocked `fleetctl`, and confirm when the message appears again. macOS keeps it as an exception.
- **Remove the mark in Terminal.** Remove it from the archive before you unpack it, or from the unpacked program and the placed `fleetctl`:

  ```zsh
  xattr -d com.apple.quarantine fleetctl-macos-arm64.tar.gz
  xattr -d com.apple.quarantine ~/fleetctl-release/fleetctl-macos-arm64 ~/.local/bin/fleetctl
  ```

  `xattr` says `No such xattr` for a file with no mark; that is fine.

Because the signature is ad hoc, the keychain knows `fleetctl` only by its code hash, so it may ask for your password after each release upgrade; answer **Always Allow**. `fleetctl doctor` names the ad hoc signature and says the same. To stop the prompts for good, install from a clone ([Option 2](#option-2-automated-setup-script-with-a-clone-mac)): `bun run upgrade` then signs `fleetctl` on your Mac with a local certificate, and one Always Allow lasts.

#### Option 2: Automated Setup Script with a Clone (Mac)

1. Open **Terminal** as the user who will run your agents.
2. Run the Mac setup script from your copy of the repository (or copies of `scripts/new-machine.sh` and `scripts/install.sh` in one folder) with `--clone`:

   ```zsh
   zsh scripts/new-machine.sh --clone
   ```

   **What the script does, in order:**
   - Checks for Xcode Command Line Tools (`xcode-select -p`) and Homebrew (`brew`). If Command Line Tools are not installed yet, macOS opens the installer dialog; finish it and run the script again.
   - Installs `gh` and `node` (Node 26 via Homebrew).
   - Turns on **Remote Login (SSH)** so your other machines can connect (`sudo systemsetup -setremotelogin on`; asks for your Mac password once).
   - Signs you in to GitHub with `gh auth login --web --git-protocol https` and runs `gh auth setup-git`.
   - Runs `install.sh --clone`, which installs Herdr's app and core when missing (`~/Applications/Herdr.app`, `/Applications/Herdr.app`, `/Applications/FleetCommand.app` or `herdr-app` on `PATH` counts as installed), installs `bun` when missing (`https://bun.sh/install`), clones or updates FleetCommand in `~/Documents/GitHub/FleetCommand`, runs `bun install`, runs `bun run upgrade`, prints `fleetctl --version`, installs Claude Code, Codex, OpenCode and Antigravity when missing, and prints the sign-in checklist.
3. Work through the checklist: open Herdr once, then run `claude` once in Terminal and complete sign-in.

#### Option 3: Manual Install from Source (Mac)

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

#### Option 4: Install from a Prebuilt Release Folder (Mac)

If another machine already ran `bun run release`, you do not need Bun on this Mac:

1. Copy `dist/fleetctl-macos-arm64` together with `dist/layouts/`, `dist/mods/`, `dist/themes/`, and `dist/assets/` into one folder on the Mac (for example `~/fleetctl-release/`).
2. Place the binary on your `PATH` and mark it executable:

   ```zsh
   mkdir -p ~/.local/bin
   cp ~/fleetctl-release/fleetctl-macos-arm64 ~/.local/bin/fleetctl
   chmod +x ~/.local/bin/fleetctl
   ```

3. Run `fleetctl install ui --ui-dir ~/fleetctl-release` in step 3 of the next section so `fleetctl` finds the UI folders.

#### Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)

1. Check that `fleetctl` resolves to FleetCommand and that no unrelated `fleetctl` sits ahead of it on `PATH`:

   ```zsh
   which -a fleetctl
   fleetctl --version
   ```

   You should see one version line such as `0.10.2 (abc1234 2026-12-16)`.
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
   - On macOS, `fleetctl` updates the Herdr app bundle's `.icns` icon and display name to **FleetCommand**. It backs up the originals in `<fleet home>/insignia/backups/` and re-signs the bundle ad hoc. If Herdr is open, `fleetctl` does not close it; a small background helper waits until you quit Herdr and applies the change for the next launch.
   - `fleetctl` installs or checks REA (`rea-agents@6.5.0`) and any missing free analysis tools, and checks whether a local oMLX provider answers.
4. Switch the Herdr window to the **fleet-view** layout by pressing `Ctrl+Shift+L` and choosing `fleet-view`, or by running:

   ```zsh
   herdr-app do layout.switch --name fleet-view
   ```

   You should now see the FleetCommand sidebar, activity bar, and main workspace inside the Herdr window.

![FleetView Dashboard running on macOS with active agents and two connected machines](img/mac-fleetview-dashboard.png)

*FleetView Dashboard on a Mac after running `fleetctl install ui` and switching to the `fleet-view` layout.*

5. **(Optional) Install `hp` compatibility shims:** If you have scripts or agents that still call HyperView's `hp` command, install the shims beside `fleetctl`:

   ```zsh
   fleetctl hp install
   ```

   This writes `hp` (for `zsh` and Bash) and `hp.cmd` into `fleetctl`'s folder (pass `--dir <folder>` to pick another folder on `PATH`).

### On Windows (PC)

These steps target 64-bit Windows (`windows-x64`) using **PowerShell 7** (`pwsh`) or **Git Bash**. On Windows on ARM, put `windows-arm64` wherever a file name says `windows-x64`; the installer picks it by itself, and uses the x64 build with a release that has no ARM archive (0.10.2 and earlier). Every `bun run` and `fleetctl` command in this manual runs the same in both shells.

#### Windows on ARM

Tested on Windows 11 Pro ARM64 in a virtual machine, not yet on a real device. Run the installer as usual, in an elevated PowerShell; there is nothing to prepare. `fleetctl` runs natively. Herdr has no ARM build for Windows, so on ARM `install.ps1` also:

- installs the x64 Visual C++ runtime with winget (`Microsoft.VCRedist.2015+.x64`, skipped when present), which the Herdr app needs;
- runs Herdr's app and core installers with `PROCESSOR_ARCHITECTURE` set to `AMD64`, for those two installers only. They install the x64 build, which Windows runs under its emulation.

Every winget call the installer makes, on any PC, names the `winget` source (`--source winget`). A new Windows 11 24H2 can fail on its Microsoft Store source with `0x8a15005e : The server certificate did not match any of the expected values`; the installer never asks that source, so you do not need to remove it. Add `--source winget` to any winget command you type by hand there.

#### Windows Paths and Shell Conventions

| Program or folder | Typical Windows location |
| --- | --- |
| Herdr window (`herdr-app.exe`) | `%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe` |
| `herdr-core` (`hc.exe`) | `%LOCALAPPDATA%\Programs\herdr-core\hc.exe` |
| Git for Windows | `C:\Program Files\Git\cmd\git.exe` |
| PowerShell 7 (`pwsh`) | On `PATH` |
| Bun (only to build from source) | `%USERPROFILE%\.bun\bin\bun.exe` |
| OpenSSH client (to reach a Mac) | `C:\Windows\System32\OpenSSH\ssh.exe` (Windows built-in) |
| Installed `fleetctl.exe` | `%USERPROFILE%\bin\fleetctl.exe` or `%LOCALAPPDATA%\Programs\fleetctl\fleetctl.exe` |
| Fleet root (repositories folder) | `W:\Code\Github` (checked before `~/Documents/GitHub`; override with `$env:FLEET_ROOT`) |
| Fleet Home | `W:\Code\Github\FleetCommand\.fleet\home` (First Mate folder: `...\home\first-mate`; override with `$env:FLEET_HOME`) |
| Herdr Home | `%USERPROFILE%\.config\herdr-app` (override with `$env:HERDR_APP_HOME` or `--home <dir>`) |

> **PowerShell environment variable syntax:** In PowerShell, set environment variables with `$env:FLEET_HOME = 'D:\scratch\fleet'` on its own line rather than prefixing a command (`FLEET_HOME=... fleetctl ...`). For contributors, installing the repository pre-commit hook uses the same command as on a Mac: `git config core.hooksPath .githooks`.

#### Option 1: Download a Release (Windows)

1. Open **PowerShell** (or **PowerShell as Administrator** if you also want the script to switch on OpenSSH Server) as the user who will run your agents.
2. Run `scripts\install.ps1` with `-Download` (or pass `--dry-run` first to preview every step without changing anything; `scripts\new-machine.ps1` forwards to the same script):

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Download
   ```

   If endpoint security blocks PowerShell `irm | iex`, run the Command Prompt fallback instead:

   ```cmd
   scripts\install.cmd --download
   ```

   It installs Herdr's app and core via Herdr's official Windows installers (`releases.herdr.dev`, skipped when already installed), installs missing base tools (`git`, `gh`, `node`) without Bun, finds the newest release (`gh release list`), downloads `fleetctl-windows-x64.zip` and `SHA256SUMS` (`gh release download`), and stops without installing anything if the archive does not match its checksum. It unpacks the release into `%LOCALAPPDATA%\Programs\fleetctl-release` and runs the release's own `fleetctl-windows-x64.exe upgrade --to "%LOCALAPPDATA%\Programs\fleetctl\fleetctl.exe"`, which places `fleetctl.exe`, adds its folder to your User `PATH` and installs the FleetView UI. It then installs missing agent programs (`claude`, `codex`, `opencode`, `agy`) and switches on the SSH server when elevated. Run with no mode flag, it automatically uses the latest published release when one exists and falls back to cloning and building with Bun otherwise.
3. The installer never signs in or stores keys. When it finishes, follow the printed sign-in checklist (`gh`, `claude`, `codex`, `opencode`, `agy`) in a new terminal window.

To install the download by hand instead: from the Releases page, download `fleetctl-windows-x64.zip` and `SHA256SUMS` into one folder, compare `(Get-FileHash fleetctl-windows-x64.zip).Hash` with the archive's line in `SHA256SUMS`, then:

```powershell
Expand-Archive fleetctl-windows-x64.zip -DestinationPath $HOME\fleetctl-release
New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\Programs\fleetctl" | Out-Null
& "$HOME\fleetctl-release\fleetctl-windows-x64.exe" upgrade --to "$env:LOCALAPPDATA\Programs\fleetctl\fleetctl.exe"
```

#### Option 2: Automated Setup Script with a Clone (Windows)

1. Open **PowerShell as Administrator** (right-click PowerShell and choose **Run as administrator**) as the user who will run your agents. Administrator rights are needed only so the script can install and start the Windows OpenSSH Server (`sshd`); without elevation the rest of the install still completes.
2. Run the Windows installer with `-Clone` (or `scripts\install.cmd --clone` from Command Prompt):

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Clone
   ```

   **What the script does, in order:**
   - Installs **Herdr app** (`https://releases.herdr.dev/app/install.ps1`) and **herdr-core** (`https://releases.herdr.dev/core/install.ps1`) when not already present.
   - Uses `winget` to install Git (`Git.Git`), GitHub CLI (`GitHub.cli`), Node.js (`OpenJS.NodeJS`), and Bun (`Oven-sh.Bun`), skipping anything already installed and refreshing `Path`.
   - Clones or updates FleetCommand into `$HOME\Code\FleetCommand`, runs `bun install`, runs `bun run upgrade`, and prints `fleetctl --version`.
   - Installs missing agent programs: Claude Code (`https://claude.ai/install.ps1`), OpenAI Codex (`@openai/codex`), OpenCode (`opencode-ai`), and Antigravity (`https://antigravity.google/cli/install.ps1`).
   - Installs and starts the **OpenSSH Server (`sshd`)** service set to start automatically, and opens port 22 in the firewall when no rule allows it (skipped with a notice if PowerShell is not elevated). It tries `Add-WindowsCapability` first, then `dism.exe`, then `winget install --id Microsoft.OpenSSH.Preview --source winget`. If all three fail, it prints the error and the command to run by hand, lists the step as `FAILED` in the closing **Summary**, and finishes every other step.
   - Prints a closing sign-in checklist without signing in or storing any keys.
3. When the script finishes, open a new terminal window and complete the sign-ins you need (`gh auth login`, `claude`, `codex`, `opencode`, `agy`).

#### Option 3: Manual Install from Source (Windows)

1. Install Git, GitHub CLI, Node.js, Bun, and Claude Code in PowerShell:

   ```powershell
   winget install --id Git.Git -e --source winget --accept-source-agreements --accept-package-agreements
   winget install --id GitHub.cli -e --source winget --accept-source-agreements --accept-package-agreements
   winget install --id OpenJS.NodeJS -e --source winget --accept-source-agreements --accept-package-agreements
   winget install --id Oven-sh.Bun -e --source winget --accept-source-agreements --accept-package-agreements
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

#### Option 4: Install from a Prebuilt Release Folder (Windows)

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

   You should see one path ending in `fleetctl.exe` and a version line such as `0.10.2 (abc1234 2026-12-16)`.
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
   - Layouts (`fleet-view`, `fleet-view-lcars`), the `fleet-view` mod, themes, and keybindings are installed into `%USERPROFILE%\.config\herdr-app\`, and `herdr-app check` passes. Two `WARN` lines from `herdr-app check` (noting that the mod runs `fleetctl` for real and leaves a few timers unsettled) are normal.
   - `fleetctl: the screens run <path>\fleetctl.exe` confirms which binary FleetView calls.
   - `fleetctl` replaces the icon inside `herdr-app.exe` (window, taskbar, Alt-Tab) with the Starfleet insignia and backs up the original once in `<fleet home>\insignia\backups\`. It also renames Start-menu and desktop shortcuts to **FleetCommand** and sets their icon to the insignia. If Herdr is open, shortcuts update right away while a detached helper waits to swap the `herdr-app.exe` icon once you close Herdr. Set `$env:FLEETCTL_NO_ICON = '1'` to skip the icon step.
   - `fleetctl` installs or checks REA (`rea-agents@6.5.0`) and free analysis tools (JDK and JADX via `winget`, Frida via `pip`). `winget` has no Ghidra package (download Ghidra from `https://ghidra-sre.org` and put `ghidraRun` on `PATH` if you need it), and if a `winget` install such as `Skylot.jadx` fails, the rest of the FleetCommand install still completes.
   - If a free oMLX provider answers on a connected Mac through `herdr-core`, `fleetctl` sets it up and prints `omlx provider: omlx answers on <host>`.

![Running fleetctl install ui and herdr-app check on Windows in PowerShell](img/pc-install-ui.png)

*Installing the FleetView UI and running `herdr-app check` in PowerShell on Windows.*

4. Switch the Herdr window to **fleet-view** with `Ctrl+Shift+L` -> `fleet-view`, or run:

   ```powershell
   herdr-app do layout.switch --name fleet-view
   ```

![FleetView Dashboard running on Windows with active agents and two connected machines](../user/img/pc-dashboard.png)

*FleetView Dashboard on Windows after installing FleetView and switching to the `fleet-view` layout.*

5. **(Optional) Install `hp` compatibility shims:**

   ```powershell
   fleetctl hp install
   ```

   This writes `hp.cmd` (for PowerShell and `cmd.exe`) and `hp` (for Git Bash) beside `fleetctl.exe`.

## Adding the Second Machine

Each machine (Sector) runs its own fleet so it stays usable when the other machine is asleep or offline. Connecting a second machine over SSH through `herdr-core` lets you view both fleets in one FleetView window and run commands on the paired machine with `fleetctl --fleet <sector>`.

```mermaid
flowchart LR
    M1["Primary Machine (Sector A)<br/>Herdr App + herdr-core + fleetctl"] -- "SSH (hc machine add / sector import)" --> M2["Second Machine (Sector B)<br/>SSH server + herdr-core (hc) + fleetctl"]
    M2 -- "fleetctl --fleet &lt;sector&gt; runs Sector B's own fleetctl" --> R2["Sector B Fleet Home &amp; Spacedocks"]
    M1 --> R1["Sector A Fleet Home &amp; Spacedocks"]
```

### Step 1: Turn On SSH on the Second Machine

Install FleetCommand on the second machine first using [Installing FleetCommand](#installing-fleetcommand), then make sure it accepts SSH connections.

#### On a Mac

1. Turn on **Remote Login** from Terminal (or open **System Settings -> General -> Sharing -> Remote Login** and switch it on):

   ```zsh
   sudo systemsetup -setremotelogin on
   ```

2. Find the Mac's local hostname so the other machine can reach it:

   ```zsh
   scutil --get LocalHostName
   ```

   Use `<user>@<LocalHostName>.local` as the SSH target (or a static IP or Tailscale address).
3. Copy your primary machine's SSH public key into `~/.ssh/authorized_keys` on the Mac so SSH signs in without a password prompt.

#### On Windows (PC)

1. Open **PowerShell as Administrator** and install, enable, and start the Windows OpenSSH Server (`sshd`). The one-line installer does this for you when it runs elevated; by hand, use Windows PowerShell (not PowerShell 7, where the DISM commands can fail with `Class not registered`):

   ```powershell
   dism.exe /Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0
   Set-Service sshd -StartupType Automatic
   Start-Service sshd
   if (-not (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
     New-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -DisplayName 'OpenSSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22
   }
   ```

   If `dism.exe` fails with `0x800f0954` or `0x800f0950`, Windows cannot download Features on Demand (see [Troubleshooting](#troubleshooting)). Install the OpenSSH release from winget instead: `winget install --id Microsoft.OpenSSH.Preview -e --source winget --accept-source-agreements --accept-package-agreements`, then run the last three commands above.

2. Add your other machine's SSH public key:
   - **Standard Windows account:** put the public key in `%USERPROFILE%\.ssh\authorized_keys`.
   - **Administrator Windows account:** Windows OpenSSH ignores `%USERPROFILE%\.ssh\authorized_keys` by default and reads `C:\ProgramData\ssh\administrators_authorized_keys` instead. Put your Mac's public key there and keep permissions restricted to `SYSTEM` and `Administrators`.
3. Confirm the PC's computer name with `$env:COMPUTERNAME` (target `<user>@<COMPUTERNAME>.local` or its IP address).

### Step 2: Connect the Second Machine in `herdr-core`

You have three ways to add the second machine from your primary machine.

**Method 0 — Install and join in one command (`fleetctl sector add`):**

With SSH on (Step 1), this one command installs FleetCommand on the second machine and connects it, from any machine already in the fleet:

```sh
fleetctl sector add <user>@<host> [--name <name>]
```

It reaches the machine over SSH, tells whether it is a Mac, a PC or a Linux machine, sends it the matching one-line installer (`install.sh` for a Mac or Linux, `install.ps1` for a PC, the copy built into this `fleetctl`) and runs it there, then joins it with herdr-core's `machine.add` so it shows in `fleetctl sector ls`. The name defaults to the host part of the target. A target may carry an SSH port, as in `fleet@10.0.0.214:2221`. It refuses, changing nothing, when SSH cannot reach the machine without a password (and says how to turn SSH on and copy your key). On Linux the installer installs missing packages with `sudo`, which cannot ask for a password over this connection: give the account sudo without a password (or connect as root) first; otherwise it says so before it starts, and the installer stops at the first package it cannot install. A machine that already has a working `fleetctl` is only connected: nothing is cloned or installed there, and the command says the version it found. Running it again on a machine already in the fleet reconnects it, never adding it twice; the installer runs again only when `fleetctl` does not work there. An install that stops before FleetCommand works takes away the copy it had started. The installer never signs in for you; sign in on the new machine with the checklist it prints.

**Method A — Add one machine directly (also installs `hc` on the other machine if needed):**

```sh
hc machine add <user>@<host> --install
```

For example, from your PC to a Mac: `hc machine add <user>@<mac-host>.local --install`.

**Method B — Import hosts already defined in `~/.ssh/config`:**

Preview what `fleetctl` will import first, then import:

```sh
fleetctl sector import --dry-run
fleetctl sector import
```

> **Every machine gets the new machine.** After `fleetctl sector add` (or a later `fleetctl sector sync`, which the watcher also runs every five minutes) every other machine in the fleet that can be reached adds the new machine too, by its address, and knows how to reach each machine the new one should see. You do not add it on each machine by hand; one that was off catches up when it is next on. A machine only one computer can reach (a container at `127.0.0.1` on the Mac) is listed on the others as reached through that computer and is commanded through it. A machine added with `hc machine add` or `sector import` is shared the same way at the next sync.

### Step 3: Verify Both Machines Can Talk

Run these checks on your primary machine:

```sh
fleetctl sector here          # shows this machine's fleet name, host, and OS
fleetctl sector ls            # lists connected remote Sectors
fleetctl fleet ls             # checks fleetctl --version on every reachable Sector
fleetctl topology             # shows both fleets, First Mates, Spacedocks, Ships, and agents
```

**What you should see:**

- `fleetctl sector ls` lists every member of the fleet, the same on every machine: this machine (`this machine`), each one this machine reaches (`connected`), and each one reached through another machine (`through <machine>`).
- `fleetctl fleet ls` lists `local` and the remote Sector as `reachable`. Machines on different `fleetctl` releases still command each other; only a different major release (a protocol break) is listed as `(protocol break: not commanded)`. A machine behind the newest release in the fleet is marked `DEGRADED` with why. Upgrading one machine (`bun run upgrade`, `fleetctl upgrade` or a release install) upgrades every other machine and container in the fleet to the same build in the background; `fleetctl fleet ls` shows each one's outcome.

Test a read-only command against the remote fleet:

```sh
fleetctl --fleet <sector> spacedock ls
fleetctl exec --on <sector> -- git --version
```

Pass `--fleet-cwd <remote-repo-path>` whenever a remote `fleetctl` command acts on a repository folder.

#### On a Mac

![Fleet topology on macOS showing both the local Mac fleet and the connected Windows PC fleet](img/mac-fleet-topology.png)

*Fleet topology (`Ctrl+K` -> `Fleet topology`) on a Mac showing both fleets, their First Mates, Spacedocks, and active Commanders.*

![Machines view on macOS showing the local Mac Sector and the connected Windows PC Sector](img/mac-machines-view.png)

*Machines view (`Ctrl+Shift+H`) on a Mac listing both Sectors with live CPU, memory, disk, projects, and agents.*

#### On Windows (PC)

![Fleet topology on Windows showing both the local Windows PC fleet and the connected Mac fleet](../user/img/pc-topology.png)

*Fleet topology (`Ctrl+K` -> `Fleet topology`) on Windows showing both fleets, their First Mates, Spacedocks, and active Commanders.*

![Machines view on Windows showing the local Windows Sector and the connected Mac Sector](../user/img/pc-machine-windows.png)

*Machines view (`Ctrl+Shift+H`) on Windows listing both Sectors with live CPU, memory, disk, projects, and agents.*

### Step 4: Set a Portable Projects Folder and Test Both Machines (Optional)

1. If your repositories live in different paths on Mac and Windows (for example `~/Documents/GitHub` on a Mac and `W:\Code\Github` on Windows), set each machine's projects folder so `fleetctl` displays paths in the same `~/<repo>` form everywhere:

   ```sh
   fleetctl fleet root ~/Documents/GitHub    # on a Mac
   fleetctl fleet root W:\Code\Github        # on Windows (PC)
   ```

   Run `fleetctl fleet root` with no arguments to inspect the current setting, or `fleetctl fleet root --clear` to clear it.
2. To run `bun install && bun run check` on both machines in one command from a FleetCommand checkout, copy `verify-sectors.example.json` to `.verify-sectors.json` (untracked) or pass `--machine` and `--remote-path`:

   ```sh
   bun run verify:sectors --machine <sector> --remote-path <remote-fleetcommand-path>
   ```

   It prints `windows: pass|fail` and `macos: pass|fail` and exits non-zero if either machine fails.

### Removing a Paired Machine

To remove a machine from the fleet without touching any files or terminals on it:

```sh
fleetctl sector rm <machine>
```

It asks for confirmation unless you pass `--yes`. It refuses to remove the local machine. The removal reaches every machine in the fleet, and a machine that was off removes it when it is next on. Use this, not `hc machine rm`: a machine removed from one core alone is added back at the next sync.

To give a machine a new name on every machine: `fleetctl sector rename <machine> <new-name>`.

## Upgrading FleetCommand (`bun run upgrade`)

**Installed from a download?** Run the setup script again with the same option (`zsh new-machine.sh --download` or `sh install.sh` on a Mac, `new-machine.ps1 -Download` on Windows). It fetches the newest release, checks it, and runs that release's `fleetctl upgrade`, which does everything described below except the build. `bun run upgrade` and `fleetctl sync` need a clone.

Use one command from your registered FleetCommand checkout to upgrade `fleetctl`, the FleetView screens, the Starfleet insignia, pinned REA tools, and any stale background watcher together.

```mermaid
flowchart TD
    A["git pull in registered FleetCommand checkout"] --> B["bun run upgrade"]
    B --> C["Verify checkout is the registered copy (refuse stray clones)"]
    C --> D["Compile platform binary into dist/ and copy layouts, mods, themes, assets"]
    D --> E["Run dist/fleetctl upgrade"]
    E --> F["Replace installed fleetctl binary (Windows: rename old to .old, verify User PATH)"]
    F --> G["Run fleetctl install ui (live-reloads FleetView mod in open Herdr)"]
    G --> H["Apply Starfleet insignia, check REA 6.5.0 pin, check oMLX provider"]
    H --> I["Restart stale fleet-watcher and verify fleetctl --version"]
```

**Why `bun run upgrade` refuses stray clones:** `bun run upgrade` checks whether another copy of `FleetCommand` is the registered Spacedock. If you run it inside a duplicate clone, it stops without changing anything and names the registered path (or tells you to run `fleetctl consolidate`).

### On a Mac

1. Open Terminal in your registered FleetCommand checkout (by default `~/Documents/GitHub/FleetCommand`).
2. Pull the latest changes and run the upgrade:

   ```zsh
   cd ~/Documents/GitHub/FleetCommand
   git pull
   bun run upgrade
   ```

3. **What happens during the upgrade:**
   - Builds `dist/fleetctl-macos-arm64` and copies `layouts/`, `mods/`, `themes/`, and `assets/` into `dist/`.
   - Replaces the installed `fleetctl` binary (the one recorded in FleetView's `fleetctl.json` and the one on `PATH`). Pass `-- --to <path>` if no installed binary exists yet (for example `bun run upgrade -- --to ~/.local/bin/fleetctl`).
   - Runs `fleetctl install ui` so FleetView updates in place; Herdr reloads changed mod files automatically without restarting the window.
   - Checks the macOS app bundle icon and name (**FleetCommand**). If Herdr is open, a background waiter applies any needed icon swap once you quit Herdr.
   - Checks REA (`6.5.0`), checks the local oMLX provider, restarts `fleet-watcher` in its existing terminal if it was running an older build, and verifies `fleetctl --version`.
4. **Upgrading from a release folder (without Bun):** Run the new binary directly from the unpacked release folder:

   ```zsh
   ./fleetctl-macos-arm64 upgrade
   ```

Running `bun run upgrade` a second time on the same commit reports everything as up to date and writes nothing.

### On Windows (PC)

1. Open PowerShell in your registered FleetCommand checkout (for example `W:\Code\Github\FleetCommand`).
2. Pull the latest changes and run the upgrade:

   ```powershell
   Set-Location W:\Code\Github\FleetCommand
   git pull
   bun run upgrade
   ```

3. **What happens on Windows:**
   - Builds `dist\fleetctl-windows-x64.exe` with the Starfleet insignia icon embedded and copies `layouts\`, `mods\`, `themes\`, and `assets\` into `dist\`. (Running `bun run fleetctl upgrade` directly from source skips building a binary and upgrades only the FleetView screens so they run that checkout.)
   - Places the new binary over both the `fleetctl.exe` that the installed screens run and the `fleetctl.exe` on `PATH` (commonly `%USERPROFILE%\bin\fleetctl.exe` or `%LOCALAPPDATA%\Programs\fleetctl\fleetctl.exe`). Pass `--to <path>` to target one path instead.
   - Because Windows cannot overwrite a running `.exe`, `fleetctl upgrade` renames the previous `fleetctl.exe` to `fleetctl.exe.old` (or `fleetctl.exe.old-<timestamp>` if `.old` is locked) before moving the new binary into place.
   - Checks whether the installed folder is on your Windows User or Machine `PATH`. If it is missing, `fleetctl` adds it and prints `added <folder> to your Windows user path; new PowerShell windows will find fleetctl`. PowerShell windows that are already open do not see the change until you open a new window.
   - Runs `fleetctl install ui`, updates Start-menu and desktop shortcuts, queues the `herdr-app.exe` icon swap if Herdr is open (`$env:FLEETCTL_NO_ICON = '1'` disables it), checks REA (`6.5.0`), checks the oMLX provider, restarts any stale `fleet-watcher`, and prints `fleetctl --version`.
   - Running the upgrade again on the same build prints `is already this build`, reports the screens as `up to date` and `keys: no changes`, and writes nothing.
4. **Upgrading from a release folder (without Bun):**

   ```powershell
   .\fleetctl-windows-x64.exe upgrade
   ```

   Pass `--to <path>` if you are installing to a new folder for the first time.

![Running fleetctl upgrade on Windows in PowerShell](img/pc-upgrade.png)

*Upgrading `fleetctl` and FleetView in PowerShell on Windows, showing User `PATH` registration, screen checks, and `--version` verification.*

### Keeping Both Machines in Sync

- From either machine, run `fleetctl sync` in the FleetCommand checkout (with `main` checked out and nothing uncommitted). It fetches the other machine's `main` over ssh and origin's `main`, fast-forwards all three to whichever holds the other two, pushes origin, and runs `bun run upgrade` on both machines. When they have moved apart it stops before changing anything and names the pair. `--no-upgrade` skips the upgrade; `--on <machine>` picks the machine when several are connected.
- Or run `git pull` and `bun run upgrade` on **each** machine (Mac and PC) by hand, so both Sectors run the same `fleetctl` release.
- Check both sides with `fleetctl fleet ls`. A machine on an older build shows a banner in the Assimilations and Bugs views ("no `assimilation` command yet").
- When you update Herdr (`hc`), push the same `hc` version to a connected remote machine with:

  ```sh
  hc machine update <sector>
  ```

  Existing terminals on that machine keep running while `hc` restarts.

### Migrating an Older Fleet Home or Consolidating Duplicate Clones

If you installed FleetCommand earlier and your Fleet Home still sits in the legacy user-profile folder (`~/Library/Application Support/FleetCommand` on a Mac or `%LOCALAPPDATA%\FleetCommand` on Windows), move it into `<fleet root>/FleetCommand/.fleet/home` when no Commanders are running:

```sh
fleetctl fleet move-home --dry-run
fleetctl fleet move-home
fleetctl fleet leftovers
```

`fleetctl fleet move-home` stops the old watcher, copies every file with SHA-256 verification, and copies `settings.json` last so the switch is atomic. On Windows, it also copies `C:\fc-work` into `W:\Code\Github\FleetCommand\.fleet\fc-work` when present. It then restarts the watcher in the new folder and deletes nothing. Inspect `fleetctl fleet leftovers` before deleting old folders yourself, and restart the First Mate by closing its terminal and running `fleetctl hq`.

If `fleetctl doctor` or `bun run upgrade` reports a repository is registered outside your projects folder, preview and move the registration with:

```sh
fleetctl consolidate          # dry run: shows what would move
fleetctl consolidate --apply  # copies .fleet/ and points registry at your projects folder
```

## Checking the Install (`fleetctl doctor`)

Run a quick verification sequence after installing or upgrading to confirm every layer of FleetCommand is healthy.

### Quick Health Checklist

| Check | Command | Healthy result |
| --- | --- | --- |
| CLI binary and build | `fleetctl --version` | Prints version and build commit/date, exits `0` |
| Terminal server | `fleetctl hc status` | Prints `herdr-core <version> (...)`, exits `0` |
| Active Fleet Home | `fleetctl fleet home` | Prints your Fleet Home path |
| Registered Spacedocks | `fleetctl spacedock ls` | Lists commissioned repos (no unexpected `(missing)` or stray clones) |
| Charter file | `fleetctl charter check` | Prints `charter ok: ...`, exits `0` |
| Spacedock health | `fleetctl doctor` | Prints `doctor ok: <repo>`, exits `0` (add `--rea` for the REA summary) |
| Background watcher | `fleetctl watch status` | Prints `running pid <pid> since ...` (if started with `fleetctl hq` or `fleetctl watch --terminal`) |

### What `fleetctl doctor` Checks and Fixes

Run `fleetctl doctor [path]` inside any commissioned repository (or pass its path). Add `--fix` to repair everything the Fleet Home mirror can restore, `--json` for machine-readable output, or `--rea` for the REA section.

```sh
fleetctl doctor
fleetctl doctor --fix
fleetctl doctor --json
fleetctl doctor --rea
```

| Check | Reported problem | Repaired by `--fix`? |
| --- | --- | --- |
| **Git version** | `cannot find git on the PATH` or `unsupported git version <v> (fleetctl needs git 2.20 or newer)` | No (install or upgrade Git) |
| **Charter (`.fleet/ops.toml`)** | `missing charter .fleet/ops.toml` or `invalid charter .fleet/ops.toml: <first problem>` | Yes, when a mirror exists in Fleet Home (also recreates `.fleet/` folders) |
| **Git exclude (`/.fleet/`)** | `missing exclude entry /.fleet/ (git clean can remove .fleet/)` | Yes (re-adds `/.fleet/` to git's local `info/exclude`) |
| **Event ledger** | `missing ledger .fleet/ledger/events.jsonl (the fleet home mirror holds N records)` | Yes (restores byte-identical copy from Fleet Home mirror) |
| **Orphan Berths** | `orphan berths: <tasks> (worktree folders gone)` | Yes (runs `git worktree prune`; git branches stay) |
| **Git hooks (`core.hooksPath`)** | `unset core.hooksPath (.githooks/pre-commit never runs)` or `core.hooksPath is "<x>" (not .githooks; ...)`, for a repository that has `.githooks/` | Yes (sets `core.hooksPath` to `.githooks`, so the secrets check runs on every commit) |
| **Not the registered copy** | `this checkout is a stray clone of <name>` or `this checkout is the home of <name>` | No (run `fleetctl consolidate` or work from the registered copy) |
| **Stray clones** | Lists duplicate clones of the registered repository found on disk | No (removing a clone always requires your own action) |

After the repository checks, `fleetctl doctor --rea` also prints an **informational REA section**. Without `--rea` it appears only when the repository's plan holds an Assimilation; `--json` always carries it as the `rea` object:
- Pinned REA version (`6.5.0`) beside the installed `rea --version`.
- Whether `rea mcp doctor` answers (`answers`, `does not answer`, or `not installed`).
- Whether the `mattpocock-skills` Claude plugin has all five REA stage skills (`grill-with-docs`, `to-spec`, `to-tickets`, `implement`, `retro`).
- Presence of each free and paid analysis program (`Ghidra`, `JDK`, `Frida`, `JADX`, `Hopper`, `IDA`, `JEB`).

> **Exit code rule:** `fleetctl doctor` exits `0` when all repository checks pass and `1` when any repository finding remains. Informational REA lines never change the exit code.

Example healthy output of `fleetctl doctor --rea`:

```text
doctor ok: <path-to-repo>
REA: pinned 6.5.0, installed 6.5.0
REA MCP server: answers
REA program Ghidra: missing (free)
REA program JDK (for Ghidra and JADX): missing (free)
REA program Frida: missing (free)
REA program JADX: present (free)
REA program Hopper: missing (paid)
REA program IDA: missing (paid)
REA program JEB: missing (paid)
```

### On a Mac

Run these Mac-specific checks to confirm your `PATH`, Herdr mod, and Keychain integration:

```zsh
which -a fleetctl
fleetctl hc status
herdr-app check ~/.config/herdr-app/mods/fleet-view
fleetctl doctor ~/Documents/GitHub/FleetCommand
fleetctl secret list
```

Open FleetView and switch to the **Tasks** screen (top icon on the left activity bar, or `Ctrl+K` -> `Tasks`). If FleetView finds `fleetctl`, you will see your running agents and registered Spacedock tasks listed cleanly.

![Tasks and agents screen on macOS confirming FleetView reads fleetctl](img/mac-tasks-screen.png)

*Tasks screen (`Ctrl+K` -> `Tasks`) on a Mac confirming FleetView reads `fleetctl` and lists live agents across connected Sectors.*

### On Windows (PC)

Run these Windows-specific checks in PowerShell to confirm `PATH`, Herdr mod, and Windows Credential Manager integration:

```powershell
where.exe fleetctl
fleetctl hc status
herdr-app check "$env:USERPROFILE\.config\herdr-app\mods\fleet-view"
fleetctl doctor W:\Code\Github\FleetCommand
fleetctl secret list
```

Two `WARN` lines during `herdr-app check` (about running `fleetctl` and unsettled reload timers) are normal on Windows. Open FleetView and switch to the **Tasks** screen (`Ctrl+K` -> `Tasks`) to confirm FleetView reads `fleetctl` and lists live agents across both Sectors.

![Tasks and agents screen on Windows confirming FleetView reads fleetctl](../user/img/pc-tasks.png)

*Tasks screen (`Ctrl+K` -> `Tasks`) on Windows confirming FleetView reads `fleetctl` and lists live agents across connected Sectors.*

## Uninstalling FleetCommand

Uninstalling FleetCommand removes the CLI, FleetView UI files, watcher, `.fleet/` silos, and Fleet Home without touching your source code or Git branches. Follow this order so backups and secrets are cleaned up while `fleetctl` is still available.

```mermaid
flowchart TD
    A["Step 1: Stop watcher and tear down live agents (fleetctl watch stop, fleetctl teardown)"] --> B["Step 2: Decommission every Spacedock (fleetctl decommission)"]
    B --> C["Step 3: Close Herdr and restore original icon/name (fleetctl icon restore)"]
    C --> D["Step 4: Remove stored secrets if desired (fleetctl secret remove)"]
    D --> E["Step 5: Remove FleetView files from ~/.config/herdr-app"]
    E --> F["Step 6: Delete fleetctl binary, Fleet Home, and leftovers"]
```

### Step 1: Stop Running Agents and the Watcher

1. Check for running agents and tear down any finished tasks:

   ```sh
   fleetctl agent ls
   fleetctl teardown <task-id>
   ```

   If you have a running First Mate, Orchestrator, Admiral, or Captain, close or stop it (`fleetctl orchestrator stop`, `fleetctl admiral stop <planet>`, `fleetctl captain stop <sprint>`).
2. Stop the background watcher:

   ```sh
   fleetctl watch stop
   ```

### Step 2: Decommission Each Spacedock

List every registered repository and decommission it:

```sh
fleetctl spacedock ls
fleetctl decommission <path-to-repo>
```

`fleetctl decommission` removes each repo's Berths, `.fleet/` folder, `/.fleet/` entry in git's local exclude file, registry entry, and Fleet Home mirror. It leaves all repository files and `fleet/cmd/*` branches intact. It refuses if any Berth has uncommitted changes or unmerged commits unless you pass `--force`.

For any listed Spacedock whose folder was already deleted or moved, remove its stale entry with:

```sh
fleetctl spacedock rm <name-or-path>
```

### Step 3: Restore Herdr's Original Icon, Name, and Shortcuts

1. Close **Herdr** (`herdr-app`) completely so its executable or app bundle is not locked.
2. Restore the backed-up vendor icon, app name, and shortcuts:

   ```sh
   fleetctl icon restore
   ```

   You should see confirmation lines saying the original icon, name, and shortcuts were put back.

### Step 4: Remove Stored Secrets (Optional)

Before deleting `fleetctl`, list any secrets stored under the `fleetctl` OS secret-store service and remove the ones you no longer want:

```sh
fleetctl secret list
fleetctl secret remove <secret-name>
```

### Step 5: Remove FleetView Files from Herdr Home

Delete only the FleetCommand entries inside `~/.config/herdr-app` (leave Herdr's own settings intact if you plan to keep using Herdr):

- `layouts/fleet-view.json` and `layouts/fleet-view-lcars.json`
- `mods/fleet-view/`
- `themes/fleet-view-nightdrive.json` and `themes/lcars-colours.json` (plus `themes/hyper-view-dark.json` and `themes/hyper-view-light.json` only if you do not use HyperView)
- `fleetcommand-ui.json`
- Optionally edit `~/.config/herdr-app/keys.json` to remove the `layout:fleet-view` and `layout:fleet-view-lcars` sections.

### Step 6: Remove `fleetctl`, Fleet Home, and Leftovers

Run `fleetctl fleet home` and `fleetctl fleet leftovers` first so you know every path to delete, then follow your operating system's steps below.

#### On a Mac

1. Remove the `fleetctl` binary and any `hp` shims you installed:

   ```zsh
   rm -f ~/.local/bin/fleetctl ~/.local/bin/hp ~/.local/bin/hp.cmd
   ```

2. Remove FleetView files from Herdr home:

   ```zsh
   rm -rf ~/.config/herdr-app/mods/fleet-view \
     ~/.config/herdr-app/layouts/fleet-view.json \
     ~/.config/herdr-app/layouts/fleet-view-lcars.json \
     ~/.config/herdr-app/themes/fleet-view-nightdrive.json \
     ~/.config/herdr-app/themes/lcars-colours.json \
     ~/.config/herdr-app/fleetcommand-ui.json
   ```

3. Remove the Fleet Home (and legacy Fleet Home if present):

   ```zsh
   rm -rf ~/Documents/GitHub/FleetCommand/.fleet/home
   rm -rf ~/Library/Application\ Support/FleetCommand
   ```

4. *(Optional)* Remove the FleetCommand source checkout (`rm -rf ~/Documents/GitHub/FleetCommand`) and uninstall the global REA package (`npm uninstall -g rea-agents`).

#### On Windows (PC)

1. Inspect any remaining folders outside your repositories folder before removing `fleetctl.exe`:

   ```powershell
   fleetctl fleet home
   fleetctl fleet leftovers
   ```

2. Remove the `fleetctl` binary (in `%USERPROFILE%\bin\` or `%LOCALAPPDATA%\Programs\fleetctl\`), any `fleetctl.exe.old` backups, and any `hp` shims:

   ```powershell
   Remove-Item -Recurse -Force "$env:LOCALAPPDATA\Programs\fleetctl" -ErrorAction SilentlyContinue
   Remove-Item -Force "$env:USERPROFILE\bin\fleetctl.exe*", "$env:USERPROFILE\bin\hp", "$env:USERPROFILE\bin\hp.cmd" -ErrorAction SilentlyContinue
   ```

   Remove the `fleetctl` folder from your Windows User `PATH` under **System Properties -> Environment Variables** (or Windows Settings -> search for **Environment Variables**).
3. Remove FleetView files from `%USERPROFILE%\.config\herdr-app\`:

   ```powershell
   $herdr = "$env:USERPROFILE\.config\herdr-app"
   Remove-Item -Recurse -Force `
     "$herdr\mods\fleet-view", `
     "$herdr\layouts\fleet-view.json", `
     "$herdr\layouts\fleet-view-lcars.json", `
     "$herdr\themes\fleet-view-nightdrive.json", `
     "$herdr\themes\lcars-colours.json", `
     "$herdr\fleetcommand-ui.json" -ErrorAction SilentlyContinue
   ```

4. Remove the Fleet Home and any legacy folders listed by `fleetctl fleet leftovers` (for example `W:\Code\Github\FleetCommand\.fleet\home`, `%LOCALAPPDATA%\FleetCommand`, and `C:\fc-work` if present).
5. *(Optional)* Delete the FleetCommand repository folder and run `npm uninstall -g rea-agents`.

## Troubleshooting

| Symptom or message | Cause | Fix |
| --- | --- | --- |
| macOS says it cannot verify `fleetctl` is free of malware, or `fleetctl` waits with no output on its first run | The release is ad hoc signed and was downloaded with a browser, which set the quarantine mark (decision D24) | Click **Open Anyway** in **System Settings > Privacy & Security**, or run `xattr -d com.apple.quarantine ~/.local/bin/fleetctl`; see [Gatekeeper](#if-macos-stops-a-browser-downloaded-fleetctl-gatekeeper) |
| `fleetctl doctor` says fleetctl `is ad-hoc signed, as every release download is` | A release install keeps the ad hoc signature, so the keychain may ask for your password after each upgrade | Answer **Always Allow**; to upgrade, run `zsh new-machine.sh --download` again; to stop the prompts for good, install from a clone |
| `fleetctl sandbox on` says `Windows has no Berth sandbox yet` | The `FleetCommander` account is not set up on this PC | In PowerShell as administrator, run `fleetctl sandbox setup --apply` once, sign the agent programs in as `FleetCommander`, then run `fleetctl sandbox on` |
| `fleetctl sector add` says the machine `runs Linux; adding a Linux machine is not ready yet` | `sector add` does not join Linux machines yet | Nothing was installed. Add a Mac or a PC this way; Linux waits for its own work |
| `core_not_running` | `herdr-core` is not running (`fleetctl` never starts it automatically) | Open **Herdr** (`herdr-app`) or run `hc server start`, then check `fleetctl hc status` |
| Wrong `fleetctl` runs or command not found | Another `fleetctl` sits ahead on `PATH`, or the install folder is not on `PATH` | Run `which -a fleetctl` (Mac) or `where.exe fleetctl` (Windows); place FleetCommand's binary earlier on `PATH` or run `fleetctl upgrade --to <path>` |
| `fleetctl install ui: no herdr-app program` | `herdr-app` is not on `PATH` or in a standard install location | Install Herdr from `https://herdr.dev`, or set `HERDR_APP_PATH` to the `herdr-app` executable |
| `fleetctl upgrade: ... is a stray clone` | You ran `bun run upgrade` in a duplicate clone rather than the registered Spacedock | Run `bun run upgrade` from the registered path printed in the error, or run `fleetctl consolidate --apply` |
| `DEGRADED: runs fleetctl ..., behind the fleet's ...` in `fleetctl fleet ls` | That machine's upgrade to the fleet's newest build failed or has not finished; the line says why | Fix what the reason names on that machine, then run `fleetctl fleet upgrade-all` on an up-to-date machine (or `bun run upgrade` on the one behind), and re-run `fleetctl fleet ls` |
| `protocol break: not commanded` in `fleetctl fleet ls` | That machine runs another major release of `fleetctl` | Upgrade the older side; until then it is listed but not commanded |
| Starfleet insignia or **FleetCommand** app name did not appear | Herdr was open during `install ui` or `upgrade`, so the swap waited | Quit Herdr completely and reopen it (or run `fleetctl icon apply` after closing Herdr). Set `FLEETCTL_NO_ICON=1` to disable icon swaps |
| The Windows installer's **Summary** says `FAILED: SSH server (OpenSSH Server)` | Every route to OpenSSH Server failed: Features on Demand blocked or unreachable (`0x800f0954`, `0x800f0950`: WSUS or group policy, the Windows Update service off, a metered connection), and winget missing or failing. The rest of the install finished | Read the error above the summary; it names each route and why it failed. Turn on the Windows Update service, leave the metered connection, or ask whoever runs group policy to allow Features on Demand from Windows Update. Then run `dism.exe /Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0` in an elevated Windows PowerShell, or run the installer again |
| `sshd: OpenSSH Server is installed but sshd would not start` | The service exists but Windows refused to start it | Run `Set-Service sshd -StartupType Automatic; Start-Service sshd` in an elevated PowerShell and read its error; `Get-WinEvent -LogName OpenSSH/Operational -MaxEvents 20` shows why |
| Windows SSH rejects key login for an admin user | Windows OpenSSH reads admin keys from `ProgramData`, not `%USERPROFILE%\.ssh` | Place the Mac's public key in `C:\ProgramData\ssh\administrators_authorized_keys` and restart `sshd` |
| REA lines warn about Node version or missing tools in `fleetctl doctor --rea` | Node is missing or not `22.19+`, `24.11+`, or `26+`, or a free tool is absent | Upgrade Node (e.g. `brew upgrade node` on Mac or `winget upgrade OpenJS.NodeJS --source winget` on Windows) and re-run `fleetctl upgrade`. REA warnings do not fail `fleetctl doctor` |

## After Installing: New Screens and Settings

The release of 2026-11-28 adds two activity-bar pages and a Dashboard tile; `bun run upgrade` installs them with the rest of FleetView:

- **Assimilations** (green cube): study programs with REA, then grilling, spec, tickets and an owner-started build. It needs the REA tools listed under [Optional Programs](#optional-programs) on the machine whose program is studied.
- **Bugs** (small craft): report a bug; its fix Task is made at once.
- **Dollars wasted** (Dashboard tile): reads the owner's failure log. Set the fleet setting `failure_log` in the fleet home's `settings.json` to its path.

### On a Mac

- `failure_log` has no default on a Mac; until it is set, the tile says there is no failure log on this machine.

### On Windows (PC)

- `failure_log` defaults to `W:\Code\GitHub\PRMLLMLibrary\wiki\FAILURE-LOG.md`.

### The Berth Sandbox

The Berth sandbox puts an operating-system boundary around each agent's **Berth** (its own copy of the repository). It is off by default, so an agent starts as it always has. It is decision D25. Show or change it in Terminal or PowerShell:

```sh
fleetctl sandbox          # shows on or off
fleetctl sandbox on
fleetctl sandbox off
```

In FleetView, the **Berth sandbox** card in Settings does the same. The choice is saved in the fleet home's `settings.json`.

- **On a Mac** the boundary needs no setup. `fleetctl sandbox on` takes effect for the next dispatch.
- **On Windows (PC)** the boundary is a separate low-rights account named `FleetCommander` (decision D26). Until an administrator has set it up, `fleetctl sandbox on` is refused, and a dispatch with the setting on is refused too; the setting stays off. Open PowerShell as administrator and run `fleetctl sandbox setup --apply` once. Without `--apply` the command only prints the script and changes nothing. Afterwards, sign each agent program in again as `FleetCommander`, then run `fleetctl sandbox on`.

## Next Steps

- Start your first repository and dispatch a Commander: [Quick Start Guide](../quick-start/README.md)
- Tour every screen in FleetView: [User Manual](../user/README.md)
- Step-by-step daily workflows: [How-To Manual](../how-to/README.md)
- Common questions and fixes: [FAQ](../faq/README.md) and [Support Manual](../support/README.md)
- Full operator reference: [Operator Guide](../../operator-guide.md)

## Index

- **Agent harness** (`claude`, `codex`, `agy`, `opencode`) — [Required Programs](#required-programs)
- **Assimilation (REA)** — [After Installing: New Screens and Settings](#after-installing-new-screens-and-settings), [Optional Programs](#optional-programs), [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes)
- **Bugs view** — [After Installing: New Screens and Settings](#after-installing-new-screens-and-settings)
- **Berth sandbox** — [The Berth Sandbox](#the-berth-sandbox)
- **Berth** (isolated git worktree) — [Required Programs](#required-programs), [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes), [Step 2: Decommission Each Spacedock](#step-2-decommission-each-spacedock)
- **Bun** — [Optional Programs](#optional-programs), [On a Mac](#on-a-mac), [On Windows (PC)](#on-windows-pc), [Upgrading FleetCommand (`bun run upgrade`)](#upgrading-fleetcommand-bun-run-upgrade)
- **`bun run release` / `bun run release:verify`** — [Option 3: Manual Install from Source (Mac)](#option-3-manual-install-from-source-mac), [Option 3: Manual Install from Source (Windows)](#option-3-manual-install-from-source-windows)
- **`bun run upgrade`** — [Upgrading FleetCommand (`bun run upgrade`)](#upgrading-fleetcommand-bun-run-upgrade), [On a Mac](#on-a-mac-3), [On Windows (PC)](#on-windows-pc-3)
- **`bun run verify:sectors`** — [Step 4: Set a Portable Projects Folder and Test Both Machines (Optional)](#step-4-set-a-portable-projects-folder-and-test-both-machines-optional)
- **Charter (`.fleet/ops.toml`)** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes)
- **`core.hooksPath`** — [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes)
- **`core_not_running`** — [Troubleshooting](#troubleshooting)
- **First Mate** (fleet supervisor) — [Required Programs](#required-programs), [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Migrating an Older Fleet Home or Consolidating Duplicate Clones](#migrating-an-older-fleet-home-or-consolidating-duplicate-clones)
- **`failure_log`** — [After Installing: New Screens and Settings](#after-installing-new-screens-and-settings)
- **`FLEET_HOME` / `FLEET_ROOT`** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files)
- **Fleet Home** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Migrating an Older Fleet Home or Consolidating Duplicate Clones](#migrating-an-older-fleet-home-or-consolidating-duplicate-clones), [Step 6: Remove `fleetctl`, Fleet Home, and Leftovers](#step-6-remove-fleetctl-fleet-home-and-leftovers)
- **`fleetctl charter check`** — [Quick Health Checklist](#quick-health-checklist)
- **`fleetctl consolidate`** — [Migrating an Older Fleet Home or Consolidating Duplicate Clones](#migrating-an-older-fleet-home-or-consolidating-duplicate-clones), [Troubleshooting](#troubleshooting)
- **`fleetctl decommission`** — [Step 2: Decommission Each Spacedock](#step-2-decommission-each-spacedock)
- **`fleetctl doctor`** — [Checking the Install (`fleetctl doctor`)](#checking-the-install-fleetctl-doctor), [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes)
- **`fleetctl exec --on`** — [Step 3: Verify Both Machines Can Talk](#step-3-verify-both-machines-can-talk)
- **`fleetctl --fleet`** — [Adding the Second Machine](#adding-the-second-machine), [Step 3: Verify Both Machines Can Talk](#step-3-verify-both-machines-can-talk)
- **`fleetctl fleet home`** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Quick Health Checklist](#quick-health-checklist)
- **`fleetctl fleet leftovers`** — [Migrating an Older Fleet Home or Consolidating Duplicate Clones](#migrating-an-older-fleet-home-or-consolidating-duplicate-clones), [On Windows (PC)](#on-windows-pc-5)
- **`fleetctl fleet ls`** — [Step 3: Verify Both Machines Can Talk](#step-3-verify-both-machines-can-talk), [Keeping Both Machines in Sync](#keeping-both-machines-in-sync)
- **`fleetctl fleet move-home`** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Migrating an Older Fleet Home or Consolidating Duplicate Clones](#migrating-an-older-fleet-home-or-consolidating-duplicate-clones)
- **`fleetctl fleet root`** — [Step 4: Set a Portable Projects Folder and Test Both Machines (Optional)](#step-4-set-a-portable-projects-folder-and-test-both-machines-optional)
- **`fleetctl hc status`** — [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-mac), [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Windows)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-windows), [Quick Health Checklist](#quick-health-checklist)
- **`fleetctl hp install`** — [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-mac), [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Windows)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-windows)
- **`fleetctl icon apply` / `fleetctl icon restore`** — [Step 3: Restore Herdr's Original Icon, Name, and Shortcuts](#step-3-restore-herdrs-original-icon-name-and-shortcuts), [Troubleshooting](#troubleshooting)
- **`fleetctl install ui`** — [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-mac), [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Windows)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-windows)
- **`fleetctl secret list` / `fleetctl secret remove`** — [On a Mac](#on-a-mac-4), [On Windows (PC)](#on-windows-pc-4), [Step 4: Remove Stored Secrets (Optional)](#step-4-remove-stored-secrets-optional)
- **`fleetctl sandbox`** — [The Berth Sandbox](#the-berth-sandbox)
- **`fleetctl sector add`** — [Step 2: Connect the Second Machine in `herdr-core`](#step-2-connect-the-second-machine-in-herdr-core)
- **`fleetctl sector here` / `ls` / `import` / `rm`** — [Step 2: Connect the Second Machine in `herdr-core`](#step-2-connect-the-second-machine-in-herdr-core), [Step 3: Verify Both Machines Can Talk](#step-3-verify-both-machines-can-talk), [Removing a Paired Machine](#removing-a-paired-machine)
- **`fleetctl sync`** — [Keeping Both Machines in Sync](#keeping-both-machines-in-sync)
- **`fleetctl spacedock ls` / `rm`** — [Quick Health Checklist](#quick-health-checklist), [Step 2: Decommission Each Spacedock](#step-2-decommission-each-spacedock)
- **`fleetctl topology`** — [Step 3: Verify Both Machines Can Talk](#step-3-verify-both-machines-can-talk)
- **`fleetctl upgrade`** — [Upgrading FleetCommand (`bun run upgrade`)](#upgrading-fleetcommand-bun-run-upgrade), [On a Mac](#on-a-mac-3), [On Windows (PC)](#on-windows-pc-3)
- **`fleetctl watch stop` / `status`** — [Quick Health Checklist](#quick-health-checklist), [Step 1: Stop Running Agents and the Watcher](#step-1-stop-running-agents-and-the-watcher)
- **`FLEETCTL_NO_ICON`** — [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Windows)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-windows), [Troubleshooting](#troubleshooting)
- **FleetView UI** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-mac), [Step 5: Remove FleetView Files from Herdr Home](#step-5-remove-fleetview-files-from-herdr-home)
- **Git (2.20+)** — [Required Programs](#required-programs), [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes)
- **GitHub CLI (`gh`)** — [Optional Programs](#optional-programs)
- **`hc` (`herdr-core`)** — [Required Programs](#required-programs), [Step 2: Connect the Second Machine in `herdr-core`](#step-2-connect-the-second-machine-in-herdr-core), [Keeping Both Machines in Sync](#keeping-both-machines-in-sync)
- **`herdr-app`** — [Required Programs](#required-programs), [On a Mac](#on-a-mac-4), [On Windows (PC)](#on-windows-pc-4)
- **`HERDR_APP_HOME` / `HERDR_APP_PATH`** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Troubleshooting](#troubleshooting)
- **Herdr Home (`~/.config/herdr-app`)** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Step 5: Remove FleetView Files from Herdr Home](#step-5-remove-fleetview-files-from-herdr-home)
- **Keychain (macOS)** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [On a Mac](#on-a-mac-4)
- **Mac setup (`scripts/install.sh`, `scripts/new-machine.sh`)** — [Option 1: Download a Release (Mac)](#option-1-download-a-release-mac), [Option 2: Automated Setup Script with a Clone (Mac)](#option-2-automated-setup-script-with-a-clone-mac)
- **Node.js (22.19+, 24.11+, 26+)** — [Optional Programs](#optional-programs), [Troubleshooting](#troubleshooting)
- **oMLX local provider** — [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-mac), [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Windows)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-windows), [On a Mac](#on-a-mac-3)
- **OpenSSH Server (`sshd`)** — [On Windows (PC)](#on-windows-pc-1), [Troubleshooting](#troubleshooting)
- **Orchestrator** — [Required Programs](#required-programs), [Step 1: Stop Running Agents and the Watcher](#step-1-stop-running-agents-and-the-watcher)
- **PowerShell 7 (`pwsh`)** — [Windows Paths and Shell Conventions](#windows-paths-and-shell-conventions)
- **REA (`rea-agents@6.5.0`)** — [Optional Programs](#optional-programs), [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes)
- **Remote Login (macOS SSH)** — [On a Mac](#on-a-mac-1)
- **Sector** (machine) — [Adding the Second Machine](#adding-the-second-machine)
- **Spacedock** (commissioned repository) — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [Step 2: Decommission Each Spacedock](#step-2-decommission-each-spacedock)
- **Starfleet insignia** — [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Mac)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-mac), [Verify `fleetctl`, Start Herdr, and Install the FleetView UI (Windows)](#verify-fleetctl-start-herdr-and-install-the-fleetview-ui-windows), [Step 3: Restore Herdr's Original Icon, Name, and Shortcuts](#step-3-restore-herdrs-original-icon-name-and-shortcuts)
- **Stray clones** — [Upgrading FleetCommand (`bun run upgrade`)](#upgrading-fleetcommand-bun-run-upgrade), [What `fleetctl doctor` Checks and Fixes](#what-fleetctl-doctor-checks-and-fixes), [Troubleshooting](#troubleshooting)
- **Windows Credential Manager** — [Where FleetCommand Stores Its Files](#where-fleetcommand-stores-its-files), [On Windows (PC)](#on-windows-pc-4)
- **Windows paths and PowerShell syntax** — [Windows Paths and Shell Conventions](#windows-paths-and-shell-conventions)
- **Windows setup (`scripts/new-machine.ps1`)** — [Option 1: Download a Release (Windows)](#option-1-download-a-release-windows), [Option 2: Automated Setup Script with a Clone (Windows)](#option-2-automated-setup-script-with-a-clone-windows)
