# FleetCommand Technical Manual

This manual explains how FleetCommand is built: its parts, where each part keeps its data, and how the parts talk to each other.
It is for people who run FleetCommand and want to know what happens under the screens.
To change the code, read the [Development Manual](../development/README.md).

Words such as Commander, Berth and Ship are defined in [the Glossary](../../glossary.md).
The owner's recorded choices (D1 to D35) are in [`docs/decisions.md`](../../decisions.md).

This manual gathers the architecture parts of two older documents, which stay in place:
[`docs/development.md`](../../development.md) has the full detail of every command and check, and
[`docs/operator-guide.md`](../../operator-guide.md) walks through install and daily use.
Where the operator guide's fleet home table differs from section 5 here, section 5 is current (the fleet home moved under the fleet root in task P8.SS1.SH1.T43).

## Contents

1. [The parts at a glance](#1-the-parts-at-a-glance)
2. [herdr-core](#2-herdr-core)
3. [herdr-app and the FleetView mod](#3-herdr-app-and-the-fleetview-mod)
4. [fleetctl](#4-fleetctl)
5. [The fleet home](#5-the-fleet-home)
6. [A spacedock's `.fleet/` folder](#6-a-spacedocks-fleet-folder)
7. [The event ledger](#7-the-event-ledger)
8. [The plan store](#8-the-plan-store)
9. [Berths](#9-berths)
10. [Dispatch: how a Commander starts](#10-dispatch-how-a-commander-starts)
11. [The watcher](#11-the-watcher)
12. [The chain of command (D18)](#12-the-chain-of-command-d18)
13. [Two machines over ssh](#13-two-machines-over-ssh)
14. [On a Mac](#14-on-a-mac)
15. [On Windows (PC)](#15-on-windows-pc)
16. [Assimilations, Bugs and the failure log](#16-assimilations-bugs-and-the-failure-log)
17. [Index](#index)

## 1. The parts at a glance

FleetCommand is a set of parts that run on each machine.
Each machine is its own fleet (decision D17).

- **herdr-core** (`hc`) runs the terminals. Agents live in these terminals.
- **herdr-app** is the desktop window that shows the terminals.
- **The FleetView mod** is FleetCommand's screens inside herdr-app.
- **fleetctl** is FleetCommand's command line tool. Every screen action ends up as a `fleetctl` command.
- **The fleet home** is one folder per machine that holds the fleet's settings and registry.
- **The `.fleet/` folder** in each repository (spacedock) holds its plan, ledger and berths.
- **The watcher** is one background process that follows events and wakes the First Mate.

```mermaid
flowchart TB
  owner([Fleet Admiral - the owner])
  subgraph machine[One machine = one fleet]
    app[herdr-app window]
    mod[FleetView mod]
    cli[fleetctl]
    core[herdr-core - hc]
    watcher[watcher process]
    home[(fleet home)]
    subgraph repo[A spacedock - git repository]
      fleetdir[(.fleet/ - plan, ledger, inbox)]
      berths[berths - git worktrees]
    end
    agents[agents in terminals]
  end
  owner --> app
  app --> mod
  mod -- runs --> cli
  app -- shows terminals of --> core
  cli -- JSON-RPC --> core
  core -- runs --> agents
  agents -- work in --> berths
  agents -- fleetctl report --> fleetdir
  cli -- reads and writes --> fleetdir
  cli -- reads and writes --> home
  watcher -- follows --> fleetdir
  watcher -- subscribes --> core
  watcher -- wakes --> agents
```

This is the FleetView window on a Mac, with a made-up fleet.
The left rail lists the spacedocks of this fleet and of the second machine, the PC.
The right side is the chat with the First Mate.

![The FleetView window on a Mac: spend, open tasks, today's activity and the running agents](img/mac-fleetview-overview.png)

## 2. herdr-core

herdr-core is the terminal server. Its command is `hc`.
It starts programs in terminals, keeps them alive when the window closes, and reports each terminal's state.

FleetCommand never starts or stops herdr-core.
Open herdr-app (it starts the core), or run `hc server start`.
`fleetctl hc status` prints the core's version, or exits 1 with `core_not_running`.

### How fleetctl talks to herdr-core

`fleetctl` runs one `hc connect` child process and speaks JSON-RPC 2.0 to it, one message per line.
The code is the typed client in `src/herdr/`.

- `src/herdr/schema.json` is a saved copy of what `hc schema` prints.
- `src/herdr/types.ts` is made from that file by `bun run generate:herdr`. Nobody edits it by hand.
- The client refuses a core that speaks another protocol generation.
- `fleetctl hc discover` lists every method the client knows.

```mermaid
sequenceDiagram
  participant F as fleetctl
  participant H as hc connect (child process)
  participant C as herdr-core
  F->>H: start child process
  F->>H: hello, one JSON line
  H->>C: forward
  C-->>H: generation 1
  H-->>F: result
  F->>H: terminal.run with argv list
  C-->>F: terminal id
  F->>H: events.subscribe (own connection)
  C-->>F: snapshot, then changes
```

### Terminals and labels

A program is always started from a list of words (`argv`), never from a shell line.
Each agent terminal carries labels.
Labels let any tool find the agent again.

| Label | Value |
| --- | --- |
| `fleet.task` | The Task's id |
| `fleet.ship` | The Task's Ship, when it has one |
| `fleet.spacedock` | The repository's name |
| `fleet.role` | `commander`, `captain`, `fighter`, `first-mate` and so on |
| `fleet.class` | The Ship Class (harness), such as `claude-code` |
| `herdr.space`, `herdr.tab` | Where the window shows the terminal |

Working and idle come from the harness itself (an OSC 7501 report), not from screen text.
`fleetctl agent ls` shows `starting`, `idle`, `working`, `blocked`, `error`, `exited` or `unknown`.

### Event subscription

`src/herdr/events.ts` turns `events.subscribe` into a stream.
The stream starts with a snapshot of all terminals, then sends each change.
When the connection drops, it connects again and sends only what differs.
`fleetctl events` prints the stream.

## 3. herdr-app and the FleetView mod

herdr-app is the desktop window. It shows herdr-core's terminals in spaces and tabs.
It loads mods: small JavaScript programs that draw parts of the window.

FleetView is FleetCommand's mod. It lives in `mods/fleet-view/`.
Its layout is `layouts/fleet-view.json`.

### How the mod is built

The layout splits the window into blocks.
Each block names the mod and a role, such as `sidebar`, `header`, `view`, `chat` or `status`.
`mods/fleet-view/main.js` maps each role to a part.

```mermaid
flowchart LR
  layout[layouts/fleet-view.json] -->|block role=sidebar| sidebar[sidebar.js]
  layout -->|role=header| header[toolbar.js]
  layout -->|role=view| workspace[workspace.js]
  layout -->|role=chat| chat[chat.js]
  layout -->|role=status| status[status.js]
  layout -->|overlay roles| overlays[form.js, palette.js, tour.js, termpeek.js]
  workspace -->|tab=board| board[boardview.js]
  workspace -->|tab=plan| plan[planview.js]
  workspace -->|tab=prs| prs[prs.js]
  workspace -->|tab=activity| activity[activityview.js]
```

### Where the screens get their data

The screens do not keep their own state.
They run `fleetctl ... --json` and draw the answer.
For example, the Board tab runs `fleetctl board --json --root <spacedock folder>` every few seconds while it is open.
For another machine, the screen runs the same command in that fleet (see [Two machines over ssh](#13-two-machines-over-ssh)).
In demo mode (`shared("mp.demo")`) the screens draw in-memory demo data and write nothing to disk.

```mermaid
sequenceDiagram
  participant S as Board tab (boardview.js)
  participant F as fleetctl
  participant P as .fleet/ledger/plan.json
  S->>F: fleetctl board --json --root FOLDER
  F->>P: read plan, ledger, reservations
  F-->>S: JSON
  S->>S: draw cards
  Note over S: again after ON_SCREEN_EVERY ms, while the tab is open
```

The mod reaches files through `mods/fleet-view/safefs.js`.
It turns the app's thrown errors into rejected promises, so a path outside the mod's folders cannot freeze a screen.

### Installing the mod

`fleetctl install ui` copies `layouts/`, `mods/` and `themes/` into the Herdr home (`~/.config/herdr-app` unless `HERDR_APP_HOME` says otherwise).
It merges each mod's `keys.json`, then runs `herdr-app check` on each mod.
`fleetctl upgrade` puts a new `fleetctl` in place and runs `install ui`.

## 4. fleetctl

`fleetctl` is TypeScript on Bun (decision D1). The entry point is `src/cli.ts`.
`fleetctl --help` lists the everyday commands; the other command families are listed as "Frozen".

A release build is one file with no Bun needed on the machine that runs it.

| File | System |
| --- | --- |
| `dist/fleetctl-macos-arm64` | macOS on Apple silicon |
| `dist/fleetctl-macos-x64` | macOS on Intel |
| `dist/fleetctl-windows-x64.exe` | Windows x64 |
| `dist/fleetctl-windows-arm64.exe` | Windows on ARM |
| `dist/fleetctl-linux-x64` | Linux x64 |
| `dist/fleetctl-linux-arm64` | Linux arm64 |

`fleetctl --version` prints the version, the commit and the date, for example `0.10.3 (abc1234 2026-12-16)`.
A run from source prints `0.10.3 (source checkout)`.

`bun run release:publish` (with `--dry-run` to only check) runs the checks, builds the binaries, packs the Windows, macOS and Linux ones (the macOS and Linux ones with the program bit set), tags the commit and creates a GitHub pre-release.
It refuses a tag that already exists here or on origin, and a local `main` that differs from origin's. All six binaries are published (decision D27). `bun run release:stage` builds and packs the same files and writes a draft release text without tagging or publishing anything.
`bun run release:verify` runs this machine's build and checks its `--version` output.

The one-line installers are `scripts/install.sh` (Mac), `scripts/install.ps1` and `scripts/install.cmd` (PC).
`bun run pages:publish` copies them to the root of the Pages site and stops if one is missing.
The Pages site leaves out `dev/`, `src/`, `containers/` and `CHANGELOG.md`.

`fleetctl dev ...` runs the dev commands (the dev gates, the zero-token check and the stand-in harness, decision D23).
Only a source checkout has them: a compiled `fleetctl` says that dev commands need a source checkout.

```mermaid
flowchart LR
  cli[src/cli.ts] --> plan[plan-store.ts]
  cli --> ledger[ledger.ts]
  cli --> berth[berth.ts]
  cli --> dispatch[dispatch.ts]
  dispatch --> berth
  dispatch --> brief[brief.ts]
  dispatch --> adapters[adapters.ts]
  dispatch --> ledger
  adapters --> terminal[herdr/terminal.ts]
  terminal --> client[herdr/client.ts]
  cli --> watcher[watcher.ts]
  watcher --> events[herdr/events.ts]
  events --> client
  cli --> fleets[fleets.ts - --fleet]
  fleets --> sector[sector.ts - machine.exec]
  sector --> client
```

## 5. The fleet home

The fleet home is one folder per machine. It holds what belongs to the whole fleet, not to one repository.

It lives at `<fleet root>/FleetCommand/.fleet/home`.
The fleet root is the folder that holds every repository.
`fleetctl fleet home` prints the path in use.
The `FLEET_HOME` variable overrides it; tests use this.

An older place is still used while it holds a fleet and the new place does not.
`fleetctl fleet move-home` moves a fleet to the new place and deletes nothing.
The paths for each system are under [On a Mac](#14-on-a-mac) and [On Windows (PC)](#15-on-windows-pc).

| File or folder | What it holds |
| --- | --- |
| `settings.json` | The fleet's settings, such as `fleet_name`, `starfleet_command`, `memory_alpha_sector`, `sector` (this machine's Sector name), `paired_sectors` (the Sectors the merge guard needs) and `berth_sandbox` (see [The Berth sandbox](#the-berth-sandbox)) |
| `fleet.name` | The fleet's name |
| `spacedocks.json` | The registry: each commissioned repository's name and full path |
| `secrets.json` | Each secret's name, kind and owner. Never the value, which stays in the system's secret store |
| `linux/` | The SSH host keys of the Linux containers, kept here so they survive a rebuild (Mac only; see [Linux machines](#linux-machines)) |
| `mirror/<spacedock>-<hash>/` | A copy of each repository's charter and ledger (decision D14) |
| `watcher/` | The watcher's lock, saved positions and records |
| `first-mate/` | The First Mate's own folder |

```mermaid
flowchart TB
  home[(fleet home)]
  home --> settings[settings.json]
  home --> reg[spacedocks.json]
  home --> sec[secrets.json - names only]
  home --> mirror[mirror/name-hash/]
  mirror --> m1[ops.toml copy]
  mirror --> m2[events.jsonl copy]
  home --> w[watcher/]
  home --> fm[first-mate/]
  reg -. lists .-> r1[(spacedock A)]
  reg -. lists .-> r2[(spacedock B)]
```

The mirror means a `git clean` that removes `.fleet/` loses nothing.
`fleetctl doctor --fix` puts the ledger back from the mirror.

## 6. A spacedock's `.fleet/` folder

`fleetctl commission [path]` turns a git repository into a spacedock.
It makes `.fleet/` at the repository root, adds `/.fleet/` to git's local exclude file, and adds the repository to `spacedocks.json`.
Running it twice changes nothing.

| Path | What it holds |
| --- | --- |
| `.fleet/ops.toml` | The charter: merge policy, default Ship Class, berth location, model routes |
| `.fleet/ledger/events.jsonl` | The event ledger |
| `.fleet/ledger/plan.json` | The plan store |
| `.fleet/ledger/inbox/<task>/` | Messages to one agent |
| `.fleet/ledger/bugs.json` | The project's bugs (`fleetctl bug`), each linked to its fix Task |
| `.fleet/merge-check/<task>+<unique>/` | A short-lived worktree where the merge guard runs the check on the merged tree; removed afterwards, with its `.procs.json` record of the processes the check started |
| `.fleet/spacedock/cmd-<task>/` | Berths (git worktrees) |
| `.fleet/ships/` | Each Ship's bridge log, `sprint-<id>.toml` |
| `.fleet/palace/` | Only a pointer to Memory Alpha |
| `.fleet/status.md` | The last status digest |

`fleetctl charter check` checks the charter. Unknown keys are errors.

Charter keys added on 2026-11-28:

| Key | What it does |
| --- | --- |
| `[owner_orders] orders` | The owner's standing orders, one line each. `fleetctl hq` writes them as the last section of the First Mate's `AGENTS.md`; a charter that fails the check stops `fleetctl hq`. |
| `[routes] omlx`, `antigravity`, `perplexity` | May restate the owner's fixed provider routes: `"opencode"`, `"login"`, `"chrome"`. Any other value is a charter error. |
| `[verify] check` | Also the check the merge guard runs on the merged tree, when set. Each repository file a step of it runs (a check script, or a makefile behind a `make` step) is a guarded file too. |
| `[verify] guarded` | Extra guarded files for the merge guard: a list of repository-relative file names or globs, such as `["ruff.toml", "config/*.ini"]`. An entry without a `/` matches that file name at any depth; an entry with a `/` matches the whole path. The list adds to the built-in guarded files and never replaces them (D19); an empty list adds nothing. Entries must be strings; an absolute path or a `..` segment is a charter error. |
| `test_runs` in the fleet's `settings.json` | The most full test runs at once on this machine: a whole number from 1 to 8 (2 when not set). It belongs to the machine, not to a repository's charter. With a run going, one more starts only when a place is left under this number and the machine has 6 idle cores and 6 GB of free memory, measured just before; with none going, one always starts. `FLEET_TEST_RUNS` overrides it for one command. `fleetctl tests queue` shows what runs and what waits. |
| `[merge] policy` | `fast-forward`, `merge-commit`, `squash` or `pull-request` (refused by `ship merge` and `berth merge`). |

## 7. The event ledger

The ledger is the record of what happened. It is one line of JSON per event in `.fleet/ledger/events.jsonl`.
Code: `src/ledger.ts`.

Each line has `v` (schema version), `id`, `ts` (time), `kind`, and may have `actor` and `data`.
Some kinds: `ship.report`, `ship.dispatch`, `ship.dispatch_failed`, `ship.merge`.

- Writes take a lock file, so many processes can write at once. A stale lock is cleared.
- Every line is also written to the mirror in the fleet home, byte for byte.
- Nothing rewrites old lines. New facts are new lines.

```mermaid
sequenceDiagram
  participant A as agent (fleetctl report)
  participant L as ledger.ts
  participant K as lock file
  participant E as .fleet/ledger/events.jsonl
  participant M as mirror events.jsonl
  A->>L: append ship.report
  L->>K: create lock (exclusive)
  L->>E: append one line
  L->>M: append the same line
  L->>K: remove lock
```

`fleetctl report <state> <line>` is how an agent writes to it from its berth.
The states are `working`, `needs-decision`, `unknown`, `blocked`, `paused`, `done` and `failed`.
A keyed `needs-decision`, `unknown`, `blocked` or `paused` stays open until `fleetctl report resolved ... --key <slug>`.
`done` on a build Task needs `--proof` with the file `fleetctl proof run` wrote; `fleetctl task accept` runs its commands again in a fresh copy and asks the First Mate when one ends otherwise.

`fleetctl status` reads the ledger, the plan and the inbox, and answers "where are things?" in one call.
It starts no core and calls no agent.

## 8. The plan store

`.fleet/ledger/plan.json` holds the build plan. Code: `src/plan-store.ts`.

The plan has five levels.

| Level key | Screen name | Id example |
| --- | --- | --- |
| `epic` | Planet | `P1` |
| `feature` | Space Station | `P1.SS2` |
| `sprint` | Ship | `P1.SS2.SH1` |
| `task` | Task | `P1.SS2.SH1.T23` |
| `item` | Target | `P1.SS2.SH1.T23.TG1` |

Statuses are `backlog`, `todo`, `doing`, `review`, `blocked` and `done`.

- Every write checks the whole plan first. A bad parent or a loop in `after` is refused.
- Every write takes the ledger's lock and replaces the file in one step (an atomic rename).
- A Task becomes `done` only with an acceptance from `fleetctl task accept`. This rule lives in the one write path, so screens get the same refusal.

```mermaid
stateDiagram-v2
  [*] --> backlog
  backlog --> todo
  todo --> doing: dispatch / plan start
  doing --> review: agent reports done
  doing --> blocked: plan block
  blocked --> doing
  review --> doing: task reject
  review --> done: task accept
  done --> doing: reopen (clears acceptance)
```

Commands: `fleetctl plan init|import|export|add|list|show|set|start|done|block`, and the Task-only `fleetctl task ...` set.

## 9. Berths

A berth is a git worktree where one Commander works.
Code: `src/berth.ts`. Commands: `fleetctl berth get|return|ls|diff|merge`.

- `berth get <task>` makes `.fleet/spacedock/cmd-<task>/` on the branch `fleet/cmd/<task>`.
- With `--ship <id>`, the branch starts from `fleet/ship/sprint-<id>`; otherwise from the default branch.
- `berth return` keeps the branch and frees the folder for reuse. Installed dependencies stay, so the next task starts faster.
- The charter's `berth.location` can move berths out of the repository.
- When the repository sits inside another git repository, berths go under `<fleet home>/berths/` so an agent never loads the outer repository's contract.

```mermaid
flowchart LR
  main[default branch] -->|berth get| br[fleet/cmd/task branch in .fleet/spacedock/cmd-task/]
  br -->|agent commits| br
  br -->|report done| review[owner or First Mate reviews: berth diff]
  review -->|task accept| merge[ship merge / berth merge by merge.policy]
  merge --> main
  review -->|task reject| br
  br -->|berth return| free[free berth, kept for reuse]
```

Merging needs the owner's acceptance first. `fleetctl ship merge <task>` and `fleetctl berth merge <task>` follow the charter's `merge.policy`.

Both run the **merge guard** first (`src/merge-guard.ts`):

```mermaid
flowchart LR
  a[accepted task] --> b{changes a guarded file<br/>not named by the Task?}
  b -- yes --> no[refused: nothing was merged]
  b -- no --> c[build the merge commit in the object database]
  c --> d[check out that commit in .fleet/merge-check/task]
  d --> e{verify.check, else the check script, passes?}
  e -- no --> no
  e -- yes --> f[move the branch by merge.policy]
```

The built-in guarded files are these (`src/merge-guard.ts`). A file of an ecosystem counts only when the merge base holds one of that ecosystem's marker files or one of its guarded files, at any depth.

| Files | Guarded when |
| --- | --- |
| `biome.json`, `biome.jsonc`, `tsconfig.json` | Always |
| `Makefile`, `justfile`, `.pre-commit-config.yaml` | Always |
| `package.json` scripts | Always: a branch may not change the `scripts` of a `package.json` |
| `eslint.config.*`, `.eslintrc*`, `vitest.config.*`, `jest.config.*` | JavaScript or TypeScript (`package.json`) |
| `ruff.toml`, `.ruff.toml`, `pytest.ini`, `tox.ini`, `mypy.ini`, `.flake8` | Python (`pyproject.toml`, `setup.cfg`, `setup.py` or `requirements.txt`) |
| The tool sections of `pyproject.toml` and `setup.cfg` (not the whole file) | Python |
| `.golangci.yml`, `.golangci.yaml` | Go (`go.mod`) |
| `clippy.toml`, `rustfmt.toml`, `.rustfmt.toml` | Rust (`Cargo.toml`) |

The guarded files are the built-in ones plus any the charter lists under `[verify] guarded` (section 6). The charter's list only adds: guarding one extra file never unguards a built-in one. A change to a charter-listed file is refused, with the same wording and the same `ship.merge-refused` record, unless the Task names the file.

The files the charter's `[verify] check` runs are guarded too, so a branch cannot hollow out the check by editing the script it calls. A word of a step (or the value after its `=`) that names a file at the merge base, written with or without `./`, is guarded: `bun scripts/check.js` guards `scripts/check.js`, and `make -f build/ci.mk check` guards `build/ci.mk`. A `make` step also guards the root `GNUmakefile`, `makefile` or `Makefile`. A step that runs only an outside program, such as `ruff check .`, adds nothing.

Before the check runs, `src/merge-guard.ts` inspects the merged tree's `package.json` scripts and refuses any script cycle (such as `a -> b -> a` or `check -> check`) without starting a process. Each `&&` step runs under a 30-minute time limit; when a step times out, ends with stray children, or its caller exits mid-step, `processTreeEnd` (`src/proc.ts`) kills the entire process tree (`taskkill /F /T` plus a kernel32 descendant sweep on Windows; process-group `SIGKILL` plus a sweep of the descendants found in `ps` on macOS and in `/proc` on Linux, the helpers in `src/process-tree.ts`).

A refusal writes `ship.merge-refused` with the reason. `--skip-check "<the owner's words>"` skips both checks, only on the owner's explicit word, and stores the words as `skip_check` on the `ship.merge` record.

**Never lose work.** Every `fleetctl report` from a berth pushes its `fleet/cmd/<task>` branch to `origin` (quiet, never prompts, 60-second limit; a failure is a warning, the report still lands). The brief tells every Commander to commit at each working step.

## 10. Dispatch: how a Commander starts

`fleetctl dispatch <task>` puts an agent on a Task in one command. Code: `src/dispatch.ts`.

```mermaid
flowchart TD
  a[read plan and charter] --> b{live terminal with fleet.task=id?}
  b -- yes --> x[refuse]
  b -- no --> c[take berth]
  c --> d[write the brief]
  d --> e[start the Ship Class in the berth with labels]
  e --> f[wait until idle, answer trust prompt]
  f --> g[send the brief as the first message]
  g --> h[name the Herdr space and tab]
  h --> i[append ship.dispatch to ledger]
  e -. fails .-> u[undo: close terminal, return berth, write ship.dispatch_failed]
```

A Ship Class is a harness, such as `claude-code`, `codex`, `antigravity` or `gemini`.
Each class is one plain data entry in `SHIP_CLASSES` in `src/adapters.ts`.

**Provider routes are enforced, not remembered** (`src/provider-routes.ts`). oMLX runs only through OpenCode, at its OpenAI-style API `http://127.0.0.1:8000/v1` with no real key; Antigravity uses its existing login; Perplexity runs in Chrome; no route offers an API key. `fleetctl dispatch` and `fleetctl agent launch` refuse any class other than `opencode` with a local flag (`--local`, `--local-server`, ...) before anything is made, with the error kind `provider_route`. `--local` alone picks OpenCode.

### The Berth sandbox

The Berth sandbox puts an operating-system boundary around each Commander. It is off by default (decision D25; [ADR 0002](../../adr/0002-ship-class-approvals-and-the-berth-boundary.md), decision 3).
Turn it on or off with `fleetctl sandbox on` or `fleetctl sandbox off`, or with the Berth sandbox card in FleetView's Settings. `fleetctl sandbox` alone shows the setting. The setting is `berth_sandbox` in the fleet home's `settings.json`.

- **On a Mac**, dispatch (and the watcher's restart of a Commander) starts the harness under `/usr/bin/sandbox-exec`. The profile allows everything except writing files. Writing is allowed only in the Berth, the repository's git folder for it, `.fleet/ledger`, the temp folders, the shared caches and the Ship Class's own folders. Other Berths and the fleet home are outside it. The terminal carries the label `fleet.sandbox=on`. Code: `src/berth-sandbox.ts`.
- Codex runs with `--sandbox danger-full-access` inside the sandbox, because macOS cannot start one sandbox inside another. The Berth's boundary takes its place. With the setting off, Codex's launch arguments do not change.
- **On Windows**, the boundary is a separate local account, `FleetCommander`, which is a member of Users only. Its file rights let it read the repositories and write only to the Berths, each repository's git folder and the ledger. An administrator sets it up once. `fleetctl sandbox setup` prints the Windows PowerShell script and changes nothing; `fleetctl sandbox setup --apply` from a PowerShell opened as administrator runs it. Until the account exists, `fleetctl sandbox on` is refused, and a dispatch with the setting on is refused too. Each harness must be signed in again as that account. Code: `src/berth-sandbox-windows.ts`.
- **On Linux** there is no Berth sandbox yet, so `fleetctl sandbox on` is refused.
- Anything a sandboxed Commander needs to write outside its Berth must be added to the boundary in `src/berth-sandbox.ts` (macOS) or to the setup script in `src/berth-sandbox-windows.ts` (Windows), with ADR 0002 updated in the same change.

## 11. The watcher

The watcher is one background process per machine. Code: `src/watcher.ts`.
Its state is in `<fleet home>/watcher/`.

It does four jobs.

1. It reads every registered spacedock's ledger every 500 ms, from a saved position.
2. It subscribes to herdr-core events and saves them.
3. It wakes the First Mate when a report needs action (`blocked`, `needs-decision`, `done`, `failed`), and runs health checks.
4. Every 5 minutes it pushes each local `fleet/cmd/*` branch that differs from `origin`, and sends one inbox line to an agent whose berth has held uncommitted changes for more than 30 minutes (at most every 30 minutes, and never to a closed agent). It writes no state of its own: git's remote-tracking refs say what origin has.

When a Commander turns `blocked`, or a decision opens, the watcher raises one alert: a notification with a sound (and the dock badge) on a Mac, a toast on Windows, and `notify-send` on Linux when it is installed. Without `notify-send` it logs one plain line instead. The open alerts are kept in `<fleet home>/watcher/alerts.json`, so a restart never repeats one.

```mermaid
flowchart LR
  subgraph inputs
    l1[(spacedock A ledger)]
    l2[(spacedock B ledger)]
    ev[herdr-core events]
  end
  w[watcher]
  l1 --> w
  l2 --> w
  ev --> w
  w --> rec[(watcher/records.jsonl)]
  w --> pos[(watcher/position.json)]
  w --> ce[(watcher/core-events.jsonl)]
  w --> q[wake queue]
  q --> fm[First Mate terminal]
```

- Only one watcher runs. `watch.pid` is the lock; its heartbeat is touched every 2 seconds. A lock older than 30 seconds is free.
- A stop at any moment loses no record.
- With no core, it retries every 3 seconds and keeps reading ledgers. It never starts a core.

- A timer outside herdr-core runs `fleetctl watch --ensure` every 30 seconds, so a watcher that ended is started again, once. `fleetctl watch stop` is kept until someone starts it.
- When it is back after being down, the First Mate is told how long it was gone.

Commands: `fleetctl watch --terminal`, `watch --background`, `watch status`, `watch stop`, `watch restart`, `watch autostart`.
`fleetctl hq` starts the First Mate and makes sure one watcher runs.

## 12. The chain of command (D18)

Decision D18 sets one chain of command. Each rank reports one link up.
Each rank is given only its own scope, so context stays small.
`fleetctl chain` prints the table; `fleetctl chain <item>` prints who commands one item.
The table is `src/chain.ts`.

```mermaid
flowchart TB
  FA[Fleet Admiral - the owner] --> O[Orchestrator - one]
  O --> DI[Director - code, not a model]
  DI --> FM1[First Mate - Mac fleet]
  DI --> FM2[First Mate - PC fleet]
  FM1 --> AD[Admiral - one per Planet]
  AD --> CM[Commodore - one per Space Station]
  CM --> CA[Captain - one per Ship]
  CA --> CO[Commander - one per Task]
  CO --> FI[Fighter - one per Target, on request]
```

| Rank | Holds | Start it |
| --- | --- | --- |
| Orchestrator | What the owner says, and one status line per fleet | `fleetctl orchestrator start` |
| Director | Which machine has room; it places work there | `fleetctl director show` |
| First Mate | Its own fleet | `fleetctl hq` |
| Admiral | The Planet's brief; Ships by title and status | `fleetctl admiral start <planet>` |
| Commodore | The Space Station; its Ships by title and status | No agent is started for this rank yet |
| Captain | Its Ship and the Ship's Tasks | `fleetctl captain start <ship>` |
| Commander | One Task and its Targets | `fleetctl dispatch <task>` |
| Fighter | One Target | `fleetctl fighter launch --target <id>` |

Messages go up and down the chain.

```mermaid
sequenceDiagram
  participant O as Orchestrator
  participant F as First Mate
  participant A as Admiral
  participant C as Captain
  participant M as Commander
  O->>F: fleetctl orchestrator order FLEET LINE
  F->>M: fleetctl inbox send TASK LINE
  M->>M: work in berth
  M->>F: fleetctl report done LINE (ledger, watcher wakes)
  C->>A: fleetctl captain send SHIP LINE --to admiral
  A->>F: fleetctl admiral send PLANET LINE --to first-mate
  F->>O: fleetctl orchestrator report LINE
```

The Orchestrator runs on whichever machine starts it first. A second start elsewhere is refused while it runs.
The Vice Admiral is no longer a rank. Its watcher checks stay as checks.

## 13. Two machines over ssh

Each machine runs its own fleet: its own fleet home, spacedocks, ledgers, watcher and First Mate.
One fleet commands another through herdr-core, which reaches the other machine over ssh.
FleetCommand keeps no machine list of its own. herdr-core's machines are the only list.

```mermaid
flowchart LR
  subgraph mac[Mac fleet]
    fc1[fleetctl --fleet pc ...]
    core1[herdr-core]
  end
  subgraph pc[PC fleet]
    core2[herdr-core]
    fc2[fleetctl]
    led2[(PC spacedocks)]
  end
  fc1 --> core1
  core1 -- ssh, machine.exec --> core2
  core2 --> fc2
  fc2 --> led2
  fc2 -- stdout, stderr, exit code --> core1
```

1. `fleetctl sector import` reads `~/.ssh/config` and adds each host to herdr-core as a machine. `--dry-run` only lists. `fleetctl sector add <user>@<host>` instead installs FleetCommand on one new Mac, PC or Linux machine over SSH and then adds it.
2. `fleetctl sector ls` lists the machines herdr-core knows.
3. `fleetctl fleet ls` lists `local` and every machine whose own `fleetctl --version` answers. A machine with another version is shown as incompatible and is not commanded.
4. `fleetctl --fleet <machine> <command>` runs the command with that machine's own `fleetctl`. Add `--fleet-cwd <path>` when the command needs a folder there. The output and exit code come back unchanged.
5. `fleetctl exec --on <machine> -- <program>` runs any program there without a terminal.
6. `fleetctl wait [--sector all|<name>]` waits until a report, a Task's state or the count of unmerged branches changes on this machine or the others. Each machine's look comes from its own `fleetctl wait --snapshot` over `machine.exec`. It changes nothing; `--timeout` with no change exits 124.
7. `fleetctl sync [--on <machine>]` fetches the other machine's `main` over ssh (through the Sector's ssh config `Host`, batch mode) and origin's, fast-forwards this `main` to whichever holds the other two, pushes origin, fast-forwards the other machine, then, in fleetctl's own source only, runs `bun run upgrade` on both. It stops before changing anything when the three have moved apart.

`fleetctl topology` shows every fleet in one tree, each starting with its own First Mate.
FleetView's left rail shows both fleets the same way: "This fleet" is the Mac, and the group under it, shown by its machine name, is the PC reached over ssh.
A spacedock that both machines hold is marked "also on This fleet". `fleetctl shipslog --all` reads the Ship's Log of every spacedock in one call; `--root <path>` names one.

![The FleetView left rail on a Mac: this fleet's spacedocks, then the PC fleet's](img/mac-two-fleets-rail.png)

### Sectors

A Sector is named by its herdr-core machine name (`fleetctl sector ls` shows the names; [ADR 0003](../../adr/0003-sectors-past-two-machines.md)).
This machine's own Sector name is the fleet setting `sector`. When it is unset, the name is `windows` on a PC, `macos` on a Mac, and otherwise the fleet's `name` or the host name.
The merge guard needs a pass from every Sector in the fleet setting `paired_sectors`. When it is unset, the list is `windows` and `macos`.
Memory Alpha can be designated on this machine's Sector or on any Sector in that list without a running core.

### Linux machines

- A Linux machine that herdr-core knows as a machine is a Sector like any other. It takes part in the merge guard once its name is in `paired_sectors`. `fleetctl sector add` does not add a Linux machine yet; it refuses and installs nothing.
- The Linux containers are the exception: `bun run linux:containers` runs six of them on the Mac (Ubuntu, Debian, Fedora, Rocky, Arch and x86_64 Ubuntu), checks each over SSH and joins each as a Sector named `fc-<name>`, such as `fc-ubuntu`. Docker runs on the Mac only. Their state, including the SSH host keys, is kept in the fleet home's `linux/` folder, so a rebuild keeps it.
- The process tree and command lines are read from `/proc`, so Linux needs no `ps` (`src/process-tree.ts`). A few images have no `ps` at all.
- Secret values stay in the Secret Service (GNOME Keyring, KWallet and the like) wherever one answers. Where none answers, which is common on a server, the values go to an owner-only file, `$XDG_DATA_HOME/FleetCommand/secret-values.json` (default `~/.local/share/FleetCommand`), in a folder of mode 700 and a file of mode 600. The value is stored base64-coded, which hides it from a plain search but is not encryption. `FLEETCTL_SECRET_STORE=file` or `=secret-service` forces one store (`src/linux-secrets.ts`).
- herdr-core lives only as long as the process that started it, unless systemd keeps it. `fleetctl doctor` says which. Where systemd does not keep it, herdr-core ends at the last logout; to keep agents running on their own, run `sudo loginctl enable-linger <user>`.
- The Linux x64 and arm64 binaries are built by `bun run release` and packed into the release by `release:publish` (decision D27). The one-line installer does not download them yet; install a Linux archive by hand as the Installation Guide says.

## 14. On a Mac

- Fleet home: `~/Documents/GitHub/FleetCommand/.fleet/home`. The old place, still used while it holds the fleet, is `~/Library/Application Support/FleetCommand`.
- The fleet root is looked for in `$FLEET_ROOT`, then `~/Documents/GitHub`.
- herdr-app is found at `~/.local/bin/herdr-app`, `~/Applications/Herdr.app/Contents/MacOS/Herdr`, `/Applications/Herdr.app/Contents/MacOS/Herdr` or `/Applications/herdr-app.app/Contents/MacOS/herdr-app`.
- The release build is `dist/fleetctl-macos-arm64`.
- herdr-core's socket path must stay under 104 bytes. Tests that start their own core keep its state folder under `/tmp` for this reason.
- `fleetctl watch stop` sends a signal, and the watcher shuts down cleanly.
- Secret values are kept in FleetCommand's own keychain file, `~/Library/Application Support/FleetCommand/secrets.keychain-db`, readable only by the owner. Values from the login keychain move across on first read, or all at once with `fleetctl secret migrate` (`src/mac-secrets.ts`).
- The Berth sandbox uses `/usr/bin/sandbox-exec`; see [The Berth sandbox](#the-berth-sandbox).
- The macOS release binary is ad hoc signed, with no Apple Developer ID and no notarization (decision D24). A binary downloaded in a browser is stopped by Gatekeeper. Open it with Open Anyway in System Settings, or remove its quarantine mark with `xattr -d com.apple.quarantine <file>`. The one-line installer `scripts/install.sh` fetches with `gh release download`, which sets no quarantine mark.

## 15. On Windows (PC)

This is the Fleet topology panel on the PC, with a made-up fleet.
"This fleet" is the PC, with its own First Mate; the Mac's fleet is listed under it with its own First Mate and Commanders (decision D18).

![The Fleet topology panel on the PC: the PC fleet and the Mac fleet, each with its First Mate and Commanders](img/pc-topology.png)

### Paths on the PC

| What | Windows path |
| --- | --- |
| Fleet root | `C:\Code` (an example; `$env:FLEET_ROOT` names it) |
| Fleet home | `C:\Code\FleetCommand\.fleet\home` |
| First Mate folder | `C:\Code\FleetCommand\.fleet\home\first-mate` |
| Berths | `C:\Code\FleetCommand\.fleet\spacedock\cmd-<task>` |
| Old fleet home (before task P8.SS1.SH1.T43) | `%LOCALAPPDATA%\FleetCommand`, still used while it holds the fleet |
| Old work folder | `C:\fc-work`, copied by `fleetctl fleet move-home` to `<FleetCommand>\.fleet\fc-work` |
| Herdr home | `%USERPROFILE%\.config\herdr-app` (`HERDR_APP_HOME` overrides) |
| herdr-app | `%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe`, else `~\.local\bin\herdr-app.exe` (`HERDR_APP_PATH` overrides) |
| herdr-core | `%LOCALAPPDATA%\Programs\herdr-core\hc.exe` |
| Installed `fleetctl` | Where the upgrade placed it; on the owner's PC, `%USERPROFILE%\bin\fleetctl.exe` |
| Insignia backups | `<fleet home>\insignia\backups\` |
| askpass helper for `fleetctl git` and `run` | `<fleet home>\tmp\` |

The fleet root is the folder `$FLEET_ROOT` names, else `~/Documents/GitHub`.
The release build is `dist/fleetctl-windows-x64.exe`.

### The secret store on the PC

Secret values are kept in Windows Credential Manager. One value can be at most 2560 bytes, Credential Manager's limit.
`<fleet home>\secrets.json` records only each secret's name, kind, owner and sharing, never the value.
`fleetctl secret set <name> -` reads the value from standard input, so it never appears on a command line.

### Processes on the PC

- With the Berth sandbox on, every Commander runs as the local account `FleetCommander` (see [The Berth sandbox](#the-berth-sandbox)). The one-line installers `scripts/install.ps1` and `scripts/install.cmd` are at the root of the Pages site.
- Programs start from argument lists, never a shell string. Helper windows start hidden, so no console window flashes up.
- `fleetctl upgrade` renames the running `fleetctl.exe` to `fleetctl.exe.old` first, because a running program cannot be overwritten. If that `.old` file is still in use, the old copy gets a dated name (`.old-<time>`).
- Only `fleetctl upgrade` changes the user `PATH`, and only when the installed folder is missing from it.
- Before a step opens a window or takes a screenshot, FleetCommand waits for the owner to be idle. On Windows it reads `GetLastInputInfo`.
- `fleetctl watch stop` ends the watcher outright, because no signal handler runs. The next start sees the dead process and takes the lock.
- Removing a berth that holds dependencies can fail with "Filename too long". FleetCommand then deletes the folder with long-path names and prunes git's record.
- A Ship Class that takes its brief as an argument is started through the program its npm shim runs, because a `.cmd` file cannot take an argument with a line break.
### Codex on the PC

Codex no longer runs on the local route: dispatch refuses `--class codex` with a local flag (see [Dispatch](#10-dispatch-how-a-commander-starts)). These notes hold for the Codex local route as it was built, and for hosted Codex on the PC.

- The local route passed `-c windows.sandbox="unelevated"` to Codex. Without it, Codex stops at its sandbox set-up menu, whose first choice needs Administrator rights.
- Codex 0.172's unelevated sandbox still could not start any process on the PC ("CreateProcessAsUserW failed: 5"), and it asked a person to approve every command. So the route also passes `--dangerously-bypass-approvals-and-sandbox`. The berth, not Codex's sandbox, is the boundary.
- Codex showed a long first brief as "[Pasted Content N chars]" and left it unsent. When a first message starts no turn, the adapter sends one more Enter.
- The route passes `features.shell_snapshot=false`, so Codex does not write its environment into `shell_snapshots/`.

### Reaching the Mac from the PC

herdr-core reaches the Mac by its `.local` network name. That name often fails to resolve from Windows, and ssh exits with code 255.
So, for its tunnel, the local route uses the Mac's own host name when the PC's ssh config names a host for it.
The ssh settings are in the [Instructions manual](../instructions/README.md).

## 16. Assimilations, Bugs and the failure log

### Assimilations

An Assimilation is held in the target project's plan as a Planet with three Ships (`src/assimilation.ts`, `src/assimilation-cli.ts`):

```mermaid
flowchart TD
  P[Planet: the Assimilation] --> S1[Ship 1: one Scan per Species]
  P --> S2[Ship 2: grilling, spec, tickets]
  P --> S3[Ship 3: the build]
  S1 -->|findings-species.md| S2
  S2 -->|tickets| S3
  S3 -. waits for the owner's Build .-> S3
```

- A Scan is a REA Task (`--kind rea`) that studies one Species and writes `docs/assimilations/<assimilation>/findings-<species>.md`, changing nothing.
- Each grilling round is a held decision, answered with `fleetctl answer <hold> --words "<one numbered line per question>"`. The Decisions page and the Assimilation's Grilling tab show the same holds.
- A Scan the model declines or fails pauses only itself; `fleetctl assimilation scan-choice <id> <species> continue|retry|drop` decides it.
- FleetCommand adds no filter, warning or confirmation step anywhere on this path (ADR `docs/adr/0001-no-rails-on-rea-tasks.md`). The build Ship's branches go through the normal merge guard.
- FleetView's Assimilations view reads `fleetctl assimilation list|show --json` on each machine (`mods/fleet-view/assimilationmodel.js` holds the contract). On the Agent map's REA area each Assimilation is a Borg cube and each Species a Borg sphere.

| Command | What it does |
| --- | --- |
| `fleetctl assimilation new --species <path>@<sector> [...] --understand <text> [--outcome <text>] (--project <name> \| --new-project <name>)` | Start one |
| `fleetctl assimilation list`, `show <id>` | Read them (`--json` for the screens) |
| `fleetctl assimilation scan-choice <id> <species> continue\|retry\|drop [--model <m>]` | Decide a paused Scan |
| `fleetctl assimilation build <id>`, `stop <id>` | Start the build Ship, or stop |

### Bugs

`fleetctl bug add` (`src/bugs.ts`) records a bug (`B1`, `B2`, ...) in `<project>/.fleet/ledger/bugs.json` and, in the same plan write, adds its fix Task (`Fix bug <id>: <title>`) to the project's standing Bugs Ship, under an epic and feature named Bugs made on first use. The severity sets the Task's priority (critical is urgent). A bug's state is read from its Task every time: open while it waits, fixing while worked or in review, closed once done. `fleetctl bug list|show` read them; the Bugs view runs them on each machine.

### The failure log

`fleetctl waste` (`src/waste.ts`) sums every `Est. cost` line in the owner's failure log, outside code blocks, and lists each failure (a heading inside a `# Part` of the log). The file is the fleet setting `failure_log`; unset, Windows uses the path built into `src/waste.ts` (`DEFAULT_FAILURE_LOG_PC`) and other systems have none. The Dashboard's Dollars wasted tile checks the file's size and time every 3 seconds (a file stat, no program start) and runs `fleetctl waste --json` again only when they change, else every 5 minutes.

### On a Mac

- With no `failure_log` setting, `fleetctl waste` says `no failure log on this machine` and exits 0.

### On Windows (PC)

- With no `failure_log` setting, the log is the path built into `src/waste.ts` (`DEFAULT_FAILURE_LOG_PC`).

## Index

- acceptance: [The plan store](#8-the-plan-store)
- Admiral: [The chain of command (D18)](#12-the-chain-of-command-d18)
- agent ls: [Terminals and labels](#terminals-and-labels)
- Berth sandbox: [The Berth sandbox](#the-berth-sandbox)
- berth: [Berths](#9-berths)
- Board tab: [Where the screens get their data](#where-the-screens-get-their-data)
- Codex on Windows: [Codex on the PC](#codex-on-the-pc)
- Assimilation: [Assimilations, Bugs and the failure log](#16-assimilations-bugs-and-the-failure-log)
- Bug: [Assimilations, Bugs and the failure log](#16-assimilations-bugs-and-the-failure-log)
- Credential Manager: [The secret store on the PC](#the-secret-store-on-the-pc)
- Captain: [The chain of command (D18)](#12-the-chain-of-command-d18)
- chain of command: [The chain of command (D18)](#12-the-chain-of-command-d18)
- charter (`ops.toml`): [A spacedock's `.fleet/` folder](#6-a-spacedocks-fleet-folder)
- `[verify] guarded`: [Berths](#9-berths)
- Commander: [Dispatch: how a Commander starts](#10-dispatch-how-a-commander-starts)
- commission: [A spacedock's `.fleet/` folder](#6-a-spacedocks-fleet-folder)
- dispatch: [Dispatch: how a Commander starts](#10-dispatch-how-a-commander-starts)
- event subscription: [Event subscription](#event-subscription)
- failure log, `fleetctl waste`: [Assimilations, Bugs and the failure log](#16-assimilations-bugs-and-the-failure-log)
- Fighter: [The chain of command (D18)](#12-the-chain-of-command-d18)
- First Mate: [The chain of command (D18)](#12-the-chain-of-command-d18)
- fleet home: [The fleet home](#5-the-fleet-home)
- `--fleet`: [Two machines over ssh](#13-two-machines-over-ssh)
- FleetView mod: [herdr-app and the FleetView mod](#3-herdr-app-and-the-fleetview-mod)
- `FLEET_HOME`: [The fleet home](#5-the-fleet-home)
- `FLEETCTL_SECRET_STORE`: [Linux machines](#linux-machines)
- fleetctl: [fleetctl](#4-fleetctl)
- `fleetctl dev`: [fleetctl](#4-fleetctl)
- `fleetctl sandbox`: [The Berth sandbox](#the-berth-sandbox)
- `fleetctl sector add`: [Two machines over ssh](#13-two-machines-over-ssh)
- `FleetCommander`: [The Berth sandbox](#the-berth-sandbox)
- Gatekeeper: [On a Mac](#14-on-a-mac)
- guarded files: [Berths](#9-berths)
- herdr-app: [herdr-app and the FleetView mod](#3-herdr-app-and-the-fleetview-mod)
- herdr-core (`hc`): [herdr-core](#2-herdr-core)
- install ui: [Installing the mod](#installing-the-mod)
- installers: [fleetctl](#4-fleetctl)
- JSON-RPC: [How fleetctl talks to herdr-core](#how-fleetctl-talks-to-herdr-core)
- `linux/` folder: [The fleet home](#5-the-fleet-home)
- Linux machines: [Linux machines](#linux-machines)
- labels: [Terminals and labels](#terminals-and-labels)
- ledger: [The event ledger](#7-the-event-ledger)
- `loginctl enable-linger`: [Linux machines](#linux-machines)
- Mac paths: [On a Mac](#14-on-a-mac)
- merge guard: [Berths](#9-berths)
- merge policy: [Berths](#9-berths)
- never lose work: [Berths](#9-berths), [The watcher](#11-the-watcher)
- `notify-send`: [The watcher](#11-the-watcher)
- mirror: [The fleet home](#5-the-fleet-home)
- owner_orders: [A spacedock's `.fleet/` folder](#6-a-spacedocks-fleet-folder)
- `/proc`: [Linux machines](#linux-machines)
- Orchestrator: [The chain of command (D18)](#12-the-chain-of-command-d18)
- `paired_sectors`: [Sectors](#sectors)
- PC paths: [On Windows (PC)](#15-on-windows-pc)
- `.local` name: [Reaching the Mac from the PC](#reaching-the-mac-from-the-pc)
- provider routes: [Dispatch: how a Commander starts](#10-dispatch-how-a-commander-starts)
- plan store: [The plan store](#8-the-plan-store)
- release:publish: [fleetctl](#4-fleetctl)
- report: [The event ledger](#7-the-event-ledger)
- safefs: [Where the screens get their data](#where-the-screens-get-their-data)
- `sandbox-exec`: [The Berth sandbox](#the-berth-sandbox)
- sector: [Two machines over ssh](#13-two-machines-over-ssh)
- Sectors: [Sectors](#sectors)
- Secret Service: [Linux machines](#linux-machines)
- Ship Class: [Dispatch: how a Commander starts](#10-dispatch-how-a-commander-starts)
- spacedock: [A spacedock's `.fleet/` folder](#6-a-spacedocks-fleet-folder)
- spacedocks.json: [The fleet home](#5-the-fleet-home)
- ssh: [Two machines over ssh](#13-two-machines-over-ssh)
- `fleetctl sync`: [Two machines over ssh](#13-two-machines-over-ssh)
- status digest: [The event ledger](#7-the-event-ledger)
- topology: [Two machines over ssh](#13-two-machines-over-ssh)
- upgrade: [Installing the mod](#installing-the-mod)
- `fleetctl wait`: [Two machines over ssh](#13-two-machines-over-ssh)
- watcher: [The watcher](#11-the-watcher)
- worktree: [Berths](#9-berths)
