# FleetCommand Support Manual

Troubleshooting by symptom. Find what you see, then follow the steps. Each section names the real cause from past faults and the command that shows it.

Steps for one system sit under **On a Mac** or **On Windows (PC)**. Everything else is the same on both. For short answers to common questions, see the [FAQ](../faq/README.md).

## Contents

- [Start here](#start-here)
  - [Which section do I need?](#which-section-do-i-need)
  - [Four first checks](#four-first-checks)
- [Blank or empty screens](#blank-or-empty-screens)
  - [The Tasks page says it cannot read fleetctl](#the-tasks-page-says-it-cannot-read-fleetctl)
  - [Every page of the other machine says "No project"](#every-page-of-the-other-machine-says-no-project)
  - [A page shows "Updating…" after an upgrade](#a-page-shows-updating-after-an-upgrade)
  - [A form's dropdowns stay empty](#a-forms-dropdowns-stay-empty)
  - [Past blank-screen faults](#past-blank-screen-faults)
- [macOS will not let FleetView read Documents](#macos-will-not-let-fleetview-read-documents)
- [A Mac blocks fleetctl](#a-mac-blocks-fleetctl)
- [A stuck or silent worker](#a-stuck-or-silent-worker)
  - [Read the agent's state](#read-the-agents-state)
  - [The agent is working but its screen has not changed](#the-agent-is-working-but-its-screen-has-not-changed)
  - [The agent stopped responding](#the-agent-stopped-responding)
  - [The First Mate gets no wakes](#the-first-mate-gets-no-wakes)
  - [The First Mate is not shown in the Herdr window](#the-first-mate-is-not-shown-in-the-herdr-window)
- [Approval prompts](#approval-prompts)
  - [The agent program is asking a person](#the-agent-program-is-asking-a-person)
  - [Dispatch failed: still blocked](#dispatch-failed-still-blocked)
  - [An approval request waits for you](#an-approval-request-waits-for-you)
  - [A pop-up asks to Hold or Run now](#a-pop-up-asks-to-hold-or-run-now)
- [Cannot reach the other machine over ssh](#cannot-reach-the-other-machine-over-ssh)
- [Build mismatch between machines](#build-mismatch-between-machines)
- [Tests touched the real fleet home](#tests-touched-the-real-fleet-home)
- [A merge was refused](#a-merge-was-refused)
- [Dispatch refused: provider_route](#dispatch-refused-provider_route)
- [Dispatch refused: the Berth sandbox is on](#dispatch-refused-the-berth-sandbox-is-on)
- [A report warns that the push failed](#a-report-warns-that-the-push-failed)
- [Assimilations, Bugs and Dollars wasted](#assimilations-bugs-and-dollars-wasted)
- [Logs and where to look](#logs-and-where-to-look)
- [fleetctl doctor](#fleetctl-doctor)
- [fleetctl recover](#fleetctl-recover)
- [Index](#index)

## Start here

### Which section do I need?

```mermaid
flowchart TD
  S["What do you see?"] --> A["A FleetView page is blank<br/>or empty"]
  S --> B["An agent does nothing"]
  S --> C["Something waits for a yes or no"]
  S --> D["The other machine is missing<br/>or refused"]
  S --> E["After a restart or a git clean"]
  A --> A1{"On a Mac, repos<br/>under Documents?"}
  A1 -- yes --> AM["macOS will not let FleetView<br/>read Documents"]
  A1 -- no --> AB["Blank or empty screens"]
  B --> BS["A stuck or silent worker"]
  C --> CA["Approval prompts"]
  D --> D1{"fleetctl fleet ls says<br/>incompatible?"}
  D1 -- yes --> DB["Build mismatch between machines"]
  D1 -- no --> DS["Cannot reach the other<br/>machine over ssh"]
  E --> ER["fleetctl recover and<br/>fleetctl doctor"]
```

### Four first checks

Run these before anything else. Each one rules out a whole class of fault.

```sh
fleetctl --version     # the program answers, and which build it is
fleetctl hc status     # herdr-core is running
fleetctl doctor        # the machine essentials, then the repository's .fleet/ folder
herdr-app status       # what the window shows, and any errors
```

- `fleetctl hc status` prints the core's version and how many terminals are live. With no core it exits 1 with `core_not_running`. `fleetctl` never starts the core: open Herdr, or run `hc server start`.
- `herdr-app status` prints JSON. Look at its `errors` list and at `layout` (it should be `fleet-view` or `fleet-view-lcars`).

## Blank or empty screens

FleetView gets everything it shows by running `fleetctl`. When a page is blank or empty, `fleetctl` either did not answer or answered with nothing. Run the same command in a terminal and compare.

| Page | The command behind it |
| --- | --- |
| Tasks | `fleetctl task list` and `fleetctl agent ls` |
| Machines, Topology, sidebar | `fleetctl screen fleet` |
| A repository's pages | `fleetctl screen snapshot --root <repo>` |

If the command works in a terminal but the page is empty, the window cannot reach something the terminal can. On a Mac, that is almost always [the Documents folder](#macos-will-not-let-fleetview-read-documents).

To check the FleetView mod itself loads cleanly:

```sh
herdr-app check <path to mods/fleet-view>
```

### The Tasks page says it cannot read fleetctl

**What you see:** the Tasks page shows a plain error, for example that it cannot find `fleetctl`, instead of the list.

**Why:** the window could not run `fleetctl`, or `fleetctl` failed.

**What to do:**

1. Run `fleetctl --version` in a terminal. If it is not found, install it with `bun run upgrade` from the source checkout.
2. Make sure the `fleetctl` the screens run is the installed one. `fleetctl upgrade` points the screens at the installed path.
3. The page tries again by itself every few seconds. Once `fleetctl` answers, the list comes back without a restart.

### Every page of the other machine says "No project"

**What you see:** after upgrading one machine, every page for the other machine, the Ship's Log included, says `No project`.

**Why (2026-11-27):** the window compared whole builds, not releases. It refused a fleet on another build of the same release with `runs fleetctl 0.1.0 (2fc6c4f), this is 0.1.0 (e8b0c4c): refusing to command it`, while `fleetctl fleet ls` and `--fleet` still worked. The window now compares the release, as they do.

**What to do:** upgrade both machines to the same build. See [Build mismatch between machines](#build-mismatch-between-machines).

### A page shows "Updating…" after an upgrade

**What you see:** a FleetView page says `Updating…` for a short while after `fleetctl upgrade`.

**Why:** Herdr rebuilds only the shown layout when the mod changes. A page of the other layout (`fleet-view` or `fleet-view-lcars`) still runs the old build. When it sees a newer build it shows `Updating…` and asks for its layout to be rebuilt every 10 seconds.

**What to do:** wait, or switch layouts once (`Ctrl+Shift+L`). No restart is needed.

### A form's dropdowns stay empty

**What you see:** the New Task form's Repo, Agent and sprint lists stay empty.

**Why:** the form used to wait for machines, fleets, projects and secrets one after another, so one slow call (the machine list asks Herdr) left them all empty. Each list now fills in on its own. If one stays empty, run its command (`fleetctl sector ls`, `fleetctl spacedock ls`) to see which one is slow or failing.

### Past blank-screen faults

These were real, and are fixed in current builds. If you see one again, you are on an old build: run `fleetctl --version` and upgrade.

| What was seen | Cause | Fixed |
| --- | --- | --- |
| Mac chat said `No messages yet`; a repo showed 0 tasks | macOS kept `~/Documents` from the window | 2026-11-28 |
| Tasks page said `fleetctl task list failed: no plan in this repository yet` for a spacedock with no plan | A spacedock with no plan was read as a failure; it now says `No plan yet` with **Start a plan** | 2026-12-02 |
| Mac Tasks page said `not inside a git repository` for every repo | Same; the error now names the Privacy setting | 2026-11-27 |
| The Ship's Log said `fleetctl shipslog did not answer` | Another fleet's output was cut at 128 KiB in a pipe, so its JSON broke | 2026-11-27 |
| The PC showed Offline and `Unknown OS` on the Mac's Machines page | The check ran `sh -c`, and Windows has no `sh` | 2026-11-27 |
| The First Mate button opened nothing | The chat column was hidden, and a hidden column is never drawn | 2026-11-27 |
| A `go:project:<name>` link opened a blank page | The repo was named without its fleet | 2026-11-21 |

## macOS will not let FleetView read Documents

### On a Mac

**What you see:** FleetView shows your repositories as empty, or says it cannot read a folder under `~/Documents`. The same `fleetctl` command works in a terminal.

**Why:** macOS keeps the Documents, Desktop and Downloads folders from an app until you allow it. Every Mac repository lives under `~/Documents/GitHub`. The block covers the Herdr window **and every program it starts**, so a `fleetctl` started by FleetView was refused too. A terminal's programs run under herdr-core, not under the window, so the same command typed in a terminal was not refused.

**What the current build does:** on a Mac, FleetView runs this computer's `fleetctl` through herdr-core (`hc exec`) and reads files under `~/Documents`, `~/Desktop` and `~/Downloads` through it (`hc file read`). herdr-core is not the window, so macOS lets it in. A call that passes a secret on standard input still starts from the window.

**What to do:**

1. Upgrade both machines to a current build (`bun run upgrade`).
2. If a page still says a folder cannot be read, the message names the setting. Open **System Settings > Privacy & Security > Files and Folders** and turn on the folder for the app that runs `fleetctl`: **Herdr** for FleetView.
3. Reopen the page. If it still fails, run the page's command in a terminal (see [Blank or empty screens](#blank-or-empty-screens)).

The exact error the Tasks page now gives:

```text
cannot read <folder>: this program is not allowed into the folder (<reason>); macOS keeps Documents, Desktop and Downloads from an app until it is allowed: System Settings > Privacy & Security > Files and Folders, turn on the folder for the app that runs fleetctl (Herdr for FleetView)
```

### On Windows (PC)

Windows has no such block. A `cannot read` error on a PC is an ordinary file permission problem on that folder.

## A Mac blocks fleetctl

**What you see:** macOS says it cannot verify that `fleetctl` is free of malware, or `fleetctl` waits with no output on its first run. This happens to a release downloaded in a browser.

**Why:** the browser marks the download. The Mac release is ad hoc signed and not notarized (decision D24), so macOS stops it once.

**What to do:** click **Open Anyway** next to the blocked `fleetctl` in **System Settings > Privacy & Security**. Or, in Terminal, run `xattr -d com.apple.quarantine ~/.local/bin/fleetctl` (`No such xattr` means the mark is already gone). The [Installation Guide](../installation/README.md#if-macos-stops-a-browser-downloaded-fleetctl-gatekeeper) explains both.

## A stuck or silent worker

### Read the agent's state

```sh
fleetctl agent ls
fleetctl watch supervisor
fleetctl status --task <task>
```

`fleetctl agent ls` prints one row per agent:

```text
ADDRESS             NAME                CLASS        STATE    TURN  CWD
t16h                cmd-p1.ss2.sh1.t13  claude-code  working  0     <repo>/.fleet/spacedock/cmd-P1.SS2.SH1.T13
```

In FleetView, a repository's **Tasks** page shows the same. The **Blocked** and **Waiting** filters along the top count the tasks that wait on someone.

![A repository's Tasks page with four tasks in progress](img/tasks.png)

*The Tasks page. Each card is a task; the dot by the agent shows its state. The chat on the right talks to the First Mate.*

```mermaid
flowchart TD
  A["fleetctl agent ls"] --> W["working"]
  A --> B["blocked"]
  A --> I["idle"]
  A --> N["not listed"]
  W --> W1["Screen unchanged 10 min?<br/>The watcher wakes the First Mate.<br/>Steer it with fleetctl inbox send"]
  B --> B1["It waits for a person.<br/>See Approval prompts"]
  I --> I1["Its turn is over.<br/>Check its last report:<br/>fleetctl status --task"]
  N --> N1["Its program stopped.<br/>Run fleetctl recover"]
```

### The agent is working but its screen has not changed

**What happens:** every 30 seconds the watcher reads the screen of each agent that reports `working`. If the screen has not changed for 10 minutes, it queues one wake for the First Mate. A screen that shows live work (Claude Code's "1 shell still running" or its spinner line, Codex's "Working (… esc to interrupt)", OpenCode's "esc interrupt") is an agent waiting on its own running check, so it gets 45 minutes instead. While the watcher can see that the agent's check, build or landing is running, it sends nothing; the time starts when that ends. The First Mate is told once. If the screen still has not changed, it is told again after 120 minutes; to change that wait, set `stale_again_minutes` in the fleet home's `settings.json` (`0` means never again). The watcher only reads; it never types into an agent.

**What to do:**

1. Look at its screen without typing into it: `hc read <address>`, using the address from `fleetctl agent ls`.
2. Steer it through the inbox, never by typing into its terminal:

   ```sh
   fleetctl inbox send <task> "Stop retrying that command; report blocked with the error."
   ```

3. If the supervisor stopped restarting it after 3 restarts in 15 minutes, clear the count once the cause is fixed:

   ```sh
   fleetctl watch reset-restarts <spacedock>/<agent>
   ```

4. If it is wedged for good, tear it down and start it again on the same branch:

   ```sh
   fleetctl teardown <task> --force
   fleetctl dispatch <task>
   ```

   `--force` throws away **uncommitted** changes in its isolated copy. Commit anything worth keeping first (`git -C <isolated copy> status`).

### The agent stopped responding

**What you see:** `fleetctl recover` lists the task as `stopped responding`: it was dispatched, never torn down, and has no live terminal with an agent in it. `fleetctl agent ls` may show the agent as `stopped responding` too.

**Why:** herdr-core restarted (or the machine rebooted). A restart keeps the terminals and their labels but not their programs: each comes back as a plain shell, or finished with reason `server_stop`.

**What to do:** while the watcher runs, it resumes a task that is still open into its own conversation, within about half a minute. To do it yourself, run `fleetctl resume <task>`. For anything else, follow [fleetctl recover](#fleetctl-recover). It prints the exact commands in a safe order.

### The First Mate gets no wakes

**What you see:** agents report `done` or `blocked`, but the First Mate never hears.

**Check:**

```sh
fleetctl watch status
```

It should print `running pid <n> since <time>`. A watcher that ended is started again within a minute while Herdr's terminal core runs (`fleetctl watch autostart` shows the timer that does it), and every FleetView page says when it is not running. One stopped with `fleetctl watch stop` stays stopped. If it does not come back, start it with `fleetctl hq` (or `fleetctl watch --terminal`). After an upgrade, `fleetctl watch restart` makes the watcher run the new code.

**Past cause (2026-11-27):** on the Mac every wake failed with `status_mismatch` and stayed queued. The watcher sent wakes with the core's idle guard, which refuses a First Mate whose turn is `done`. Wakes to a `done` First Mate are now sent without that guard. The waiting wakes are in `<fleet home>/watcher/wake/`.

**A wake you expected did not come:** a report or finding wakes the First Mate once, whichever machine tells it. It is dropped when its key or finding was resolved, or it was a `done` whose Task was accepted or landed, before the wake was sent. What the First Mate was told is in `<fleet home>/watcher/wake/told.json` on the First Mate's machine.

**The same wake came twice:** in doubt a wake is sent. Either the sending machine could not ask the First Mate's machine what it was told (its watcher's log says so), or the machine that told it first could not say that it is still open. Run `fleetctl upgrade` on both machines if one has an older `fleetctl`.

### The First Mate is not shown in the Herdr window

**What you see:** `fleetctl agent ls` lists `first-mate`, but the window has no tab for it.

**Why:** the window places a terminal only by its `herdr.space` and `herdr.tab` labels. Dispatch sets both for a Commander. `fleetctl hq` gave the First Mate neither when this was found, so the terminal ran but was never placed. FleetView still lists it as an agent row. The full finding is in `docs/spikes/first-mate-not-in-window.md`.

**What to do:** use the **First Mate** button in the header to talk to it, or read its screen with `hc read <address>`.

## Approval prompts

Four different things can wait for a yes or no. Find yours below.

### The agent program is asking a person

**What you see:** `fleetctl agent ls` shows the agent `blocked`. herdr-core reports kind `permission` while the program shows a prompt.

**Why:** the agent program (Claude Code, Codex and so on) stopped to ask before running something. Nothing in FleetCommand answers that kind of prompt for a running agent.

**What to do:**

1. Read the prompt: `hc read <address>`.
2. Click the agent in the Tasks page to open its terminal, and answer the prompt there.
3. If it keeps asking for the same thing, change that program's own settings so an unattended agent may do it.

**What dispatch answers for you:** while it starts an agent, dispatch answers the folder-trust prompt each class shows in a new isolated copy (for example Claude Code's `Is this a project you created or one you trust`) and Claude Code's `Allow external CLAUDE.md file imports`. Some classes are started with flags that let them run tools unasked: Antigravity with `--dangerously-skip-permissions`, Gemini CLI with `--approval-mode yolo --skip-trust`, OpenCode with `run --auto` (plus `--standalone` on OpenCode 2.x).

### Dispatch failed: still blocked

**What you see:** `fleetctl dispatch` fails with `still blocked after 60000 ms`.

**Why (2026-11-27):** the program opened on a prompt dispatch did not know, so it never became ready. Antigravity's folder-trust menu did this in every new isolated copy until the class learned to answer it. Gemini CLI ended `blocked` in 5 seconds because it was not signed in.

**What to do:**

1. A failed dispatch undoes itself: it closes the terminal, frees the isolated copy and writes `ship.dispatch_failed` to the ledger with the stage and the error. Read it in `.fleet/ledger/events.jsonl`.
2. Start that program by hand in any folder and see what it asks. Sign it in, or answer its first-run questions.
3. Dispatch again.

### An approval request waits for you

**What you see:** a red badge on the Mailbox, or an open question in the chat.

**Why:** an agent ran `fleetctl ask <prompt>`. When it asks you about a task, the task also gets a hold and cannot finish until you answer.

**What to do:** press **Approve** or **Reject** in the Mailbox (keys `A` and `X`), or run:

```sh
fleetctl approve <id> --words "Go ahead"
fleetctl reject <id> --words "Not this way"
```

An agent waiting with `fleetctl wait-approval <id>` exits 0 on approval, 1 on rejection and 2 on its timeout.

![The Mailbox with an open approval request](img/mailbox.png)

*The Mailbox. The line at the top counts the open decisions; the items below it are grouped by kind. The keys are shown along the top.*

### A pop-up asks to Hold or Run now

**What you see:** a small pop-up in the bottom-right corner counts down 30 seconds before a step that opens a window or takes a screenshot.

**Why:** you used the keyboard or mouse in the last 180 seconds, so FleetCommand asks before it moves anything.

**What to do:** let it count down or press **Run now**. Press **Hold** to stop it until you press Run now, or until you have been idle for 180 seconds. On a machine nobody sits at, run `fleetctl owner set off`.

## Cannot reach the other machine over ssh

FleetCommand reaches the other machine through herdr-core, which connects over ssh. Check in this order:

```sh
hc machine ls                                   # is the machine known, and connected?
fleetctl fleet ls                               # does its fleetctl answer?
fleetctl exec --on <machine> -- git --version   # can it run a program?
```

`fleetctl fleet ls --json` lists machines that did not answer under `unreachable`, with the reason.

| What you see | Likely cause | What to do |
| --- | --- | --- |
| The machine is not in `hc machine ls` | It was never added | `fleetctl sector add <user>@<host>` (installs and joins a Mac, a PC or a Linux machine), or `fleetctl sector import --dry-run` then `fleetctl sector import`, or `hc machine add <user>@<host> --install` |
| `core_not_running` | herdr-core is not running here | Open Herdr, or `hc server start` |
| Listed, but `fleet ls` does not show it | Its `fleetctl` is not on its PATH | Install it there; or set `FLEETCTL_REMOTE_PROGRAM` here to its path |
| Listed as incompatible | Different release | [Build mismatch between machines](#build-mismatch-between-machines) |

![Fleet topology showing both fleets](img/topology.png)

*Fleet topology. Each fleet is listed with its own First Mate, repositories and agents.*

### On a Mac

The PC reaches the Mac through **Remote Login**. Turn it on in **System Settings > General > Sharing > Remote Login**. `scripts/new-machine.sh` tries to do it and prints the line to add this Mac on the other machine:

```sh
hc machine add <user>@<mac name>.local --install
```

### On Windows (PC)

- The Mac reaches the PC through the OpenSSH server. Run `scripts/new-machine.ps1` as administrator: it installs `sshd`, sets it to start automatically, starts it and opens port 22 in the firewall. Run without administrator rights, it skips this step and says so.
- If the SSH step cannot install OpenSSH Server (bug B39), the installer no longer stops. It tries `Add-WindowsCapability`, then `dism.exe`, then `winget install --id Microsoft.OpenSSH.Preview --source winget`. When all three fail it prints why each failed and the command to run by hand, marks `FAILED: SSH server (OpenSSH Server)` in its **Summary**, and finishes the rest. The usual cause is a PC that cannot download Features on Demand (`0x800f0954` or `0x800f0950`): group policy or WSUS, the Windows Update service turned off, or a metered connection. Fix that, then run `dism.exe /Online /Add-Capability /CapabilityName:OpenSSH.Server~~~~0.0.1.0` in an elevated Windows PowerShell, or run the installer again. `fleetctl sandbox setup --apply` uses the same steps and stops with the same message, since the Commander account needs `sshd`.
- If you sign in to the PC as an administrator, Windows reads SSH keys from `C:\ProgramData\ssh\administrators_authorized_keys`, not from your own `.ssh` folder. Put the Mac's public key there.
- The PC's ssh shell is `cmd.exe`, not `sh`. Past faults came from this: the Machines page showed the PC Offline with `cannot start sh: program not found`, and Settings > Editor said `The system cannot find the path specified`. Both now fall back to the PC's own `fleetctl` or to PowerShell. If you see them, upgrade.
- `ssh` from the PC to the Mac fails with exit code 255: the Mac's `.local` name often does not resolve from Windows. Give the Mac a host block in `%USERPROFILE%\.ssh\config` with `HostName` set to its LAN address and `BatchMode yes` (ssh never asks for a password, so the PC's public key must be in the Mac's `~/.ssh/authorized_keys`). Then check:

  ```powershell
  ssh my-mac "echo ok"
  hc machine ls
  ```

![The PC's own page on the Machines screen](img/pc-machine-windows.png)

*The Machines page on the PC: `pc-desk` is this machine, the Mac (`my-mac`) is listed under it, and the status bar reads `2/2 online`.*

![Fleet topology seen from the PC](img/pc-topology.png)

*Fleet topology on the PC. `pc-desk` is the PC; the Mac's fleet, `my-mac`, is listed below it with its own agents.*

## Build mismatch between machines

**What you see:** `fleetctl fleet ls` marks the other machine as incompatible, or `--fleet` refuses to run, or the other machine's pages are empty.

**Why:** a fleet never commands a fleet on another release. Each machine checks the other's `fleetctl --version` first and runs nothing if the release differs.

**Check:**

```sh
fleetctl fleet ls
```

```text
local                    0.10.3 (3210c34 2026-12-16)     reachable
<machine>                0.10.3 (3210c34 2026-12-16)     reachable
```

The part in brackets is the build's commit and date. Two builds of the same release work together, but the same commit on both is the safe state.

**What to do:**

1. From one machine, bring both into line in one command (it fetches, fast-forwards `main` on both and origin, and upgrades both):

   ```sh
   fleetctl sync
   ```

   Or on each machine by hand, update the source checkout and upgrade:

   ```sh
   git pull
   bun run upgrade
   ```

2. Run `fleetctl fleet ls` again. Both lines should show the same version.
3. Check both machines pass: `bun run verify:sectors` prints `windows: pass|fail` and `macos: pass|fail`.

## Tests touched the real fleet home

A test that opens a real FleetView window runs only with `FLEET_UI_TESTS=1` (since 2026-11-28). If a window opened during `bun run check`, a merge check or an agent's run, that build is older; upgrade it.

**What happened (2026-11-27):** an agent's `bun test` run deleted the real fleet home. The tests removed every `FLEET_HOME` they had been handed, and that run had inherited the real one.

**What protects you now:** `test/preload.ts` runs before every test file.

- It points `FLEET_HOME` at a new temporary folder before any test loads.
- It removes a fleet home only when it lies inside the run's temporary folder. It never removes the `FLEET_HOME` the run started with, a folder inside it or a folder that holds it.
- At the end it compares the real fleet home's repository list with how it was. If a test changed it, the run fails with:

  ```text
  the test run changed the real fleet home's spacedock registry (<file>): a test or gate ran without a temporary FLEET_HOME
  ```

- It also sets `FLEETCTL_NO_ICON=1`, so a test never swaps a real icon.

Scratch repositories are made through one helper that refuses a folder inside any git repository, and a scratch repository under the temporary folder is never registered in the real fleet.

**Rules for anyone writing tests:**

- Run tests with `bun run test` or `bun test`, so the preload runs.
- Never point a test at the real fleet home. Change `process.env` keys; never give `process.env` a new object.
- A test that starts herdr-core uses a private core, never the default session.

**If it happens anyway:**

1. Stop the run. Run `fleetctl fleet home` to see which folder is the real fleet home, and look at what is left.
2. Each repository's own `.fleet/` folder still holds its charter, plan and ledger. Run `fleetctl commission <repo>` in each repository to register it again, then `fleetctl doctor <repo>`.
3. Start the watcher and the First Mate again: `fleetctl hq`.

### On Windows (PC)

**Past cause (2026-11-28):** on the PC the fixed fleet root `C:\Code` was used even for a test's own throwaway home, so tests read the PC's real fleet home. It is now used for the real home only.

## A merge was refused

**What you see:** `fleetctl ship merge <task>` or `fleetctl berth merge <task>` exits non-zero and says `nothing was merged`.

**Why:** the merge guard checks every branch before it moves anything. The ledger gets a `ship.merge-refused` record with the reason.

| The message names | Meaning | What to do |
| --- | --- | --- |
| A `biome.json`, `biome.jsonc`, `tsconfig.json`, `package.json` (scripts), `pyproject.toml` or `setup.cfg` (tool sections), `Makefile`, `justfile`, `.pre-commit-config.yaml` or an ecosystem lint or test config (`ruff.toml`, `.golangci.yml`, `clippy.toml`, ...) | The branch changes a checking-rules file its Task does not name | Send the work back (`fleetctl task reject <task> "<why>"`) so the agent undoes that change. If the change is wanted, name the file in the Task's description first. |
| A step, its exit code and the last 30 lines of output | The repository's check (`[verify] check`, else the `check` script) failed, hit a `package.json` script cycle, or timed out (exit 124) on the merged tree | Fix the branch so the check passes on the merged result, not only on the branch. On a script cycle or timeout, the guard stops the check and kills the whole process tree before refusing. |
| `main itself (...) fails the check at the same step` | The check fails without the branch too, so main or this machine is at fault. No catch-up worker is sent | Mend main or the machine, then run `fleetctl land retry <task>` (or the merge again). |
| `this machine could not run the repository's check` | The check never started: no check folder, no test lock or no bun | Mend the machine, then run `fleetctl land retry <task>` (or the merge again). |
| The step `bun install --frozen-lockfile` (or `npm ci`, `pnpm install`, `yarn install`) | The branch's lockfile does not match its `package.json` | Run the install in the isolated copy and commit the lockfile. |
| A conflict and its files | The branch and its target changed the same lines | Rebase or merge the target into the task branch in its isolated copy. |

The check runs in a new folder each time, `<repo>/.fleet/merge-check/<task>+<unique>`, never the system temp folder, and that folder is removed afterwards. The merged tree's own lockfile is installed there first, so the packages in the main folder do not matter. The next merge removes leftovers of interrupted runs and ends what they left running; a folder Windows will not remove (EBUSY) is left and never fails the merge.

**Skipping it.** Only on the owner's explicit word: `fleetctl ship merge <task> --skip-check "<the owner's words>"`. The words are printed as a warning and kept on the merge record.

### On a Mac

- The check runs through Bun's shell, one `&&` step at a time, the same as in zsh.

### On Windows (PC)

- The check runs the same way in PowerShell. A check that passed in the isolated copy but fails on the merged tree usually means the target branch moved; merge it into the task branch and check again.

## Dispatch refused: provider_route

**What you see:** `fleetctl dispatch` or `fleetctl agent launch` exits 1 with an error of kind `provider_route`, for example for `--class codex --local-server ...`.

**Why:** the owner's provider routes are enforced: oMLX only through OpenCode, Antigravity through its login, Perplexity in Chrome, never an API key. Nothing was made.

**What to do:** use `--local --class opencode` (or `--local` alone) for oMLX. A charter whose `[routes]` gives `omlx`, `antigravity` or `perplexity` any value other than `"opencode"`, `"login"` or `"chrome"` fails `fleetctl charter check`; correct it.

## Dispatch refused: the Berth sandbox is on

**What you see:** `fleetctl dispatch` fails with `the Berth sandbox is on but Windows has no Berth sandbox yet: ...`. Nothing was started.

**Why:** the Berth sandbox setting is on, but this system cannot give the boundary yet. On Windows the boundary is the `FleetCommander` account, which an administrator sets up once. Linux has no sandbox.

**What to do:** on Windows, open PowerShell as administrator and run `fleetctl sandbox setup --apply` once; the [Installation Guide](../installation/README.md#the-berth-sandbox) has the steps. To dispatch without the boundary instead, run `fleetctl sandbox off`, and know the agent then runs without it.

## A report warns that the push failed

**What you see:** `fleetctl report ...` prints `fleetctl report: warning:` about a push.

**Why:** every report pushes the isolated copy's `fleet/cmd/<task>` branch to `origin`. The push never prompts and gives up after 60 seconds. The report itself still landed.

**What to do:** nothing is lost; the commits are still on the branch, and the watcher tries every 5 minutes. If it keeps failing, check that `git push origin fleet/cmd/<task>` works from the main checkout (credentials, network).

## Assimilations, Bugs and Dollars wasted

| What you see | Why | What to do |
| --- | --- | --- |
| A banner names a machine whose `fleetctl` "has no `assimilation` command yet" (or no `bug` command) | That machine runs an older build | Bring both machines into line: `fleetctl sync`, or `git pull` and `bun run upgrade` there |
| A Species tab says **Paused** | Its Scan's model declined or failed; the reason is in the model's words | Pick **Continue without it**, **Retry on another model** or **Drop the Species** (`fleetctl assimilation scan-choice`) |
| The Assimilations list shows a "Sample data" banner | The sample set is on | Click **Show the real ones** |
| An Assimilation stays at **Awaiting build** | The build waits for you | Press **Build** (`fleetctl assimilation build <id>`) |
| A bug stays **Open** | Its fix Task has not started | Look at the Task in the Bugs Ship; the bug follows its Task's status |
| Dollars wasted says there is no failure log | The fleet setting `failure_log` is unset on a machine with no default (the Mac) | Set `failure_log` in the fleet home's `settings.json` |
| A decided row came back, or the same decision appeared twice | Fixed on 2026-11-28: a decision now covers its own task's row, and deciding again answers the open one | Upgrade (`bun run upgrade`) |

## Logs and where to look

FleetCommand writes no single log file. Each part keeps its own record. Start with the first row.

| To find | Look at |
| --- | --- |
| Where every task stands | `fleetctl status`, or `.fleet/status.md` in the repository |
| Every report, dispatch, merge and teardown | `.fleet/ledger/events.jsonl` in the repository (one JSON line each) |
| A copy of that ledger | `<fleet home>/mirror/<spacedock>-<hash>/events.jsonl` |
| Messages sent to an agent | `.fleet/ledger/inbox/<task>/`, or `fleetctl inbox list <task>` |
| An agent's reports after teardown | `.fleet/reports/<task>.json` |
| A sprint's record | `.fleet/ships/sprint-<id>.toml` (its bridge log) |
| What an agent's screen shows now | `hc read <address>` |
| Live terminal changes | `fleetctl events --timeout 10` |
| What the watcher saw | `<fleet home>/watcher/`: `records.jsonl`, `core-events.jsonl`, `position.json` |
| When and why each watcher ended | `fleetctl watch status` for the last one, `<fleet home>/watcher/ends.jsonl` for all |
| Wakes waiting for the First Mate | `<fleet home>/watcher/wake/` |
| The supervisor's view of each agent | `fleetctl watch supervisor` |
| What the window shows, and its errors | `herdr-app status` |
| Other copies of a repository on disk | `<fleet home>/strays.json`, or `fleetctl spacedock ls --strays` |

`fleetctl fleet home` prints the fleet home. `.fleet/` is at the root of each repository.

### On Windows (PC)

Gather this in PowerShell before you ask for help:

```powershell
fleetctl --version
herdr-app --version
hc --version
herdr-app status          # layout, overlays and any mod errors
fleetctl doctor
fleetctl recover
hc machine ls             # is the Mac connected?
```

- The ledger is `<repo>\.fleet\ledger\events.jsonl`. Its mirror is in `C:\Code\FleetCommand\.fleet\home\mirror\<spacedock>-<hash>\`.
- For a fault in the window, `herdr-app feedback "<what happened>"` drafts a report for you to review and send. It sends nothing by itself.
- **Before you share anything:** screenshots and logs from the PC show `C:\Users\<name>\…` paths, the Mac's LAN address and agent conversations. Check them first. A secret value is never printed: secrets stay in Windows Credential Manager, and `fleetctl secret` shows only their names.

```mermaid
flowchart LR
  R["fleetctl report"] --> L[".fleet/ledger/events.jsonl"]
  L --> M["fleet home mirror"]
  L --> SM[".fleet/status.md"]
  L --> W["watcher"]
  W --> WR["watcher/records.jsonl"]
  W --> WK["watcher/wake/ → First Mate"]
  HC["herdr-core"] --> CE["watcher/core-events.jsonl"]
```

## fleetctl doctor

`fleetctl doctor [path] [--fix] [--json] [--rea]` checks this machine first, then one commissioned repository. It prints `doctor ok: <repo>` and exits 0 when healthy, and exits non-zero while it finds a problem. It exits 1 at once when FleetCommand cannot run on this machine: herdr-core missing or stopped, herdr-app missing, git missing or older than 2.20, or no agent program installed. It also lists any other copies of the repository. The REA tools are listed only with `--rea` or when the plan holds an Assimilation; `--json` always carries them as the `rea` object.

The first lines are the machine essentials, one line each, saying `ok` or what is missing and how to fix it. They run from any folder; outside a git repository doctor prints one `not a Spacedock` line with the `fleetctl commission` hint instead of the repository checks.

```text
$ fleetctl doctor --rea
herdr-core: ok, herdr-core 0.1.22 (my-mac): 3 live, 0 finished
herdr-app: ok, /Applications/Herdr.app/Contents/MacOS/Herdr
fleetctl: ok, ~/.local/bin/fleetctl 0.10.3 (<build>)
git: ok, git version 2.47.1
ship class claude-code: ok, claude at ~/.local/bin/claude; sign-in: not checked
ship class codex: codex not on PATH (optional; install it to use this class)
...
watcher: ok, running pid 4242 since <time>
doctor ok: <repo>
base branch: main (the repository's default branch)
REA: pinned 6.5.0, installed 6.5.0
REA MCP server: answers
```

| Essential | Fails the run (exit 1) when |
| --- | --- |
| `herdr-core` | It is not installed, or not running (start it with `hc server start` or by opening Herdr) |
| `herdr-app` | It is not found on PATH, at `HERDR_APP_PATH` or in the usual install folder |
| `ship class <name>` | No Ship Class program is on PATH at all. One missing program is information only |
| `herdr-core lifetime` (Linux only) | Never; it is information. See below |
| `fleetctl`, `git`, `watcher` | Never; they are information. Git's version is still checked inside a repository |

Doctor never starts an agent program: it only looks each one up on PATH, so sign-in is shown as `sign-in: not checked`. With `--json` the essentials are in the `essentials` list.

### herdr-core on a Linux host without a systemd user manager

On Linux, doctor prints a `herdr-core lifetime` line right after `herdr-core`. It comes from the `keeps_running_after_logout` field of `hc server status`:

| The line says | Meaning | What to do |
| --- | --- | --- |
| `ok, systemd keeps it running after logout` | systemd lingering is on for your account | Nothing |
| `it stops at your last logout` | A systemd user manager runs, but lingering is off, so the core and its agents stop when you log out | Run `sudo loginctl enable-linger <user>` (doctor names the account) |
| `no systemd user manager here` | No systemd user manager answers (a container, WSL without systemd, a non-systemd distribution), so herdr-core ends with whatever started it: your shell, your SSH session or the remote `hc` that started it | Nothing, when a remote `hc` serves this machine over SSH. For a machine that should keep agents alive on its own, use a host with systemd and run `sudo loginctl enable-linger <user>` |

The line never fails the run. macOS and Windows do not print it.

| It reports | Meaning | `--fix` does |
| --- | --- | --- |
| `missing exclude entry /.fleet/` | A `git clean` could take `.fleet/` with it | Adds it back to git's exclude file |
| `orphan berths: <tasks>` | Git lists an isolated copy whose folder is gone | `git worktree prune`; branches stay |
| `missing charter .fleet/ops.toml` | The charter is gone | Restores it from the fleet home mirror |
| `invalid charter .fleet/ops.toml: <problem>` | The charter does not parse | Restores it from the mirror |
| `missing ledger .fleet/ledger/events.jsonl (...)` | The ledger is gone but the mirror has records | Copies the mirror back, byte for byte |
| `unsupported git version <v>` | Git is older than 2.20 | Nothing; upgrade git |
| `unset core.hooksPath (.githooks/pre-commit never runs)` | The repo has `.githooks/` but git does not use it, so the secrets check never runs on commit | Sets `core.hooksPath` to `.githooks` |
| `core.hooksPath is "<x>" (not .githooks; ...)` | Git points at another hooks folder | Sets it to `.githooks` |

Typical use after a `git clean -fdx` or a bad edit:

```sh
fleetctl doctor
fleetctl doctor --fix
fleetctl doctor
```

The repair is only as good as the mirror. With no mirror, a missing charter is reported, not guessed.

## fleetctl recover

`fleetctl recover [--repo DIR] [--json]` only reads. Use it after herdr-core restarts, after a reboot, or whenever you are not sure what is still running. It lists this repository's tasks:

| State | Meaning |
| --- | --- |
| `running` | Its terminal is live with its agent inside |
| `stopped responding` | Dispatched, never torn down, no live terminal with an agent in it |
| `left over` | A terminal or isolated copy with no open dispatch in the ledger |

For each one it prints the terminal, the isolated copy, the last report and what to run next. For example:

```text
TASK            STATE               TERMINAL   BERTH                                         LAST REPORT
P1.SS2.SH1.T13  running             t16h live  in-use <repo>/.fleet/spacedock/cmd-P1.SS2.SH1.T13  working: ...
P1.SS2.SH1.T13: running: wait for its report (fleetctl inbox send P1.SS2.SH1.T13 <text> steers it); once it has reported done, review and merge its work, then fleetctl teardown P1.SS2.SH1.T13
```

Its advice never throws work away:

- It never advises removing uncommitted changes. It tells you to look at them and commit or remove them yourself, then run `fleetctl recover` again.
- Commits not yet merged are reviewed, accepted (`fleetctl task accept <task> <your words>`) and merged (`fleetctl ship merge <task>`) before `fleetctl teardown`.
- It advises `--force` only when the agent never reported `done`.

```mermaid
flowchart TD
  A["herdr-core restarted"] --> B["Start the core:<br/>open Herdr or hc server start"]
  B --> C["fleetctl hc status"]
  C --> D["fleetctl recover<br/>(in each repository)"]
  D --> E["Run the commands it prints,<br/>in order"]
  E --> F["fleetctl dispatch again<br/>to resume on the same branch"]
  F --> G["fleetctl hq<br/>(First Mate and watcher)"]
```

`--json` gives the same rows, with the commands in order under `commands`.

## Index

- **Allow external CLAUDE.md file imports** — [The agent program is asking a person](#the-agent-program-is-asking-a-person)
- **Antigravity** — [Dispatch failed: still blocked](#dispatch-failed-still-blocked), [The agent program is asking a person](#the-agent-program-is-asking-a-person)
- **approve / reject** — [An approval request waits for you](#an-approval-request-waits-for-you)
- **Assimilation** — [Assimilations, Bugs and Dollars wasted](#assimilations-bugs-and-dollars-wasted)
- **Berth sandbox** — [Dispatch refused: the Berth sandbox is on](#dispatch-refused-the-berth-sandbox-is-on)
- **Gatekeeper** — [A Mac blocks fleetctl](#a-mac-blocks-fleetctl)
- **blank page** — [Blank or empty screens](#blank-or-empty-screens), [Past blank-screen faults](#past-blank-screen-faults)
- **blocked** — [Read the agent's state](#read-the-agents-state), [The agent program is asking a person](#the-agent-program-is-asking-a-person)
- **bug** — [Assimilations, Bugs and Dollars wasted](#assimilations-bugs-and-dollars-wasted)
- **bridge log** — [Logs and where to look](#logs-and-where-to-look)
- **build mismatch** — [Build mismatch between machines](#build-mismatch-between-machines)
- **cmd.exe** — [Cannot reach the other machine over ssh](#cannot-reach-the-other-machine-over-ssh)
- **core_not_running** — [Four first checks](#four-first-checks), [Cannot reach the other machine over ssh](#cannot-reach-the-other-machine-over-ssh)
- **decided row came back** — [Assimilations, Bugs and Dollars wasted](#assimilations-bugs-and-dollars-wasted)
- **Dollars wasted** — [Assimilations, Bugs and Dollars wasted](#assimilations-bugs-and-dollars-wasted)
- **Documents folder** — [macOS will not let FleetView read Documents](#macos-will-not-let-fleetview-read-documents)
- **doctor** — [fleetctl doctor](#fleetctl-doctor)
- **events.jsonl (ledger)** — [Logs and where to look](#logs-and-where-to-look)
- **Files and Folders (Privacy)** — [macOS will not let FleetView read Documents](#macos-will-not-let-fleetview-read-documents)
- **First Mate** — [The First Mate gets no wakes](#the-first-mate-gets-no-wakes), [The First Mate is not shown in the Herdr window](#the-first-mate-is-not-shown-in-the-herdr-window)
- **fleet ls** — [Build mismatch between machines](#build-mismatch-between-machines), [Cannot reach the other machine over ssh](#cannot-reach-the-other-machine-over-ssh)
- **FLEET_UI_TESTS** — [Tests touched the real fleet home](#tests-touched-the-real-fleet-home)
- **FLEET_HOME** — [Tests touched the real fleet home](#tests-touched-the-real-fleet-home)
- **folder-trust prompt** — [The agent program is asking a person](#the-agent-program-is-asking-a-person)
- **failure_log** — [Assimilations, Bugs and Dollars wasted](#assimilations-bugs-and-dollars-wasted)
- **Gemini CLI** — [Dispatch failed: still blocked](#dispatch-failed-still-blocked)
- **hc read** — [The agent is working but its screen has not changed](#the-agent-is-working-but-its-screen-has-not-changed), [Logs and where to look](#logs-and-where-to-look)
- **hooksPath** — [fleetctl doctor](#fleetctl-doctor)
- **herdr-core lifetime** — [herdr-core on a Linux host without a systemd user manager](#herdr-core-on-a-linux-host-without-a-systemd-user-manager)
- **herdr-app feedback** — [Logs and where to look](#logs-and-where-to-look)
- **herdr-app check** — [Blank or empty screens](#blank-or-empty-screens)
- **herdr-app status** — [Four first checks](#four-first-checks)
- **Hold / Run now** — [A pop-up asks to Hold or Run now](#a-pop-up-asks-to-hold-or-run-now)
- **inbox send** — [The agent is working but its screen has not changed](#the-agent-is-working-but-its-screen-has-not-changed)
- **incompatible** — [Build mismatch between machines](#build-mismatch-between-machines)
- **loginctl enable-linger** — [herdr-core on a Linux host without a systemd user manager](#herdr-core-on-a-linux-host-without-a-systemd-user-manager)
- **logs** — [Logs and where to look](#logs-and-where-to-look)
- **merge refused / merge guard** — [A merge was refused](#a-merge-was-refused)
- **.fleet/merge-check** — [A merge was refused](#a-merge-was-refused)
- **Mailbox** — [An approval request waits for you](#an-approval-request-waits-for-you)
- **No project** — [Every page of the other machine says "No project"](#every-page-of-the-other-machine-says-no-project)
- **not inside a git repository** — [macOS will not let FleetView read Documents](#macos-will-not-let-fleetview-read-documents)
- **orphan berths** — [fleetctl doctor](#fleetctl-doctor)
- **permission (blocked kind)** — [The agent program is asking a person](#the-agent-program-is-asking-a-person)
- **provider_route** — [Dispatch refused: provider_route](#dispatch-refused-provider_route)
- **push failed (report warning)** — [A report warns that the push failed](#a-report-warns-that-the-push-failed)
- **preload (tests)** — [Tests touched the real fleet home](#tests-touched-the-real-fleet-home)
- **recover** — [fleetctl recover](#fleetctl-recover), [The agent stopped responding](#the-agent-stopped-responding)
- **Remote Login** — [Cannot reach the other machine over ssh](#cannot-reach-the-other-machine-over-ssh)
- **reset-restarts** — [The agent is working but its screen has not changed](#the-agent-is-working-but-its-screen-has-not-changed)
- **server_stop** — [The agent stopped responding](#the-agent-stopped-responding)
- **Scan paused** — [Assimilations, Bugs and Dollars wasted](#assimilations-bugs-and-dollars-wasted)
- **ship.merge-refused** — [A merge was refused](#a-merge-was-refused)
- **ship.dispatch_failed** — [Dispatch failed: still blocked](#dispatch-failed-still-blocked)
- **ssh exit code 255** — [Cannot reach the other machine over ssh](#cannot-reach-the-other-machine-over-ssh)
- **sshd / administrators_authorized_keys** — [Cannot reach the other machine over ssh](#cannot-reach-the-other-machine-over-ssh)
- **stale screen (10 minutes)** — [The agent is working but its screen has not changed](#the-agent-is-working-but-its-screen-has-not-changed)
- **skip-check** — [A merge was refused](#a-merge-was-refused)
- **status_mismatch** — [The First Mate gets no wakes](#the-first-mate-gets-no-wakes)
- **still blocked after 60000 ms** — [Dispatch failed: still blocked](#dispatch-failed-still-blocked)
- **stopped responding** — [The agent stopped responding](#the-agent-stopped-responding), [fleetctl recover](#fleetctl-recover)
- **sync** — [Build mismatch between machines](#build-mismatch-between-machines)
- **`teardown --force`** — [The agent is working but its screen has not changed](#the-agent-is-working-but-its-screen-has-not-changed)
- **Updating…** — [A page shows "Updating…" after an upgrade](#a-page-shows-updating-after-an-upgrade)
- **verify:sectors** — [Build mismatch between machines](#build-mismatch-between-machines)
- **wait-approval** — [An approval request waits for you](#an-approval-request-waits-for-you)
- **watch status / watcher** — [The First Mate gets no wakes](#the-first-mate-gets-no-wakes), [Logs and where to look](#logs-and-where-to-look)
- **wedged agent** — [The agent is working but its screen has not changed](#the-agent-is-working-but-its-screen-has-not-changed)
