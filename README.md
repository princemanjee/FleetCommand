# FleetCommand

FleetCommand runs a fleet of coding agents across your own machines and maps the work to a Starfleet command hierarchy.
You command as **Fleet Admiral**. You talk to one supervisor, the **First Mate**, and it plans the work, starts agents, answers their questions and brings finished work back to you.
Each agent works in its own isolated copy of your repository, on its own branch, and nothing reaches `main` until it is checked and accepted.

It runs on macOS and Windows (Linux is smoke-tested), inside your existing project folders, with one command-line program, `fleetctl`, and one window, **FleetView**.

![The FleetView Dashboard on a Mac](docs/manuals/user/img/mac-dashboard.png)

The original design pitch, from before the build, is kept at [`docs/readme.html`](docs/readme.html).

## Contents

- [The command hierarchy](#the-command-hierarchy)
- [How a task flows](#how-a-task-flows)
- [What you can do today](#what-you-can-do-today)
- [The FleetView window](#the-fleetview-window)
- [Install](#install)
- [Manuals](#manuals)
- [For contributors](#for-contributors)
- [Sources and open-source parts](#sources-and-open-source-parts)

## The command hierarchy

Scattered agents waste tokens because nothing separates planning from doing. FleetCommand gives every level of delivery its own rank, its own scope and its own git boundary.

| Rank (screen name) | Plain word | Holds | Works in |
| --- | --- | --- | --- |
| Fleet Admiral | the owner (you) | everything; accepts finished work | FleetView and the First Mate's chat |
| Orchestrator | top orchestrator | every fleet, through each fleet's First Mate | its own terminal |
| First Mate | supervisor | one machine's fleet: dispatch, review, decisions | `.fleet/home/first-mate` |
| Admiral | epic orchestrator | one **Planet** (epic) | the Planet's brief only |
| Captain | sprint orchestrator | one **Ship** (sprint); every Ship has one | `fleet/ship/sprint-<id>` |
| Commander | agent | one **Task** | its **Berth**: `.fleet/spacedock/cmd-<task>/` on `fleet/cmd/<task>` |
| Fighter | sub agent | one **Target** (work item) | its Commander's Berth |

The build plan has five levels: Planet (epic), Space Station (feature), Ship (sprint), Task and Target. Each machine is a **Sector** and runs its own fleet; a commissioned repository is a **Spacedock**. Every word is defined in [`GLOSSARY.md`](GLOSSARY.md).

```mermaid
flowchart TD
  FA["Fleet Admiral (you)"] --> O[Orchestrator]
  O --> FM1["First Mate: PC fleet"]
  O --> FM2["First Mate: Mac fleet"]
  FM1 --> A["Admiral: Planet"]
  A --> C["Captain: Ship"]
  C --> CO["Commander: Task, in its Berth"]
  CO --> F["Fighter: Target"]
```

### The Spacedock lives inside your repository

`fleetctl commission .` turns an existing repository into a Spacedock. It adds one `.fleet/` folder, excluded from git, and never clones your repository anywhere else.

| Path | What it holds |
| --- | --- |
| `<repo>/` | Your main checkout. It changes only when checked, accepted work merges. |
| `.fleet/ops.toml` | The charter: merge policy, default agent program, check command, model routes, the owner's standing orders |
| `.fleet/ledger/` | The event ledger, the plan, agents' inboxes, bugs |
| `.fleet/ships/sprint-<id>.toml` | Each Ship's bridge log |
| `.fleet/spacedock/cmd-<task>/` | Berths: git worktrees sharing the repository's objects |

## How a task flows

```mermaid
sequenceDiagram
  participant You as Fleet Admiral
  participant FM as First Mate
  participant C as Commander (Berth)
  participant G as git
  You->>FM: the goal, in your words
  FM->>C: fleetctl dispatch TASK (brief)
  C->>G: commit at each step on fleet/cmd/TASK
  C->>FM: fleetctl report ... (pushes the branch)
  C-->>FM: needs-decision (options, recommendation)
  FM-->>You: only what is yours to decide, asked once
  C->>FM: report done
  FM->>G: berth diff, try-it steps, task accept
  FM->>G: ship merge (merge guard, then merge.policy)
```

- **Agents never accept their own work.** Only you or the First Mate do.
- **The First Mate decides and acts** on routine choices and tells you what it decided. It asks you only about something destructive, irreversible, security-sensitive, a credential or spending money, and it asks once. Your standing orders live in the charter's `[owner_orders]`.
- **Work is never lost.** Agents commit at each step, every report pushes the agent's branch to `origin`, and the watcher pushes any branch that differs every 5 minutes.
- **The merge guard** runs the repository's check on the merged tree before any merge, and refuses a branch that quietly changes the checking rules (`biome.json`, `tsconfig.json`, `package.json` scripts, `Makefile`, and the lint and test configs of JavaScript, Python, Go and Rust).

## What you can do today

| Job | Command | Screen |
| --- | --- | --- |
| Plan and dispatch work | `fleetctl task add`, `fleetctl dispatch <task>` | Tasks, Plan, Board |
| Pick the agent program | `--class claude-code \| codex \| antigravity \| opencode \| perplexity` | New task form |
| Run on a local model | `fleetctl dispatch <task> --local` (oMLX through OpenCode) | |
| Answer what waits on you | `fleetctl answer <id>` | Decisions |
| Steer a running agent | `fleetctl inbox send <task> "<text>"` | Chat, Mailbox |
| Review and merge | `fleetctl berth diff`, `task accept`, `ship merge` | Task panel |
| Learn from other programs | `fleetctl assimilation new ...` | Assimilations |
| Report a bug | `fleetctl bug add ...` | Bugs |
| See where things stand | `fleetctl status`, `fleetctl bearings` | Dashboard, Ship's Log |
| See what failures cost | `fleetctl waste` | Dashboard: Dollars wasted |
| Command the other machine | `fleetctl --fleet <machine> <command>` | Topology, Machines |
| Add a Mac or PC to the fleet | `fleetctl sector add <user@host>` | |
| Limit Commanders to their Berths | `fleetctl sandbox on \| off` (off by default) | Settings |
| Wait on both machines | `fleetctl wait --sector all` | |
| Keep both machines in line | `fleetctl sync` | |
| Recover after a restart | `fleetctl recover`, `fleetctl doctor --fix` | |

The owner's provider routes are fixed and enforced by dispatch: oMLX only through OpenCode, Antigravity through its own login, Perplexity in Chrome, never an API key.

**Assimilations.** Name one or more programs (each a *Species*, at a path on a machine), say what to understand and, if you want, what your project should end up doing. Each program gets a *Scan* that studies it with the REA tools and writes findings; you answer rounds of questions (*grilling*), a spec and tickets are written, and nothing is built until you press **Build**.

**Bugs.** A bug you report becomes, at once, a fix Task in the project's Bugs Ship. It closes when that Task is done.

## The FleetView window

FleetView is a mod for the Herdr desktop app. Every page reads its data from `fleetctl`.

| | |
| --- | --- |
| ![The Agent map: every agent as a ship, placed by what it is doing](docs/manuals/user/img/mac-agent-map.png) | ![Decisions waiting on you, by repository](docs/manuals/user/img/mac-decisions.png) |
| **Agent map.** Where a ship sits says what its agent is doing. | **Decisions.** Pick an option or write your own words. |
| ![The Assimilations list](docs/manuals/user/img/pc-assimilations.png) | ![The Bugs view](docs/manuals/user/img/pc-bugs-list.png) |
| **Assimilations** (sample data). Each one's stage, Species and Scans. | **Bugs.** Each bug with its fix Task and that Task's live status. |
| ![The Dollars wasted tile and the Activity chart](docs/manuals/user/img/pc-dollars-wasted.png) | ![Fleet topology: each machine's fleet with its First Mate](docs/manuals/user/img/mac-topology.png) |
| **Dollars wasted** and the **Activity** chart; click a project to see it alone. | **Topology.** Both fleets, each with its own First Mate. |

The PC screenshots use the LCARS frame (`fleet-view-lcars` layout). Every screen is described in the [User Manual](docs/manuals/user/README.md).

## Install

One line installs the whole suite. On a Mac, in Terminal, as the user who will run the agents:

```sh
curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
```

On a PC, in PowerShell:

```powershell
irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex
```

If security software blocks `irm | iex` on the PC, use the Command Prompt line instead:

```cmd
curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd
```

On Linux (Ubuntu or Debian, Fedora or Rocky, Arch), in a terminal, as the user who will run the agents, the Mac's line works too:

```sh
curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh
```

On Linux it first installs, with `sudo` and the system's package manager (`apt-get`, `dnf` or `pacman`), the base tools the other installers need (git, tar, unzip, bash) and the desktop libraries the Herdr app needs. Then it downloads the Linux release for the machine (x64 or arm64, from 0.10.2) and checks it against `SHA256SUMS`; with an older release or `--clone` it clones FleetCommand into `~/Documents/GitHub/FleetCommand` and builds it with Bun. If the Herdr app is still missing before FleetView is installed, it stops and says what to install.

Each installs Herdr's app and core (through Herdr's own installers), Git when missing, `fleetctl` and FleetView, and the agent programs Claude Code, Codex, OpenCode and Antigravity. Bun is installed too when the install builds from a clone. It skips anything already there, so running it again is safe and is how a machine is repaired or brought up to date. It ends with a checklist of what is left to sign in to; it never signs in for you and never stores a key. The same installers are in `scripts/` (`install.sh`, `install.ps1`, `install.cmd`) for a machine that has the repository; each takes `--dry-run`, which prints every step and changes nothing.

`fleetctl sector add` takes a Linux machine too, as it does a Mac or a PC.

### Download

Most people want the download: a ready-built `fleetctl` from the [Releases page](https://github.com/princemanjee/FleetCommand/releases), with no Bun and no build. Releases carry macOS archives (Apple silicon and Intel), Windows archives (x64 and ARM), Linux archives (x64 and arm64, which `install.sh` downloads on Linux) and a `SHA256SUMS` file; the scripts check the archive against it before installing.

On a Mac, in Terminal, as the user who will run the agents, from a copy of `scripts/install.sh`:

```sh
sh install.sh
```

It downloads the newest release when one is published (and clones and builds with Bun when none is, or when the release has no archive for this Mac), installs `fleetctl` in `~/.local/bin` and keeps the unpacked release in `~/.local/share/fleetcommand/release`. `--download` and `--clone` pick one way. While the repository is private, sign in to GitHub first (`gh auth login`), or the installer stops and says so.

`zsh new-machine.sh --download` (with `install.sh` beside it) is the same install for a Mac you set up at the keyboard: it first installs Homebrew, the GitHub command line and Node 26, signs you in to GitHub, and asks for your password once to switch on Remote Login (SSH).

The Mac release is ad hoc signed, not signed by an Apple developer or notarized (decision D24). The script downloads it with `gh release download`, which sets no quarantine mark, so macOS runs it without asking. If you download the archive with a browser instead, macOS marks it, and Gatekeeper stops the first run of `fleetctl` with a message that it cannot check the program for malware. Either open **System Settings > Privacy & Security**, click **Open Anyway** next to `fleetctl` and confirm, or remove the mark in Terminal before you run it:

```sh
xattr -d com.apple.quarantine ~/.local/bin/fleetctl
```

Because the signature is ad hoc, the keychain may ask for your password after each release upgrade; answer **Always Allow**. A clone (below) signs `fleetctl` on your Mac so the answer lasts.

On Windows, in PowerShell (use **Run as administrator** if you also want it to switch on the SSH server; pass `--dry-run` to preview every step without changing anything):

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install.ps1 -Download
```

If security software blocks `irm | iex`, run the Command Prompt fallback instead:

```cmd
scripts\install.cmd --download
```

`install.ps1` installs Herdr's app and core via Herdr's official installers, missing base tools, `fleetctl.exe` in `%LOCALAPPDATA%\Programs\fleetctl` (added to your path) with FleetView, and the agent programs (`claude`, `codex`, `opencode`, `agy`), ending with a sign-in checklist without signing in or storing keys. `scripts\new-machine.ps1` forwards to `scripts\install.ps1`.

### Clone (for contributors)

To change FleetCommand itself, clone and build it with Bun instead: `sh scripts/install.sh --clone` on a Mac (into `~/Documents/GitHub/FleetCommand`) or `scripts\install.ps1 -Clone` on Windows (into `~/Code/FleetCommand`). The installer installs Bun too, then runs `bun install` and `bun run upgrade`. With neither option an installer keeps a clone it finds, downloads the latest published release when one exists, and clones and builds when none is.

### Check it

Then check it, open the window and start the First Mate:

```sh
fleetctl --version
fleetctl doctor
fleetctl hq
```

To add a second Mac or PC, run `fleetctl sector add <user@host>` from a machine already in the fleet. It reaches the new machine over SSH, runs the matching installer there and joins it to the fleet.

To upgrade a download, run the script again with the same option. To upgrade a clone, `git pull` and `bun run upgrade`, or `fleetctl sync` to bring both machines into line at once. What changed in each release is in the [changelog](CHANGELOG.md). The full steps, with the second machine and removal, are in the [Installation Guide](docs/manuals/installation/README.md).

## Manuals

| Manual | Read it when you want to |
| --- | --- |
| [Quick Start Guide](docs/manuals/quick-start/README.md) | Set up one machine and see an agent finish a task |
| [Installation Guide](docs/manuals/installation/README.md) | Install, upgrade or remove FleetCommand on a Mac or a PC |
| [User Manual](docs/manuals/user/README.md) | Learn every FleetView screen |
| [How-To Guide](docs/manuals/how-to/README.md) | Do one job, such as running an Assimilation or merging work |
| [Instructions](docs/manuals/instructions/README.md) | Follow the rules agents and the owner work by |
| [Technical Manual](docs/manuals/technical/README.md) | Understand how the parts fit together |
| [Development Guide](docs/manuals/development/README.md) | Build, test and change FleetCommand itself |
| [FAQ](docs/manuals/faq/README.md) | Find a short answer |
| [Support Guide](docs/manuals/support/README.md) | Fix a problem |

The manuals also build into one searchable website that works offline: `bun run docs:site`, then open `docs/manuals/site/index.html`. The [Operator Guide](docs/operator-guide.md) is the full command reference.

## For contributors

```sh
bun install
git config core.hooksPath .githooks
bun run check
```

`bun run check` runs lint, the format check, the type check, every test and `fleetctl --version`. Nothing runs on GitHub: the check runs on your own machines, and `bun run verify:sectors` runs it on both. Tests that open a real window run only with `FLEET_UI_TESTS=1`. The owner publishes a release from their own machine with `bun run release:publish` (add `--dry-run` to print its steps first). Start with [`docs/development.md`](docs/development.md), [`AGENTS.md`](AGENTS.md) and [`docs/what-not-to-commit.md`](docs/what-not-to-commit.md).

## Sources and open-source parts

- [kunchenguid/firstmate](https://github.com/kunchenguid/firstmate): the agent supervision design FleetCommand grew from.
- Herdr (`herdr-app`, `herdr-core`): the terminal runtime, window and mod system FleetView runs in.
- OmniRoute: the model gateway, here called StarFleet Command, with per-Ship budget shields.
- MemPalace: the local memory, here called Memory Alpha.
- REA (Reverse Engineer Anything): the tools an Assimilation's Scans use.

Carried components and their licences are listed in [`NOTICE`](NOTICE). FleetCommand is MIT-licensed ([`LICENSE`](LICENSE)).
