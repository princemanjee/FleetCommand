# FleetCommand Standing Operating Instructions

Standing operating instructions for the **owner (Fleet Admiral)** and the **First Mate** (fleet supervisor). These rules govern daily work, the chain of command, decision boundaries, and safety across every machine in the fleet.

Every rule here matches `docs/supervisor-contract.md`, `AGENTS.md`, `docs/decisions.md` (decisions D1 to D35), and live `fleetctl` commands. Plain words and FleetCommand screen names are paired throughout (see `GLOSSARY.md`).

## Table of Contents

- [1. Daily Loop](#1-daily-loop)
  - [Daily Loop Overview](#daily-loop-overview)
  - [Owner (Fleet Admiral) Daily Loop](#owner-fleet-admiral-daily-loop)
  - [First Mate Daily Loop](#first-mate-daily-loop)
  - [After a Restart or Reboot](#after-a-restart-or-reboot)
- [2. Chain of Command](#2-chain-of-command)
  - [Ranks and Scoped Context](#ranks-and-scoped-context)
  - [How Orders and Reports Flow](#how-orders-and-reports-flow)
  - [Communication and Address Rules](#communication-and-address-rules)
- [3. What Needs the Owner](#3-what-needs-the-owner)
  - [Decision Authority Matrix](#decision-authority-matrix)
  - [How Decisions and Holds Work](#how-decisions-and-holds-work)
  - [Escalation Format](#escalation-format)
  - [Override Rules](#override-rules)
  - [The Owner's Standing Orders](#the-owners-standing-orders)
- [4. Safety Rules](#4-safety-rules)
  - [Prime Directives](#prime-directives)
  - [Workspace and Git Isolation](#workspace-and-git-isolation)
  - [Secrets and Public-History Cleanliness](#secrets-and-public-history-cleanliness)
  - [Storage Under the Repos Folder](#storage-under-the-repos-folder)
  - [Core, Class, and Budget Guardrails](#core-class-and-budget-guardrails)
  - [Never Lose Work](#never-lose-work)
  - [The Merge Guard](#the-merge-guard)
- [Index of Terms](#index-of-terms)

---

## 1. Daily Loop

Both the owner and the First Mate follow a steady, low-noise daily loop. Status is always read from surfaced files and screens (`fleetctl status`, `.fleet/status.md`, Dashboard, and Ship's Log) rather than by poking into running agent Berths.

### Daily Loop Overview

```mermaid
flowchart LR
    Start["Step 1: Start HQ and Watcher"] --> Check["Step 2: Read Status and Bearings"]
    Check --> Decide["Step 3: Clear Owner Decisions"]
    Decide --> Order["Step 4: Intake and Dispatch via Chain"]
    Order --> Supervise["Step 5: Steer Blockers and Review Done"]
    Supervise --> Land["Step 6: Accept, Merge, and Tear Down"]
    Land --> EndDay["Step 7: Review Daily Report and Spend"]
```

### Owner (Fleet Admiral) Daily Loop

1. **Open FleetView and confirm headquarters is running.**
   - Open `herdr-app` (which starts `herdr-core` automatically) or run `fleetctl hq` to start or focus the First Mate and confirm the background watcher is running.
2. **Scan the Dashboard and status digest.**
   - Check the **Dashboard** (`Ctrl+Shift+D`) or run `fleetctl status` and `fleetctl bearings`.
   - Look at four counts first: **Needs you**, **Blocked**, **Agents working**, and **Spend today**. **Dollars wasted** shows what failures have cost so far.
3. **Clear decisions waiting on you.**
   - Open the **Decisions** screen (`Ctrl+K` → `Decisions`) or run `fleetctl hold list`.
   - Answer open holds with `fleetctl hold answer <hold-id> --option <n> --words "<your words>"` or defer them with `fleetctl hold defer <hold-id> --until YYYY-MM-DD`.
   - An Assimilation's grilling rounds wait here too; nothing is built from an Assimilation until you press **Build** (`fleetctl assimilation build <id>`).
4. **Give new work through the top of the chain.**
   - Talk to the **Orchestrator** (when running) or directly to the **First Mate** through the FleetView chat column (`Ctrl+K` → `Talk to the First Mate`).
   - State the goal, boundaries, and what stays out of scope.
   - Report a fault with **Report a bug** in the Bugs view (or `fleetctl bug add`). Its fix Task is made at once and the First Mate dispatches it.
5. **Sign off on Ship landings and pull requests.**
   - For local Ship landings, give your explicit sign-off (`fleetctl ship signoff <sprint-id> "<words>"`) before `fleetctl ship land <sprint-id>`.
   - For pull-request workflows, approve and merge via `fleetctl pr approve` and `fleetctl pr merge`.
6. **Review daily spend and close out.**
   - Run `fleetctl report daily` and `fleetctl spend --by ship` (or open **Spend and usage**) to spot runaway shields or blocked work before stepping away.

### First Mate Daily Loop

1. **Reconcile reality first.**
   - Run `fleetctl recover` after any core restart or session start before taking new work.
   - Run `fleetctl status` and `fleetctl bearings` to see in-flight Tasks, open decisions, and recent orders.
2. **Resolve the Spacedock and classify intake.**
   - Match every request to a commissioned repository (`fleetctl spacedock ls`). Commission uncommissioned repos with `fleetctl commission`, check `.fleet/ops.toml` with `fleetctl charter check`, and repair damaged silos with `fleetctl doctor --fix`.
   - Classify each request as **build** (changes code; default) or **scout** (investigates and reports findings only). Never start code changes from a scout report without a clear build instruction.
3. **Record Tasks in the plan and delegate down the chain.**
   - Add every Task with `fleetctl task add` (setting `--parent`, `--priority`, and `--after` for true dependencies).
   - Hand Planet-level work to the Planet's **Admiral** and Ship-level work to the Ship's **Captain** so each agent's context stays small.
   - Run independent Tasks in parallel; serialize only for real dependencies, shared external state, or incompatible migrations.
4. **Supervise with tools, not memory.**
   - Answer status questions straight from `fleetctl status` (never by opening Berths, terminals, or branches unless `fleetctl status` shows something unclear).
   - Stay silent while healthy Commanders are working; empty checks and elapsed time are not updates for the owner.
   - Steer stalled or off-course Commanders only through `fleetctl inbox send <task> "<line>"`.
5. **Review, accept, merge, and tear down finished work.**
   - When a Commander reports `done`, inspect its diff with `fleetctl berth diff <task>`.
   - Verify three things: the repository's check passed (`bun run check` for FleetCommand), the diff matches the Task and stays in scope, and the Task's try-it steps were run.
   - If all three hold: run `fleetctl task accept <task> "<what you checked>"`, merge with `fleetctl ship merge <task>`, mark `fleetctl task done <task>`, and clean up with `fleetctl teardown <task>`.
   - If any check fails: reject or steer back via `fleetctl task reject` or `fleetctl inbox send`.

### After a Restart or Reboot

A restart of `herdr-core` or a machine reboot must be a non-event:

1. Start `herdr-app` (or `hc server start`) and confirm `fleetctl hc status` exits `0`.
2. In each commissioned Spacedock, run `fleetctl recover` to see every Task labelled `running`, `stopped responding`, or `left over`, along with exact next commands.
3. For a Task with unmerged commits, review (`fleetctl berth diff`), accept (`fleetctl task accept`), and merge (`fleetctl ship merge`) before running `fleetctl teardown`. Never advise discarding uncommitted work.
4. Run `fleetctl hq` to restart the First Mate and confirm the watcher (`fleetctl watch status`).

### On a Mac

- Open FleetView (`herdr-app`) and press `Ctrl+Shift+D` for the **Dashboard** or `Ctrl+J` to jump to the next waiting item.
- Start or focus the First Mate from `zsh` with `fleetctl hq`.
- Disable OS blocked-work notifications during quiet work by setting `FLEETCTL_NO_ALERTS=1` in your environment.

![Dashboard screen showing daily overview across fleets in FleetView on macOS](img/mac-dashboard.png)

### On Windows (PC)

- Open FleetView (`herdr-app`) and press `Ctrl+Shift+D` for the **Dashboard** or `Ctrl+J` to jump to the next waiting item.
- Start or focus the First Mate from PowerShell with `fleetctl hq`.
- The Windows owner warning box script lives inside the repository at `scripts/warn-owner.ps1` (never outside the repos folder).
- Disable OS blocked-work notifications in PowerShell with `$env:FLEETCTL_NO_ALERTS = '1'`.

Everyday PowerShell commands (environment variables set this way last only for that PowerShell window):

| Task | PowerShell |
| --- | --- |
| Try something on a throwaway fleet | `$env:FLEET_HOME = "$env:TEMP\fleet-try"` |
| Try the screens in a throwaway Herdr home | `$env:HERDR_APP_HOME = "$env:TEMP\herdr-try"` |
| Turn the insignia icon step off | `$env:FLEETCTL_NO_ICON = '1'` |
| Restore the original Herdr icon | `fleetctl icon restore` |
| Save a secret without putting it on the command line | `Get-Content .\value.txt -Raw \| fleetctl secret set <name> -` (then delete `value.txt`) |
| Open a FleetView screen from a script | `herdr-app do fleet-view.dashboard` or `herdr-app do fleet-view.decisions` |
| Save the window as a picture | `herdr-app shot "$env:TEMP\shot.png"` |
| See what the window shows | `herdr-app status` and `herdr-app ls` |

![Dashboard screen showing daily overview across fleets in FleetView on Windows (PC)](../user/img/pc-dashboard.png)

---

## 2. Chain of Command

FleetCommand follows a strict single-line chain of command (decisions D18 and D31). Every rank reports **one link up** and holds **only its own scope**. Keeping each rank's scope narrow keeps context windows small, reduces token spend, and prevents drift.

```mermaid
flowchart TD
    FA["Fleet Admiral (Owner - Human)"] --> Orch[Orchestrator, one at the top]
    Orch --> Dir["Director (code, not a model)"]
    Dir --> FM1["First Mate (Fleet A - Mac)"]
    Dir --> FM2["First Mate (Fleet B - Windows PC)"]
    FM1 --> Adm["Admiral (1 per Planet / Epic)"]
    Adm --> Cdr["Commodore (1 per Space Station / Feature)"]
    Cdr --> Cpt["Captain (1 per Ship / Sprint)"]
    Cpt --> Cmd["Commander (1 per Task, in own Berth)"]
    Cmd --> Fgt["Fighter / Lieutenant (1 per Target, on request)"]
```

The diagram below sets each rank beside its plan level (Epic > Feature > Sprint > Task > Work item) and the machines (Sectors) that give the agents compute, memory and models. It also shows what each rank gets (context, skills and tools) and what it hands down. `bun scripts/ranks-diagram.ts` draws it from `src/chain.ts`, so it follows the code. Run it again after a rank changes.

![The chain of command: each rank from the Fleet Admiral down to a Fighter, beside its plan level and the Sectors, with what it gets and what it hands down](img/chain-of-command.svg)

The same chain as a picture.

![The FleetCommand chain of command, from top to bottom: Fleet Admiral (you), Orchestrator, Director, First Mate (one machine), Admiral (epic), Commodore (feature), Captain (sprint), Commander (task), Fighter (work item). Each layer gets exactly what it needs.](img/chain-of-command.webp)

### Ranks and Scoped Context

Run `fleetctl chain` to print the full rank table, or `fleetctl chain <item-id>` to see the chain above a specific item and the exact context its holder receives.

| Rank (Screen name) | Plain word | Count | Holds (and nothing wider) | Reports to |
| --- | --- | --- | --- | --- |
| **Fleet Admiral** | Owner | 1 (human) | Entire fleet, all repositories, final approval | — |
| **Orchestrator** | Top orchestrator | 1 across all fleets | What the Fleet Admiral says + one-line status from each First Mate | Fleet Admiral |
| **Director** | Placement (code, not a model) | 1 for all fleets | Which machine has room, and the caps and spawn order of the charter's `[director]` table | Orchestrator |
| **First Mate** | Supervisor | 1 per fleet (machine) | Its own machine's Spacedocks, Planets, and Admirals | Director |
| **Admiral** | Epic orchestrator | 1 per Planet | Planet brief: Space Stations and Ships by title and status (no Task detail) | First Mate |
| **Commodore** | Feature orchestrator | 1 per Space Station | Its Space Station and its Ships by title and status (no Task detail) | Admiral |
| **Captain** | Sprint orchestrator | 1 per Ship (small or big) | Its Ship branch, bridge log, and that Ship's Tasks | Commodore |
| **Commander** | Worker agent | 1 per Task | Its single Task, Targets, and isolated Berth | Captain |
| **Fighter** (`Lieutenant`) | Sub-agent | On Commander request | One Target (single work item) inside the Commander's Berth | Commander |

Key rules from decisions D18 and D31:

- **Each Space Station has its Commodore** (decision D31). No agent is started for this rank yet, so orders and reports for its Ships still pass between the Admiral and the Captain.
- **Every Ship has a Captain.** Small and big Ships alike get a Captain when `fleetctl captain start <sprint-id>` runs.
- **Vice Admiral is no longer a rank.** Its watcher health checks (`fleetctl plan health`) remain automated checks read by First Mates and Admirals.
- **Each machine is its own fleet (decision D17).** When both Mac and Windows run a First Mate, `fleetctl topology` and FleetView's **Fleet topology** screen display both, one under each fleet.

### How Orders and Reports Flow

| Link | Order down | Report up |
| --- | --- | --- |
| Orchestrator ↔ First Mate | `fleetctl orchestrator order <fleet\|local> "<line>"` | `fleetctl orchestrator report "<line>"` |
| First Mate ↔ Admiral | `fleetctl admiral send <planet> "<line>"` | `fleetctl admiral send <planet> "<line>" --to first-mate` |
| Admiral ↔ Captain | `fleetctl captain send <ship> "<line>"` | `fleetctl captain send <ship> "<line>" --to admiral` |
| Captain / First Mate ↔ Commander | `fleetctl inbox send <task> "<line>"` | `fleetctl report <state> "<line>" [--key <slug>]` |
| Ship commanding officer → Supervisor | — | `fleetctl ship report <state> "<line>" [--ship <id>]` |

Commander report states are `working`, `needs-decision`, `unknown`, `blocked`, `paused`, `done`, and `failed`. Reports are sparse and supervisor-actionable. Keyed `needs-decision`, `unknown`, `blocked`, or `paused` reports stay open until closed with `fleetctl report resolved "<line>" --key <slug>`. `unknown` says something could not be established and is held as a question; a guess reported as fact is a failure. `done` on a build Task needs `--proof` with the file `fleetctl proof run` wrote.

### Communication and Address Rules

- **Addressing the owner:** The First Mate addresses the owner as **"Fleet Admiral"** at least once in every chat message (including bad news), without forcing it into every sentence.
- **Chat only:** Never put "Fleet Admiral" or any direct address in a commit message, pull request description, brief, code, or code comment.
- **No agent co-authors:** Never add an agent name or trailer line (`Co-Authored-By:`, etc.) to a commit message.
- **Commanders and Fighters never address the owner:** All Commander communication goes through the chain of command (`fleetctl report` and inbox acknowledgements).
- **Direct owner intervention is authoritative:** If the owner types directly into a Commander's terminal, the Commander treats it as authoritative and mentions it in its next report; the First Mate reconciles it at the next review.
- **Speak in outcomes, not mechanics:** The First Mate reports plain outcomes (the fix, finding, decision, blocker, or credential needed) rather than raw ledger records, labels, or terminal addresses. Use plain words with the owner: "isolated copy" for Berth, "cleanup" for teardown, "instructions" for brief, and "stopped responding" for a lost Commander.
- **One clean final message:** The First Mate's final reply in a turn stands alone with every outcome, consequence, decision needed, and link or identifier. Use `Fleet Admiral, all quiet.` only for a true no-op.

### On a Mac

- Open **Ship's Log** (`Ctrl+K` → `Ship's Log` or `herdr-app do fleet-view.shipslog`) to inspect the live chain of command, orders, acknowledgements, and reports across your fleets. Its **Fleet** and **Spacedock** pickers narrow the log. In a terminal, `fleetctl shipslog --all` reads every spacedock in one call.
- Open **Fleet topology** (`Ctrl+K` → `Fleet topology` or `herdr-app do fleet-view.topology`) to verify which First Mates and Commanders are active on macOS and connected machines.

![Ship's Log showing chain of command and live orders in FleetView on macOS](img/mac-shipslog.png)

![Fleet topology showing fleets, First Mates, and Commanders in FleetView on macOS](img/mac-topology.png)

### On Windows (PC)

- Open **Ship's Log** (`Ctrl+K` → `Ship's Log`) and **Fleet topology** (`Ctrl+K` → `Fleet topology`) in FleetView on Windows the same way.
- Start the single top Orchestrator on whichever machine you prefer with `fleetctl orchestrator start`; starting a second Orchestrator on the other machine is automatically refused while one is live. Check where it runs with `fleetctl orchestrator status`.
- **SSH from the PC to the Mac:** Windows reaches the Mac using its built-in OpenSSH client (`C:\Windows\System32\OpenSSH\ssh.exe`) with a host block in `%USERPROFILE%\.ssh\config`:

  ```sshconfig
  Host my-mac
    HostName <mac-lan-ip>
    User <mac-user>
    HostKeyAlias my-mac.local
    BatchMode yes
  ```

  - `Host` matches the Sector name `hc machine ls` reports.
  - `HostName` uses the Mac's LAN address because `.local` often fails to resolve on Windows; `HostKeyAlias` shares one `known_hosts` entry between the IP and `.local` name.
  - `BatchMode yes` requires key-based login (default keys such as `%USERPROFILE%\.ssh\id_ed25519` authorized in the Mac's `~/.ssh/authorized_keys`) with no password prompts.
  - Verify from PowerShell with `ssh my-mac "echo ok"` and `hc machine ls`.
  - When running a Mac command from PowerShell over `ssh`, wrap the remote command in single quotes (`'...'`) so `$HOME` and `$PATH` reach the Mac shell unexpanded:

    ```powershell
    ssh my-mac 'export PATH=$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH; cd ~/Documents/GitHub/FleetCommand && fleetctl --version'
    ```

![Ship's Log showing chain of command and live orders in FleetView on Windows (PC)](../user/img/pc-ships-log.png)

![Fleet topology showing fleets, First Mates, and Commanders in FleetView on Windows (PC)](../user/img/pc-topology.png)

---

## 3. What Needs the Owner

The First Mate keeps work moving without interrupting the owner for routine engineering choices, while stopping immediately whenever a decision crosses an owner boundary.

```mermaid
flowchart TD
    Q["Question or action arises"] --> Gate{"Destructive, irreversible, security, credential, spend, PR merge, or Ship land?"}
    Gate -- "No" --> FM["First Mate decides, acts and says so in its next report"]
    FM --> Send["Send answer via inbox and close key"]
    Gate -- "Yes (needs owner)" --> Hold["Hold Task and ask Owner once, never again"]
    Hold --> Form["Evidence + Consequence + 2-4 Options + Recommendation"]
    Form --> Ans["Owner answers via Decisions screen or hold answer"]
    Ans --> Resume["Record exact words, send via inbox, reopen Task"]
```

### Decision Authority Matrix

| Action or Decision | Who Decides | Command / Rule |
| --- | --- | --- |
| Routine Commander implementation choice inside Task scope | **First Mate** | Record with `fleetctl hold answer`, send with `fleetctl inbox send`, close key with `fleetctl report resolved` |
| Accept and merge a checked Task into its Ship or default branch | **First Mate** (or Owner) | `fleetctl task accept` + `fleetctl ship merge` once checks, scope, and try-it steps pass |
| Steer, retry, or re-dispatch a stalled Commander | **First Mate** | `fleetctl inbox send`, `fleetctl recover`, `fleetctl dispatch` |
| Land a Ship onto the default branch | **Owner only** | Owner runs `fleetctl ship signoff <ship> "<words>"` before `fleetctl ship land` |
| Merge a pull request | **Owner only** | `fleetctl pr approve` and `fleetctl pr merge` require the owner's word |
| Discard uncommitted or unmerged work (`--force` teardown or decommission) | **Owner only** | Never pass `--force` unless the owner names that Task to discard |
| Destructive or irreversible operations (force push, history rewrite, deleting files/leftovers) | **Owner only** | Review `fleetctl fleet leftovers` before deleting anything outside the repos folder |
| Security-sensitive changes, credentials, tokens, or logins | **Owner only** | Store via `fleetctl secret set <name> -`; never ask agents to invent workarounds |
| Spending money or raising a Ship's budget shield | **Owner only** | Hold the Ship when shield is exhausted (decision D16); owner runs `fleetctl ship resume <ship> --budget <usd>` |
| Work that falls outside a Task | **First Mate** | It becomes its own Task in the plan, not a question |
| Any other open choice, or unclear scope | **First Mate** | Decide from the Task's description, the charter and the owner's standing orders, act, and say what was decided in the next report |
| Skip the merge guard (`--skip-check`) | **Owner only** | Pass the owner's own words: `--skip-check "<words>"` |
| Start an Assimilation's build | **Owner only** | The owner presses **Build** (`fleetctl assimilation build <id>`) |
| Project-wide architectural decisions | **Owner only** | Record in `docs/decisions.md` with the owner's exact words |

### How Decisions and Holds Work

1. **Commander needs a decision:** The Commander runs `fleetctl report needs-decision "<question>" --key <slug>` with 2 to 4 `--option` / `--reason` pairs and `--recommend <number>` (plus `--multi` when several options may be chosen). The report is held as a decision on the Commander's Task at once, so it is on the Decisions page with nobody running `fleetctl hold`. Answering it closes the report's key; the Commander's own `fleetctl report resolved --key <slug>` closes the decision.
2. **First Mate checks authority:**
   - If the choice is routine and inside Task scope, the First Mate answers it directly and notifies the Commander.
   - If the choice needs the owner, the First Mate creates a held decision task (`fleetctl hold <task-id> ...`), sets the Task blocked (`fleetctl task block`), and asks the owner once. It never restates the question in a later report (`fleetctl status` keeps it in view) and carries on with every Task the hold does not block.
3. **Owner answers:**
   - In FleetView's **Decisions** screen (`Ctrl+K` → `Decisions`), click **Decide** on the held item.
   - Or on the command line:
     ```sh
     fleetctl hold list
     fleetctl hold answer <hold-id> --option 1 --words "Use TOML to match ops.toml"
     ```
   - Either way, the watcher wakes the First Mate within seconds with the decision id, the project and the owner's words, in any project and from any machine. Automatic approvals do not wake it.
4. **Resuming work:** Once answered, the First Mate sends the decision via `fleetctl inbox send`, ensures the open key is closed with `fleetctl report resolved`, and reopens the Task with `fleetctl task start`. Completing a Task with an open hold is refused automatically by the plan store.

Two kinds of decision need no hold made by hand:

- **Recorded decisions.** An open decision written in a spec or ticket under `.scratch/`, or in an ADR under `docs/adr/`, is held by `fleetctl bearings` on its first run, which is also what the Decisions screen reads. A decision already held by hand is not held twice. When the owner answers, the hold's Task writes the answer back into the record.
- **The docs update.** A merge that changes the manuals opens one decision, **"The manuals changed: publish the docs update?"**, listing the changes since the last publish. With `[docs] auto_publish = true` in `.fleet/ops.toml`, the merge publishes them by itself and says so once in the First Mate chat, and the decision appears only when a publish fails. The Decisions screen shows whether the publish is running, published or failed. A new question offers three choices: **Publish this and later changes** (recommended, a yes that lasts), **Publish this once**, and **Not now**. Only an answer to such a question lasts; an answer given before this counts once. Your answer holds until you change it: after **Publish this and later changes**, later manuals changes publish with no new question; after **Not now**, nothing is published and you are not asked again. To change it, tell the First Mate (`fleetctl hold docs-answer publish|not-now|ask`). A First Mate's own answer does not hold. An answer you type in your own words stops publishing until the First Mate, who is told your words, sets which you meant. A deferred question stops publishing until it is answered. A stop given while the Mac builds holds back the push; a machine with GitHub access pushes by itself as soon as it has built, so a stop given during that build is too late.

### Escalation Format

Every escalation or objection to the owner leads with facts in this exact order:

1. **Evidence:** what happened or what was observed.
2. **Consequence:** what breaks, blocks, or changes if left alone.
3. **Options:** 2 to 4 concrete choices with reasons.
4. **Recommendation:** the option the First Mate advises and why.

### Override Rules

- A current, explicit, concrete instruction from the owner overrides a standing rule **within its exact scope only**.
- Never infer an override, widen it, or carry it over to another Task.
- Destructive, irreversible, security-sensitive, discard, and merge actions still require the owner to name the specific action.
- Otherwise, when scope is unclear or a choice is open, the First Mate decides from the Task's description, the charter and the standing orders, acts, and says what it decided in its next report. It does not stop to ask.
- The final message of a turn asks no questions and lists nothing as "waiting on you": a held decision is asked once, when it is first held.

### The Owner's Standing Orders

The owner's standing orders live in the charter of the repo that holds the fleet home, under `[owner_orders]`, one line each:

```toml
[owner_orders]
orders = [
  "Push merged work as soon as it is ready, without asking.",
]
```

`fleetctl hq` writes them as the last section of the First Mate's `AGENTS.md`, so they hold in every session. They count as explicit owner instructions, but never lift a safety boundary. A charter that fails `fleetctl charter check` stops `fleetctl hq`.

### On a Mac

- Open the **Decisions** screen (`Ctrl+K` → `Decisions` or `herdr-app do fleet-view.decisions`) to see every held decision grouped by Spacedock, with options and recommendations ready for one click.

![Decisions screen showing held questions waiting on the owner in FleetView on macOS](img/mac-decisions.png)

### On Windows (PC)

- Open the **Decisions** screen (`Ctrl+K` → `Decisions`) in FleetView on Windows, or run `fleetctl hold list` and `fleetctl hold answer` in PowerShell.
- Use `fleetctl bearings` in PowerShell to inspect open decisions and held Ships across all registered Spacedocks in one view.

![Decisions screen showing held questions waiting on the owner in FleetView on Windows (PC)](../user/img/pc-decisions.png)

---

## 4. Safety Rules

Safety rules protect repositories, git history, secrets, and budgets. No agent may bypass them.

### Prime Directives

1. **First Mate never writes to a project.** The First Mate does not edit files, commit, or run state-changing commands inside a repository or a Berth. Only Commanders change project files, inside their own Berths, on `fleet/cmd/<task>` branches.
2. **Merge only checked, accepted work.** A Commander never accepts its own work (`fleetctl task accept` and `fleetctl task reject` refuse from inside a Berth or an agent terminal). A Task cannot be marked `done` without an acceptance record.
3. **Never tear down unlanded work.** `fleetctl teardown <task>` refuses a Berth with uncommitted changes, unmerged commits, or no `done` report. Use `--force` only when the owner explicitly orders that Task's work discarded.
4. **Commanders never address the owner.** All Commander status flows up the chain of command via `fleetctl report`.
5. **Report outcomes faithfully.** If a check fails or a step is blocked, report the exact failure with evidence rather than working around it.

### Workspace and Git Isolation

- **Work only in your Berth and task branch.** Commanders work exclusively in `.fleet/spacedock/cmd-<task>/` on `fleet/cmd/<task>`.
- **Never change, merge into, or push to `main` from a Berth.** Keep the main checkout clean (`git status --porcelain` empty).
- **Never touch another agent's Berth.** Every Commander is isolated to its own copy.
- **Run the repo check before reporting done.** For FleetCommand, run `bun run check` (lint, format check, typecheck, tests, and `fleetctl --version`), run the Task's try-it steps, and run `fleetctl proof run` before running `fleetctl report done` with its `--proof` file.
- **Discoveries stay out of scope.** An idea for extra cleanup or follow-up work goes into a report or a new Task, never into the current Task's branch.
- **Never change the checking rules.** Do not add, delete or change a guarded file (`biome.json`, `biome.jsonc`, `tsconfig.json`, `Makefile`, `justfile`, `.pre-commit-config.yaml`, and each present ecosystem's lint and test configs, such as `eslint.config.*`, `ruff.toml`, `.golangci.yml` or `clippy.toml`) or the `scripts` of a `package.json` or the tool sections of a `pyproject.toml` or `setup.cfg` unless the Task names that file. The charter's `[verify] guarded` list adds to these. The merge guard refuses such a branch.

### Secrets and Public-History Cleanliness

Because FleetCommand will become a public repository (decision D6), every commit must stay clean (`docs/what-not-to-commit.md`):

- **Never put secrets in chat, reports, commits, files, or command arguments.** Store every credential in the OS secret store via `fleetctl secret set <name> -` (reading from stdin).
- **Use secret-safe wrappers:** Run tools with secrets via `fleetctl run --secret <name>=<ENV> -- <cmd>`, `fleetctl git --secret <name> -- <git-args>`, or `fleetctl api --secret <name> ...`. Child output is automatically masked (`***`).
- **Never commit user home paths.** Use `~` or placeholders instead of `/Users/<name>`, `C:\Users\<name>`, or `/home/<name>`.
- **Never commit personal names.** Refer to the owner as "the owner" or "the Fleet Admiral" (in chat only).
- **Never commit third-party code without a confirmed licence.** Record carried components and SPDX identifiers in `NOTICE`.
- **Verify screenshots before committing.** Confirm no API keys, bearer tokens, passwords, or private overlays appear in any screenshot.
- **Run the secrets check:** `bun run check:secrets` scans staged changes for API keys, private keys, and user home paths. Enable the repo hooks locally with `git config core.hooksPath .githooks`.

### Storage Under the Repos Folder

- **Everything FleetCommand keeps lives under the repos folder.** Scripts go in `<repo>/scripts/`, logs and screenshots go in `<repo>/.fleet/`, and the fleet home lives at `<fleet root>/FleetCommand/.fleet/home` (ignored by git).
- **Nothing goes in profile folders or system temp.** The askpass helper for `fleetctl git`/`run` uses `<fleet home>/tmp/`, not the OS temp directory.
- **Never delete leftovers without approval.** Run `fleetctl fleet leftovers` to list old files outside the repos folder; delete them only after the owner approves.

### Core, Class, and Budget Guardrails

- **Never tamper with the default `herdr-core` session.** Run `fleetctl dispatch` against the default core only; never stop, restart, or reconfigure it by hand, and never create, signal, or kill terminals outside `fleetctl` commands. Private cores are for automated tests only.
- **Never work around a blocked Ship Class or route.** A missing program, failed sign-in, or unsupported Ship Class is a blocker to report, not a reason to silently switch classes or routes.
- **The owner's provider routes are fixed and enforced.** oMLX only through OpenCode (never Codex), Antigravity through its login, Perplexity in Chrome; never an API key. `fleetctl dispatch` and `fleetctl agent launch` refuse a class other than `opencode` with any local flag (`provider_route`).
- **Respect Ship budget shields (decision D16).** When a Ship exhausts its dollar shield, further hosted requests stop and the watcher wakes the First Mate. Hold the Ship and escalate to the owner; never bypass the shield. Local models (such as oMLX) have zero dollar cost and do not consume shields.
- **Auto-restart circuit breaker.** If the watcher pauses auto-restarts after 3 restarts in 15 minutes, diagnose the root cause before running `fleetctl watch reset-restarts <spacedock>/<agent>`.

### Never Lose Work

- **Commit at each working step** on the Berth's branch (WIP commits are fine), not only at the end.
- **Every `fleetctl report` pushes the branch** `fleet/cmd/<task>` to `origin`. A failed push prints one warning; the report still lands.
- **The watcher backs this up.** Every 5 minutes it pushes each `fleet/cmd/*` branch that differs from origin, and it tells an agent whose Berth has held uncommitted changes for 30 minutes to commit. A closed agent is not told.

### The Merge Guard

`fleetctl ship merge` and `fleetctl berth merge` refuse, moving nothing, when:

1. the branch changes a checking-rules file (`biome.json`, `biome.jsonc`, `tsconfig.json`, `package.json` scripts, the tool sections of `pyproject.toml` or `setup.cfg`, `Makefile`, `justfile`, `.pre-commit-config.yaml`, or a present ecosystem's lint or test config) its Task does not name; or
2. the repository's check (`[verify] check`, else the `check` script) fails on the merged tree, run in `<repo>/.fleet/merge-check/<task>`.

Only the owner's explicit word skips it: `--skip-check "<the owner's words>"`. The words are kept on the merge record.

### On a Mac

- **Secret store:** FleetCommand's own keychain file, `~/Library/Application Support/FleetCommand/secrets.keychain-db` (service `fleetctl`), which works from FleetView and over SSH. Never store raw tokens in `~/.zshrc` or repo files.
- **Repos folder:** `~/Documents/GitHub/` (fleet home at `~/Documents/GitHub/FleetCommand/.fleet/home`).
- **Pre-commit check:** Run `bun run check:secrets` and `bun run check` in `zsh`.

### On Windows (PC)

- **Secret store:** Windows Credential Manager (service `fleetctl`). Never store raw tokens in PowerShell profiles or repo files. Pipe secrets in via `Get-Clipboard | fleetctl secret set <name> -` or `Get-Content .\value.txt -Raw | fleetctl secret set <name> -` (then delete `value.txt`).
- **Repos folder:** `C:\Code\` (fleet home at `C:\Code\FleetCommand\.fleet\home`). Do not write new files to `C:\fc-work` or `%LOCALAPPDATA%\FleetCommand`.
- **Insignia control:** Set `$env:FLEETCTL_NO_ICON = '1'` to disable icon updates in a PowerShell session, or run `fleetctl icon restore` to restore the original Herdr icon.
- **Line endings:** Keep LF (`\n`) everywhere (`.gitattributes`). Run `bun run check:secrets` and `bun run check` in PowerShell or Git Bash.

---

## Index of Terms

| Term | Plain word / role | Covered in |
| --- | --- | --- |
| Admiral | Epic orchestrator (holds one Planet) | [2. Chain of Command](#ranks-and-scoped-context), [How Orders and Reports Flow](#how-orders-and-reports-flow) |
| Acceptance (`task accept`) | Owner or First Mate sign-off required before `done` | [1. Daily Loop](#first-mate-daily-loop), [3. What Needs the Owner](#decision-authority-matrix), [4. Safety Rules](#prime-directives) |
| Assimilation | Study programs, then grilling, spec, tickets and an owner-started build | [1. Daily Loop](#owner-fleet-admiral-daily-loop), [3. What Needs the Owner](#decision-authority-matrix) |
| Berth | Isolated git worktree for a Commander | [2. Chain of Command](#ranks-and-scoped-context), [4. Safety Rules](#workspace-and-git-isolation) |
| Budget shield | Dollar spending cap on a Ship (decision D16) | [3. What Needs the Owner](#decision-authority-matrix), [4. Safety Rules](#core-class-and-budget-guardrails) |
| Bug | A fault the owner reports; its fix Task is made at once | [1. Daily Loop](#owner-fleet-admiral-daily-loop) |
| Captain | Sprint orchestrator (holds one Ship; every Ship has one) | [2. Chain of Command](#ranks-and-scoped-context), [How Orders and Reports Flow](#how-orders-and-reports-flow) |
| Chain of command | Rank hierarchy from Fleet Admiral to Fighter (decision D18) | [2. Chain of Command](#2-chain-of-command) |
| Commodore | Feature orchestrator (holds one Space Station) | [2. Chain of Command](#ranks-and-scoped-context) |
| Commander | Worker agent completing one Task in its Berth | [2. Chain of Command](#ranks-and-scoped-context), [4. Safety Rules](#workspace-and-git-isolation) |
| Decision / Hold | Question held for the Fleet Admiral (`fleetctl hold`) | [1. Daily Loop](#owner-fleet-admiral-daily-loop), [3. What Needs the Owner](#how-decisions-and-holds-work) |
| Director | Code that places work on machines (decision D31) | [2. Chain of Command](#ranks-and-scoped-context) |
| Escalation | Evidence-first report to the owner with options and advice | [3. What Needs the Owner](#escalation-format) |
| Fighter (`Lieutenant`) | Sub-agent started by a Commander for one Target | [2. Chain of Command](#ranks-and-scoped-context) |
| First Mate | Supervisor agent of one fleet (machine) | [1. Daily Loop](#first-mate-daily-loop), [2. Chain of Command](#ranks-and-scoped-context), [3. What Needs the Owner](#3-what-needs-the-owner) |
| Fleet Admiral | The human owner | [1. Daily Loop](#owner-fleet-admiral-daily-loop), [2. Chain of Command](#communication-and-address-rules), [3. What Needs the Owner](#3-what-needs-the-owner) |
| Fleet home | Per-machine state folder (`FleetCommand/.fleet/home`) | [4. Safety Rules](#storage-under-the-repos-folder) |
| Inbox (`fleetctl inbox`) | Durable steering messages for a Task | [1. Daily Loop](#first-mate-daily-loop), [2. Chain of Command](#how-orders-and-reports-flow) |
| Merge guard | Checking-rules guard and the repo's check before any merge | [4. Safety Rules](#the-merge-guard) |
| Never lose work | Commit each step; reports and the watcher push branches | [4. Safety Rules](#never-lose-work) |
| Leftovers | Old FleetCommand files outside the repos folder | [3. What Needs the Owner](#decision-authority-matrix), [4. Safety Rules](#storage-under-the-repos-folder) |
| Orchestrator | Single top agent above every fleet's First Mate (decision D18) | [2. Chain of Command](#ranks-and-scoped-context), [How Orders and Reports Flow](#how-orders-and-reports-flow) |
| Override | Explicit, scoped owner instruction superseding a rule | [3. What Needs the Owner](#override-rules) |
| Owner's standing orders (`[owner_orders]`) | Charter lines `fleetctl hq` writes into the First Mate's contract | [3. What Needs the Owner](#the-owners-standing-orders) |
| Planet | Epic (Level 1 of build plan) | [2. Chain of Command](#ranks-and-scoped-context) |
| Prime directives | Five non-negotiable supervisor rules | [4. Safety Rules](#prime-directives) |
| Provider routes | oMLX via OpenCode, Antigravity login, Perplexity in Chrome | [4. Safety Rules](#core-class-and-budget-guardrails) |
| Recovery (`fleetctl recover`) | Post-restart reconciliation of Tasks, terminals, and Berths | [1. Daily Loop](#after-a-restart-or-reboot) |
| Scout Task | Read-only investigation Task (`--kind scout`) | [1. Daily Loop](#first-mate-daily-loop) |
| Secrets (`fleetctl secret`) | Credentials kept in Keychain / Credential Manager only | [4. Safety Rules](#secrets-and-public-history-cleanliness) |
| Sector | Host machine running its own fleet (decision D17) | [2. Chain of Command](#ranks-and-scoped-context) |
| Ship | Sprint (Level 3 of build plan) | [2. Chain of Command](#ranks-and-scoped-context), [3. What Needs the Owner](#decision-authority-matrix) |
| Ship's Log | FleetView screen showing chain-of-command reports and orders | [2. Chain of Command](#2-chain-of-command) |
| Space Station | Feature (Level 2 of build plan; held by its Commodore) | [2. Chain of Command](#ranks-and-scoped-context) |
| Spacedock | Commissioned git repository | [1. Daily Loop](#first-mate-daily-loop) |
| Target | Single work item inside a Task (Level 5 of build plan) | [2. Chain of Command](#ranks-and-scoped-context) |
| Task | Discrete unit of work (Level 4 of build plan) | [1. Daily Loop](#first-mate-daily-loop), [2. Chain of Command](#ranks-and-scoped-context) |
| Teardown (`fleetctl teardown`) | Close terminal, archive report, remove Berth | [1. Daily Loop](#first-mate-daily-loop), [4. Safety Rules](#prime-directives) |
| Vice Admiral | Automated watcher health checks (`fleetctl plan health`; not a rank) | [2. Chain of Command](#ranks-and-scoped-context) |
