# FleetCommand Operator Guide

How the parts behind these steps work (herdr-core, the FleetView mod, the fleet home, ledger, berths, watcher, the chain of command and two machines over ssh) is in the [Technical Manual](manuals/technical/README.md).

This guide covers installing FleetCommand on Windows and macOS, commissioning a repository, daily operations, commanding another Sector's fleet, moving shared services (StarFleet Command and Memory Alpha) between Sectors, and recovering from crashes or deleted state. A fresh user account can follow only this guide to reach a dispatched Commander.

---

## 1. Prerequisites and Install

### Requirements

Install these tools on each Sector (machine) that will run a fleet:

| Tool | Requirement | Check |
| --- | --- | --- |
| Git | 2.20 or newer | `git --version` |
| Herdr (`herdr-app` and `hc`) | Installed, with `hc` on `PATH` | `hc --version` |
| Agent harness | Claude Code (`claude`) or Codex (`codex`), signed in | `claude --version` or `codex --version` |
| `fleetctl` | Release binary or source checkout with Bun | `fleetctl --version` |

### Install `fleetctl`

**Option A — Release binary (no Bun or Node required on the target machine):**

1. Copy the release artifact for your system together with the `layouts/`, `mods/`, and `themes/` folders that sit beside it in `dist/`:
   - **Windows x64:** `dist/fleetctl-windows-x64.exe` → rename to `fleetctl.exe` in a folder on `PATH` (for example `%LOCALAPPDATA%\Programs\fleetctl\`).
   - **Windows on ARM:** the same with `dist/fleetctl-windows-arm64.exe`.
   - **Intel Mac:** as below with `dist/fleetctl-macos-x64`.
   - **macOS arm64:** `dist/fleetctl-macos-arm64` → rename to `fleetctl` in a folder on `PATH` (for example `~/.local/bin/`) and mark executable (`chmod +x ~/.local/bin/fleetctl`).
2. Keep `layouts/`, `mods/`, and `themes/` in the same folder as the binary so `fleetctl install ui` finds them automatically (or pass `--ui-dir <dir>`).

**Option B — Build from source (requires Bun):**

```sh
bun install
bun run release && bun run release:verify
```

To run directly from a source checkout without compiling, substitute `bun run fleetctl` wherever this guide writes `fleetctl`.

**Option C — One-line installer (the whole suite):**

- On a Mac, in Terminal: `curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh`.
- On a PC, in PowerShell: `irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex`. Where security software blocks that, use `curl.exe -fsSLo install.cmd https://cv.princerehman.com/FleetCommand/install.cmd && install.cmd && del install.cmd` in Command Prompt.

The installer installs Herdr, `fleetctl`, FleetView and the agent programs, and ends with a checklist of what to sign in to. It never signs in for you and never stores a key. Pass `--download` (or `-Download` on a PC) to install the published release without Bun, or `--clone` (`-Clone`) to build from a clone. Pass `--dry-run` (or `-DryRun`) to print every step and change nothing. Run it again to repair the machine or bring it up to date. The Mac installer needs Apple silicon for `--download`.

**Gatekeeper on a Mac (download with a browser).** The release `fleetctl` is ad hoc signed, not notarized (decision D24). The installer downloads it with `gh` or `curl` from a terminal, which macOS does not mark, so it runs without a prompt. A `fleetctl` you download in a browser is marked, and macOS stops its first run. Either open **System Settings > Privacy & Security**, click **Open Anyway** next to `fleetctl` and confirm, or remove the mark in Terminal before you run it:

```sh
xattr -d com.apple.quarantine ~/.local/bin/fleetctl
```

**Linux.** `fleetctl` runs on Linux (it is smoke-tested with `bun run smoke:linux`). Linux has the one-line installer (`install.sh`, above), which from release 0.10.2 downloads the Linux build for x64 or arm64 and otherwise clones and builds with Bun (Option B). `fleetctl sector add` refuses a Linux machine for now.

### Verify `fleetctl` on `PATH`

Confirm `fleetctl` resolves to FleetCommand and that no unrelated `fleetctl` precedes it on `PATH`:

- **Windows (PowerShell):**
  ```powershell
  where.exe fleetctl
  fleetctl --version
  ```
- **macOS (zsh):**
  ```sh
  which -a fleetctl
  fleetctl --version
  ```

### Check the machine with `fleetctl doctor`

`fleetctl doctor` prints the machine's essentials first, from any folder: herdr-core (and, on Linux, whether it outlives the login that started it), herdr-app, the installed `fleetctl` and its version, git, each Ship Class program on `PATH`, the watcher and where secret values are kept. Inside a Spacedock it then checks the repository. Its exit code is 1 only when FleetCommand cannot run: a missing herdr-core or herdr-app, a git too old to use, or no Ship Class program at all. A missing optional Ship Class program is reported as information and does not fail the run.

- It reports a Herdr window that is not on a FleetCommand layout, and one line per fleet member: same build, different build (`fleetctl` commit, FleetView files other than the type files Herdr rewrites, or no FleetView installed there), or not checked and why. Containers on this machine and members reached only through another machine are left out. These lines never change the exit code.
- `fleetctl doctor --rea` adds the REA (Reverse Engineer Anything) lines. They also appear by themselves when the plan holds an Assimilation, and `--json` always includes them. REA never changes the exit code.
- On a Linux machine where herdr-core does not outlive the login, doctor names `loginctl enable-linger` as the fix.
- On a release install, doctor tells you to run the download script to upgrade, not `bun run upgrade`, which needs a source checkout.
- It warns when the repository's GitHub Pages source is not the `gh-pages` branch.

### Where FleetCommand stores its state (Fleet Home)

Each Sector is its own fleet (decision D17) with a per-user fleet home:

| Platform | Default Fleet Home |
| --- | --- |
| Windows | `%LOCALAPPDATA%\FleetCommand` (fallback `~/AppData/Local/FleetCommand`) |
| macOS | `~/Library/Application Support/FleetCommand` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/fleetcommand` |

Set `FLEET_HOME` to override this location on any platform (useful for isolated tests or a clean onboarding check). Confirm the active path at any time with:

```sh
fleetctl fleet home
```

### Start Herdr and check `herdr-core`

`fleetctl` never starts or stops `herdr-core`. Open `herdr-app` (which starts `herdr-core` automatically) or start the core directly:

```sh
hc server start
fleetctl hc status
```

`fleetctl hc status` prints the running core's version and exits `0`. If no core is running, it exits `1` with `core_not_running`.

### Install the FleetView UI layout and mods

Install the packaged `fleet-view` layout, mod, themes (`hyper-view-dark`, `hyper-view-light`), and keybindings into the Herdr home (`~/.config/herdr-app`, overridable via `HERDR_APP_HOME` or `--home`):

```sh
fleetctl install ui
```

- Running it again upgrades FleetCommand's own copies: the `fleet-view` mod, and every layout and theme still as an earlier `fleetctl install ui` left it (recorded in `fleetcommand-ui.json` in the Herdr home). Only files whose content changed are written. Anything else under a name the package also uses (for example HyperView's `hyper-view-dark` and `hyper-view-light` themes, or a layout you edited) is kept untouched unless you pass `--force`, which replaces all of them.
- Missing keybindings are added to `keys.json`; conflicting bindings prompt before replacing (or replace automatically with `--force`).
- `fleetctl install ui` automatically runs `herdr-app check` on the installed mod and exits non-zero if `herdr-app` is missing or the check fails. (Set `HERDR_APP_PATH` if `herdr-app` is installed in a non-standard path.)
- `fleetctl install ui` (and `fleetctl upgrade`) switches an open Herdr window to `fleet-view` when it shows a layout that is not FleetCommand's. With Herdr closed it says so; open Herdr and switch with `Ctrl+Shift+L` → `fleet-view`, or from the command line:

```sh
herdr-app do layout.switch --name fleet-view
```

- The **Tasks** page is the top icon of FleetView's activity bar (a ticked box), or `Ctrl+K` → `Tasks`. It lists each running agent with its task and state (the same as `fleetctl agent ls`; click an agent to open its terminal) and every registered repo's tasks with their state in plain words (waiting, working only while an agent works on it, started, waiting on you, ready for you, accepted, done), the same as `fleetctl task list`, and reads them again every few seconds. When it cannot read `fleetctl` it says why in plain words (for example that it cannot find `fleetctl`) instead of showing an empty list, and shows the tasks again by itself once `fleetctl` answers.

### Upgrade FleetCommand (one command)

To update an installed FleetCommand, the program and the FleetView screens together, from an updated source checkout:

```sh
git pull
bun run upgrade
```

`bun run upgrade` builds this system's release binary into `dist/` and runs its `fleetctl upgrade`. With a release folder instead of a checkout, run the new binary's own command from that folder (`.\fleetctl-windows-x64.exe upgrade` on Windows, `./fleetctl-macos-arm64 upgrade` on macOS).

`fleetctl upgrade`:

- puts the new binary in place of the `fleetctl` the screens run and the `fleetctl` on `PATH` (on Windows the old one is kept beside it as `fleetctl.exe.old`, because a running program can be renamed but not overwritten); `--to <path>` names the place instead;
- runs `fleetctl install ui` from the package beside the new binary, which upgrades the `fleet-view` mod and FleetCommand's layouts and themes as described above and keeps everything else;
- on Windows, says whether each folder it put the program in is on the Windows path, and adds it to your user path when it is not, so new PowerShell windows find `fleetctl` (a test install with its own `FLEET_HOME`, or `FLEETCTL_NO_PATH_EDIT=1`, leaves the user path as it is and says so);
- points the screens at the installed path (never at the build folder), and checks that the installed program answers `--version`.

Herdr reloads a mod when one of its files changes, so the open window picks up the new screens without a restart. A second run reports everything as up to date and writes nothing.

If you are migrating from HyperView and want `hp` shims beside `fleetctl`, optionally run:

```sh
fleetctl hp install
```

### Publish a release (owner)

`bun run release:publish --dry-run` prints every command without running any. `bun run release:publish` runs them from your own machine: it checks, builds, and packs the macOS (Apple silicon and Intel), Windows (x64 and ARM) and Linux (x64 and arm64) archives, each with the FleetView layouts, mods, themes and assets. It writes `SHA256SUMS` and the release notes (this version's entry in `CHANGELOG.md`), tags the version and creates the pre-release. It refuses a tag that is already on origin, or a `main` that differs from origin's. If a later step fails, it deletes the local tag it made.

---

## 2. Commissioning a Repository and Dispatching Your First Commander

A **spacedock** is a git repository commissioned for FleetCommand. Every repository needs at least one git commit before commissioning.

### Step 1: Commission the repository

From inside the repository (or pass its path):

```sh
fleetctl commission
```

This creates `.fleet/` at the repository root (`ops.toml`, `ships/`, `spacedock/`, `ledger/`, `palace/`), adds `/.fleet/` to the repository's local git exclude file (so `git status --porcelain` stays clean), registers the spacedock in the fleet home, and mirrors the charter into the fleet home.

### Step 2: Review and validate the charter

Check the generated `.fleet/ops.toml` (see `examples/ops.toml` for all supported keys and defaults):

```sh
fleetctl charter check
fleetctl doctor
fleetctl spacedock ls
```

Key settings in `.fleet/ops.toml`:

- `name`, `sector`: spacedock name and hosting Sector.
- `[ship]`: `default_class` (`claude-code` or `codex`), `default_shell`, `big_task_threshold` (default `3`; kept for older charters: since decision D18 every Ship gets a Captain), `default_budget_usd`.
- `[merge]`: `policy` (`fast-forward`, `squash`, `merge-commit`, or `pull-request`).
- `[berth]`: `location` (default `.fleet/spacedock`, where Commander git worktrees live).
- `[spacedock]`: `base_branch`, the branch new isolated copies start from and `ship merge` lands on, for a fork whose hub runs from a branch other than the one `origin/HEAD` names (for example `base_branch = "fix/extract-mode-honors-project-config"`). Absent means the repository default branch. A launched Ship still starts its Tasks from, and merges them into, its own `fleet/ship/...` branch. `fleetctl charter check` names a branch that does not exist, and `fleetctl doctor` shows the base and where it comes from.
- `[verify]`: `check` (optional one-line verification command for pull requests; when set, also the check the merge guard runs on the merged tree).
- `[commit]`: `trailers = false` makes every agent's commit refuse all trailer lines (`Claude-Session:`, `Signed-off-by:` and the like); `Co-Authored-By:` is refused in every isolated copy whatever this says. A Task whose description says "No trailers" gets the same for that Task.
- `[docs]`: `auto_publish = false`, the default, asks ("The manuals changed: publish the docs update?"). `true` publishes the docs update by itself after a merge that changes the manuals, logs one line with the commit on the Ship's Log, and tells the First Mate only if the publish fails.
- `[owner_orders]`: `orders`, the owner's standing orders, one line each. `fleetctl hq` writes them as the last section of the First Mate's `AGENTS.md`, where they count as the owner's explicit instructions (they never lift a safety boundary).
- `[routes]`: model routes per rank (`first_mate`, `captain`, `commander`, `lieutenant`) and `local_down` (`fallback` or `hold`). It may also restate the owner's fixed provider routes, `omlx = "opencode"` (oMLX only through OpenCode, never Codex), `antigravity = "login"` and `perplexity = "chrome"`; any other value for these is refused, and `fleetctl dispatch` refuses a class/route pair that breaks them (for example `--class codex --local-server ...`).

### Step 3: Initialize a plan and add a Task

The quickest way is one command. It makes the plan if there is none, and a task added without `--parent` goes into a default sprint (`Default sprint`, under `Default feature` and `Default epic`), made the first time it is needed; every later task without `--parent` lands in the same sprint:

```sh
fleetctl task add --title "Verify workspace"
```

A task's parent must be a sprint; `fleetctl plan list --level sprint` lists them.

To lay the plan out yourself instead, create an empty plan store and add a Planet (`epic`), Space Station (`feature`), Ship (`sprint`), and Task:

```sh
fleetctl plan init
fleetctl plan add --level epic --title "Initial Milestone"
fleetctl plan add --level feature --parent P1 --title "Core Setup"
fleetctl plan add --level sprint --parent P1.SS1 --title "First Ship"
fleetctl task add --parent P1.SS1.SH1 --title "Verify workspace" --desc "Inspect the repository and confirm tests pass."
```

(Alternatively, import an existing plan JSON file with `fleetctl plan import <file>`, or import projects from an existing firstmate home read-only first with `fleetctl import firstmate <home> --dry-run` and then `fleetctl import firstmate <home>`.)

### Step 4: Break the Task down and approve the spec

A new project (one with no accepted build work yet) builds only from an approved plan. `fleetctl dispatch` refuses its build Tasks until the Planet, Space Station and Ship have names of their own, the Task has a work item (Target), and you have approved the spec. The refusal names what is missing and the command that settles it; `fleetctl doctor` and the project's page say it too. A Task of research, spec or planning (`--kind scout`) starts without any of this, so an agent can write the spec for you.

Give the Task its work items, or say why it needs none with `fleetctl task set P1.SS1.SH1.T1 --no-items "<why>"`:

```sh
fleetctl plan add --level item --parent P1.SS1.SH1.T1 --title "Run the tests"
```

Commit the spec, ask for its approval by file and commit, and answer from your own terminal (or on the Decisions page):

```sh
git add docs/spec.md
git commit -m "The spec"
git rev-parse --short HEAD
fleetctl hold P1.SS1.SH1.T1 --prompt "Approve the spec docs/spec.md at commit <commit>?" --option "Approve the spec" --reason "It says what to build" --option "Change it first" --reason "Something is missing" --recommend 1
fleetctl answer P1.SS1.SH1.T1.D1 --option 1 --by fleet-admiral
```

To start one Task without them, say so from your own terminal: `fleetctl dispatch <task> --owner-override "<your words>"`. The words are recorded on the Task.

Say which files each Task will change, so two Tasks never change the same ones at once:

```sh
fleetctl plan set P1.SS1.SH1.T1 --files "src/camera.ts, docs/"   # none when it changes no file
fleetctl clashes                                                  # which open branches clash, and the best merge order
```

A Task is not started while an unmerged Task changes the same files, and not accepted while its branch clashes with main or with a Task ahead of it in the merge line. The message names the Task and the files. Wait for that Task, or go on with a written reason, which the ledger keeps: `--despite-clash "<why>"` on `fleetctl dispatch`, `fleetctl task accept` or `fleetctl land retry`. The Director starts no build Task that has no list.

### Step 5: Launch the Ship and dispatch a Commander

Launch the Ship (creates integration branch `fleet/ship/sprint-P1.SS1.SH1` without touching your checked-out working tree):

```sh
fleetctl ship launch P1.SS1.SH1
```

Dispatch a Commander for the Task:

```sh
fleetctl dispatch P1.SS1.SH1.T1
```

Useful dispatch options:

- `--kind build|scout`: `build` (default) changes code; `scout` produces findings only.
- `--class claude-code|codex`: override the charter's `ship.default_class`.
- `--model <id>`: pick a specific model.
- `--no-window`: skip renaming the Herdr space/tab (for headless runs).

Confirm the Commander is running in its isolated berth (`.fleet/spacedock/cmd-P1.SS1.SH1.T1`) and that the main checkout (the Planetary Surface) is untouched:

```sh
fleetctl agent ls
fleetctl berth ls
git status --porcelain
```

---

## 3. Daily Use

### Starting headquarters (First Mate and watcher)

Launch or focus the First Mate terminal (started in its own folder in the fleet home, with the supervisor contract loaded) and make sure the background watcher is running:

```sh
fleetctl hq
```

You can also manage the watcher directly:

```sh
fleetctl watch --background
fleetctl watch status
fleetctl watch stop
```

The watcher follows herdr-core events and every registered spacedock's ledger, delivers wakes to the First Mate only on actionable reports (`blocked`, `needs-decision`, `done`, `failed`), runs Vice Admiral health checks, raises OS alerts for blocked work (disable with `FLEETCTL_NO_ALERTS=1`), and runs supervisor checks even when the Herdr window is closed. Every 5 minutes it also pushes each local `fleet/cmd/*` branch that differs from `origin`, and tells an agent whose berth has held uncommitted changes for over 30 minutes to commit (never lose work).

The First Mate decides and acts on everything that is not destructive, irreversible, security-sensitive, a credential or spending money, and says what it decided in its next report. It asks you a held decision once and never restates it; `fleetctl status` keeps it in view.

### Checking bearings and fleet status

Every `fleetctl report` rewrites `.fleet/status.md` in its repo with the same digest `fleetctl status` prints, so where things stand can be read in one file without asking.

```sh
fleetctl status              # where every task is: last report, open decisions, last order, decided, finished
fleetctl status --task <id>  # one task's reports and orders in order
fleetctl bearings            # open decisions, held Ships, and work across spacedocks
fleetctl board               # tactical board: Planets, Space Stations, Ships, velocity, Targets
fleetctl topology            # every reachable fleet with its First Mate, spacedocks, Ships, and agents
fleetctl chain [<item>]      # the chain of command, or who commands an item at each rank and what it is given
fleetctl ship ls             # launched Ships, commanding officers, and hold state
fleetctl agent ls            # live Commander/Captain/Fighter terminals
fleetctl plan health         # Vice Admiral readiness, gate status, and drift
fleetctl report daily        # daily summary of tasks, reports, ledger, and usage
fleetctl spend --by ship     # StarFleet Command spend grouped by spacedock, ship, rank, or task
fleetctl waste               # what failures cost: the failure log's Est. cost lines summed (the Dashboard's Dollars wasted tile)
fleetctl wait --sector all   # wait until a report, a task state or an unmerged branch changes on either machine
```

FleetView's Dashboard shows the same at a glance. On its Activity chart, click a project's name to see that project alone on its own scale; click it again or **All projects** to return. The Dollars wasted tile opens the list of failures; the fleet setting `failure_log` names the log (on Windows it defaults to the path built into `src/waste.ts` (`DEFAULT_FAILURE_LOG_PC`); on a Mac it has no default).

### Supervisor log in the Ship's Log

Every supervision action taken on a Commander is recorded in the spacedock's ledger and read in the **Ship's Log** (`fleetctl shipslog` and FleetView's Ship's Log page) as First Mate lines in time order beside the agents' conversation. There is no separate page, dashboard section or reading command.

- **First Mate notes:** the First Mate records each check, nudge, retry, hand-off to the owner and skip with:
  ```sh
  fleetctl supervisor note checked <task> --why "<reason>" [--root <path>]
  fleetctl supervisor note nudged <task> --why "<reason>" --sent "<words>" [--rule <id>] [--root <path>]
  fleetctl supervisor note retried <task> --why "<reason>" [--root <path>]
  fleetctl supervisor note left_for_owner <task> --why "<reason>" [--rule <id>] [--root <path>]
  fleetctl supervisor note skipped <task> --why "<reason>" [--root <path>]
  ```
  These append `supervisor.checked`, `supervisor.nudged`, `supervisor.retried`, `supervisor.left_for_owner` and `supervisor.skipped` ledger records with `task`, `why`, optional `sent` and optional `rule`.
- **Plain-code watcher supervisor:** automatic restarts, nudges, stuck checks, limit holds, expired claim actions and give-ups (`supervisor.restart`, `supervisor.nudge`, `supervisor.stuck`, `supervisor.limit_hold`, `supervisor.lease`, `supervisor.gave_up`) appear in the same Ship's Log as First Mate lines (labelled `auto` in FleetView).
- **Reading:** `fleetctl shipslog`, `fleetctl shipslog --all`, `fleetctl shipslog --json` and FleetView's **Ship's Log** page all show the supervisor lines with their reasons in time order alongside reports, messages and orders. Selecting **first-mate** or a Commander in the Chain of Command tree narrows the log to that agent's conversation and supervisor lines.

### Assimilations and bugs

```sh
fleetctl assimilation new --species <path>@<sector> [--species ...] --understand "<text>" [--outcome "<text>"] --project <name>
fleetctl assimilation list                         # every Assimilation and its stage
fleetctl assimilation show <id>                    # Species, Scans, grilling rounds, spec, tickets
fleetctl assimilation scan-choice <id> <species> continue|retry|drop [--model <m>]
fleetctl assimilation build <id>                   # start the build Ship: only on your word
fleetctl assimilation stop <id>

fleetctl bug add --project <name> --title "<text>" --happens "<text>" --should "<text>" [--steps "<text>"] [--severity critical|high|normal|low]
fleetctl bug list [--project <name>] [--state open|fixing|closed]
fleetctl bug show <id> [--project <name>]
```

An Assimilation is a Planet in the project's plan: one Scan (a REA Task writing `docs/assimilations/<id>/findings-<species>.md`) per Species, then the grilling rounds (held decisions, also on the Decisions page), the spec and the tickets, then a build Ship that waits for `assimilation build`. Leave out `--outcome` to stop after the findings. A bug becomes a fix Task in the project's standing Bugs Ship at once and closes when that Task is done. FleetView has an Assimilations page (green cube) and a Bugs page (small craft) on the activity bar; on the Agent map's REA area each Assimilation is a Borg cube and each Species a Borg sphere.

### Steering Commanders, decisions, Captains, and Fighters

- **Steer a Commander** (writes a numbered file under `.fleet/ledger/inbox/<task>/` that survives restarts; a working Commander gets it at its next step, an idle one has it typed into its terminal, and `inbox list` says whether it was read; for a Commander on another machine it goes into the inbox there, or the answer is `NOT SENT yet` with the reason):
  ```sh
  fleetctl inbox send <task-id> "Keep scope to src/auth.ts only."
  fleetctl inbox list <task-id>
  fleetctl inbox ack <task-id> 1
  ```
- **Watch live core events** (read-only):
  ```sh
  fleetctl events --timeout 10
  ```
- **Commander status reports** (run by the Commander from its berth):
  ```sh
  fleetctl report working "Running unit tests"
  fleetctl report blocked "Need API schema choice" --key schema-choice
  fleetctl report resolved "Using v2 schema" --key schema-choice
  fleetctl report unknown "Why the import is slow" --key slow-import
  fleetctl proof run
  fleetctl report done "Implemented and verified" --proof .fleet/proof/<task-id>.json
  ```
  Dispatch shows the task `doing` in the plan. `report done` from the berth shows it `ready for you` in `fleetctl task list` (the plan status `review`), and its agent `finished` in `fleetctl agent ls` once it stops working; it never sets the task done, which needs `fleetctl task accept`.
- **Hold and answer decisions for the Fleet Admiral:**
  ```sh
  fleetctl hold <task-id> --prompt "Choose storage format?" --option "TOML" --reason "Matches ops.toml" --option "JSON" --reason "Easier to parse" --recommend 1
  fleetctl hold list
  fleetctl hold answer <hold-id> --option 1 --words "Use TOML"
  fleetctl hold defer <hold-id> --until 2026-12-01
  ```
- **Captains (one for each Ship, decision D18):** every Ship is commanded by a Captain, given only its Tasks, which reports to its Planet's Admiral (`--to admiral`):
  ```sh
  fleetctl captain start <sprint-id>
  fleetctl captain send <sprint-id> "Prioritize T1 before T2"
  fleetctl captain send <sprint-id> "T1 is done" --to admiral   # the Captain's report
  fleetctl captain stop <sprint-id>
  ```
- **The Orchestrator (one, at the top, decision D18):** the agent you talk to; it commands each fleet through that fleet's First Mate. It starts on the machine you run this on, in `<fleet home>/orchestrator/`, and is refused while another machine runs one:
  ```sh
  fleetctl orchestrator start
  fleetctl orchestrator status                       # where it runs, and every fleet's First Mate
  fleetctl orchestrator order <fleet|local> "Land P1 before P2"   # to that fleet's First Mate
  fleetctl orchestrator report "P1 landed"           # a First Mate's line up to it
  fleetctl orchestrator stop
  ```
- **Admirals (one for each Planet, decision D18):** an Admiral holds one Planet and is given only the epic's brief (its Space Stations and Ships by title and status, no Task detail). It orders its Ships' Captains and reports to the First Mate. Its terminal is `adm-<planet>`, listed under its spacedock in `fleetctl topology`:
  ```sh
  fleetctl admiral brief <planet-id>                 # print the brief it would be given
  fleetctl admiral start <planet-id>
  fleetctl admiral send <planet-id> "Fly SH2 before SH3"            # to the Admiral
  fleetctl admiral send <planet-id> "SH2 is done" --to first-mate   # the Admiral's report
  fleetctl admiral ack <planet-id> 1
  fleetctl admiral stop <planet-id>
  ```
- **Fighters (Lieutenants):** a Commander can launch a child Fighter on a Target (`item`) with advisory file reservations:
  ```sh
  fleetctl fighter launch --target <target-id>
  fleetctl fighter ls
  fleetctl fighter reservations
  fleetctl fighter accept --target <target-id>
  ```

### Landing work and tearing down berths

To look at an agent's work before it lands, run `fleetctl berth diff <task>`: it prints the task branch's commits and its changes against main (uncommitted work too), and changes nothing. A task with no work yet says `Nothing to review`; a task with no branch says so. `--json` gives the data the review screen reads.

The First Mate accepts a Commander's task itself once its check passes (`fleetctl task accept`); you can still accept or reject a task by hand, and an agent never accepts its own work. A pull-request merge and a Ship landing still wait for your word.

**Accepted work lands by itself (decision D29).** Every spacedock `fleetctl commission` makes has `land = { auto = true }` in its charter, and `fleetctl land setup` writes it into the charter of each registered spacedock that has no land setting yet (MemPalace with `push = false`, since its origin is the public upstream; FleetCommand with `after = ["sectors: git pull --ff-only && bun run upgrade"]`). With it on, `fleetctl task accept` lands the Task at once, through the spacedock's landing queue, one landing at a time:

1. merge (`fleetctl ship merge` under the charter's `merge.policy`, with the merge guard and the check);
2. the Task done in the plan;
3. teardown (terminals closed, berth removed, branch kept);
4. `git push origin <default branch>`, unless `[land] push = false`;
5. each `[land] after` command in the repository, in order; one that starts `sectors:` runs here, then on every other paired Sector (through `hc exec`, using `.verify-sectors.json`), then on every other machine `fleetctl sector ls` lists (bug B41). On those, that machine's own fleetctl says its system and where this repository is (`fleetctl spacedock ls`; on a Windows machine set up by `fleetctl sector add`, the installer's `~\Code\FleetCommand`). A Windows machine runs the command in Windows PowerShell with its machine and user PATH loaded from the registry first, so `bun` and `fleetctl` are found over SSH. A machine it could not run on (not connected, no fleetctl answer, no copy of the repository) does not stop the landing: the step's line says `<machine>: not run (<why>)` and the landing keeps it as a warning. A command that ran there and failed stops the landing, as it does here.

Each step is a `land.step` record in the ledger. A conflict, a default branch that has moved on under `fast-forward`, or a merged tree that fails the check never just stops: a catch-up worker is dispatched on the same branch, on the Ship Class's cheapest model, with the one-line brief "merge main into this branch, keep both sides, run the check, report done", ending with the one `fleetctl report done` command it must run, and the Task lands when it reports done: the worker's own `fleetctl report done` puts it back on the queue and starts the landing at once, with nobody running `fleetctl land run` (bug B37), and the watcher also looks right after any report and every minute. From that report on, `fleetctl land status` says "worker reported done, landing". A worker that reports `failed` or `blocked` leaves the Task stuck with its words. After three catch-up workers, or anything else that stops a landing (a push origin refuses, a failed `after` step), the Task is left stuck where it stopped. When the check fails at the same step on plain main, or this machine cannot run it, no worker is sent: the Task is stuck with a reason that names main or the machine. Mend that, then run `fleetctl land retry <task>` (task P30.SS1.SH1.T49).

A catch-up worker that stops without a report does not hold up the landing (task P30.SS1.SH1.T46). The watcher looks at it every minute. When it is idle at its prompt, main is in its branch and the branch is pushed, the landing goes on by itself, and its own check still decides. When something is missing, the worker is told once what: a conflict, work not committed, main not merged in, or a branch not pushed. `fleetctl land status` looks too, and says `idle` with what is missing, not `working`.

If the process that was landing a Task dies, or a catch-up worker commits its merge and then goes quiet for 10 minutes without a report, `fleetctl land status` says so and takes the landing up again from the step it had reached (task P30.SS1.SH1.T28). The watcher does the same every minute. After three dead processes the Task is left stuck; `fleetctl land retry <task>` runs it again.

```sh
fleetctl land status [--root DIR] [--json]   # everything accepted and not landed, with how long it waited; takes up a landing nobody is running
fleetctl land retry <task>                   # run a stuck landing again from the step it stopped at
fleetctl land run                            # run this spacedock's queue now
fleetctl land queue <task>                   # put an accepted Task on the landing queue and return at once
fleetctl land show <task> [--json]           # where that Task stands: queued, landing, catching-up, stuck, landed or none
fleetctl land cancel <task>                  # drop a task from the landing queue (nothing is undone)
fleetctl land setup [--dry-run] [--machine SECTOR]  # write the land setting, and the machine that lands, into every registered spacedock's charter
```

**One machine lands for each spacedock (bug B36).** The land setting's `machine` names it, for example `land = { auto = true, machine = "windows" }`. `fleetctl land setup` records it: this machine when `git push --dry-run` to origin works, otherwise the other paired machine (or the one you name with `--machine`). On any other machine `fleetctl task accept` still records your words but queues nothing and says which machine lands; `land run` and `land retry` refuse there, and the watcher leaves that queue alone. Run `fleetctl land setup` on each machine once, then `fleetctl land cancel <task>` for anything a machine that cannot push had queued. A machine lands a task only when it holds the task's branch (task P10.SS1.SH1.T103): a task whose branch is on another machine, or already in origin's main, leaves this machine's queue with no merge, push or alert, and `land run` says `not landed here: <task>: <why>`.

`fleetctl bearings` and the Dashboard's **Not landed** tile show the same list; the tile turns amber, and the watcher wakes the First Mate, once a Task has waited more than 10 minutes.

Commanders commit at each working step, and every `fleetctl report` from a berth pushes its `fleet/cmd/<task>` branch to `origin` (a failed push is a warning; the report still lands).

**The merge guard.** `fleetctl ship merge` and `fleetctl berth merge` refuse, moving nothing, a branch that changes a guarded file its Task does not name (`biome.json`, `biome.jsonc`, `tsconfig.json`, `package.json` scripts, the tool sections of `pyproject.toml` and `setup.cfg`, `Makefile`, `justfile`, `.pre-commit-config.yaml`, and each present ecosystem's lint and test configs, such as `eslint.config.*`, `ruff.toml`, `.golangci.yml` or `clippy.toml`; the full list is in the Technical Manual), and a branch whose merged tree fails the repository's check (`[verify] check`, else the `check` script), run in `<repo>/.fleet/merge-check/<task>` with the packages of the merged tree's own lockfile, whatever the main folder has installed. A refusal prints `nothing was merged` with the file or the failing step and its last 30 lines. `--skip-check "<the owner's words>"` skips both, only on your explicit word; the words are kept on the merge record.

**The test queue.** Full test runs on a machine wait their turn, and `fleetctl tests queue` (add `--json` for a program) shows what runs and what waits, in the order they will go:

```sh
fleetctl tests queue
```

Landings go first, then agents' own runs; within each, the most urgent waiting Task (its own priority in the plan, else its nearest ancestor's), then the longest waiting. Waiting raises a run's turn by one priority for each 30 minutes, so nothing waits for ever, and no run fails for having waited. After two landings in a row, an agent's run that has waited over 15 minutes goes next; a run that was killed while waiting and is tried again keeps its place. A landing that waits for its test place says so: `fleetctl land status` shows `landing: waiting for the tests of <task or folder> on <machine>, place 2 of 3, for 12 min` and then `landing: testing on <machine> since <time>`, and the landing's run log gets a line when the wait starts and every 5 minutes. No agent runs the whole check before it reports done: it runs only the test files that cover the lines it changed (at most 15, one run at a time, named in its report; a run of more than 5 files waits in the queue), the lint and the type check, and the landing runs the whole check once on the branch combined with the default branch. An agent whose test run waits or is going, or that left a run in the background, is never put to sleep as idle. A running suite is never stopped, a process that ended never holds anything up, and a run that still lives never loses its place because the machine slept or its clock was set. More than one run goes at once where the machine can carry it: at most `test_runs` in the fleet's `settings.json` on that machine (a whole number from 1 to 8; 2 when not set), fewer while the machine is short of idle cores or free memory, and always at least one. A landing whose merged tree already passed whole in a landing's check on this machine in the last 24 hours, with the same system, tool versions, check steps, settings and installed packages, does not run the tests again; `fleetctl ship merge` and the landing's record say `the check: the tests were not run again: this exact tree (...) passed whole in a landing's check on this machine at ...`. Any difference runs them, and an agent's own run never counts. **The fleet's work goes behind your own programs.** Every agent, landing, check, test run and build fleetctl starts runs below normal priority (the below-normal class on Windows, nice 10 on the Mac and Linux), so your own programs get the processor first on a busy machine. The terminal core, the watcher and the First Mate stay normal, so the fleet still answers at once. `FLEET_WORK_PRIORITY=normal` in the environment fleetctl starts from leaves everything at normal.

**Local Ship landing:**

```sh
fleetctl ship merge <task-id>                      # merge Commander branch into Ship branch (no checkout); into the default branch when the Ship is not launched, once you or the First Mate has accepted it (fleetctl task accept)
fleetctl ship signoff <sprint-id> "Approved to land"
fleetctl ship land <sprint-id>                     # fast-forward lands Ship branch onto default branch
```

**Pull-request workflow (GitHub via `gh`, local verification on both Sectors):**

```sh
fleetctl pr create --ship <sprint-id>              # or --task <task-id>
fleetctl pr verify --ship <sprint-id>
fleetctl pr list
fleetctl pr approve --ship <sprint-id>
fleetctl pr merge --ship <sprint-id>
```

**Tear down a finished Commander:**

```sh
fleetctl teardown <task-id>
```

Teardown saves the Commander's report to `.fleet/reports/<task>.json`, files it to Memory Alpha if configured, closes the terminal, removes the worktree berth, and keeps the `fleet/cmd/<task>` branch. It refuses if there are uncommitted changes, unmerged commits, or no `done` report; pass `--force` only when explicitly discarding work.

### The Berth sandbox (optional, off by default)

The Berth sandbox is a fleet setting that puts an operating-system boundary around each Commander. It is off by default, and with it off a Commander runs as it did before: nothing stops a write outside its Berth (ADR 0002, decision D25).

- Turn it on or off with `fleetctl sandbox on` or `fleetctl sandbox off`, or with the sandbox card on FleetView's Settings page. The setting is `berth_sandbox` in the fleet home's `settings.json`.
- On, a Commander can write only inside its Berth, the repository's git folder, the ledger and inbox, the temp folders and its harness's own folders.
- On a Mac, FleetCommand wraps each launch in macOS `sandbox-exec`. Nothing needs setting up.
- On a PC, the Commander runs under a separate low-rights account, `FleetCommander` (decision D26). An administrator sets it up once:
  ```powershell
  fleetctl sandbox setup            # prints what it would run and changes nothing
  fleetctl sandbox setup --apply    # run as an administrator
  ```
  Until it is set up, `fleetctl sandbox on` is refused, and a dispatch with the setting on is refused. Each harness must be signed in again under that account.

### The Decisions page and the docs update decision

The Decisions page lists what waits on you, by repository. Its behaviour:

- An answer shows as decided at once. Its dialog closes only when the repository no longer lists the decision as open. If the decision is still open, the dialog says why.
- A decision of another fleet, in a shared group, is recorded on that fleet, not on this one.
- Open decisions recorded in the repository's `.scratch/` and `docs/adr/` files are held automatically, so they appear with the others. `fleetctl bearings` lists them.

When merged work changes the manuals' sources, FleetCommand does not publish the site by itself. It holds one docs update decision that lists every change since the last publish. A new question offers three choices: **Publish this and later changes** (recommended, a yes that lasts), **Publish this once**, and **Not now**. Only an answer to such a question lasts; an answer given before this counts once. Your answer holds until you change it: after **Publish this and later changes**, later manuals changes publish with no new question; after **Not now**, nothing is published and you are not asked again. To change it, tell the First Mate (`fleetctl hold docs-answer publish|not-now|ask`). A First Mate's own answer does not hold. An answer you type in your own words stops publishing until the First Mate, who is told your words, sets which you meant. A deferred question stops publishing until it is answered. A stop given while the Mac builds holds back the push; a machine with GitHub access pushes by itself as soon as it has built, so a stop given during that build is too late. When the First Mate records your answer for you with `hold answer`, it adds `--owner-words`; without it the answer is the First Mate's own and does not hold. When you choose to publish:

- `bun run pages:publish` runs once for all the listed changes. It builds the site where Docker answers (this machine, else the Mac). GitHub Actions is not used.
- One publish runs at a time. A second one for the same commit says one is running, waits, and ends with the same result.
- If the build machine cannot push to `gh-pages`, the machine where you answered brings the staged commit back over ssh and pushes it.
- The decision then shows whether the site was published, or why not, and where it pushed.

### Secrets without command-line exposure

Secrets live in the OS secret store (Windows Credential Manager; on a Mac, FleetCommand's own keychain file `~/Library/Application Support/FleetCommand/secrets.keychain-db`, which works from FleetView and over SSH; on Linux, the Secret Service where one answers, otherwise the owner-only file `~/.local/share/FleetCommand/secret-values.json`, and `fleetctl doctor` says which). On a Mac that saved secrets with an older build, run `fleetctl secret migrate` once in Terminal at the Mac. The fleet home stores metadata only:

```sh
fleetctl secret set github-token -          # reads value from stdin
fleetctl secret list
fleetctl run --secret github-token=GH_TOKEN -- gh api user
fleetctl git --secret github-token -- fetch origin
```

### Model routing (StarFleet Command) and Memory Alpha (quick reference)

- **StarFleet Command (OmniRoute):**
  ```sh
  fleetctl route detect
  fleetctl route harden
  fleetctl route start
  fleetctl route use own                     # or: fleetctl route use <sector>
  fleetctl route sync
  fleetctl route shield
  fleetctl route status
  ```
- **Memory Alpha (MemPalace):**
  ```sh
  fleetctl memory designate <sector>
  fleetctl memory adopt
  fleetctl memory hub start
  fleetctl memory status
  fleetctl memory sitrep
  fleetctl memory search <star-sector> "<phrase>"
  ```

### Authorising FleetCommand to read usage

`fleetctl spend`, the Spend page, and `fleetctl route status` read StarFleet Command's usage record through its management API, with the secret `starfleet-admin` as the bearer token. Until that secret is set, the service answers 401 and the read is refused:

1. Create an API key in StarFleet Command's dashboard with access to the usage record.
2. Save it in the fleet's secret store (the key is read from standard input, never typed on a command line):
   ```sh
   fleetctl secret set starfleet-admin -
   ```
3. Verify with `fleetctl route status`: it reports `usage: readable with the admin key` once the key answers. Until then it, `fleetctl spend`, and the Spend page all say FleetCommand is not authorised to read usage, with this command to fix it.

On the Spend page, StarFleet Command's card is named "Spend today" while its figure is all of today's spend. When session logs add to it, the card is named "Through StarFleet Command today" and is a part of the "Spent today" tile above. The page says "Spend cannot be read" only when it shows no spend at all.

---

## 4. Commanding Another Fleet

Each Sector (machine) runs its own independent fleet—with its own fleet home, spacedocks, ledger, watcher, and First Mate—so it keeps working while other Sectors are offline.

### Step 1: Connect Sectors in `herdr-core`

Import SSH hosts from `~/.ssh/config` into `herdr-core` (preview first with `--dry-run`):

```sh
fleetctl sector import --dry-run
fleetctl sector import
fleetctl sector ls
```

(Or add a machine directly with `hc machine add`.)

To add a new Mac, PC or Linux machine in one step, run this from a machine already in the fleet:

```sh
fleetctl sector add <user@host> [--name <name>]
```

It reaches the host over SSH, finds out which operating system it runs, runs the matching installer there and joins the machine to the fleet with Herdr's machine add. An unreachable host is refused with the fix to make. A Linux machine gets the same installer (sudo without a password is needed for its packages); a machine that cannot be reached or whose OS is unknown is refused before anything is installed. A machine that already has a working `fleetctl` is only connected: nothing is installed there, and the command says the version it found. An install that fails takes away the copy it had started. Running the command again repairs a join that stopped part way.

**One member list for the whole fleet (decision D30).** A machine added, renamed or removed on any machine reaches every other machine that can be reached; a machine that was offline catches up when it is next reachable (the watcher shares the list every five minutes). `fleetctl sector ls` and `fleetctl fleet ls` show the same members on every machine:

```sh
fleetctl sector ls                       # every member: this machine, connected, through <machine>, or not added
fleetctl sector sync                     # share the list now with every reachable machine
fleetctl sector rename <machine> <name>  # a new name everywhere
fleetctl sector rm <machine> --yes       # removed everywhere
```

Each machine keeps its own way of reaching the others. A machine reached at `127.0.0.1` from the Mac (the Linux containers) is shown on the others as `through <mac>` and is commanded through it, so `fleetctl --fleet fc-ubuntu ...` works from the PC too. Remove machines with `fleetctl sector rm`, not `hc machine rm`, or the next sync adds them back.

An address one machine uses may not work from another: the Mac knows the PC as `MY-PC.local`, a name the laptop cannot look up. Each machine also shares its own network addresses, and a sync tries every address a member is known by, keeping the first that works from that machine. A member that stays `not added` is one no address worked for; `fleetctl sector sync` prints `could not add <machine>: tried ...` with each address and why.

When Tailscale runs on a machine, it also shares its Tailscale name and Tailscale address. Adding a member tries them after its home addresses. And when a machine stops answering at its home address (the laptop away from home), the next sync (the watcher runs one every five minutes, or `fleetctl sector sync`) moves it to its Tailscale name, or to its Tailscale address when the name cannot be looked up, as long as one of them answers. The sync says `<machine> did not answer at <old>: reached through Tailscale (<new>)`. A machine that is switched off is left as it is.

`fleetctl sector add` and `fleetctl sector sync` never hang: an ssh or Herdr call that does not answer in time is stopped, and the command says which one and why (`timed_out`).

### Step 2: List reachable fleets

```sh
fleetctl fleet ls
```

`fleetctl fleet ls` shows `local` plus every connected Sector whose own `fleetctl --version` answers. A Sector with a mismatched `fleetctl` version is listed as incompatible and is never commanded until both Sectors run the same version.

### Step 3: Run any command in another fleet

Prefix any `fleetctl` command with `--fleet <sector>` (and `--fleet-cwd <path>` when the command needs a remote repository directory):

```sh
fleetctl --fleet windows spacedock ls
fleetctl --fleet windows bearings
fleetctl --fleet windows agent ls
fleetctl --fleet windows watch status
fleetctl --fleet windows --fleet-cwd <remote-repo> ship launch P1.SS1.SH1
fleetctl --fleet windows --fleet-cwd <remote-repo> dispatch P1.SS1.SH1.T1
fleetctl --fleet windows hq
```

The command runs on the target Sector's own `fleetctl` over `herdr-core`'s `machine.exec`, returning its exact stdout, stderr, and exit code.

To inspect every fleet in one tree (or view them in FleetView's sidebar and Fleet topology panel):

```sh
fleetctl topology
```

Each fleet's tree starts with its own First Mate (decision D18), so when both machines run one, both are listed, one under each fleet; a fleet with none running says `first mate: none running`.

To run an arbitrary non-`fleetctl` command on a Sector without opening a terminal:

```sh
fleetctl exec --on <sector> -- git --version
```

### Step 4: Wait on both machines and keep `main` in line

```sh
fleetctl wait --sector all --timeout 1800   # returns at the first change on either machine (exit 124 on timeout)
fleetctl sync                               # from the repo, main checked out and clean
```

`fleetctl sync` fetches the other machine's `main` over ssh (through the Sector's ssh config `Host`, batch mode) and origin's, fast-forwards this `main` to whichever holds the other two, pushes origin, fast-forwards the other machine's `main`, then, in the FleetCommand repository only, runs `bun run upgrade` here and there (any other project is synced without it). If the three have moved apart it stops before changing anything and names the pair; a failing step stops it with what was and was not done. `--on <machine>` picks the machine, `--no-upgrade` skips the upgrade.

---

## 5. Moving StarFleet Command or Memory Alpha to Another Sector

### Moving StarFleet Command with `fleetctl migrate`

`fleetctl migrate starfleet-command --to <sector>` moves OmniRoute from its current Sector to `<sector>` with checksum and SQLite row-count verification, keeping the old copy stopped and intact until you confirm.

**Prerequisites:**

- Destination Sector is connected in `herdr-core` with the same `fleetctl` version.
- `omniroute` is installed on the destination at the same or newer version (`omniroute --version`).
- Destination disk has at least the source data folder size + 10% + 16 MiB free.
- Source has all four access checks turned on (`fleetctl route harden`) and `API_KEY_SECRET` present.

**Step 1: Dry run**

```sh
fleetctl migrate starfleet-command --to <sector> --dry-run
```

Inspect every planned step and resolve any reported blockers. `--dry-run` changes nothing and exits `1` if the move would be refused.

**Step 2: Run the move**

```sh
fleetctl migrate starfleet-command --to <sector>
```

In order, `fleetctl migrate` will:
1. Hold active Ships on every fleet using the service (`ship.held`).
2. Stop StarFleet Command on the source Sector.
3. Stream its data folder (`~/.omniroute` or `DATA_DIR`) in 512 KiB chunks into a staging directory on the destination.
4. Transfer `API_KEY_SECRET` (and `STORAGE_ENCRYPTION_KEY` when set) via stdin/stdout into the destination's OS secret store and `.env`.
5. Compare every file's SHA-256, an overall manifest checksum, and the row count of every table in every SQLite database (rolling back automatically if anything differs).
6. Promote the staged folder (moving any pre-existing folder aside to `<data>.pre-migrate-<timestamp>`).
7. Start StarFleet Command on the destination with access checks verified on.
8. Update `starfleet_command_sector` (and SSH tunnel transport for remote fleets) on every reachable fleet and name any unreachable fleet that must be switched once back online.
9. Resume the held Ships.

**Step 3: Verify**

```sh
fleetctl route status
fleetctl --fleet <other-sector> route status
```

**Step 4: Undo or finalize**

- To **roll back** to the source Sector (stops the new copy, restarts the source, restores each fleet's previous settings, resumes Ships):
  ```sh
  fleetctl migrate --undo
  ```
- Once satisfied, **remove the old source data folder** (asks for confirmation unless `--yes` is passed; `--undo` is no longer available afterwards):
  ```sh
  fleetctl migrate --finish
  ```

**Cloning instead of moving (one StarFleet Command per Sector):**

To set up a second independent StarFleet Command on `<sector>` while keeping the source running for its own fleet:

```sh
fleetctl migrate starfleet-command --copy --to <sector>
```

### Moving Memory Alpha to another Sector

`fleetctl migrate` currently automates `starfleet-command` only. To move Memory Alpha (MemPalace) safely to `<dest-sector>` with zero data loss and single-writer guarantees, use the built-in `fleetctl memory` backup and designation commands:

1. **Back up the archive from the current hosting Sector (`<src-sector>`) to `<dest-sector>`** (this pauses the hub, transfers changed files in chunks with SHA-256 verification into `<dest-fleet-home>/memory-alpha-backup/data/`, and restarts the hub):
   ```sh
   fleetctl --fleet <src-sector> memory backup --to <dest-sector>
   fleetctl --fleet <src-sector> memory backup status
   ```
   (Run `fleetctl memory backup --to <dest-sector>` directly if you are already on `<src-sector>`.)
2. **Place the verified backup into MemPalace's archive path on `<dest-sector>`** (for example `~/.mempalace/palace` or the directory named by `MEMPALACE_PALACE_PATH`) and store the shared hub bearer token on `<dest-sector>` via stdin:
   ```sh
   fleetctl --fleet <dest-sector> secret set memory-alpha-token -
   ```
3. **Stop the old hub and release the writer lock on `<src-sector>`** so two hubs never write to separate archives:
   ```sh
   fleetctl --fleet <src-sector> memory writer release
   ```
   Close the old `mempalace` hub terminal in `<src-sector>` (`fleetctl --fleet <src-sector> agent ls` / `hc kill` on the hub terminal).
4. **Designate `<dest-sector>` on every fleet:**
   ```sh
   fleetctl memory designate <dest-sector>
   fleetctl --fleet <other-sector> memory designate <dest-sector>
   ```
5. **Adopt the archive and start the one hub on `<dest-sector>`:**
   ```sh
   fleetctl --fleet <dest-sector> memory adopt --archive <dest-archive-path>
   fleetctl --fleet <dest-sector> memory hub start
   ```
6. **Verify connectivity and flush any entries queued during the cutover** on every fleet:
   ```sh
   fleetctl memory route
   fleetctl memory status
   fleetctl memory sitrep
   fleetctl memory flush
   ```
7. **Keep the old archive as a fallback** until confirmed healthy, and schedule reverse backups from `<dest-sector>` back to `<src-sector>`:
   ```sh
   fleetctl --fleet <dest-sector> memory backup schedule 12
   ```

---

## 6. Recovery

### After a `herdr-core` restart or machine reboot

A core restart preserves terminal records and labels, but running programs stop (terminals return as `finished` with reason `server_stop`).

1. Start `herdr-core` again (`herdr-app` or `hc server start`) and confirm with `fleetctl hc status`.
2. In each commissioned spacedock, rebuild the map of Tasks to terminals and berths:
   ```sh
   fleetctl recover
   ```
   `recover` names every Task as `running`, `stopped responding` (dispatched, never torn down, no live terminal with an agent in it), or `left over`, shows the last report, and prints the exact next commands. A task with commits not yet on the default branch is advised to be reviewed (`git log`), accepted (`fleetctl task accept <task> <your words>`) and merged (`fleetctl ship merge <task>`) before `fleetctl teardown`; cleanup alone is advised only when nothing would be lost, and uncommitted changes are never advised away. `--json` lists the same commands, in order, under `commands`.
3. For each `lost` Commander, clear the finished terminal and berth (its branch `fleet/cmd/<task>` and commits stay), then dispatch it again to resume on that branch:
   ```sh
   fleetctl teardown <task-id> --force
   fleetctl dispatch <task-id>
   ```
   (Omit `--force` if the Commander had already committed, merged, and reported `done`.)
4. Restart the First Mate and background watcher:
   ```sh
   fleetctl hq
   ```
   The watcher automatically clears stale lock files (> 30 s old) and resumes each spacedock's ledger from its saved byte offset.

### After a `git clean` or damaged `.fleet/` folder

`fleetctl commission` mirrors the charter and event ledger (and bridge logs) into the fleet home. If `git clean -fdx` or a manual edit damages `.fleet/`:

```sh
fleetctl doctor
fleetctl doctor --fix
```

`doctor --fix` restores `.fleet/ops.toml` and `.fleet/ledger/events.jsonl` byte-identically from the fleet home mirror, re-creates missing `.fleet/` subdirectories, re-adds `/.fleet/` to git's local exclude file, and prunes orphan worktree entries (`git worktree prune`) without deleting any branches.

### Stuck, silent, or looping Commanders

1. Check live status and supervisor state:
   ```sh
   fleetctl agent ls
   fleetctl watch supervisor
   fleetctl inbox list <task-id>
   ```
2. Send a course correction through the steering inbox (never type into the terminal directly):
   ```sh
   fleetctl inbox send <task-id> "Stop retrying that command; report blocked with the error."
   ```
3. If the supervisor paused auto-restarts after 3 restarts in 15 minutes, clear the counter once fixed:
   ```sh
   fleetctl watch reset-restarts <spacedock>/<agent>
   ```
4. If the Commander is wedged, tear it down (`fleetctl teardown <task-id> --force`) and re-dispatch (`fleetctl dispatch <task-id>`).

### StarFleet Command outage or Ship budget shield hold

- **Gateway unreachable:** check `fleetctl route status` and `fleetctl route check`. The `cause` names the fault (`sector-offline`, `tunnel-closed`, `transport-down`, or `service-down`). The First Mate stays reachable on its own login. Reopen a closed tunnel (`fleetctl route tunnel`) or restart the gateway (`fleetctl route start`); once `/api/health` answers, the watcher automatically resumes all held Ships.
- **Budget shield reached:** `fleetctl bearings` and `fleetctl ship ls` show the held Ship, limit reached, and UTC reset time. Either wait for the UTC window reset (the watcher resumes automatically) or raise the budget and resume:
  ```sh
  fleetctl ship resume <sprint-id> --budget <new-usd>
  ```

### Memory Alpha unreachable

Filings automatically queue in `<fleet-home>/ledger/memory-queue.jsonl` when the hub cannot be reached. Inspect and flush once the hub or SSH link is back:

```sh
fleetctl memory status
fleetctl memory queue
fleetctl memory flush
```

### Removing a moved or retired spacedock

- If a spacedock folder was deleted or moved on disk, remove its stale registry entry and mirror:
  ```sh
  fleetctl spacedock rm <name-or-path>
  ```
- To retire a spacedock cleanly while keeping the git repository and its branches intact:
  ```sh
  fleetctl decommission [path]
  ```
  (Pass `--force` only if discarding uncommitted or unmerged berth work.)

---

## 7. Fresh-Account Onboarding Checklist

Use this checklist on a fresh user account (empty `FLEET_HOME`, empty `HERDR_APP_HOME`, new git repository) to verify that following only this guide reaches a live dispatched Commander.

| # | Step | Command | Expected outcome |
| --- | --- | --- | --- |
| 1 | Verify `fleetctl` | `fleetctl --version` | Prints the version and its build (e.g. `0.10.3 (abc1234 2026-12-16)`), exit `0` |
| 2 | Verify `herdr-core` | `fleetctl hc status` | Prints core version, exit `0` |
| 3 | Install FleetView UI | `fleetctl install ui` | Installs `fleet-view` layout, mod, themes, merges `keys.json`, `herdr-app check` exits `0` |
| 4 | Create/enter git repo | `git init` + initial commit | Clean git repository (`git status --porcelain` empty) |
| 5 | Commission spacedock | `fleetctl commission` | Creates `.fleet/` silo, exclude entry, and fleet-home registry/mirror |
| 6 | Validate charter & health | `fleetctl charter check && fleetctl doctor` | Prints `charter ok: ...` and `doctor ok: ...` |
| 7 | Confirm registry | `fleetctl spacedock ls` | Lists the commissioned spacedock |
| 8 | Build initial plan | `fleetctl plan init`, add `P1`, `P1.SS1`, `P1.SS1.SH1`, and task `P1.SS1.SH1.T1` | Plan items created; `fleetctl task show P1.SS1.SH1.T1` prints the Task |
| 8a | Break down and approve | `fleetctl plan add --level item --parent P1.SS1.SH1.T1 ...`, then `fleetctl hold ... "Approve the spec <file> at commit <commit>?"` and `fleetctl answer <id> --option 1 --by fleet-admiral` | `fleetctl doctor` prints no `plan: no spec ...` line; without this step the dispatch of step 10 is refused |
| 9 | Launch Ship | `fleetctl ship launch P1.SS1.SH1` | Creates `fleet/ship/sprint-P1.SS1.SH1` and bridge log; working tree stays clean |
| 10 | Dispatch Commander | `fleetctl dispatch P1.SS1.SH1.T1` | Creates berth `.fleet/spacedock/cmd-P1.SS1.SH1.T1` and live terminal `cmd-p1.ss1.sh1.t1` |
| 11 | Confirm live Commander | `fleetctl agent ls` and `fleetctl berth ls` | Commander listed live (`working`, `waiting for orders` or `asks a question`), berth `in-use`, `git status --porcelain` empty |
| 12 | Report & clean up (optional) | `fleetctl proof run --command "git cat-file -e HEAD"`, then `fleetctl report done "..." --proof .fleet/proof/P1.SS1.SH1.T1.json` (in berth) + `fleetctl teardown P1.SS1.SH1.T1` | Terminal and berth removed cleanly; branch `fleet/cmd/P1.SS1.SH1.T1` retained |

### Recorded Checklist Runs

The automated cross-platform checklist test is `bun test test/operator-guide.test.ts` (uses a fresh temporary `FLEET_HOME`, fresh `HERDR_APP_HOME`, scratch git repository, and a private `herdr-core` session with the built-in stand-in harness so it never touches the default core or spends model tokens).

| Platform | Date (UTC) | Status | Environment & Notes |
| --- | --- | --- | --- |
| macOS (arm64) | 2026-11-20 | PASS (12 of 12 steps) | `fleetctl 0.1.0`, `hc 0.1.21`, `herdr-app 0.1.16`, `git 2.50.1`; fresh `FLEET_HOME`, fresh `HERDR_APP_HOME`, fresh git repository, private `herdr-core` session with the built-in stand-in harness (`bun test test/operator-guide.test.ts` and `herdr-app check mods/fleet-view`) |
| Windows (x64) | Pending | Pending | Cross-platform test `test/operator-guide.test.ts` is ready; run `bun test test/operator-guide.test.ts` on the Windows Sector (or `bun run verify:sectors`) and record the result here |
