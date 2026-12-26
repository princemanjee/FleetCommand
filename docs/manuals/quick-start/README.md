# Quick Start Guide

This guide takes one machine from nothing to a finished task. You set the machine up, open FleetView, add a repository, give an agent a task and accept its work. It takes about half an hour, most of it installs.

The steps are the same on a Mac and a PC except where a heading says **On a Mac** or **On Windows (PC)**.

## Contents

- [What FleetCommand does](#what-fleetcommand-does)
- [What you need](#what-you-need)
- [Step 1: Set up the machine](#step-1-set-up-the-machine)
  - [On a Mac](#on-a-mac)
  - [On Windows (PC)](#on-windows-pc)
- [Step 2: Check the install](#step-2-check-the-install)
  - [On a Mac](#on-a-mac-1)
  - [On Windows (PC)](#on-windows-pc-1)
- [Step 3: Open FleetView](#step-3-open-fleetview)
- [Step 4: Start the First Mate](#step-4-start-the-first-mate)
- [Step 5: Commission a repository](#step-5-commission-a-repository)
- [Step 6: Add a task](#step-6-add-a-task)
- [Step 7: Dispatch an agent](#step-7-dispatch-an-agent)
- [Step 8: Watch the work](#step-8-watch-the-work)
  - [On a Mac](#on-a-mac-2)
  - [On Windows (PC)](#on-windows-pc-2)
  - [Task states](#task-states)
- [Step 9: Answer a decision](#step-9-answer-a-decision)
  - [On a Mac](#on-a-mac-3)
  - [On Windows (PC)](#on-windows-pc-3)
  - [Send an agent a message](#send-an-agent-a-message)
- [Step 10: Review, accept and merge](#step-10-review-accept-and-merge)
- [Two more things to try](#two-more-things-to-try)
- [What the words mean](#what-the-words-mean)
- [Where to go next](#where-to-go-next)
- [Index](#index)

## What FleetCommand does

FleetCommand runs AI coding agents for you. Each agent gets one task and works in its own copy of your repository, so it never touches your checkout. You watch the agents in FleetView, answer their questions and accept their work. `fleetctl` is the command-line tool behind it all.

```mermaid
flowchart LR
  You[You: the owner] -->|add a task| Plan[(Plan)]
  Plan -->|fleetctl dispatch| Agent[Commander agent]
  Agent -->|works in| Berth[Berth: its own copy]
  Agent -->|fleetctl report| Ledger[(Ledger)]
  Ledger --> View[FleetView screens]
  View -->|you answer and accept| You
  Berth -->|fleetctl ship merge| Main[main branch]
```

## What you need

| Thing | Why |
| --- | --- |
| A Mac (Apple silicon or Intel) or a Windows PC (x64 or ARM) | FleetCommand runs on both |
| An administrator password | The setup script turns on the SSH server so your other machines can reach this one |
| A GitHub account | The setup script signs in to GitHub with `gh` |
| A Claude account | Agents run in Claude Code (`claude`) |
| Herdr | The desktop app (`herdr-app`) and its terminal core (`hc`) that agents run in. Get it from [herdr.dev](https://herdr.dev) and open it once |
| A git repository with at least one commit | The repository your agents will work on |

## Step 1: Set up the machine

One line installs everything: Herdr's app and core, Git and Bun when missing, `fleetctl` and FleetView, and the agent programs Claude Code, Codex, OpenCode and Antigravity. It skips anything already there, so it is safe to run again. Open the terminal as the user who will run the agents and run the line for your system:

- **Mac** (Terminal):

  ```sh
  curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
  ```

- **PC** (PowerShell):

  ```powershell
  irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex
  ```

- **PC whose security software blocks `irm | iex`** (Command Prompt):

  ```cmd
  curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd
  ```

- **Linux** (Ubuntu or Debian, Fedora or Rocky, Arch; a terminal): the Mac's line. It uses `sudo` and the system's package manager for git and the other base tools and for the Herdr app's desktop libraries, then clones FleetCommand and builds it with Bun (no Linux release is published).

  ```sh
  curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
  ```

The installer never signs in for you and never stores a key; work through the sign-in checklist it prints last. The sections below are the same installers run from a copy of the repository's `scripts/` folder, with the steps they take.

### On a Mac

1. Open **Terminal** as the user who will run the agents, in a folder that holds copies of `scripts/new-machine.sh` and `scripts/install.sh`.
2. Run the setup script:

   ```sh
   zsh new-machine.sh --download
   ```

   It asks for your password once, to switch on Remote Login (SSH). It installs Homebrew first if it is missing.
3. When the script asks, sign in to GitHub in the browser.
4. The script then runs `install.sh`, which installs Herdr's app and core, downloads the newest release, checks it, installs `fleetctl` in `~/.local/bin`, installs Claude Code, Codex, OpenCode and Antigravity, and prints the `fleetctl` version. (With `--clone` instead, it puts FleetCommand in `~/Documents/GitHub/FleetCommand` and builds it with Bun.)
5. Work through the checklist it prints last: open Herdr once, then run `claude` (and any other agent program you use) once and sign in.

On a Mac that already has the GitHub command line signed in, `sh install.sh` alone does the install; `sh install.sh --dry-run` prints every step and changes nothing.

If you downloaded the release archive in a browser instead, macOS may stop `fleetctl` the first time it runs. See [Gatekeeper in the Installation Guide](../installation/README.md#if-macos-stops-a-browser-downloaded-fleetctl-gatekeeper).

FleetCommand keeps its own files (its **fleet home**) in `~/Library/Application Support/FleetCommand`.

### On Windows (PC)

1. Open **PowerShell** (use **Run as administrator** if you also want the installer to switch on OpenSSH Server) as the user who will run the agents.
2. Run the Windows installer (`--dry-run` previews every step without changing anything; `scripts\new-machine.ps1` forwards to the same script):

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\install.ps1
   ```

   If security software blocks `irm | iex`, run the Command Prompt fallback instead:

   ```cmd
   scripts\install.cmd
   ```

   It installs Herdr's app (`%LOCALAPPDATA%\Programs\herdr-app\`) and core (`%LOCALAPPDATA%\Programs\herdr-core\`) via Herdr's official installers, installs missing base tools (`git`, `gh`, `node`) with `winget`, downloads the latest published release into `%LOCALAPPDATA%\Programs\fleetctl` (or installs Bun and builds a clone in `~\Code\FleetCommand` when no release is published yet; pass `-Download` or `-Clone` to choose explicitly), and installs the agent programs (`claude`, `codex`, `opencode`, `agy`). Everything already installed is skipped.
3. The installer never signs in or stores keys. Open a new PowerShell window so it finds `fleetctl` on your path, and follow the printed sign-in checklist (`gh`, `claude`, `codex`, `opencode`, `agy`).

FleetCommand keeps its own files (its **fleet home**) in `%LOCALAPPDATA%\FleetCommand`.

## Step 2: Check the install

On a clone, `bun run upgrade` builds `fleetctl`, puts it on your path and installs the FleetView screens into Herdr (`fleetctl install ui`). On a release install the setup script already did this; to upgrade later, run the same setup script again with the same option. Check that the right `fleetctl` answers, then run `fleetctl doctor`. Its first lines check the machine, one line each: herdr-core found and running (on Linux, also whether it keeps running after you log out; it names `sudo loginctl enable-linger <user>` when it would not), herdr-app found, the installed `fleetctl` and its version, git, each agent program (Ship Class) on your path, and the watcher. Each line says `ok` or what is missing and how to fix it. It exits 1 when FleetCommand cannot run: the core is missing or stopped, Herdr's app is missing, git is missing or older than 2.20, or no agent program is installed at all. One missing agent program is only information. The REA lines appear only with `fleetctl doctor --rea`. It runs from any folder; before you commission a repository it says `not a Spacedock` and points at `fleetctl commission`.

### On a Mac

```sh
which -a fleetctl
fleetctl --version
fleetctl fleet home
fleetctl doctor
```

### On Windows (PC)

```powershell
where.exe fleetctl
fleetctl --version
fleetctl fleet home
fleetctl doctor
```

If the screens are missing from Herdr, run `fleetctl install ui` again. In a release folder, run it from the folder that holds `fleetctl.exe` and its `layouts`, `mods` and `themes` folders: `.\fleetctl.exe install ui`.

To try FleetCommand without touching a real fleet, point it at throwaway folders first, in the same PowerShell window:

```powershell
$env:FLEET_HOME = "$env:TEMP\fleet-try"
$env:HERDR_APP_HOME = "$env:TEMP\herdr-try"
```

`fleetctl --version` prints a version, a commit and a date, for example `0.10.2 (abc1234 2026-12-16)`. `fleetctl hc status` prints the core's version. If it says `core_not_running`, open Herdr, or run `hc server start`.

## Step 3: Open FleetView

FleetView is FleetCommand's layout for the Herdr window. Open Herdr, then switch to it:

```sh
herdr-app do layout.switch --name fleet-view
```

You can also press `Ctrl+Shift+L` in Herdr and pick `fleet-view`. These keys work in FleetView on both systems:

| Keys | What they do |
| --- | --- |
| `Ctrl+K` or `F1` | Open the command palette: type a page name, such as `Tasks` |
| `Ctrl+J` | Jump to the agent that is waiting for you |
| `Ctrl+Shift+D` | Open the Dashboard |
| `Ctrl+/` | Show every shortcut |

## Step 4: Start the First Mate

The **First Mate** is the agent that runs your fleet. It hands out tasks, checks finished work and asks you when it needs a decision. Start it, with the watcher that wakes it when an agent reports:

```sh
fleetctl hq
```

It opens the First Mate's terminal in Herdr. If one is already open, the command just shows it. The **First Mate** button at the top right of FleetView opens the same conversation.

## Step 5: Commission a repository

To **commission** a repository is to register it with FleetCommand. Go to your repository and run:

```sh
fleetctl commission
fleetctl charter check
fleetctl spacedock ls
```

`fleetctl commission` prints what it made:

```text
created .fleet/
created .fleet/ops.toml
created .fleet/ships/
created .fleet/spacedock/
created .fleet/ledger/
created .fleet/palace/
created .fleet/palace/pointer.toml
added /.fleet/ to the repository exclude file
registered spacedock in fleet home registry
mirrored the charter to the fleet home
```

`.fleet/ops.toml` is the **charter**, the repository's settings. `fleetctl charter check` prints `charter ok: .fleet/ops.toml`. Git ignores `.fleet/`, so `git status` stays clean. Running `fleetctl commission` twice changes nothing.

## Step 6: Add a task

```sh
fleetctl task add --title "Add a README" --desc "Write a short README that says what this repository is for."
fleetctl task list
```

The first command prints the new task's id, for example `added P1.SS1.SH1.T1`. A task added with no parent goes into a default sprint, made the first time it is needed. `fleetctl task list` shows it waiting:

```text
P1.SS1.SH1.T1  task  backlog  Add a README
```

## Step 7: Dispatch an agent

To **dispatch** is to start an agent (a **Commander**) on one task:

```sh
fleetctl dispatch P1.SS1.SH1.T1
```

FleetCommand makes the agent its own copy of the repository (its **berth**) in `.fleet/spacedock/cmd-P1.SS1.SH1.T1`, on its own branch. Then it starts the agent in a Herdr terminal with a brief that names the task.

```mermaid
sequenceDiagram
  participant You
  participant fleetctl
  participant Berth as Berth (own copy)
  participant Agent as Commander
  You->>fleetctl: fleetctl dispatch P1.SS1.SH1.T1
  fleetctl->>Berth: make a git worktree on its own branch
  fleetctl->>Agent: start in a Herdr terminal with the brief
  Agent->>Berth: change, commit, run the check
  Agent->>fleetctl: fleetctl report done "what it delivered"
  fleetctl-->>You: the task shows "ready for you"
```

Your own checkout is never touched. Check that with:

```sh
fleetctl agent ls
git status --porcelain
```

`git status --porcelain` prints nothing.

You can also start an agent from FleetView. **Start** on an agent that has a Task runs `fleetctl dispatch` on that Task. An agent with no Task first gets one in the standing **Ad hoc** Ship, titled with your message's first line, and that Task is dispatched.

## Step 8: Watch the work

Open the **Tasks** page: the top icon of FleetView's activity bar, or `Ctrl+K` then `Tasks`. It lists every running agent with its task and state, then every repository's tasks. It reads them again every few seconds.

### On a Mac

![The Tasks page on a Mac: running agents at the top, then each repository's tasks with their state](img/mac-tasks-page.png)

### On Windows (PC)

![The Tasks page on a PC: the same list, with each agent's machine named on the right](../user/img/pc-tasks.png)

### Task states


A task's state is in plain words:

| State | Meaning |
| --- | --- |
| waiting | Not started yet |
| working | An agent is on it |
| waiting on you | The agent asked a question or is blocked |
| ready for you | The agent reported done; you review it |
| accepted | You or the First Mate accepted it |
| done | Finished |

From the command line:

```sh
fleetctl task list
fleetctl status
```

`fleetctl status` says where every task is: its last report, any open decision and the last order.

## Step 9: Answer a decision

When an agent needs your choice, it asks with options and a recommendation. The **Decisions** page lists every open question, grouped by repository. Click **Decide** to answer. A blocked task with no question of its own also has **Open task**. Once decided, the row clears; deciding it again does not make a second decision. A long reason scrolls in its own box, so **Record decision** stays in view.

The First Mate decides routine choices itself and tells you what it decided. It asks you only about something destructive, irreversible, security-sensitive, a credential or spending money, and it asks once.

### On a Mac

![The Decisions page on a Mac: each open question with its recommended answer and its Decide button](img/mac-decisions.png)

### On Windows (PC)

![The Decisions page on a PC: the same questions, grouped by repository](../user/img/pc-decisions.png)

### Send an agent a message


To send an agent a message yourself:

```sh
fleetctl inbox send P1.SS1.SH1.T1 "Keep the README under one page."
```

## Step 10: Review, accept and merge

When the agent reports done, the task shows **ready for you**. An agent never accepts its own work.

1. Look at the work. This prints the branch's commits and its changes against main, and changes nothing:

   ```sh
   fleetctl berth diff P1.SS1.SH1.T1
   ```

2. Accept it, with a few words on why:

   ```sh
   fleetctl task accept P1.SS1.SH1.T1 "README reads well"
   ```

3. Merge it into your default branch:

   ```sh
   fleetctl ship merge P1.SS1.SH1.T1
   ```

   The merge runs your repository's check on the merged result first and refuses a branch that changes the checking rules (`biome.json`, `tsconfig.json`, `package.json` scripts) without the task naming them. A refusal says `nothing was merged` and why.

4. Clean up the agent's terminal and its copy:

   ```sh
   fleetctl teardown P1.SS1.SH1.T1
   ```

The First Mate can accept and merge a task itself once its check passes. You can still accept or reject by hand.

Agents commit at each step, and each report pushes the agent's branch to `origin`, so work in progress is not lost if an agent stops.

## Two more things to try

- **Report a bug.** Open the Bugs page (the small craft on the activity bar) and click **Report a bug**, or run `fleetctl bug add --project <name> --title "<what>" --happens "<what you see>" --should "<what you expect>"`. A fix task is made at once and the First Mate dispatches it.
- **Learn from another program.** Open Assimilations (the green cube) and click **New Assimilation**: name the program and its machine, say what to understand and, if you like, what your project should end up doing. You answer its questions on the Decisions page; nothing is built until you press **Build**.

## What the words mean

FleetView uses Starfleet names. The commands use the same words.

| Plain word | Screen name | Meaning |
| --- | --- | --- |
| owner | Fleet Admiral | You. You accept finished tasks |
| supervisor | First Mate | The agent that runs one machine's fleet |
| agent | Commander | The worker on one task |
| repository | Spacedock | A git repository commissioned for FleetCommand |
| isolated copy | Berth | The git worktree an agent works in |
| machine | Sector | A computer running a fleet and Herdr's core |
| sprint | Ship | A group of tasks in the plan |
| assimilation | Assimilation | Study other programs, then plan and build from what was learned |
| bug | Bug | A fault you report; its fix task is made at once |

The full list is in the repository's `GLOSSARY.md`.

## Where to go next

- [Manuals home](../README.md): every manual, and how to build the searchable site.
- `fleetctl --help`: the main commands.
- `fleetctl recover`: after a restart, checks tasks and says what to run next.

## Index

- **Accept** — [Step 10: Review, accept and merge](#step-10-review-accept-and-merge)
- **Agent** — [What FleetCommand does](#what-fleetcommand-does), [Step 7: Dispatch an agent](#step-7-dispatch-an-agent)
- **berth diff** — [Step 10: Review, accept and merge](#step-10-review-accept-and-merge)
- **Assimilation** — [Two more things to try](#two-more-things-to-try)
- **Berth** — [Step 7: Dispatch an agent](#step-7-dispatch-an-agent), [What the words mean](#what-the-words-mean)
- **Bug** — [Two more things to try](#two-more-things-to-try)
- **Charter** — [Step 5: Commission a repository](#step-5-commission-a-repository)
- **Command palette** — [Step 3: Open FleetView](#step-3-open-fleetview)
- **Commander** — [Step 7: Dispatch an agent](#step-7-dispatch-an-agent), [What the words mean](#what-the-words-mean)
- **Commission** — [Step 5: Commission a repository](#step-5-commission-a-repository)
- **Decision** — [Step 9: Answer a decision](#step-9-answer-a-decision)
- **Decisions page** — [Step 9: Answer a decision](#step-9-answer-a-decision)
- **Dispatch** — [Step 7: Dispatch an agent](#step-7-dispatch-an-agent)
- **First Mate** — [Step 4: Start the First Mate](#step-4-start-the-first-mate), [What the words mean](#what-the-words-mean)
- **Fleet home** — [On a Mac](#on-a-mac), [On Windows (PC)](#on-windows-pc)
- **FLEET_HOME** — [On Windows (PC)](#on-windows-pc-1)
- **FleetView** — [Step 3: Open FleetView](#step-3-open-fleetview)
- **Herdr** — [What you need](#what-you-need), [Step 3: Open FleetView](#step-3-open-fleetview)
- **Inbox** — [Send an agent a message](#send-an-agent-a-message)
- **Merge** — [Step 10: Review, accept and merge](#step-10-review-accept-and-merge)
- **Merge check** — [Step 10: Review, accept and merge](#step-10-review-accept-and-merge)
- **new-machine.ps1** — [On Windows (PC)](#on-windows-pc)
- **new-machine.sh** — [On a Mac](#on-a-mac)
- **Ready for you** — [Step 8: Watch the work](#step-8-watch-the-work), [Step 10: Review, accept and merge](#step-10-review-accept-and-merge)
- **Spacedock** — [Step 5: Commission a repository](#step-5-commission-a-repository), [What the words mean](#what-the-words-mean)
- **Status** — [Step 8: Watch the work](#step-8-watch-the-work)
- **Task states** — [Task states](#task-states)
- **Task** — [Step 6: Add a task](#step-6-add-a-task)
- **Tasks page** — [Step 8: Watch the work](#step-8-watch-the-work)
- **Teardown** — [Step 10: Review, accept and merge](#step-10-review-accept-and-merge)
- **Throwaway fleet** — [On Windows (PC)](#on-windows-pc-1)
- **Upgrade** — [Step 2: Check the install](#step-2-check-the-install)
