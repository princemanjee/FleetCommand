# FleetCommand FAQ

Short answers to the questions people ask most. Each answer names the real command or screen to use. For a fault you need to fix, see the [Support Manual](../support/README.md).

Answers for one system sit under **On a Mac** or **On Windows (PC)**. Everything else is the same on both.

## Contents

- [The basics](#the-basics)
  - [What is FleetCommand?](#what-is-fleetcommand)
  - [What do the Starfleet words mean?](#what-do-the-starfleet-words-mean)
  - [Which version am I running?](#which-version-am-i-running)
  - [Where does FleetCommand keep its files?](#where-does-fleetcommand-keep-its-files)
  - [Is anything built or tested on GitHub?](#is-anything-built-or-tested-on-github)
  - [How do I upgrade?](#how-do-i-upgrade)
  - [What is the Dollars wasted tile?](#what-is-the-dollars-wasted-tile)
- [Tasks and agents](#tasks-and-agents)
  - [How does a task go from idea to merged?](#how-does-a-task-go-from-idea-to-merged)
  - [How do I see where everything stands?](#how-do-i-see-where-everything-stands)
  - [How do I tell a running agent something?](#how-do-i-tell-a-running-agent-something)
  - [Can an agent accept its own work?](#can-an-agent-accept-its-own-work)
  - [What does "ready for you" mean?](#what-does-ready-for-you-mean)
  - [Does an agent ever touch my main checkout?](#does-an-agent-ever-touch-my-main-checkout)
  - [What is the difference between teardown and recover?](#what-is-the-difference-between-teardown-and-recover)
  - [Why will dispatch not start a task again?](#why-will-dispatch-not-start-a-task-again)
  - [What does Start do for an agent with no task?](#what-does-start-do-for-an-agent-with-no-task)
  - [What is the Berth sandbox?](#what-is-the-berth-sandbox)
  - [Which agent programs can work a task?](#which-agent-programs-can-work-a-task)
  - [Why can Codex not run on oMLX?](#why-can-codex-not-run-on-omlx)
  - [Why was a merge refused?](#why-was-a-merge-refused)
  - [Can an agent's work be lost if it stops?](#can-an-agents-work-be-lost-if-it-stops)
  - [Do tests open windows on my desktop?](#do-tests-open-windows-on-my-desktop)
  - [What is an Assimilation?](#what-is-an-assimilation)
  - [How do I report a bug?](#how-do-i-report-a-bug)
- [Decisions and approvals](#decisions-and-approvals)
  - [Where do the questions for me show up?](#where-do-the-questions-for-me-show-up)
  - [Why do some messages have no Approve button?](#why-do-some-messages-have-no-approve-button)
  - [What is the small pop-up with Hold and Run now?](#what-is-the-small-pop-up-with-hold-and-run-now)
  - [Why does the First Mate not ask me before each choice?](#why-does-the-first-mate-not-ask-me-before-each-choice)
  - [I decided a row twice. Did that make two decisions?](#i-decided-a-row-twice-did-that-make-two-decisions)
- [Two machines](#two-machines)
  - [Is each machine its own fleet?](#is-each-machine-its-own-fleet)
  - [How do I run a command on the other machine?](#how-do-i-run-a-command-on-the-other-machine)
  - [Why is the other machine listed as incompatible?](#why-is-the-other-machine-listed-as-incompatible)
  - [How do I check both machines pass the tests?](#how-do-i-check-both-machines-pass-the-tests)
  - [How do I wait until something changes on either machine?](#how-do-i-wait-until-something-changes-on-either-machine)
  - [How do I bring both machines' main into line?](#how-do-i-bring-both-machines-main-into-line)
  - [Can I add a Linux machine?](#can-i-add-a-linux-machine)
- [Secrets](#secrets)
  - [Where are secrets stored?](#where-are-secrets-stored)
  - [How do I give a secret to a command?](#how-do-i-give-a-secret-to-a-command)
- [On a Mac](#on-a-mac)
  - [Where is fleetctl installed on a Mac?](#where-is-fleetctl-installed-on-a-mac)
  - [Why does macOS block fleetctl?](#why-does-macos-block-fleetctl)
  - [Where is the fleet home on a Mac?](#where-is-the-fleet-home-on-a-mac)
  - [Why are my repositories empty in FleetView on a Mac?](#why-are-my-repositories-empty-in-fleetview-on-a-mac)
  - [How do I let the PC reach my Mac?](#how-do-i-let-the-pc-reach-my-mac)
  - [Why does the Dock still show the old Herdr icon?](#why-does-the-dock-still-show-the-old-herdr-icon)
  - [Why does Dollars wasted say there is no failure log on the Mac?](#why-does-dollars-wasted-say-there-is-no-failure-log-on-the-mac)
- [On Windows (PC)](#on-windows-pc)
  - [Where is fleetctl installed on a PC?](#where-is-fleetctl-installed-on-a-pc)
  - [Why does fleetctl not run in a PowerShell window that was open before the upgrade?](#why-does-fleetctl-not-run-in-a-powershell-window-that-was-open-before-the-upgrade)
  - [Where is the fleet home on a PC?](#where-is-the-fleet-home-on-a-pc)
  - [What is fleetctl.exe.old?](#what-is-fleetctlexeold)
  - [How do I let the Mac reach my PC?](#how-do-i-let-the-mac-reach-my-pc)
  - [ssh to the Mac fails with exit code 255. What now?](#ssh-to-the-mac-fails-with-exit-code-255-what-now)
  - [Why does the install say Ghidra or JADX is not installed?](#why-does-the-install-say-ghidra-or-jadx-is-not-installed)
  - [Why does Codex on Windows run without its sandbox?](#why-does-codex-on-windows-run-without-its-sandbox)
  - [Can I take a screenshot of FleetView while the window is covered?](#can-i-take-a-screenshot-of-fleetview-while-the-window-is-covered)
  - [Why did removing an isolated copy say "Filename too long"?](#why-did-removing-an-isolated-copy-say-filename-too-long)
  - [Why are the tests run in four groups?](#why-are-the-tests-run-in-four-groups)
- [Index](#index)

## The basics

### What is FleetCommand?

FleetCommand runs AI coding agents for you. Each agent works one task in its own isolated copy of a repository. You watch them in the Herdr window, through the FleetView screens, or with the `fleetctl` command.

`fleetctl --help` lists the main commands. A second list, headed `Frozen:`, names the older commands that still work.

### What do the Starfleet words mean?

The screens use Starfleet names. The commands and docs often use plain words. They mean the same thing.

| Plain word | Screen name |
| --- | --- |
| owner (you) | Fleet Admiral |
| supervisor agent | First Mate |
| agent | Commander |
| machine | Sector |
| repository | Spacedock |
| isolated copy | Berth |
| epic, feature, sprint | Planet, Space Station, Ship |

The full list is in [the Glossary](../../glossary.md). The chain of command, top to bottom, is Fleet Admiral, Orchestrator, Director, First Mate, Admiral, Commodore, Captain, Commander, Fighter. `fleetctl chain` prints it.

### Which version am I running?

Run `fleetctl --version`. It prints the release, then the build's commit and date:

```text
0.10.3 (3210c34 2026-12-16)
```

A run from a source checkout prints `0.10.3 (source checkout)`.

### Where does FleetCommand keep its files?

In two places:

- **The fleet home.** One per machine. It holds the list of repositories, the watcher's files, settings and the First Mate's folder. `fleetctl fleet home` prints where it is.
- **The `.fleet/` folder** in each repository. It holds the charter (`ops.toml`), the plan, the event ledger, the reports and the isolated copies. Git ignores it.

Set `FLEET_HOME` to use another fleet home. Tests do this so they never touch the real one.

### Is anything built or tested on GitHub?

No. GitHub Actions is never used; GitHub holds the repository and the built Pages files only. Every check and every build runs on your own machines, and the Pages site is built locally with `bun run pages:publish`, which uploads the built files. FleetCommand runs it on your machines after a merge that changes the manuals, and asks you only if that publish fails. With `[docs] auto_publish = false` it asks first. `bun run check` checks one machine; `bun run verify:sectors` checks both of yours (see [How do I check both machines pass the tests?](#how-do-i-check-both-machines-pass-the-tests)).

### What is the Dollars wasted tile?

A Dashboard tile that adds up every `Est. cost` line in the owner's failure log and counts the failures. Click it for the list, and click a failure for its detail. `fleetctl waste` prints the same. The fleet setting `failure_log` names the file.

### How do I upgrade?

From an up-to-date source checkout:

```sh
git pull
bun run upgrade
```

This builds the program, puts it in place of the installed `fleetctl`, and updates the FleetView screens. Herdr picks up the new screens without a restart. Run it again and it reports that everything is up to date.

A release install has no clone and no `bun run upgrade`. Run the setup script again with the same option instead: `zsh new-machine.sh --download` on a Mac, or `powershell -ExecutionPolicy Bypass -File new-machine.ps1 -Download` on a PC. `fleetctl doctor` names the command that fits your install.

Upgrade **both** machines. A fleet only commands another fleet on the same release (see [Why is the other machine listed as incompatible?](#why-is-the-other-machine-listed-as-incompatible)).

## Tasks and agents

### How does a task go from idea to merged?

```mermaid
flowchart LR
  A["fleetctl task add"] --> B["fleetctl dispatch"]
  B --> C["Agent works in its<br/>isolated copy"]
  C --> D["fleetctl report done<br/>(ready for you)"]
  D --> E["fleetctl berth diff<br/>(review)"]
  E --> F["fleetctl task accept"]
  F --> G["fleetctl ship merge"]
  G --> H["fleetctl teardown"]
```

1. `fleetctl task add --title "..."` adds the task.
2. `fleetctl dispatch <task>` starts an agent on it in an isolated copy.
3. The agent reports with `fleetctl report`. When it finishes it reports `done`.
4. `fleetctl berth diff <task>` shows its commits and changes. It changes nothing.
5. `fleetctl task accept <task> <your words>` accepts it.
6. `fleetctl ship merge <task>` merges it.
7. `fleetctl teardown <task>` closes the agent's terminal and removes its isolated copy. The branch stays.

The First Mate may accept and merge a checked task for you. A pull-request merge and a Ship landing still wait for your word.

### How do I see where everything stands?

Run `fleetctl status`. It prints each task in flight with its last report, what waits on you, what was decided and what finished in the last day. `fleetctl status --task <id>` shows one task.

The same digest is written to `.fleet/status.md` in the repository on every report, so you can just open that file.

Other views:

| Command | Shows |
| --- | --- |
| `fleetctl task list` | Every task and its state in plain words |
| `fleetctl agent ls` | Running agents and their state |
| `fleetctl recover` | Each task as running, stopped responding or left over, with what to run next |
| `fleetctl topology` | Every reachable fleet, its First Mate, repositories and agents |

In FleetView, the **Tasks** page shows the same as `fleetctl task list` and `fleetctl agent ls`.

### How do I tell a running agent something?

```sh
fleetctl inbox send <task> "Keep to src/auth.ts only."
```

The message is saved as a numbered file in `.fleet/ledger/inbox/<task>/`, so it survives a restart. A working agent gets it at its next step, an idle one has it typed into its terminal, and no agent can report `done` before it has read it. `fleetctl inbox list <task>` says whether it was read. The agent acknowledges it with `fleetctl inbox ack <task> <number>`. When the agent runs on another machine, the message goes into that machine's inbox. If it cannot be reached, the answer starts with `NOT SENT yet`; the message waits and goes by itself once the machine is back.

Use the inbox. Do not type into an agent's terminal yourself.

### Can an agent accept its own work?

No. Only you or the First Mate accepts a task. `fleetctl task accept` is refused from inside an agent's isolated copy. An agent's `report done` means "ready for review", never "accepted".

### What does "ready for you" mean?

The agent reported `done`. The task waits for review: the First Mate reviews it (where the charter's `[land] auto` is off, the standing order may accept it). It is never a row on the Decisions page. `fleetctl task list` and `fleetctl agent ls` show it as `ready for you`. It becomes `accepted` after `fleetctl task accept`, and `done` after the merge.

### Does an agent ever touch my main checkout?

No. Each agent works in its own git worktree, by default `.fleet/spacedock/cmd-<task>/`, on the branch `fleet/cmd/<task>`. `git status --porcelain` in your main checkout stays empty.

### What is the difference between teardown and recover?

- `fleetctl recover` only reads. After a restart it lists each task as `running`, `stopped responding` or `left over`, and prints the commands to run next.
- `fleetctl teardown <task>` cleans up one task. It saves the agent's report to `.fleet/reports/<task>.json`, closes the terminal and removes the isolated copy. The branch and its commits stay.

Teardown refuses when work would be lost: uncommitted changes, commits on no other branch, or no `done` report. `--force` goes ahead anyway. Use it only when you mean to throw that work away.

### Why will dispatch not start a task again?

A task's terminal name stays taken after a restart, even when its program has stopped. Run `fleetctl teardown <task>` first (add `--force` if the agent never reported `done`), then `fleetctl dispatch <task>`. The new agent picks up the same branch where it stood.

### What does Start do for an agent with no task?

In FleetView, **Start** on an agent runs `fleetctl dispatch` on that agent's task. An agent with no task first gets one in the repository's standing **Ad hoc** Ship. The task is titled with the first line of your message and described by the whole message. Later Starts reuse it. A message for an agent that already has a task goes to that task's inbox after the start.

### What is the Berth sandbox?

It is an operating-system boundary around each agent's Berth, the agent's own copy of the repository. It is off by default. Turn it on or off with `fleetctl sandbox on` or `fleetctl sandbox off`, or with the **Berth sandbox** card in FleetView's Settings. A Mac needs no set-up. On Windows the sandbox runs agents as the low-rights `FleetCommander` account, so `fleetctl sandbox on` is refused until an administrator runs `fleetctl sandbox setup --apply` once. The [Installation Guide](../installation/README.md#the-berth-sandbox) has the steps.

### Which agent programs can work a task?

The charter's `ship.default_class` picks the default. `fleetctl dispatch <task> --class <class>` picks another. The classes in the code are `claude-code`, `codex`, `antigravity`, `opencode`, `gemini` and `perplexity` (Claude Code driving Perplexity in Chrome). `docs/ship-classes.md` records which ones have been proven on which machine.

### Why can Codex not run on oMLX?

The owner's provider routes are fixed: oMLX runs only through OpenCode, Antigravity through its login and Perplexity in Chrome, and no route uses an API key. `fleetctl dispatch` and `fleetctl agent launch` enforce this: `--class codex` with any local flag is refused with a `provider_route` error before anything is made. Use `--local --class opencode` (or `--local` alone).

### Why was a merge refused?

`fleetctl ship merge` and `fleetctl berth merge` run the merge guard first. It refuses a branch that changes `biome.json`, `tsconfig.json` or `package.json` scripts when the Task does not name that file, and it refuses when the repository's check fails on the merged tree. The message names the file, or the failing step with the last 30 lines of its output, and says `nothing was merged`. Fix the branch, or, only on the owner's explicit word, pass `--skip-check "<the owner's words>"`.

### Can an agent's work be lost if it stops?

Much less often now. Agents commit at each step, every `fleetctl report` pushes the agent's branch to `origin`, and the watcher pushes any branch that differs from origin every 5 minutes. An agent whose copy has held uncommitted changes for 30 minutes is told to commit.

### Do tests open windows on my desktop?

No. Tests that start the real `herdr-app` run only when `FLEET_UI_TESTS=1` is set, and `bun run check`, the merge guard and agents never set it. When you do run them, each closes every window it opened, even on failure.

### What is an Assimilation?

A way to learn from other programs. You name the programs (each a Species), what to understand and, if you want one, a Desired outcome for a project. Each program gets a Scan that writes findings; then you answer rounds of questions (grilling), a spec and tickets are written, and nothing is built until you press **Build**. Open it from the green cube in FleetView, or run `fleetctl assimilation new`. See the [How-To Manual](../how-to/README.md#10-run-an-assimilation).

### How do I report a bug?

Click **Report a bug** in the Bugs view, or run `fleetctl bug add --project <name> --title <text> --happens <text> --should <text>`. A fix Task is made at once in the project's Bugs Ship, and the bug closes when that Task is done.

## Decisions and approvals

### Where do the questions for me show up?

An agent asks in one of three ways. Each one shows up for you:

| The agent runs | You see it in | You answer with |
| --- | --- | --- |
| `fleetctl report needs-decision ... --key <slug>` | `fleetctl status`, the **Decisions** page | Tell the First Mate, or `fleetctl inbox send` |
| `fleetctl report unknown ... --key <slug>` (it could not find something out) | `fleetctl status` | Nothing: the level above the agent answers it. One only you can answer is passed up to the **Decisions** page |
| `fleetctl ask <prompt>` | **Mailbox**, the chat, `fleetctl bearings` | **Approve** / **Reject**, or `fleetctl approve <id>` / `fleetctl reject <id>` |
| A hold (`fleetctl hold <task> ...`) | **Decisions** page, `fleetctl hold list` | **Decide**, or `fleetctl hold answer <hold-id> --option <n>` |

The watcher also raises a system alert for blocked work (on Linux through `notify-send`; without it the watcher logs a skip line instead). `FLEETCTL_NO_ALERTS=1` turns that off.

### Why do some messages have no Approve button?

In the chat, Approve, Reject and Wait are offered only on a message that asks for a yes: a yes-or-no question, a request for your approval, or an approval request. A plain statement, such as the First Mate's "received" line, has none. Nor does a question that needs words, such as "Which one do you want?", or a line that tells you to type something in an agent's terminal: write your answer in the chat box, or do what the line says. In the Mailbox, every question has Approve, and a plain statement has only Done and Reply. A question that is already answered gets no buttons either.

### What is the small pop-up with Hold and Run now?

Some steps open a real window, take a screenshot or move the mouse. If you used the keyboard or mouse in the last 180 seconds, a small pop-up in the bottom-right corner says what wants to run and counts down 30 seconds.

- Do nothing, or press **Run now**, and the step runs.
- Press **Hold** and it waits until you press Run now, or until you have been idle for 180 seconds.

`fleetctl owner show` prints the setting. `fleetctl owner set off` turns it off on a machine nobody sits at.

### Why does the First Mate not ask me before each choice?

By the supervisor contract it decides and acts on anything that is not destructive, irreversible, security-sensitive, a credential or spending money, and says what it decided in its next report. It asks you a held decision once and never restates it. Your standing orders live in the charter's `[owner_orders]`, and `fleetctl hq` writes them into its contract.

### I decided a row twice. Did that make two decisions?

No. Deciding a row that already has a decision answers that one instead of making a second, and a decided row clears from the list. A decision covers only its own task's row.

## Two machines

### Is each machine its own fleet?

Yes. Each machine has its own fleet home, repositories, ledger, watcher and First Mate. A fleet keeps working while the other machine is off.

```mermaid
flowchart LR
  subgraph Mac["Mac fleet"]
    MF["First Mate"] --> MC["Commanders"]
    MW["Watcher"]
  end
  subgraph PC["PC fleet"]
    PF["First Mate"] --> PCC["Commanders"]
    PW["Watcher"]
  end
  Mac <-- "herdr-core over ssh<br/>fleetctl --fleet" --> PC
```

### How do I run a command on the other machine?

Put `--fleet <machine>` before any command:

```sh
fleetctl fleet ls
fleetctl --fleet <machine> agent ls
fleetctl --fleet <machine> --fleet-cwd <repo folder there> dispatch <task>
```

`fleetctl fleet ls` lists `local` and every connected machine whose `fleetctl` answers. The command runs on that machine's own `fleetctl`, and you get its exact output and exit code. `fleetctl exec --on <machine> -- <program>` runs any other program there.

![The Machines page with both machines online](img/machines.png)

*The Machines page. Both machines are online; the status bar reads `2/2 online`.*

### Why is the other machine listed as incompatible?

Its `fleetctl` is on a different release. A fleet never commands a fleet on another release. Upgrade the older machine (`git pull` then `bun run upgrade` there), then run `fleetctl fleet ls` again. Two builds of the **same** release work together.

### How do I check both machines pass the tests?

```sh
bun run verify:sectors
```

It runs `bun install && bun run check` here and on the paired machine, then prints one `windows: pass|fail` line and one `macos: pass|fail` line. A fleet with a Linux Sector lists its Sectors in the fleet setting `paired_sectors` and gets one line for each (see `docs/adr/0003-sectors-past-two-machines.md`). Name the other machine with `--machine` and `--remote-path`, or copy `verify-sectors.example.json` to `.verify-sectors.json`.

### How do I wait until something changes on either machine?

`fleetctl wait --sector all` looks every 10 seconds and returns as soon as an agent reports, a task changes state or a branch is ready to merge, on this machine or the other. `--timeout <s>` stops it after that long (exit code 124). It changes nothing.

### How do I bring both machines' main into line?

Run `fleetctl sync` from the repository, with `main` checked out and nothing uncommitted. It fetches the other machine's `main` and origin's, moves all three to whichever holds the other two, and upgrades both machines. If they have moved apart it stops before changing anything and names the pair.

### Can I add a Linux machine?

Not yet. `fleetctl sector add` stops on a Linux machine and says it is not ready, and the Mac installer stops on Linux too. Some Linux parts already exist: the secret store (see [Where are secrets stored?](#where-are-secrets-stored)), the `herdr-core lifetime` line in `fleetctl doctor`, and `notify-send` for watcher alerts. The [Development Guide](../development/README.md) describes the Linux containers.

## Secrets

### Where are secrets stored?

In the system's own secret store: Windows Credential Manager on a PC; on a Mac, FleetCommand's own keychain file (`~/Library/Application Support/FleetCommand/secrets.keychain-db`), which only your user can read and which FleetCommand unlocks itself, so secrets work from FleetView and over SSH too. On Linux, the Secret Service (through libsecret) holds the values when one answers. Where none answers, FleetCommand keeps them in an owner-only file, `secret-values.json` under `~/.local/share/FleetCommand` (or under `$XDG_DATA_HOME`), and `fleetctl doctor` says which store it uses. The fleet home keeps only each secret's name and who it is shared with, never the value.

```sh
fleetctl secret set github-token -
fleetctl secret list
```

The `-` reads the value from standard input, so it never appears on a command line.

### How do I give a secret to a command?

```sh
fleetctl run --secret github-token=GH_TOKEN -- gh api user
fleetctl git --secret github-token -- fetch origin
```

The value goes into the command's environment, and FleetCommand masks it in the output.

## On a Mac

### Where is fleetctl installed on a Mac?

`bun run upgrade` puts it at `~/.local/bin/fleetctl`. Check that it is the one your shell finds:

```sh
which -a fleetctl
fleetctl --version
```

### Where is the fleet home on a Mac?

Run `fleetctl fleet home`. The new place is `~/Documents/GitHub/FleetCommand/.fleet/home`. A fleet that has not been moved yet is still at the old place, `~/Library/Application Support/FleetCommand`. `fleetctl fleet move-home --dry-run` shows what a move would do.

### Why are my repositories empty in FleetView on a Mac?

macOS keeps the Documents, Desktop and Downloads folders from an app until you allow it. Every Mac repository lives under `~/Documents`. FleetView now reads those folders through herdr-core, so this should not happen with a current build. If a page still says it cannot read a folder, allow Herdr in **System Settings > Privacy & Security > Files and Folders**. See [macOS will not let FleetView read Documents](../support/README.md#macos-will-not-let-fleetview-read-documents) in the Support Manual.

### How do I let the PC reach my Mac?

Turn on **System Settings > General > Sharing > Remote Login**. The setup script `scripts/new-machine.sh` tries to do this for you, and prints the `hc machine add` line to run on the other machine. From a machine already in the fleet, `fleetctl sector add <user>@<host>` installs and joins the new Mac in one step once Remote Login is on.

### Why does the Dock still show the old Herdr icon?

The upgrade swaps in the Starfleet insignia, but it never closes Herdr. It waits until Herdr is closed, then swaps. The Dock shows the new icon after you reopen Herdr. `fleetctl icon restore` puts the old one back.

### Why does Dollars wasted say there is no failure log on the Mac?

Only the PC has a default failure log. On the Mac, set the fleet setting `failure_log` in the fleet home's `settings.json` to the log's path.

### Why does macOS block fleetctl?

A browser marks a file it downloads, and the Mac release is ad hoc signed, not notarized (decision D24). macOS may then stop `fleetctl` the first time it runs. Click **Open Anyway** in System Settings > Privacy & Security, or remove the mark in Terminal. The [Installation Guide](../installation/README.md#if-macos-stops-a-browser-downloaded-fleetctl-gatekeeper) shows both.

## On Windows (PC)

### Where is fleetctl installed on a PC?

`fleetctl upgrade` puts `fleetctl.exe` in place and adds its folder to your user path when it is not there. Open a new PowerShell window, then check:

```powershell
where.exe fleetctl
fleetctl --version
```

![fleetctl upgrade in PowerShell on the PC](img/pc-upgrade.png)

*`fleetctl upgrade` on the PC. It says it added the folder to the Windows user path, updates the screens, then `fleetctl --version` answers.*

### Why does fleetctl not run in a PowerShell window that was open before the upgrade?

`upgrade` adds the program's folder to your user `PATH`. Only new PowerShell windows read that change. Open a new window.

### Where is the fleet home on a PC?

Run `fleetctl fleet home`. The new place is `C:\Code\FleetCommand\.fleet\home`, inside the repos folder and not in your profile. A fleet that has not been moved is still at `%LOCALAPPDATA%\FleetCommand`. `$env:FLEET_HOME` overrides both.

### What is fleetctl.exe.old?

The previous `fleetctl.exe`. Windows lets you rename a running program but not overwrite it, so the upgrade renames the old one to `fleetctl.exe.old` and puts the new one beside it. Delete it once nothing is using it.

### How do I let the Mac reach my PC?

Run `scripts/install.ps1` (or `scripts/new-machine.ps1`, which forwards to it) as administrator. It installs and starts the OpenSSH server (`sshd`). If you sign in to the PC as an administrator, Windows reads SSH keys from `C:\ProgramData\ssh\administrators_authorized_keys`, not from your own folder. Put the Mac's public key there.

### ssh to the Mac fails with exit code 255. What now?

The Mac's `.local` name often does not resolve from Windows. Use the host in your ssh config, which points at the Mac's LAN address, and check it:

```powershell
ssh my-mac "echo ok"
```

The host block is in `%USERPROFILE%\.ssh\config`. It sets `HostName` to the Mac's LAN address and `BatchMode yes`, so ssh never asks for a password. The PC's public key must be in the Mac's `~/.ssh/authorized_keys`.

### Why does the install say Ghidra or JADX is not installed?

winget has no Ghidra package, and the JADX winget install failed on the PC. Install them by hand if you need REA (`fleetctl doctor --rea` lists them). The rest of the install completes either way.

On Linux, `fleetctl install ui` runs no package manager for these tools. It prints `REA program <name>: skipped on Linux` with where to get each one. Install them with your distribution's packages (Frida with `pipx install frida-tools`) if you need REA.

### Why does Codex on Windows run without its sandbox?

Codex's Windows sandbox could not start any process on the PC (`CreateProcessAsUserW failed: 5`). It then asked a person to approve every command. The agent's isolated copy is its boundary instead.

### Can I take a screenshot of FleetView while the window is covered?

Yes. `herdr-app shot <file>.png` saves the app's own frame, even while the window is covered or minimised.

### Why did removing an isolated copy say "Filename too long"?

`git worktree remove` can fail on Windows when the copy holds installed dependencies with long paths. FleetCommand then deletes the folder with long-path names and prunes git's record of it. Nothing more is needed from you.

### Why are the tests run in four groups?

Bun sometimes crashed with a segmentation fault part way through a long run on Windows. `bun run test` therefore splits the test files into four groups, runs each in its own process, runs a crashed group again in halves, and prints one `TOTAL:` line.

## Index

- **accept** — [Can an agent accept its own work?](#can-an-agent-accept-its-own-work), [How does a task go from idea to merged?](#how-does-a-task-go-from-idea-to-merged)
- **agent ls** — [How do I see where everything stands?](#how-do-i-see-where-everything-stands)
- **Assimilation** — [What is an Assimilation?](#what-is-an-assimilation)
- **alerts** — [Where do the questions for me show up?](#where-do-the-questions-for-me-show-up)
- **Approve / Reject** — [Where do the questions for me show up?](#where-do-the-questions-for-me-show-up), [Why do some messages have no Approve button?](#why-do-some-messages-have-no-approve-button)
- **berth (isolated copy)** — [Does an agent ever touch my main checkout?](#does-an-agent-ever-touch-my-main-checkout), [What do the Starfleet words mean?](#what-do-the-starfleet-words-mean)
- **Berth sandbox** — [What is the Berth sandbox?](#what-is-the-berth-sandbox)
- **berth diff** — [How does a task go from idea to merged?](#how-does-a-task-go-from-idea-to-merged)
- **bug** — [How do I report a bug?](#how-do-i-report-a-bug)
- **Gatekeeper** — [Why does macOS block fleetctl?](#why-does-macos-block-fleetctl)
- **Linux** — [Can I add a Linux machine?](#can-i-add-a-linux-machine), [Where are secrets stored?](#where-are-secrets-stored)
- **GitHub Actions** — [Is anything built or tested on GitHub?](#is-anything-built-or-tested-on-github)
- **chain of command** — [What do the Starfleet words mean?](#what-do-the-starfleet-words-mean)
- **Codex sandbox (PC)** — [Why does Codex on Windows run without its sandbox?](#why-does-codex-on-windows-run-without-its-sandbox)
- **class (agent program)** — [Which agent programs can work a task?](#which-agent-programs-can-work-a-task)
- **decide and act** — [Why does the First Mate not ask me before each choice?](#why-does-the-first-mate-not-ask-me-before-each-choice)
- **Start (FleetView)** — [What does Start do for an agent with no task?](#what-does-start-do-for-an-agent-with-no-task)
- **Decisions page** — [Where do the questions for me show up?](#where-do-the-questions-for-me-show-up)
- **dispatch** — [How does a task go from idea to merged?](#how-does-a-task-go-from-idea-to-merged), [Why will dispatch not start a task again?](#why-will-dispatch-not-start-a-task-again)
- **Dollars wasted** — [What is the Dollars wasted tile?](#what-is-the-dollars-wasted-tile), [Why does Dollars wasted say there is no failure log on the Mac?](#why-does-dollars-wasted-say-there-is-no-failure-log-on-the-mac)
- **Documents folder (Mac)** — [Why are my repositories empty in FleetView on a Mac?](#why-are-my-repositories-empty-in-fleetview-on-a-mac)
- **fleet home** — [Where does FleetCommand keep its files?](#where-does-fleetcommand-keep-its-files), [Where is the fleet home on a Mac?](#where-is-the-fleet-home-on-a-mac), [Where is the fleet home on a PC?](#where-is-the-fleet-home-on-a-pc)
- **`--fleet`** — [How do I run a command on the other machine?](#how-do-i-run-a-command-on-the-other-machine)
- **FLEET_UI_TESTS** — [Do tests open windows on my desktop?](#do-tests-open-windows-on-my-desktop)
- **FLEET_HOME** — [Where does FleetCommand keep its files?](#where-does-fleetcommand-keep-its-files)
- **fleetctl.exe.old** — [What is fleetctl.exe.old?](#what-is-fleetctlexeold)
- **Filename too long** — [Why did removing an isolated copy say "Filename too long"?](#why-did-removing-an-isolated-copy-say-filename-too-long)
- **Ghidra / JADX** — [Why does the install say Ghidra or JADX is not installed?](#why-does-the-install-say-ghidra-or-jadx-is-not-installed)
- **GitHub** — [Is anything built or tested on GitHub?](#is-anything-built-or-tested-on-github)
- **glossary** — [What do the Starfleet words mean?](#what-do-the-starfleet-words-mean)
- **herdr-app shot** — [Can I take a screenshot of FleetView while the window is covered?](#can-i-take-a-screenshot-of-fleetview-while-the-window-is-covered)
- **Hold / Run now pop-up** — [What is the small pop-up with Hold and Run now?](#what-is-the-small-pop-up-with-hold-and-run-now)
- **icon (insignia)** — [Why does the Dock still show the old Herdr icon?](#why-does-the-dock-still-show-the-old-herdr-icon)
- **inbox** — [How do I tell a running agent something?](#how-do-i-tell-a-running-agent-something)
- **incompatible machine** — [Why is the other machine listed as incompatible?](#why-is-the-other-machine-listed-as-incompatible)
- **install location** — [Where is fleetctl installed on a Mac?](#where-is-fleetctl-installed-on-a-mac), [Where is fleetctl installed on a PC?](#where-is-fleetctl-installed-on-a-pc)
- **Machines page** — [How do I run a command on the other machine?](#how-do-i-run-a-command-on-the-other-machine)
- **Mailbox** — [Where do the questions for me show up?](#where-do-the-questions-for-me-show-up)
- **merge guard** — [Why was a merge refused?](#why-was-a-merge-refused)
- **merge** — [How does a task go from idea to merged?](#how-does-a-task-go-from-idea-to-merged)
- **oMLX** — [Why can Codex not run on oMLX?](#why-can-codex-not-run-on-omlx)
- **PATH (PC)** — [Why does fleetctl not run in a PowerShell window that was open before the upgrade?](#why-does-fleetctl-not-run-in-a-powershell-window-that-was-open-before-the-upgrade)
- **push (never lose work)** — [Can an agent's work be lost if it stops?](#can-an-agents-work-be-lost-if-it-stops)
- **ready for you** — [What does "ready for you" mean?](#what-does-ready-for-you-mean)
- **recover** — [What is the difference between teardown and recover?](#what-is-the-difference-between-teardown-and-recover)
- **Remote Login (Mac)** — [How do I let the PC reach my Mac?](#how-do-i-let-the-pc-reach-my-mac)
- **secrets** — [Where are secrets stored?](#where-are-secrets-stored), [How do I give a secret to a command?](#how-do-i-give-a-secret-to-a-command)
- **ssh** — [How do I let the PC reach my Mac?](#how-do-i-let-the-pc-reach-my-mac), [How do I let the Mac reach my PC?](#how-do-i-let-the-mac-reach-my-pc), [ssh to the Mac fails with exit code 255](#ssh-to-the-mac-fails-with-exit-code-255-what-now)
- **standing orders** — [Why does the First Mate not ask me before each choice?](#why-does-the-first-mate-not-ask-me-before-each-choice)
- **status** — [How do I see where everything stands?](#how-do-i-see-where-everything-stands)
- **sync** — [How do I bring both machines' main into line?](#how-do-i-bring-both-machines-main-into-line)
- **teardown** — [What is the difference between teardown and recover?](#what-is-the-difference-between-teardown-and-recover)
- **tests in four groups** — [Why are the tests run in four groups?](#why-are-the-tests-run-in-four-groups)
- **upgrade** — [How do I upgrade?](#how-do-i-upgrade)
- **verify:sectors** — [How do I check both machines pass the tests?](#how-do-i-check-both-machines-pass-the-tests)
- **wait** — [How do I wait until something changes on either machine?](#how-do-i-wait-until-something-changes-on-either-machine)
- **version** — [Which version am I running?](#which-version-am-i-running)
