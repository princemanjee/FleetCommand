# FleetCommand How-To Manual

Step-by-step recipes for everyday FleetCommand tasks. Each recipe uses only real `fleetctl` commands and real FleetView screens. Every recipe ends with a quick check so you can confirm it worked.

Plain words and FleetCommand screen names are paired throughout (see `GLOSSARY.md`). For example, a commissioned git repository is a **Spacedock**, a sprint is a **Ship**, an agent's isolated copy is a **Berth**, and a machine is a **Sector**.

## Table of Contents

- [End-to-End Task Flow](#end-to-end-task-flow)
- [1. Commission a Project](#1-commission-a-project)
- [2. Plan a Ship](#2-plan-a-ship)
- [3. Dispatch a Worker with Each Ship Class](#3-dispatch-a-worker-with-each-ship-class)
  - [Ship Class Overview](#ship-class-overview)
  - [Claude Code (`claude-code`)](#claude-code-claude-code)
  - [OpenAI Codex (`codex`)](#openai-codex-codex)
  - [Antigravity (`antigravity`)](#antigravity-antigravity)
  - [OpenCode (`opencode`) and oMLX via OpenCode](#opencode-opencode-and-omlx-via-opencode)
  - [Perplexity in Chrome (`perplexity`)](#perplexity-in-chrome-perplexity)
  - [Gemini CLI (`gemini`)](#gemini-cli-gemini)
  - [The Berth sandbox](#the-berth-sandbox)
- [4. Steer with the Inbox](#4-steer-with-the-inbox)
- [5. Review and Merge](#5-review-and-merge)
- [6. Tear Down](#6-tear-down)
- [7. Add a Machine](#7-add-a-machine)
- [8. Move the Fleet Home](#8-move-the-fleet-home)
- [9. Read Status and Spend](#9-read-status-and-spend)
- [10. Run an Assimilation](#10-run-an-assimilation)
- [11. Report a Bug](#11-report-a-bug)
- [12. Wait and Sync Across Two Machines](#12-wait-and-sync-across-two-machines)
- [13. Count What Failures Cost](#13-count-what-failures-cost)
- [Index of Terms](#index-of-terms)

---

## End-to-End Task Flow

Most recipes in this manual follow one lifecycle from commissioning a repository to cleaning up a finished agent's isolated copy.

```mermaid
flowchart LR
    A["Step 1: Commission repo"] --> B["Step 2: Plan Ship and Tasks"]
    B --> C["Step 3: Launch Ship and Dispatch Commander"]
    C --> D["Step 4: Steer via Inbox"]
    D --> E{"Check passes?"}
    E -- "No" --> D
    E -- "Yes" --> F["Step 5: Accept and Merge"]
    F --> G["Step 6: Tear Down Berth"]
```

---

## 1. Commission a Project

Commissioning registers a git repository as a **Spacedock** in your machine's fleet home and sets up its `.fleet/` folder.

### Prerequisites

- Git 2.20 or newer installed (`git --version`).
- A git repository with at least one commit.
- `fleetctl` installed and on `PATH` (`fleetctl --version`).

### Steps

1. Open a shell inside the repository (or pass its path to `fleetctl commission`).
2. Run:

   ```sh
   fleetctl commission
   ```

   This creates `.fleet/` at the repository root (`ops.toml`, `ships/`, `spacedock/`, `ledger/`, and `palace/`), adds `/.fleet/` to git's local exclude file so `git status` stays clean, registers the Spacedock in the fleet home, and mirrors the charter. Running it twice changes nothing.
3. Review `.fleet/ops.toml` and check that it is valid:

   ```sh
   fleetctl charter check
   ```

   Key settings in `.fleet/ops.toml`:
   - `name`, `sector`: repository name and hosting machine.
   - `[ship]`: `default_class`, `default_shell`, `default_budget_usd`.
   - `[merge]`: `policy` (`fast-forward`, `squash`, `merge-commit`, or `pull-request`).
   - `[berth]`: `location` (defaults to `.fleet/spacedock`).
   - `[spacedock]`: `base_branch` (the branch isolated copies start from and `ship merge` lands on; defaults to the branch `origin/HEAD` names).
   - `[verify]`: `check` (optional one-line verification command joined by `&&`) and `guarded` (optional repository-relative names or globs the merge guard refuses to change unless the Task names them).
   - `[routes]`: model routes per rank (`first_mate`, `captain`, `commander`, `lieutenant`).
4. Run the health check and confirm the Spacedock appears in the registry:

   ```sh
   fleetctl doctor
   fleetctl spacedock ls
   ```

### On a Mac

- Keep commissioned repositories under `~/Documents/GitHub/<repo>` so they sit under the default fleet root.
- Run commands in `zsh` (or bash). Verify `fleetctl` resolves cleanly with `which -a fleetctl`.

![The overview of the HarborShop Spacedock in FleetView on macOS](img/mac-spacedock-overview.png)

### On Windows (PC)

- Keep commissioned repositories under `C:\Code\<repo>` so they sit under the fleet root `$env:FLEET_ROOT` names.
- Run commands in PowerShell or Git Bash. Verify `fleetctl` resolves cleanly with `where.exe fleetctl`.
- `fleetctl commission` sets `core.longpaths` in the repository's local git config (decision D14) so long paths inside agent Berths do not break git operations.

![The overview of the RecipeBox Spacedock in FleetView on Windows (PC)](../user/img/pc-project-overview.png)

### How to verify

- `fleetctl charter check` prints `charter ok: ...` and exits `0`.
- `fleetctl doctor` prints `doctor ok: ...` and exits `0`.
- `fleetctl spacedock ls` lists the repository name and path with no `(missing)` flag.
- `git status --porcelain` is empty.

---

## 2. Plan a Ship

The build plan has five levels: **Planet** (`epic`), **Space Station** (`feature`), **Ship** (`sprint`), **Task** (`task`), and **Target** (`item`). Every Task sits under a Ship.

### Quick path (one command)

If you just need a Task right away, run:

```sh
fleetctl task add --title "Fix login timeout" --desc "Increase timeout to 10s and add a regression test."
```

When no plan exists yet, `fleetctl task add` creates one and puts the Task into `Default sprint` under `Default feature` and `Default epic`.

### Full structured path

1. Initialize an empty plan store:

   ```sh
   fleetctl plan init
   ```

2. Add a Planet (`epic`), Space Station (`feature`), and Ship (`sprint`):

   ```sh
   fleetctl plan add --level epic --title "Checkout v2"
   fleetctl plan add --level feature --parent P1 --title "Cart API"
   fleetctl plan add --level sprint --parent P1.SS1 --title "Core Endpoints"
   ```

3. Add Tasks to the Ship. Use `--priority` (`urgent`, `high`, `normal`, `low`) and `--after` for real dependencies:

   ```sh
   fleetctl task add --parent P1.SS1.SH1 --title "Add cart schema" --priority high --desc "Define schema and unit tests."
   fleetctl task add --parent P1.SS1.SH1 --title "Add cart routes" --after P1.SS1.SH1.T1 --desc "Expose POST and GET routes."
   ```

4. Launch the Ship to create its integration branch (`fleet/ship/sprint-P1.SS1.SH1`) and bridge log (`.fleet/ships/sprint-P1.SS1.SH1.toml`):

   ```sh
   fleetctl ship launch P1.SS1.SH1 --class claude-code --budget 25
   ```

   Launch does not check out any branch; your main working tree stays untouched.
5. Start the Ship's **Captain** (every Ship has a Captain under decision D18). Optionally start the Planet's **Admiral** when coordinating multiple Ships:

   ```sh
   fleetctl captain start P1.SS1.SH1
   fleetctl admiral start P1
   ```

6. Inspect the plan and chain of command:

   ```sh
   fleetctl plan list
   fleetctl ship ls
   fleetctl chain P1.SS1.SH1.T1
   ```

### On a Mac

- Open **Plan breakdown** in FleetView via the command palette (`Ctrl+K` → `Plan breakdown`) or from the command line:

  ```sh
  herdr-app do fleet-view.plan-tree
  ```

![Plan breakdown of HarborShop in FleetView on macOS, one Epic open down to its Features, Sprint, Tasks and work items](img/mac-plan-tree.png)

### On Windows (PC)

- In PowerShell, wrap multi-word `--title` and `--desc` strings in double quotes (`"..."`) so PowerShell passes each flag value as one argument.
- Open **Plan breakdown** in FleetView with `Ctrl+K` → `Plan breakdown`, or run `herdr-app do fleet-view.plan-tree`.

![Plan breakdown of RecipeBox in FleetView on Windows (PC), one Epic open down to its Feature, Sprints and Tasks](../user/img/pc-artifacts.png)

### How to verify

- `fleetctl ship ls` shows `P1.SS1.SH1` with its branch `fleet/ship/sprint-P1.SS1.SH1`, class, and commanding officer (`captain`).
- `fleetctl task list` lists your new Tasks in `backlog` or `todo` state.
- `git status --porcelain` is empty.

---

## 3. Dispatch a Worker with Each Ship Class

`fleetctl dispatch <task>` creates the Task's isolated copy (**Berth** at `.fleet/spacedock/cmd-<task>/` on branch `fleet/cmd/<task>`), renders the Task brief with `fleetctl brief render`, starts the chosen **Ship Class** in `herdr-core`, and sends the brief as its first message. If any step fails, dispatch rolls back earlier steps.

```mermaid
flowchart TD
    Start["Choose Ship Class"] --> Local{"Local model on oMLX?"}
    Local -- "Yes" --> LocalClass{"Which harness?"}
    LocalClass -- "OpenCode 2.x (the only one)" --> OC["--local --class opencode"]
    Local -- "No (hosted / browser)" --> Hosted{"Which task type?"}
    Hosted -- "General coding" --> CC["--class claude-code"]
    Hosted -- "OpenAI coding" --> CXH["--class codex"]
    Hosted -- "Antigravity agent" --> AGY["--class antigravity"]
    Hosted -- "Web research via Perplexity" --> PPLX["--class perplexity"]
```

### Ship Class Overview

Every class below is defined in `src/adapters.ts`:

| Class name | Program | Default cheap model | Local oMLX (`--local`) | Concurrency limit | Notes |
| --- | --- | --- | --- | --- | --- |
| `claude-code` | `claude` | `haiku` | No | None | Supports StarFleet Command routing and MCP; auto-answers folder-trust prompts. |
| `codex` | `codex` | `gpt-6-luna` | No (refused) | None | Supports StarFleet Command routing and MCP. Never runs on oMLX. |
| `antigravity` | `agy` | `gemini-3.8-flash-medium` | No | 5 live | Starts with `--dangerously-skip-permissions` and `-i <brief>`. |
| `opencode` | `opencode` | `opencode/big-pickle` | Yes | 5 live | Runs `opencode run --auto <brief>` to completion (with `--standalone` on OpenCode 2.x). OpenCode 1.19 or 2.x. |
| `perplexity` | `claude --chrome` | `haiku` | No | 5 live | Drives signed-in `perplexity.ai` in Chrome via Claude in Chrome. No API key. |
| `gemini` | `gemini` | `gemini-2.5-flash` | No | 5 live | Set aside: Gemini CLI 0.56 blocks individual Google sign-in. |

Common dispatch flags:

- `--kind build|scout`: `build` (default) changes code; `scout` investigates and reports findings only.
- `--class <name>`: override `.fleet/ops.toml`'s `ship.default_class`.
- `--model <id>`: choose a model for hosted classes.
- `--repo <dir>`: target another repository path.
- `--ready-timeout <seconds>`: wait longer for slow startup (default 60 seconds).
- `--no-window`: skip naming the Herdr space and tab.
- `--json`: print machine-readable output.

### Claude Code (`claude-code`)

1. Ensure `claude` is installed and signed in (`claude --version`).
2. Dispatch a build or scout Commander:

   ```sh
   fleetctl dispatch P1.SS1.SH1.T1 --class claude-code
   fleetctl dispatch P1.SS1.SH1.T2 --class claude-code --kind scout --model haiku
   ```

The adapter automatically answers Claude Code's folder-trust prompt and external `CLAUDE.md` import prompt so the worker starts cleanly.

### OpenAI Codex (`codex`)

1. Ensure `codex` is installed (`codex --version`).
2. For a hosted Codex worker:

   ```sh
   fleetctl dispatch P1.SS1.SH1.T1 --class codex --model gpt-6-luna
   ```

3. Codex never runs on oMLX. The owner's provider routes are enforced by `fleetctl dispatch` and `fleetctl agent launch`: `--class codex` with any local flag (`--local`, `--local-server`, `--local-model`, ...) is refused with a `provider_route` error before anything is made. Use OpenCode for oMLX (below).

### Antigravity (`antigravity`)

1. Ensure `agy` is installed on `PATH` and signed in (`agy --version`).
2. Dispatch a Commander (at most 5 Antigravity workers may run at once):

   ```sh
   fleetctl dispatch P1.SS1.SH1.T1 --class antigravity
   fleetctl dispatch P1.SS1.SH1.T1 --class antigravity --model gemini-3.8-flash-medium
   ```

The adapter passes `--dangerously-skip-permissions`, answers the folder-trust menu in the new Berth, and passes the brief via `-i`.

If `agy` is not signed in, it shows its sign-in screen. FleetCommand names that as a blocked launch: it stops, names the sign-in, and does not retry or move the Task to another Ship Class. Sign in with `agy` in a terminal on that machine, then dispatch again.

### OpenCode (`opencode`) and oMLX via OpenCode

OpenCode runs as `opencode run --auto <brief>`, with `--standalone` added when the installed OpenCode offers it (2.x does; 1.19, the npm release on Windows, does not and would end at once if given it). It works through the brief and exits when finished. At most 5 OpenCode workers may run at once.

On a local model (OmniRoute's `omniroute/<model>`, or `--local`) the worker runs as the OpenCode agent `fleet_local`, which has the rea tools off: their definitions alone are larger than a local model's context window. For OmniRoute the key comes from the secret store, never from a file or the command line; put it there once:

```sh
fleetctl secret set OMNIROUTE_API_KEY -
fleetctl dispatch P1.SS1.SH1.T1 --class opencode --model omniroute/local-coder
fleetctl dispatch P1.SS1.SH1.T1 --local --local-server https://192.0.2.10:20128/v1 --local-model local-coder --local-key OMNIROUTE_API_KEY
```

#### Hosted or default OpenCode worker

```sh
fleetctl dispatch P1.SS1.SH1.T1 --class opencode
```

#### Local oMLX worker via OpenCode

oMLX serves an OpenAI-compatible API on loopback (`http://127.0.0.1:8000/v1`) and needs no API key. `fleetctl dispatch` passes a per-launch `OPENCODE_CONFIG_CONTENT` JSON config defining the `fleet_local` provider so machine-wide OpenCode settings are never modified.

1. Confirm oMLX is reachable (or set up the provider entry once):

   ```sh
   fleetctl route provider setup
   fleetctl route provider ls
   ```

2. Dispatch an OpenCode Commander directly against oMLX on the machine hosting oMLX:

   ```sh
   fleetctl dispatch P1.SS1.SH1.T1 --local --class opencode \
     --local-server http://127.0.0.1:8000/v1 \
     --local-model Qwen3.8-27B-Uncensored-oQ4e-mtp
   ```

3. To avoid repeating flags on every dispatch, save defaults in `<fleet home>/local-route.json`:

   ```json
   {
     "server": "http://127.0.0.1:8000/v1",
     "model": "Qwen3.8-27B-Uncensored-oQ4e-mtp",
     "on": "my-mac"
   }
   ```

   Omit `"on"` on the machine that runs oMLX itself. Omit `"key"` for oMLX (if another OpenAI-compatible server needs a key, set `"key"` to the secret name stored via `fleetctl secret set`, never the raw key value). Then dispatch with:

   ```sh
   fleetctl dispatch P1.SS1.SH1.T1 --local --class opencode
   ```

   `--local` alone, with no `--class`, picks OpenCode.

#### The owner's provider routes

These routes are fixed, and dispatch enforces them rather than relying on anyone's memory:

| Provider | Route | Never |
| --- | --- | --- |
| oMLX | OpenCode, through its OpenAI-style API at `http://127.0.0.1:8000/v1` | Codex, an API key |
| Antigravity | its existing login (`agy`) | an API key |
| Perplexity | Claude in Chrome on the signed-in site | an API key |

The charter's `[routes]` may restate them (`omlx = "opencode"`, `antigravity = "login"`, `perplexity = "chrome"`); any other value is a charter error.

### Perplexity in Chrome (`perplexity`)

The `perplexity` Ship Class runs Claude Code with `--chrome` (`claude --chrome`) so it drives your signed-in `perplexity.ai` session in Chrome. No Perplexity API key is used or needed.

1. Open Chrome and confirm you are signed in to `https://www.perplexity.ai`.
2. Ensure Claude Code (`claude`) and the Claude in Chrome extension are active.
3. Put the question clearly in the Task's description, then dispatch:

   ```sh
   fleetctl task add --parent P1.SS1.SH1 --title "Check latest Bun release" \
     --desc "Ask Perplexity: what is the latest stable version of Bun? Report its answer."
   fleetctl dispatch P1.SS1.SH1.T3 --class perplexity
   ```

4. The adapter wraps the brief with `perplexityBrief`: the worker opens a new Chrome tab at `https://www.perplexity.ai/search?q=<question>`, waits for `Finished`, reads the text, closes the tab, and runs `fleetctl report done "<answer>"`. If Perplexity cannot be reached, it runs `fleetctl report blocked "<why>"`.

Limit: at most 5 `perplexity` workers may be live at once, and driving one Chrome window from several workers at once is not yet proven.

### Gemini CLI (`gemini`)

The `gemini` adapter exists (`gemini --approval-mode yolo --skip-trust -i <brief>`, max 5 live workers), but **Gemini CLI is currently set aside**. Gemini CLI 0.56 refuses individual Google sign-in ("This client is no longer supported for Gemini Code Assist for individuals... migrate to the Antigravity suite"), so launches stop as `blocked`. Use `--class antigravity` instead; never use a Gemini API key to bypass it.

### On a Mac

- oMLX runs locally on loopback (`http://127.0.0.1:8000/v1`), so `--local` connects directly with no SSH tunnel (`--local-on` is not needed).
- Open the **Tasks** view in FleetView (`Ctrl+K` → `Tasks`, or `herdr-app do fleet-view.tasks-page`) to watch dispatched Commanders live.

![Tasks and running agents screen in FleetView on macOS](img/mac-tasks.png)

### On Windows (PC)

- To reach oMLX running on the Mac Studio from Windows, pass `--local-on <mac-sector-name>` (matching your SSH host alias or `fleetctl sector ls` name):

  ```powershell
  fleetctl dispatch P1.SS1.SH1.T1 --local --class opencode `
    --local-server http://127.0.0.1:8000/v1 `
    --local-model Qwen3.8-27B-Uncensored-oQ4e-mtp `
    --local-on my-mac
  ```

  FleetCommand opens a private `ssh -N -L` tunnel terminal to the Mac's loopback port and closes the tunnel automatically when the agent exits.
- For npm `.cmd` shims (`opencode.cmd`, `gemini.cmd`), FleetCommand automatically unwraps the batch shim to call the underlying executable or `node` script directly so multi-line briefs are never broken by Windows batch parsing.
- For Codex on a local route on Windows, FleetCommand passes `--dangerously-bypass-approvals-and-sandbox` because Codex's Windows unelevated sandbox blocks child commands such as `fleetctl report`.
- Open the **Tasks** page in FleetView (`Ctrl+K` → `Tasks`) to watch Commanders running across both Windows and macOS.

![Tasks and running agents screen in FleetView on Windows (PC)](../user/img/pc-tasks.png)

### The Berth sandbox

The Berth sandbox is off by default. It is a fleet setting that puts an operating-system boundary around each Berth. With it on, a Commander started by `fleetctl dispatch` can write only inside its own Berth, the repository's git folder, the ledger and inbox, the temp folders and its harness's own state folders.

```sh
fleetctl sandbox            # show the setting
fleetctl sandbox on         # or: fleetctl sandbox off
```

- **On a Mac** the Commander runs inside `sandbox-exec` with a profile FleetCommand writes. No setup is needed.
- **On Windows** the Commander runs as a separate low-rights account. Its file rights are set once. Run the dry run first (it changes nothing), then apply it from an administrator PowerShell:

  ```powershell
  fleetctl sandbox setup
  fleetctl sandbox setup --apply
  ```

  Until setup is done the setting cannot be turned on, and a dispatch with it on is refused rather than started without a boundary.

FleetView's **Settings** page has the same switch in its **Berth sandbox** card. See [Settings](../user/README.md#23-settings).

### How to verify

- `fleetctl sandbox` prints the setting; after `fleetctl sandbox on`, a new dispatch starts its Commander inside the boundary.
- `fleetctl agent ls` lists the Commander terminal as `working` or `idle`.
- `fleetctl berth ls` lists the Task's Berth as `in-use` on branch `fleet/cmd/<task>`.
- `git status --porcelain` in the main repository checkout stays empty.

---

## 4. Steer with the Inbox

Never type directly into a Commander's terminal to steer it. Always use the **steering inbox** (`.fleet/ledger/inbox/<task>/`), which writes numbered message files (`0001.msg`, `0002.msg`, ...) that survive restarts and automatically notifies a running Commander.

### Steps

1. Send a single-line steering message to a Commander:

   ```sh
   fleetctl inbox send P1.SS1.SH1.T1 "Keep changes inside src/cart.ts; leave auth untouched."
   ```

   If the Commander is working, it gets the message at its next step (Claude Code, Antigravity and OpenCode) or at its next prompt; if it is idle, FleetCommand types the message into its terminal. The exact `fleetctl inbox ack` command comes with it. If it is offline, the file waits until it starts. If it runs on another machine, the message goes into the inbox there; `NOT SENT yet` means that machine did not take it, and it goes by itself once it does. A Commander cannot report `done` or `paused` while a message is unread: the refusal shows it the message.
2. See which messages the Commander has read and which not, with the age of each:

   ```sh
   fleetctl inbox list P1.SS1.SH1.T1
   ```

3. Inside the Berth, the Commander acknowledges a message once handled (moving it to `handled/`):

   ```sh
   fleetctl inbox ack P1.SS1.SH1.T1 1
   ```

   Inside the Berth the Task can be left out: `fleetctl inbox list` and `fleetctl inbox ack 1` use the Berth's own Task.

4. Steer higher ranks in the chain of command the same way:
   - **Captain (one Ship):**
     ```sh
     fleetctl captain send P1.SS1.SH1 "Run T1 before T2."
     fleetctl captain ack P1.SS1.SH1 1 --as captain
     ```
   - **Admiral (one Planet):**
     ```sh
     fleetctl admiral send P1 "Launch SH2 after SH1 lands."
     fleetctl admiral ack P1 1 --as admiral
     ```
   - **Orchestrator to a fleet's First Mate:**
     ```sh
     fleetctl orchestrator order local "Pause new work until P1 lands."
     ```

5. If a Commander seems stuck or after a `herdr-core` restart, check live terminals and run recovery before sending new orders:

   ```sh
   fleetctl agent ls
   fleetctl recover
   ```

### On a Mac

- View tasks and open the First Mate chat column side by side in FleetView (`Ctrl+K` → select your Spacedock → **Tasks** tab).

![Spacedock Tasks board and First Mate chat panel in FleetView on macOS](img/mac-spacedock-tasks.png)

### On Windows (PC)

- In PowerShell, wrap the message line in double quotes (`"..."`) and keep it on one line (multi-line messages are rejected by `fleetctl inbox send`).
- If a message contains literal double quotes, escape them with backticks (`` `" ``) in PowerShell or wrap the message in single quotes (`'...'`).
- View tasks and the First Mate chat column side by side in FleetView (`Ctrl+K` → select your Spacedock → **Tasks** tab).

![Spacedock Tasks board and First Mate chat panel in FleetView on Windows (PC)](../user/img/pc-project-tasks.png)

### How to verify

- `fleetctl inbox send` prints `sent 0001; ...` and exits `0`.
- `fleetctl inbox list <task>` lists pending messages, each with `read ... ago` or `not read yet, sent ... ago`, or prints `no messages` after the Commander runs `fleetctl inbox ack`.
- `fleetctl status --task <task>` shows every order and report in chronological order.

---

## 5. Review and Merge

An agent never accepts its own work. Only the **owner (Fleet Admiral)** or the **First Mate** may accept or reject a Task, and `fleetctl task accept` / `fleetctl task reject` refuse to run from inside a Berth or an agent terminal.

```mermaid
flowchart TD
    Done["Commander reports done"] --> Diff["fleetctl berth diff <task>"]
    Diff --> OK{"Diff in scope and check passes?"}
    OK -- "No" --> Rej["fleetctl task reject <task> <reason>"]
    Rej --> Loop["Commander fixes and reports done again"]
    OK -- "Yes" --> Acc["fleetctl task accept <task> <what was checked>"]
    Acc --> ShipQ{"Launched Ship?"}
    ShipQ -- "Yes (Ship branch)" --> SM["fleetctl ship merge <task>"]
    SM --> Ready{"All Ship Tasks merged?"}
    Ready -- "Local landing" --> Sign["Owner: fleetctl ship signoff <ship> <words>"]
    Sign --> Land["fleetctl ship land <ship>"]
    Ready -- "PR workflow" --> PR["fleetctl pr create -> verify -> approve -> merge"]
    ShipQ -- "No (default branch)" --> DM["fleetctl ship merge <task> or berth merge <task>"]
```

### Steps

1. Inspect the Commander's commits and diff against the default branch without changing any files:

   ```sh
   fleetctl berth diff P1.SS1.SH1.T1
   ```

   Optional filters: `--scope uncommitted` (uncommitted edits only), `--file <path>`, or `--json`.
2. Confirm the repository's checks passed and try-it steps were run.
3. Accept or reject the work from the main repository checkout (never from inside the Berth):
   - **To accept:**
     ```sh
     fleetctl task accept P1.SS1.SH1.T1 "Checked diff and ran bun run check; all tests pass."
     ```
   - **To reject** (sends feedback to the Commander's inbox, returns the Task to `doing`, and clears any prior acceptance):
     ```sh
     fleetctl task reject P1.SS1.SH1.T1 "Missing edge-case test for empty cart."
     ```

4. Merge the Task branch (`fleet/cmd/<task>`):
   - **Into a launched Ship branch** (or into the default branch when the Ship was not launched, following `.fleet/ops.toml`'s `merge.policy`):
     ```sh
     fleetctl ship merge P1.SS1.SH1.T1
     ```
   - **Directly into the default branch** (with the same acceptance, clean-tree, and conflict checks):
     ```sh
     fleetctl berth merge P1.SS1.SH1.T1
     ```

   Both commands build the merge in git's object database first, so a conflict leaves every branch untouched and names the conflicting files.

   Before either command moves a branch, the **merge guard** runs two checks:

   - **Checking rules.** A branch that adds, deletes or changes a guarded file (`biome.json`, `biome.jsonc`, `tsconfig.json`, `Makefile`, `justfile`, `.pre-commit-config.yaml`, and each present ecosystem's lint and test configs, such as `eslint.config.*`, `ruff.toml`, `.golangci.yml` or `clippy.toml`), or changes the `scripts` of a `package.json` or the tool sections of a `pyproject.toml` or `setup.cfg`, is refused and each file is named, unless the Task's title or description names that file. The charter's `[verify] guarded` list adds to these built-in files.
   - **The repository's check on the merged tree.** The check is the charter's `[verify] check` when set, else the `check` script of the merged tree's `package.json`. It runs on the commit that would land, in a worktree at `<repo>/.fleet/merge-check/<task>` with the packages of that commit's own lockfile, removed afterwards. A failing step refuses the merge and prints the step, its exit code and the last 30 lines of its output, and says so when main or the machine is at fault and not the branch.

   A refusal moves nothing and says `nothing was merged`. Only on the owner's explicit word, skip both checks with the owner's words:

   ```sh
   fleetctl ship merge P1.SS1.SH1.T1 --skip-check "<the owner's words>"
   ```

   The words are printed as a warning and kept on the merge record.
5. Mark the Task done (requires acceptance):

   ```sh
   fleetctl task done P1.SS1.SH1.T1
   ```

6. **Land a finished Ship** (requires the owner's explicit word):
   - **Local landing** (`fast-forward`, `squash`, or `merge-commit` policy):
     ```sh
     fleetctl ship signoff P1.SS1.SH1 "Approved to land after checking all tests"
     fleetctl ship land P1.SS1.SH1
     ```
   - **Pull-request workflow** (`pull-request` policy, using GitHub via `gh`):
     ```sh
     fleetctl pr create --ship P1.SS1.SH1
     fleetctl pr verify --ship P1.SS1.SH1
     fleetctl pr list
     fleetctl pr approve --ship P1.SS1.SH1
     fleetctl pr merge --ship P1.SS1.SH1
     ```

### On a Mac

- Run verification checks from your `zsh` shell (`bun run check` for FleetCommand, or the repository's `[verify].check` command).
- Remember `fleetctl task accept` and `fleetctl ship merge` must be run from the main repository checkout (for example `~/Documents/GitHub/<repo>`), never from `.fleet/spacedock/cmd-<task>/`.

### On Windows (PC)

- Run the same review, accept, and merge commands from PowerShell or Git Bash inside the main repository checkout (`C:\Code\<repo>`):

  ```powershell
  cd C:\Code\FleetCommand
  bun install
  bun run check
  ```

  On Windows, Bun 1.4.2 occasionally hits a segmentation fault mid-suite; `bun run test` splits tests into four groups and automatically reruns a crashed group. If one group still exits, run `bun run check` again.
- **Check both machines from the PC:** run `bun run verify:sectors` to run checks on Windows and on the paired Mac through `hc exec --on`, printing `windows: pass|fail` and `macos: pass|fail`. Pass `--machine my-mac --remote-path ~/Documents/GitHub/FleetCommand`, or copy `verify-sectors.example.json` to `.verify-sectors.json`.
- **Rebuild the Linux containers on the Mac:** run `bun run linux:containers` on the Mac (never the PC). It rebuilds the six containers, prints one `pass` or `FAIL` line each and joins each to the Mac's fleet as a Sector (`fc-ubuntu` to `fc-ubuntu-x64`, shown by `fleetctl sector ls`); reach one with `ssh -p <port> fleet@192.0.2.10` (ports 2221 to 2226, listed in `containers/linux/README.md`).
- **Run the Linux smoke test and test suite in the containers:** on the Mac, run `bun run smoke:linux` (add `-- --only <name>` for one container, `-- --no-suite` for the smoke steps only). It prints one `pass` or `FAIL` line per distribution and names the failing tests; logs are in `.fleet/linux/smoke/`. Commit first: the suite runs the last commit.
- **Run the Linux smoke test from Windows:** run `bun run smoke:linux` (requires WSL with `git`, `sh`, and `node`; prints `linux smoke: SKIPPED (<reason>)` when WSL is absent).
- **Build the Windows release and restore icons:** run `bun run release` then `bun run release:verify` to build `dist\fleetctl-windows-x64.exe` (with the insignia icon) alongside the macOS, Linux, and UI packages. To put the original Herdr icon back on Windows, run `fleetctl icon restore`.
- If the default branch is checked out in your main working tree, make sure it has no uncommitted tracked edits before running `fleetctl ship merge` or `fleetctl ship land`; git refuses to overwrite uncommitted files and leaves branches unchanged.

### How to verify

- `fleetctl task show P1.SS1.SH1.T1` prints the `accepted` record and status `done`.
- `fleetctl ship merge` prints `merged P1.SS1.SH1.T1 into ...` and exits `0`. A refused merge prints `nothing was merged` and the reason.
- `fleetctl ship land` prints `landed fleet/ship/sprint-... on ...` and moves the Ship status to `done`.

---

## 6. Tear Down

Tearing down a finished Commander closes its terminal, archives its report in `.fleet/reports/<task>.json` (and files it to Memory Alpha if configured), and removes its Berth worktree while keeping its git branch (`fleet/cmd/<task>`).

### Tear down one Commander

1. Ensure the Task's commits are merged and the Commander reported `done`.
2. Run:

   ```sh
   fleetctl teardown P1.SS1.SH1.T1
   ```

   Running `fleetctl teardown` a second time is safe and changes nothing.
3. If the owner explicitly tells you to discard uncommitted or unmerged work for a Task, pass `--force`:

   ```sh
   fleetctl teardown P1.SS1.SH1.T1 --force
   ```

   Never use `--force` without the owner's explicit instruction for that Task.

### Return or discard a Berth by hand

If no terminal is running and you only need to free or remove a worktree:

```sh
fleetctl berth return P1.SS1.SH1.T1           # cleans and keeps Berth for reuse (preserves installed dependencies)
fleetctl berth return P1.SS1.SH1.T1 --discard # removes worktree; keeps git branch
```

### Retire a whole Spacedock

To remove `.fleet/`, all Berths, the exclude entry, and the fleet-home registry entry (while leaving the git repository and all branches intact):

```sh
fleetctl decommission
```

`fleetctl decommission` refuses if any Berth has uncommitted or unmerged work (use `--force` only to discard). If a repository folder was already deleted or moved from disk, remove its stale registry entry with:

```sh
fleetctl spacedock rm <name-or-path>
```

### On a Mac

- Standard `git worktree remove` removes the Berth folder under `.fleet/spacedock/cmd-<task>/` cleanly.

### On Windows (PC)

- When a Berth contains deep `node_modules` paths, `git worktree remove` can fail with "Filename too long". FleetCommand automatically falls back to deleting the folder with Windows long-path names and pruning git's worktree metadata.

### How to verify

- `fleetctl agent ls` no longer lists the Commander terminal.
- `fleetctl berth ls` no longer lists the Berth as `in-use`.
- `.fleet/reports/<task>.json` exists for a torn-down Task.
- `git branch --list "fleet/cmd/<task>"` still shows the preserved branch.

---

## 7. Add a Machine

Each machine (**Sector**) runs its own independent fleet with its own fleet home, watcher, and First Mate (decision D17). Connecting machines through `herdr-core` lets you inspect and command every fleet from one place.

### Prerequisites

- Passwordless SSH works from this machine to the remote machine (`ssh <host> true`).
- `herdr-core` (`hc`), Git, and the **same release version** of `fleetctl` are installed on the remote machine.

### Steps

1. Add the remote machine as a `Host` entry in `~/.ssh/config` (with `HostName`, `User`, and key if needed).
2. Preview what `fleetctl sector import` will add from `~/.ssh/config`:

   ```sh
   fleetctl sector import --dry-run
   ```

3. Import the hosts into `herdr-core`:

   ```sh
   fleetctl sector import
   ```

   (You can also add a single machine directly with `hc machine add <name> <target>`, or install FleetCommand on a Mac, a PC or a Linux machine and join it in one step with `fleetctl sector add <user>@<host>`.)
4. Check connected Sectors and reachable fleets:

   ```sh
   fleetctl sector here
   fleetctl sector ls
   fleetctl fleet ls
   ```

   `fleetctl fleet ls` marks a Sector with a different `fleetctl` release version as incompatible and refuses to command it until both machines match.
5. Run any `fleetctl` command on the remote fleet with `--fleet <sector>` (add `--fleet-cwd <dir>` when targeting a specific remote repository):

   ```sh
   fleetctl --fleet <sector> spacedock ls
   fleetctl --fleet <sector> status
   fleetctl --fleet <sector> --fleet-cwd <remote-repo> agent ls
   ```

6. Run a plain non-`fleetctl` command on a Sector without opening a terminal:

   ```sh
   fleetctl exec --on <sector> -- git --version
   ```

7. View every connected fleet, First Mate, Spacedock, and running agent in one tree:

   ```sh
   fleetctl topology
   ```

8. To forget a remote machine from this fleet's machine list later (its files, fleet home, and secrets are left untouched):

   ```sh
   fleetctl sector rm <machine>
   ```

9. To name this machine's Sector and choose which Sectors the merge guard needs a pass from. Run with no names to see the current values first (the Sector name is set by `sector`, the paired list by `paired_sectors`, in the fleet settings):

   ```sh
   fleetctl sector set-name
   fleetctl sector pair
   fleetctl sector set-name fc-ubuntu
   fleetctl sector pair fc-ubuntu macos
   ```

   A name must be a machine herdr-core already knows (`fleetctl sector ls`), or this machine's own Sector for `pair`. `set-name` refuses a name another machine has, and both need the core running. `set-name` tells you when the paired list still names the old name.

> [!NOTE]
> The UI form for adding a machine with SSH or `sudo` passwords stays hidden by design because machine passwords require the owner's decision. Always connect machines via SSH keys and `fleetctl sector add`, `fleetctl sector import` or `hc machine add`.

### On a Mac

- `~/.ssh/config` holds your SSH host entries. Use short, lowercase host aliases (for example `Host my-pc`) that match your Sector name.
- View all connected machines and fleets in FleetView via `Ctrl+K` → `Fleet topology` (`herdr-app do fleet-view.topology`).

![Fleet topology across two connected machines in FleetView on macOS](img/mac-topology.png)

### On Windows (PC)

- Windows uses its built-in OpenSSH client (`C:\Windows\System32\OpenSSH\ssh.exe`) and reads host blocks from `%USERPROFILE%\.ssh\config`.
- Because mDNS `.local` hostnames often fail to resolve on Windows (`ssh` exit code 255), configure a `Host` block with the Mac's LAN IP address, `HostKeyAlias` (so the IP and `.local` name share one `known_hosts` entry), and `BatchMode yes` (key-based login with no password prompt):

  ```sshconfig
  Host my-mac
    HostName <mac-lan-ip>
    User <mac-user>
    HostKeyAlias my-mac.local
    BatchMode yes
  ```

  Verify from PowerShell with `ssh my-mac "echo ok"` and `hc machine ls`.
- When running commands on the Mac from PowerShell over `ssh`, wrap the remote command in single quotes (`'...'`) so `$HOME` and `$PATH` expand on the Mac instead of in PowerShell:

  ```powershell
  ssh my-mac 'export PATH=$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:$PATH; cd ~/Documents/GitHub/FleetCommand && fleetctl --version'
  ```

- Run `fleetctl sector import --dry-run` and `fleetctl sector import` from PowerShell or Git Bash, then open **Fleet topology** (`Ctrl+K` → `Fleet topology`) in FleetView.

![Fleet topology across both machines in FleetView on Windows (PC)](../user/img/pc-topology.png)

### How to verify

- `fleetctl sector ls` lists the new Sector as `connected`.
- `fleetctl fleet ls` lists the Sector as `reachable` with a matching `fleetctl` version.
- `fleetctl topology` displays both `local` and the remote Sector.

---

## 8. Move the Fleet Home

FleetCommand keeps all state inside the repos folder at `<fleet root>/FleetCommand/.fleet/home` (ignored by git) rather than inside your OS user profile. Use `fleetctl fleet move-home` to migrate an older profile-based fleet home into the repository safely.

```mermaid
flowchart LR
    Check["Check no Commanders running"] --> StopW["Stop old watcher"]
    StopW --> Copy["Copy files and verify SHA-256"]
    Copy --> Last["Copy settings.json last"]
    Last --> StartW["Start watcher in new home"]
    StartW --> Restart["Restart First Mate via fleetctl hq"]
    Restart --> Left["Owner reviews fleetctl fleet leftovers"]
```

### Steps

1. Confirm where your fleet home currently lives:

   ```sh
   fleetctl fleet home
   ```

2. Make sure no Commanders are running (`fleetctl agent ls`). `move-home` refuses to run while any Commander is active.
3. Unset `FLEET_HOME` if it is set in your shell, because `FLEET_HOME` overrides the repository fleet home.
4. Preview the move without writing anything:

   ```sh
   fleetctl fleet move-home --dry-run
   ```

5. Run the move:

   ```sh
   fleetctl fleet move-home
   ```

   `move-home` stops the old watcher, copies every file (skipping old `berths/`, `tmp/`, and `watcher/watch.pid`), verifies every copy with SHA-256, copies `settings.json` last so the switch is atomic, restarts the watcher in the new home, and deletes nothing.
6. Restart the First Mate in its new `first-mate/` folder: close its old terminal, then run:

   ```sh
   fleetctl hq
   ```

7. Review what remains outside the repos folder before deleting anything by hand:

   ```sh
   fleetctl fleet leftovers
   ```

   Never delete leftovers until the owner approves the list.

### On a Mac

| Location | Path |
| --- | --- |
| Default fleet root | `~/Documents/GitHub` (override with `$FLEET_ROOT`) |
| Old fleet home | `~/Library/Application Support/FleetCommand` |
| New fleet home | `~/Documents/GitHub/FleetCommand/.fleet/home` |

If `FLEET_HOME` was exported in `zsh`, clear it first with `unset FLEET_HOME`.

### On Windows (PC)

| Location | Path |
| --- | --- |
| Fleet root in these examples | `C:\Code` (name yours with `$env:FLEET_ROOT`) |
| Old fleet home | `%LOCALAPPDATA%\FleetCommand` |
| New fleet home | `C:\Code\FleetCommand\.fleet\home` |
| Old scratch folder | `C:\fc-work` (copied automatically into `C:\Code\FleetCommand\.fleet\fc-work`) |

If `FLEET_HOME` was set in PowerShell, clear it first with `Remove-Item Env:FLEET_HOME`.

### How to verify

- `fleetctl fleet home` prints `<fleet root>/FleetCommand/.fleet/home`.
- `fleetctl spacedock ls` lists all previously registered Spacedocks.
- `fleetctl watch status` reports the watcher running in the new home.
- `fleetctl fleet leftovers` lists the untouched old copies and their sizes.

---

## 9. Read Status and Spend

FleetCommand surfaces live status and spend from local files and StarFleet Command so you never have to inspect individual Berths or terminals to see where work stands.

### Read status

1. Get a fast fleet-wide digest from local plan, ledger, and inbox files (no core or agent calls):

   ```sh
   fleetctl status
   ```

   Every `fleetctl report` also updates `.fleet/status.md` in the repository with this same digest.
2. Inspect one Task's full timeline of reports and steering orders:

   ```sh
   fleetctl status --task P1.SS1.SH1.T1
   ```

   Useful flags: `--root <repo>`, `--since <hours>` (default `24`), `--full` (no line truncation), `--write` (refresh `.fleet/status.md`), and `--json`.
3. Check complementary operational views:

   ```sh
   fleetctl bearings            # open decisions waiting on the owner and held Ships
   fleetctl board               # tactical board across Planets, Space Stations, Ships, Targets
   fleetctl agent ls            # live Commander, Captain, and Fighter states
   fleetctl report daily        # daily summary of tasks, reports, ledger, and session usage
   ```

### Authorise and read spend

`fleetctl spend` reads request cost and token usage from StarFleet Command's management API using the `starfleet-admin` secret.

1. If `fleetctl spend` or the Spend screen says FleetCommand is not authorised to read usage:
   - Create an admin API key in StarFleet Command's dashboard with read access to usage.
   - Save it into your OS secret store from standard input (never pass a secret as a command-line argument):
     ```sh
     fleetctl secret set starfleet-admin -
     ```
   - Confirm access:
     ```sh
     fleetctl route status
     ```
     Look for `usage: readable with the admin key`.
2. Read spend grouped by Spacedock, Ship, rank, or Task, or for a time window:

   ```sh
   fleetctl spend --by ship
   fleetctl spend --by spacedock --period 7d
   fleetctl spend --by task --since 2026-11-20 --until 2026-11-28
   fleetctl spend --reconcile
   ```

   Supported `--period` values: `24h`, `7d`, `30d`, `today`, `month`, `history`, `all`, or `<N>h` / `<N>d`.
3. Read local session-log estimates even when StarFleet Command is offline or not yet authorised:

   ```sh
   fleetctl spend --period month
   fleetctl spend --period history
   fleetctl usage --repo .
   ```

   Local models (such as oMLX) track request and token counts with zero dollar cost and never count against Ship budget shields.

### On a Mac

- Secrets are stored in FleetCommand's own keychain file, `~/Library/Application Support/FleetCommand/secrets.keychain-db` (service `fleetctl`), readable only by your user. FleetCommand unlocks it itself, so saving and reading work from FleetView, from Terminal and over SSH. It is not the login keychain, so Keychain Access does not list it. If you saved secrets with an older build, run `fleetctl secret migrate` once in Terminal at the Mac to move them across; it names any it could not move. Pipe a token into `secret set` without leaving it in shell history:

  ```sh
  pbpaste | fleetctl secret set starfleet-admin -
  ```

- Open the **Spend and usage** screen in FleetView with `Ctrl+K` → `Spend and usage` (`herdr-app do fleet-view.spend`).

![Spend and usage screen in FleetView on macOS](img/mac-spend.png)

### On Windows (PC)

- Secrets are stored in **Windows Credential Manager** under service `fleetctl`. Pipe a token into `secret set` in PowerShell without exposing it on the command line:

  ```powershell
  Get-Clipboard | fleetctl secret set starfleet-admin -
  ```

  Or read from a temporary file and delete the file immediately afterwards:

  ```powershell
  Get-Content .\value.txt -Raw | fleetctl secret set starfleet-admin -
  Remove-Item .\value.txt
  ```

- Open the **Spend and usage** screen in FleetView with `Ctrl+K` → `Spend and usage` (`herdr-app do fleet-view.spend`).

![Spend and usage screen in FleetView on Windows (PC)](../user/img/pc-spend.png)

### How to verify

- `fleetctl status` prints in-flight Tasks, open decisions, and recent finishes in under a second.
- `fleetctl route status` prints `usage: readable with the admin key` once `starfleet-admin` is saved.
- `fleetctl spend --by ship` prints hosted dollar totals, local token counts, and Ship shields (or `--period month` prints the session-log estimate when StarFleet Command is unreachable).

---

## 10. Run an Assimilation

An **Assimilation** studies one or more programs (each a **Species**: one program at one path on one machine) and turns what it learns into work for a project. It is held as a Planet in the project's plan with three Ships: the Scans, then the grilling, spec and tickets, then the build. The build waits for your **Build**.

```mermaid
flowchart LR
    New["assimilation new"] --> Scans["Ship 1: one Scan per Species"]
    Scans --> Grill["Ship 2: grilling rounds, spec, tickets"]
    Grill --> Wait["Awaiting build"]
    Wait -- "assimilation build" --> Build["Ship 3: the build"]
    Scans -- "no --outcome" --> Done["Done after the findings"]
```

### Steps

1. Start it, naming each Species as `<path>@<machine>`:

   ```sh
   fleetctl assimilation new \
     --species "/Applications/Notes.app@my-mac" \
     --species "C:\Program Files\Obsidian\Obsidian.exe@windows" \
     --understand "How each program saves a draft and recovers it after a crash" \
     --outcome "Our editor saves every draft as you type" \
     --project TrailNotes
   ```

   Use `--new-project <name>` in place of `--project` to make and commission a new project. Leave out `--outcome` to stop after the findings. The words go to the workers as written; FleetCommand adds no filter and no confirmation step.
2. Each Scan is a REA Task that studies its Species and writes `docs/assimilations/<assimilation>/findings-<species>.md`. It changes nothing on that machine.
3. A Scan that pauses (the model declined or failed) waits for your choice:

   ```sh
   fleetctl assimilation scan-choice <id> <species> continue
   fleetctl assimilation scan-choice <id> <species> retry --model <model>
   fleetctl assimilation scan-choice <id> <species> drop
   ```

4. Answer each grilling round. A round is a held decision: answer it on the Assimilation's Grilling tab, on the Decisions page, or with `fleetctl answer <hold> --words "<one numbered line per question>"`.
5. Read the spec and the tickets (`fleetctl assimilation show <id>`). Change a ticket with `fleetctl task set <task> --title "<text>"`, or drop it with `fleetctl task rm <task>`.
6. Start the build when you are ready, or stop the whole Assimilation:

   ```sh
   fleetctl assimilation build <id>
   fleetctl assimilation stop <id>
   ```

   The build Ship's branches go through the normal merge checks, like any other Task.

### On a Mac

- Paths are written as they are on that machine, for example `/Applications/Notes.app@my-mac`. Quote a path with spaces.

### On Windows (PC)

- Quote a Windows path in PowerShell: `--species "C:\Program Files\Obsidian\Obsidian.exe@windows"`.

### How to verify

- `fleetctl assimilation list` lists it with its stage (Scanning, Grilling, Spec, Tickets, Awaiting build, Building, Done or Stopped).
- `fleetctl assimilation show <id> --json` prints its Species, Scans, rounds, spec and tickets.
- The Assimilations view in FleetView shows the same, with a tab per Species.

---

## 11. Report a Bug

A bug you report becomes, at once, a fix Task in the project's standing **Bugs** Ship. The First Mate dispatches it on the normal path.

### Steps

1. Report it (or use **Report a bug** in the Bugs view):

   ```sh
   fleetctl bug add --project TrailNotes --title "Save button does nothing" \
     --happens "Clicking Save leaves the file unsaved" \
     --should "The file is saved" \
     --steps "1. Open a file 2. Change a line 3. Click Save" \
     --severity high
   ```

   Severity is `critical`, `high`, `normal` or `low`; a critical bug's Task is urgent. `--screenshot <path>` attaches a picture.
2. The bug gets an id (`B1`, `B2`, ... in its project) and its Task (`Fix bug B1: <title>`) is added under an epic, feature and Ship named Bugs, made on first use.
3. Follow it:

   ```sh
   fleetctl bug list --project TrailNotes --state open
   fleetctl bug show B1 --project TrailNotes
   ```

### On a Mac

- The same commands run in zsh.

### On Windows (PC)

- The same commands run in PowerShell. Use backticks (`` ` ``) in place of `\` to continue a line.

### How to verify

- `fleetctl bug list` shows the bug as `open`, then `fixing` while its Task is worked, then `closed` once the Task is done. Nothing else closes it.

---

## 12. Wait and Sync Across Two Machines

### Wait for a change

```sh
fleetctl wait --sector all --timeout 1800
```

`fleetctl wait` looks once, then every 10 seconds (`--interval`), until something changes on this machine or the connected ones: an agent's newest report, a Task's state, or the number of unmerged `fleet/cmd/*` branches. It prints one line per change and exits `0`. With `--timeout` and no change it prints `no change in <s> s` and exits `124`. It changes nothing.

### Bring both machines into line

Run from the repository, with `main` checked out and nothing uncommitted:

```sh
fleetctl sync
```

`fleetctl sync` fetches the other machine's `main` over ssh and origin's `main`, fast-forwards this `main` to whichever holds the other two, pushes origin, fast-forwards the other machine's `main`, and, in the FleetCommand repository only, runs `bun run upgrade` on both. When the three have moved apart it stops before changing anything and names the pair. `--on <machine>` picks the machine when more than one is connected; `--no-upgrade` skips the upgrade.

### On a Mac

- `fleetctl sync` reaches the PC through the Sector's ssh config `Host`, in batch mode, so it never stops at a password prompt.

### On Windows (PC)

- The same: the PC reaches the Mac through its ssh config `Host`. A failed step exits `1` and says what was and was not done.

### How to verify

- After `fleetctl sync`, `git rev-parse main` gives the same commit on both machines and on `origin/main`.

---

## 13. Count What Failures Cost

```sh
fleetctl waste
fleetctl waste show <id>
```

`fleetctl waste` sums every `Est. cost` line in the owner's failure log and counts the failures; `--json` lists every entry, newest first. `fleetctl waste show <id>` prints one failure. The Dashboard's **Dollars wasted** tile shows the same.

### On a Mac

- Set the fleet setting `failure_log` to the log's path. With no setting, the command says `no failure log on this machine` and exits `0`.

### On Windows (PC)

- With no setting, the log is the path built into `src/waste.ts` (`DEFAULT_FAILURE_LOG_PC`).

### How to verify

- Add an entry with an `Est. cost` line to the log; `fleetctl waste` shows the new total.

---

## Index of Terms

| Term | Plain word / role | Covered in |
| --- | --- | --- |
| Assimilation | Study programs, then grill, spec, ticket and build | [10. Run an Assimilation](#10-run-an-assimilation) |
| Admiral | Epic orchestrator (holds one Planet) | [2. Plan a Ship](#2-plan-a-ship), [4. Steer with the Inbox](#4-steer-with-the-inbox) |
| Antigravity (`antigravity`) | Ship Class using `agy` | [3. Dispatch a Worker with Each Ship Class](#antigravity-antigravity) |
| Berth sandbox | Operating-system boundary around each Berth (off by default; `fleetctl sandbox`) | [3. Dispatch a Worker with Each Ship Class](#the-berth-sandbox) |
| Berth | Agent isolated copy (git worktree) | [1. Commission a Project](#1-commission-a-project), [3. Dispatch a Worker with Each Ship Class](#3-dispatch-a-worker-with-each-ship-class), [5. Review and Merge](#5-review-and-merge), [6. Tear Down](#6-tear-down) |
| Bug | A fault the owner reports; a fix Task is made at once | [11. Report a Bug](#11-report-a-bug) |
| Bridge log | Per-Ship TOML record in `.fleet/ships/` | [2. Plan a Ship](#2-plan-a-ship) |
| Budget shield | Dollar spending cap on a Ship | [2. Plan a Ship](#2-plan-a-ship), [9. Read Status and Spend](#9-read-status-and-spend) |
| Captain | Sprint orchestrator (holds one Ship) | [2. Plan a Ship](#2-plan-a-ship), [4. Steer with the Inbox](#4-steer-with-the-inbox) |
| Charter (`ops.toml`) | Per-Spacedock configuration in `.fleet/ops.toml` | [1. Commission a Project](#1-commission-a-project), [5. Review and Merge](#5-review-and-merge) |
| Claude Code (`claude-code`) | Ship Class using `claude` | [3. Dispatch a Worker with Each Ship Class](#claude-code-claude-code) |
| Codex (`codex`) | Ship Class using `codex` (hosted only; never oMLX) | [3. Dispatch a Worker with Each Ship Class](#openai-codex-codex) |
| Commander | Worker agent for one Task | [3. Dispatch a Worker with Each Ship Class](#3-dispatch-a-worker-with-each-ship-class), [4. Steer with the Inbox](#4-steer-with-the-inbox), [6. Tear Down](#6-tear-down) |
| Dollars wasted | Sum of the failure log's Est. cost lines | [13. Count What Failures Cost](#13-count-what-failures-cost) |
| Decommission | Retire a Spacedock cleanly | [6. Tear Down](#retire-a-whole-spacedock) |
| First Mate | Supervisor agent of one fleet (machine) | [4. Steer with the Inbox](#4-steer-with-the-inbox), [5. Review and Merge](#5-review-and-merge), [8. Move the Fleet Home](#8-move-the-fleet-home) |
| Fleet Admiral | The human owner | [5. Review and Merge](#5-review-and-merge), [8. Move the Fleet Home](#8-move-the-fleet-home), [9. Read Status and Spend](#9-read-status-and-spend) |
| Fleet home | Per-machine state folder (`FleetCommand/.fleet/home`) | [1. Commission a Project](#1-commission-a-project), [8. Move the Fleet Home](#8-move-the-fleet-home) |
| Gemini CLI (`gemini`) | Ship Class using `gemini` (currently set aside) | [3. Dispatch a Worker with Each Ship Class](#gemini-cli-gemini) |
| Grilling | Rounds of questions an Assimilation asks the owner | [10. Run an Assimilation](#10-run-an-assimilation) |
| Inbox (steering inbox) | Durable numbered messages in `.fleet/ledger/inbox/` | [4. Steer with the Inbox](#4-steer-with-the-inbox) |
| Merge guard | Checking-rules guard and the repo's check before a merge | [5. Review and Merge](#5-review-and-merge) |
| Leftovers | Old FleetCommand files outside the repos folder | [8. Move the Fleet Home](#8-move-the-fleet-home) |
| Local route (`--local`) | Direct OpenAI-compatible local model route | [3. Dispatch a Worker with Each Ship Class](#opencode-opencode-and-omlx-via-opencode) |
| oMLX | Local OpenAI-compatible model server on loopback | [3. Dispatch a Worker with Each Ship Class](#opencode-opencode-and-omlx-via-opencode), [9. Read Status and Spend](#9-read-status-and-spend) |
| OpenCode (`opencode`) | Ship Class using `opencode run --auto` (and `--standalone` on 2.x) | [3. Dispatch a Worker with Each Ship Class](#opencode-opencode-and-omlx-via-opencode) |
| Orchestrator | Top orchestrator above all First Mates | [4. Steer with the Inbox](#4-steer-with-the-inbox) |
| Perplexity (`perplexity`) | Ship Class driving `perplexity.ai` via Claude in Chrome | [3. Dispatch a Worker with Each Ship Class](#perplexity-in-chrome-perplexity) |
| Provider routes | oMLX via OpenCode, Antigravity login, Perplexity in Chrome | [3. Dispatch a Worker with Each Ship Class](#the-owners-provider-routes) |
| Planet | Epic (Level 1 of build plan) | [2. Plan a Ship](#2-plan-a-ship) |
| Scan | The REA Task that studies one Species | [10. Run an Assimilation](#10-run-an-assimilation) |
| Sector | Host machine running a fleet and `herdr-core` | [7. Add a Machine](#7-add-a-machine) |
| Ship | Sprint (Level 3 of build plan) | [2. Plan a Ship](#2-plan-a-ship), [5. Review and Merge](#5-review-and-merge) |
| Ship Class | Agent harness adapter (`claude-code`, `codex`, etc.) | [3. Dispatch a Worker with Each Ship Class](#3-dispatch-a-worker-with-each-ship-class) |
| Skip check (`--skip-check`) | Skip the merge guard on the owner's words | [5. Review and Merge](#5-review-and-merge) |
| Space Station | Feature (Level 2 of build plan) | [2. Plan a Ship](#2-plan-a-ship) |
| Spacedock | Commissioned git repository | [1. Commission a Project](#1-commission-a-project), [6. Tear Down](#retire-a-whole-spacedock) |
| Species | One program at one path on one machine | [10. Run an Assimilation](#10-run-an-assimilation) |
| StarFleet Command | Model gateway (OmniRoute) tracking hosted spend | [9. Read Status and Spend](#authorise-and-read-spend) |
| Target | Work item (Level 5 of build plan) | [2. Plan a Ship](#2-plan-a-ship) |
| Task | Discrete unit of work (Level 4 of build plan) | [2. Plan a Ship](#2-plan-a-ship), [5. Review and Merge](#5-review-and-merge) |
| Sync (`fleetctl sync`) | Bring both machines' `main` and origin into line | [12. Wait and Sync Across Two Machines](#12-wait-and-sync-across-two-machines) |
| Teardown | Close terminal, archive report, remove Berth | [6. Tear Down](#6-tear-down) |
| Wait (`fleetctl wait`) | Wait until something changes on either machine | [12. Wait and Sync Across Two Machines](#12-wait-and-sync-across-two-machines) |
