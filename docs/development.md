# Development

FleetCommand's `fleetctl` is TypeScript on Bun (decision D1). Install Bun, then run `bun install` once.

| Task | Command |
| --- | --- |
| Run | `bun run fleetctl --version` |
| Test | `bun run test` |
| Lint | `bun run lint` |
| Format | `bun run format` |
| Secrets check | `bun run check:secrets` |

`bun run check` runs lint, the format check, the type check, the tests and `fleetctl --version` in one go. It is the same command in PowerShell, Git Bash and zsh.

To install the pre-commit hook that verifies no secrets or home paths are committed:
```sh
git config core.hooksPath .githooks
```
See `docs/what-not-to-commit.md` for contributor rules on what must not be committed.

Standard APIs are used wherever one exists, so Node stays a drop-in fallback; keep any Bun-only API behind one small module.

Line endings are LF everywhere (`.gitattributes`).

## The Starfleet insignia (ticket 34)

`fleetctl install ui` and `fleetctl upgrade` put the Starfleet insignia (`mods/fleet-view/icons/logo.svg`, drawn once into `assets/insignia/insignia-<size>.png`) on everything the install reaches (code in `src/insignia.ts`, `src/insignia-cli.ts`). The pictures sit beside the UI package (`dist/assets/` after `bun run release`); the `.ico` and `.icns` files are built from them when used.

- **Windows:** the icon inside `herdr-app.exe` (window, taskbar, Alt-Tab) is rewritten through the Win32 resource-update calls on a copy that then takes the program's place, so a failure leaves the program as it was. The original is backed up once (`<fleet home>/insignia/backups/`, and again when a Herdr update replaced the file); `fleetctl icon restore` puts it back. Existing Start-menu and desktop shortcuts to `herdr-app.exe` get the insignia icon. A `fleetctl.exe` placed by `upgrade` carries it too; `bun run release` builds the Windows binary with `--windows-icon`, so it already does, and an upgrade whose installed copy is already the iconed copy of the running build changes nothing.
- **macOS:** the Herdr app bundle's `.icns` (named by `CFBundleIconFile`) is replaced, the bundle is signed again ad hoc and touched; the Dock shows it after Herdr is reopened. The vendor icon is backed up the same way.
- **Idempotent:** every upgrade checks the icon and swaps again only when it is not in place (a Herdr update puts its own back); a second upgrade changes nothing.
- **Never closes Herdr:** when Herdr is open the swap waits. A small detached helper (`fleetctl icon apply --wait`) polls until Herdr is closed and then swaps, and the command says the insignia shows after Herdr is reopened.
- `fleetctl icon apply [--wait] [--only <path>]` and `fleetctl icon restore` run the same steps by hand. `FLEETCTL_NO_ICON=1` turns the step off (the test preload sets it, so a test through `main()` never swaps a real icon).

The check is `bun test test/insignia.test.ts`: a copy of a system program stands in for `herdr-app.exe` (the swap, the backup, the restore, the wait, the Herdr update and the shortcuts, all in temporary folders), and a stand-in app bundle with stand-in tools covers the Mac steps. The real `herdr-app.exe` and the real shortcuts are never touched.

## Release binaries

`bun run release` builds one single-file executable per supported system into `dist/` (ignored by git), using `bun build --compile`:

| Artifact | Platform |
| --- | --- |
| `dist/fleetctl-windows-x64.exe` | Windows x64 |
| `dist/fleetctl-macos-arm64` | macOS arm64 |
| `dist/fleetctl-linux-x64` | Linux x64 |

All build from any of the three systems with the one command. The version is imported from `package.json` when the code is bundled, so the binary embeds it and reads nothing from disk at run time. The artifacts need no Bun or Node on the machine that runs them.

`bun run release:verify` runs the artifact for the current system with `--version` and checks that it prints the `package.json` version followed by the build's commit and date, for example `0.1.0 (abc1234 2026-11-24)` (a run from source prints `0.1.0 (source checkout)`). To check a build end to end, run `bun run release && bun run release:verify`; it is the same command in PowerShell, Git Bash and zsh.

## Linux smoke test (decision D12)

`bun run smoke:linux` (`scripts/linux-smoke-run.ts`, over `scripts/linux-smoke.ts`) runs on Windows with WSL. It cross-compiles `fleetctl-linux-x64`, copies it and a fake core into a temporary directory in the default WSL distribution (or the one in `FLEET_SMOKE_WSL_DISTRO`), runs the phase 1 gate's commission, charter, doctor, task, dispatch, agents, inbox, report, teardown and clean steps there, and removes the directory. It installs and configures nothing, and needs only git, sh and node in the distribution. Where WSL is not available (macOS, or Windows without a distribution) it prints `linux smoke: SKIPPED (<reason>)` and exits 0. It is not part of `bun run check`; `bun test test/linux-smoke.test.ts` covers the skip logic and the release build and starts no process, so it is safe in the default suite. The tests that start processes (the fake core, the real smoke run) run only with `FLEET_LINUX_SMOKE=1`, because the default Windows suite crashed Bun (a segmentation fault) when WSL-related spawns were added to it. The one command to run it for real is `bun run smoke:linux`. The distribution has no herdr-core, so the terminal core is `scripts/linux-smoke/fake-core.mjs`, which runs no program; the steps that need a real core are listed in the result under "Not tested on Linux": `docs/spikes/linux-smoke.md`.

## Verifying both machines

No hosted runs: GitHub holds the repository only, and nothing is built or tested there. All verification runs on the owner's own machines.

Local: `bun run verify:sectors` runs `bun install && bun run check` here and, through herdr-core (`hc exec --on`), on the paired machine, then prints one `windows: pass|fail` line and one `macos: pass|fail` line and exits non-zero if either fails. It detects which side it is on, so the same command works from either Machine. Give it the paired machine (name from `hc machine ls`) and the repository path there with `--machine` and `--remote-path`, or copy `verify-sectors.example.json` to the untracked `.verify-sectors.json`. The paired machine needs a copy of this repository and Bun.

## Commission

`fleetctl commission [path]` (default `.`) creates `.fleet/` at the root of the git repository containing `path`: the charter `ops.toml`, the `ships/`, `spacedock/` and `ledger/` folders, and `palace/` with only a pointer to Memory Alpha. It adds `/.fleet/` to the repository's exclude file, found with `git rev-parse --git-path info/exclude`, so it is right in a linked worktree. It also registers the repo's name and absolute path in the fleet home registry; running it twice changes nothing and does not duplicate the registry entry. It refuses, with a non-zero exit, a path outside a git repository.

The check runs it against throwaway repositories in a temporary directory, the same command in PowerShell and zsh: `bun test test/commission.test.ts`.

## Charter

`.fleet/ops.toml` is the machine and feature charter. `fleetctl charter check [path]` validates it: `path` is a charter file, or a repository root whose `.fleet/ops.toml` is used (default `.`). It prints `charter ok: <file>` and exits 0, or prints one line for each problem, naming the key and what was expected (for example `merge.policy: expected one of "fast-forward", "squash", "merge-commit", "pull-request", got "yolo"`), and exits 1. Unknown keys are errors.

Only `schema_version = 1` is required, so the charter `fleetctl commission` writes is valid; a missing key takes its default. The keys, each shown with its default in the sample `examples/ops.toml`:

| Key | Meaning |
| --- | --- |
| `name`, `sector` | The repo's name and its machine |
| `ship.default_class`, `ship.default_shell` | The default Sprint class and shell |
| `ship.big_task_threshold` | Tasks from which a sprint is big and gets a Captain (3) |
| `ship.default_budget_usd` | The default Sprint budget in dollars |
| `merge.policy` | `fast-forward`, `squash`, `merge-commit` or `pull-request` |
| `vice_admiral.default`, `.planets`, `.space_stations` | Vice Admiral on or off, with a setting for each epic (`P2`) and feature (`P2.SS2`) |
| `berth.location` | Where Agent isolated copies are made (`.fleet/spacedock`) |
| `verify.check` | The repository's check command for pull request verification, one line of commands joined by `&&` (none) |
| `routes.first_mate`, `.captain`, `.commander`, `.lieutenant` | The model route for each rank |

TOML is read by `smol-toml` behind `src/toml.ts`, so it runs the same on Bun and Node. The check is one command in PowerShell and zsh: `bun test test/charter.test.ts && bun run fleetctl charter check examples/ops.toml`.

## Event ledger

`src/ledger.ts` appends schema-versioned JSON lines (`v`, `id`, `ts`, `kind`, optional `actor` and `data`) to `.fleet/ledger/events.jsonl` under an exclusive-create lock file with stale-lock recovery, and keeps a byte-identical mirror at `<mirrorDir>/events.jsonl`. The mirror folder is a parameter; its default is the repo's mirror folder in the fleet home (see Fleet home below), so the mirror survives a `git clean` that takes `.fleet/` and `fleetctl doctor --fix` can restore the ledger from it.

The check starts 8 separate processes that write 500 records each and requires 4,000 valid lines and an identical mirror. It is the same command in PowerShell and zsh: `bun test test/ledger.test.ts`.

## Fleet home and repo registry

Each machine (machine) is its own fleet (decision D17), recorded in its fleet home. Everything FleetCommand keeps lives under the repos folder (the fleet root), never in the profile (task P8.SS1.SH1.T43): the fleet home is `<fleet root>/FleetCommand/.fleet/home`, ignored by git, and the First Mate's folder is `first-mate/` in it.

| Machine | Fleet home |
| --- | --- |
| PC | `W:\Code\Github\FleetCommand\.fleet\home` |
| Mac | `~/Documents/GitHub/FleetCommand/.fleet/home` |

The fleet root is the first of `$FLEET_ROOT`, `W:\Code\Github` (Windows), `~/Documents/GitHub` and the projects folder the old fleet home's settings name that holds a `FleetCommand` git checkout. The old place (`%LOCALAPPDATA%\FleetCommand` on Windows, `~/Library/Application Support/FleetCommand` on macOS, `${XDG_DATA_HOME:-~/.local/share}/fleetcommand` elsewhere) is used only while it holds a fleet and the repo one does not yet, or when no fleet root is found.

`fleetctl fleet move-home [--dry-run] [--json]` moves a fleet there: it refuses while a Commander runs, stops the old watcher, copies every file of the old fleet home (not `berths/`, the old worktrees, nor the watcher's lock), checks each copy by checksum, copies `settings.json` last (the fleet home switches once the new one holds it), starts the watcher in the new one, and deletes nothing. On Windows it also copies `C:\fc-work` into `<FleetCommand>/.fleet/fc-work`. The First Mate is then restarted in its new folder (close its terminal, `fleetctl hq`). `fleetctl fleet leftovers [--json]` lists what is left outside the repos folder, with sizes, for the owner to approve deleting. The First Mate's folder sits inside the FleetCommand repo, so `fleetctl hq` lists every CLAUDE.md above it in its `.claude/settings.json` `claudeMdExcludes` (never `~/.claude/`): it does not read the repo's agent contract. The askpass helper for `fleetctl git`/`run` with a secret is written in the fleet home's `tmp/`, not the system temp folder. The check: `bun test test/move-home.test.ts`.

The `FLEET_HOME` environment variable overrides the fleet home location on all platforms so tests and isolated runs use temporary directories and never touch real user configuration.

The fleet home records:
- `settings.json`: the fleet's settings, including `fleet_name`, `starfleet_command` (the StarFleet Command instance it uses) and `memory_alpha_sector` (the machine hosting Memory Alpha, defaulting to `windows` per decision D17).
- `fleet.name`: the fleet's name.
- `spacedocks.json`: the registry of commissioned repos, storing each repo's name and native absolute path.
- `secrets.json`: the registry of the fleet's secrets, storing each secret's name, kind, owning agent and sharing — never the value, which stays in the operating system's secret store (see Secret store below).
- `mirror/<spacedock>-<hash>/`: one mirror folder per repo (decision D14), holding the charter `ops.toml` and the ledger `events.jsonl`; the sprint bridge logs go in the same folder once the sprint lands. `fleetctl commission` writes and keeps the charter mirror current, and the ledger writes its mirror here. The hash keeps two repos with the same folder name apart.

`fleetctl spacedock ls [--json]` lists the registered repos. Passing `--json` outputs a JSON array of repo records with `name`, `path`, `exists` and `missing` flags. It flags any repo whose folder has been deleted or moved.

The check runs against sample repositories in a temporary directory, the same command in PowerShell and zsh: `bun test test/fleet-home.test.ts`.

## Agent isolated copies

`fleetctl berth get <task> [--ship <id>]`, `berth return <task> [--force] [--discard]` and `berth ls [--json]` (each takes `--repo <path>`, default `.`) manage the git worktrees Agents work in. The repository must be commissioned first.

When the repository sits inside another git repository (as FleetCommand sits inside firstmate's folder), its isolated copies default to `<fleet home>/berths/<name>-<hash>` instead of `.fleet/spacedock/`, so an agent never loads a parent repo's contract. Scratch and test copies are made through `src/scratch.ts`, which refuses a folder inside any git repository.

- `get` makes a worktree at `.fleet/spacedock/cmd-<task>/` on the branch `fleet/cmd/<task>`. The branch starts from `fleet/ship/sprint-<id>` when `--ship <id>` names a launched Sprint (its branch exists), otherwise from the default branch. A task that already holds an isolated copy gets it back unchanged; a task that returns to a branch it used before gets that branch where it stood.
- `return` frees the isolated copy and keeps it: the branch and its commits stay, the files are cleaned with `git clean -fd`, and ignored files such as installed dependencies are kept. It refuses an isolated copy with uncommitted changes unless `--force`. The next `get` renames a free isolated copy to its own task and reuses it, so it starts with the dependencies already installed; run the install again when the lockfile changed. `--discard` removes the isolated copy instead (the branch still stays). On Windows `git worktree remove` can fail with "Filename too long" on an isolated copy that holds dependencies, so removal falls back to deleting the folder with long-path names and pruning git's record (`docs/spikes/berth-policy.md`).
- `ls --json` lists the isolated copies as `task`, `path`, `branch`, `head` and `state` (`in-use`, `free` or `missing`); it agrees with `git worktree list`. Whether an isolated copy is free is recorded in git's own folder for that worktree, not in the repository.
- The charter may set `location` in its `[berth]` table to keep isolated copies outside the repository; isolated copies then live at `<location>/cmd-<task>/`. A relative value is taken from the repository root, `~` is expanded, and the table may be absent. Use forward slashes. Only this key is read here; `fleetctl charter check` validates the charter.

The check runs against throwaway repositories in a temporary directory, the same command in PowerShell and zsh: `bun test test/berth.test.ts --timeout 120000`. The default `bun run test` already allows that long, because creating a repository's first commit takes several seconds on some machines.

## Agent status reporting

`fleetctl report <state> <line> [--key <slug>]` is how an agent reports its status. Run it from the agent's isolated copy (a worktree under `.fleet/spacedock/`); the repo is found with git (the parent of the common git directory) and exactly one `ship.report` record is appended to its event ledger (and mirrored), with `data.state`, `data.line`, the isolated copy name as `actor` and, when given, `data.key`. `state` is one of `working`, `needs-decision`, `blocked`, `paused`, `done`, `failed`. A `needs-decision`, `blocked` or `paused` record with a key is stored as `status: "open"`; `fleetctl report resolved <line> --key <slug>` appends the `status: "resolved"` record that closes it. An unknown state, an empty or multi-line or over-long line, a bad key, a `resolved` without a key, or a folder outside a git repository exits non-zero and writes nothing. A `needs-decision` report also takes `--option <text> --reason <why>` (2 to 4 pairs), `--recommend <number|text>` and `--multi`, and is refused without them; they are stored on the record as `data.options` and `data.multi`.

The check runs it against throwaway repositories with isolated copies in a temporary directory, the same command in PowerShell and zsh: `bun test test/report.test.ts`.

## Status digest (task P1.SS2.SH1.T8)

`fleetctl status [--root <repo>] [--task <id>] [--since <hours>] [--full] [--write] [--json]` (`src/status.ts`) answers "where are things?" in one call from files already written: the plan, the ledger (`ship.report`, `ship.merge`) and the steering inbox. It starts no core and calls no agent; on the owner's fleet it runs in about 50 ms and its text is a few thousand characters. For every registered spacedock (or the one `--root` names) it prints each Task in flight (doing, review, blocked) with its last report and age, the plan's block reason, its keyed decisions, blockers and waits still open (a `resolved` report with the same key closes one), and the last order from the inbox when it is newer than the last report; then the holds waiting on the Fleet Admiral, what was decided in the window (answered holds and `resolved` reports) and what finished (the newest `done` report and merge per Task). The window is `--since` hours (24). Text lines are cut at 160 characters and the decided and finished lists at 10; `--full` and `--json` cut nothing. `--task <id>` prints one Task's reports and orders in time order (the last 20, or all with `--full`).

Every `fleetctl report` rewrites `.fleet/status.md` in the repo with the same digest, best effort (a write that fails never fails the report), and `--write` rewrites it for each spacedock read. The supervisor contract tells the First Mate to answer a status question from `fleetctl status`, not by opening berths.

The check is `bun test test/status.test.ts`, the same in PowerShell, Git Bash and zsh.

## Plan store

`.fleet/ledger/plan.json` holds the build plan's five levels in the file shape HyperView's screens read: top-level `title`, `project`, `labels` and `items`. Each item has `id`, `level`, `parent`, `title`, `status` and `desc`; a task also has `ref`, `after` and `priority`. The level keys are `epic`, `feature`, `sprint`, `task` and `item` (Epic, Feature, Sprint, Task, Work item); the statuses are `backlog`, `todo`, `doing`, `review`, `blocked` and `done`; the priorities are `urgent`, `high`, `normal` and `low`. A plan with an unknown key, a parent on the wrong level, a missing `after` work item or a cycle in `after` is refused, and every write checks the whole plan first. The repository must be commissioned. Every write takes the ledger's lock and replaces the file by an atomic rename, so processes can write at once.

| Command | What it does |
| --- | --- |
| `fleetctl plan import <file> [--replace]` | Store a plan file. A store that already has items needs `--replace`. |
| `fleetctl plan export [file]` | Print the plan (or write it to `file`), one-space JSON with LF endings. |
| `fleetctl plan add --level <l> --title <t> [--parent <id>] [--id <id>] [--desc <t>] [--status <s>] [--ref <n>] [--after <ids>] [--priority <p>]` | Add an item. The id follows the plan's own numbering (`P2`, `P2.SS3`, `P2.SS3.SH2`, `.T1`, `.TG1`); a task defaults to the next `ref`, no `after` and `normal`. |
| `fleetctl plan list [--level <l>] [--status <s>] [--parent <id>]` | One line for each match: id, level, status, title. |
| `fleetctl plan show <id>` | All fields of one item. |
| `fleetctl plan set <id> [--title <t>] [--desc <t>] [--status <s>] [--ref <n>] [--after <ids>] [--priority <p>]` | Change fields. |
| `fleetctl plan start\|done\|block <id>` | Set the status to `doing`, `done` or `blocked`. Repeating one changes nothing; a done item must be reopened with `set --status`. |
| `fleetctl plan init [--title <t>] [--project <name>]` | Initialize an empty plan store (`title` and `project` default to the repository's folder name). Repeating it changes nothing (`already initialized`). |

`fleetctl task add|list|show|set|start|done|block` are the same verbs for tasks only (`task add` takes `--parent` and no `--level`). `fleetctl task accept <id> <your words>` records the acceptance of a task by the owner or the supervisor (the supervisor's terminal, `first-mate`, may run it): their words and the time go on the task as `accepted` and `task show` prints them; a second acceptance replaces the first. `fleetctl task reject <id> <your words>` rejects the work: puts the words in the agent's inbox (`.fleet/ledger/inbox/<id>/`), sets the task's status back to working (`doing`), and clears any previous acceptance. Like `task accept`, it refuses from inside an agent's isolated copy (a linked worktree), from a terminal Herdr labels as an agent's (`commander`, `fighter` or `captain`), and where it cannot tell which it is, because only the owner or the supervisor rejects work. A task becomes `done` only with an acceptance (or, for a decision, an answer), through every command that sets a status (`task done`, `set --status done`, `add --status done`, `plan import --replace`), and only `task accept` writes an acceptance; the rule is checked in the plan store's one write path, so a screen or script gets the same refusal. Only `hold answer` can mark a decision answered. Reopening a done task clears its acceptance, so done needs a new one. Tasks already done in an existing plan stay as they are, and a plan stored where no plan file existed (the first import) is taken as it is; an emptied plan is checked like any other. Every command takes `--root <path>` (default: the repository of the current folder).

The check imports a small hand-written plan file (`test/fixtures/plan-sample.json`), exports it, and requires the same tree value for value and key for key; it also has 6 processes add 25 tasks each. It is the same command in PowerShell and zsh: `bun test test/plan-store.test.ts`.

## Sprints and bridge logs

`fleetctl ship launch <sprint-id> [--class <ship class>] [--budget <usd>] [--repo <path>]` launches a sprint (a `sprint` item of the plan). `fleetctl ship ls [--json]` and `fleetctl ship show <sprint-id>` print JSON. The code is in `src/ship.ts`, `src/ship-cli.ts` and `src/bridge-log.ts`. The repository must be commissioned and hold the sprint in its plan.

Launch checks everything first (the sprint exists and is not done, the class is known, the id is a plain name, no bridge log yet, and no branch beneath or above `fleet/ship/sprint-<id>`; git cannot hold both `a` and `a/b`), then: makes the branch `fleet/ship/sprint-<id>` at the default branch's commit with `git branch`, so nothing is checked out and `git status --porcelain` stays empty; writes the bridge log; moves the sprint to `doing` in the plan store; appends a `ship.launch` record to the ledger. A failure after the branch is made removes the branch and the log again.

The bridge log is `.fleet/ships/sprint-<id>.toml`, mirrored to `ships/` in the repo's folder of the fleet home (decision D14). Keys: `schema_version` (1), `sprint`, `branch`, `base` (the commit the branch was made at), `ship_class` (`--class`, else the charter's `ship.default_class`), `launched_at`, `active_commanders` (task ids), `[commanding_officer]` with `rank` (`captain` when the sprint has at least `ship.big_task_threshold` Tasks, else `commander`) and, for an agent, the `task` it holds (the sprint's first Task), and `[budget] shield_usd` (`--budget`, else the charter's `ship.default_budget_usd`; the table is absent when neither is set). `bridge-log.ts` checks the schema on every read and refuses a file with an unknown key or a wrong value.

`fleetctl ship merge <task> [--repo <path>]` (plan task 105, `src/ship-merge.ts`) merges the branch `fleet/cmd/<task>` into the integration branch of the task's Sprint (its parent in the plan) without checking anything out: `git merge-tree --write-tree` builds the merged tree, `git commit-tree` makes the merge commit and `git update-ref` moves the sprint branch only if it still has the value it was read at, so `git status --porcelain` on the main checkout stays empty. A branch already part of the sprint branch changes nothing. A conflict moves nothing, exits non-zero naming the conflicting files, appends a `ship.merge-refused` record and leaves a message for the sprint's commanding officer. A merge appends `ship.merge`, adds the task to `merged_tasks` in the bridge log and messages the officer. The message goes to the inbox of the officer's Task, or of `sprint-<id>` for a Captain. A sprint branch checked out in some isolated copy is refused. When the sprint was never launched, the task merges into the default branch instead, only once the owner has accepted it (`fleetctl task accept`; otherwise it refuses and moves nothing), under the charter's `merge.policy`: `fast-forward` moves the branch only when it has not moved on (otherwise it refuses and says to rebase or use `merge-commit`), `merge-commit` makes a merge commit, `squash` makes one commit named `<task>: <title>`, and `pull-request` is refused. The commit is built in the object database first, so a conflict changes nothing. Where the default branch is checked out, that copy must have nothing uncommitted and is fast-forwarded to the result, so its files follow; the task branch stays. Test: `test/ship-merge.test.ts`.

An isolated copy for a task of a launched Sprint starts at the sprint's branch: `berth get <task>` takes the sprint from the stored plan when `--ship` is not given (`dispatch` already passes it), and lists the task in `active_commanders`; `berth return` (and so `teardown`) takes it off again. `ship ls` adds the sprint's plan `status` and the branch's current `head` to each log.

### Sprint command and status reports

Every launched Sprint names its commanding officer in the bridge log: its Captain when it has at least `ship.big_task_threshold` Tasks, otherwise the agent of its first Task (a small Sprint launched with no Task gets that agent when the first isolated copy for one of its Tasks is taken). `fleetctl ship ls --json` shows it as `commanding_officer`.

`fleetctl ship report <state> <line> [--ship <sprint-id>] [--key <slug>]` is how the commanding officer reports the status of the sprint as a whole. The states, the one-line rule, `--key` and `resolved` are those of `fleetctl report`. It appends one `ship.status` record (`data.ship`, `data.officer`, `data.state`, `data.line`, and `data.key` and `data.status` as for `report`) to the ledger, kept apart from an agent's own `ship.report`. An agent runs it in its isolated copy and the sprint is found from the bridge log (the sprint whose commanding officer holds that Task; `--ship` names one when several do); a Captain runs it from the repo with `--ship`, and its record's actor is `captain-<ship>`. Anyone else is refused: an agent that is not the sprint's commanding officer, an isolated copy for a sprint with a Captain, a sprint not launched. The code is in `src/ship-report.ts`.

The watcher classifies `ship.status` records with the same wake rules as Agent reports (`src/wake.ts`): `blocked`, `needs-decision`, `done` and `failed` queue a wake whose message begins `Ship <id>`; `working` and `paused` queue nothing. The Vice Admiral monitors read the same records with `shipStatusRecords(root, ship?)`. The check is `bun test --timeout 120000 test/ship-report.test.ts` (the same in PowerShell and zsh): a sprint with one Task shows an agent and one with three shows a Captain; in a private core with a real watcher and a fake Supervisor, a blocked report from either gives one message within 10 seconds and a working report none (skipped where there is no `hc`).

The check (`test/ship.test.ts`) runs in throwaway repositories, the same command in PowerShell and zsh: `bun test --timeout 120000 test/ship.test.ts`.

`fleetctl ship signoff <sprint-id> <words>` records the owner's merge word, with the sprint branch's commit it covers, as a `ship.signoff` ledger record. `fleetctl ship land <sprint-id>` (code in `src/ship-land.ts`, check `test/ship-land.test.ts`) lands local-only work: it refuses without a sign-off, or when the branch has changed since it. When the default branch has moved, it merges the default branch into the sprint's branch first with no checkout (`git merge-tree` and `git commit-tree`), so the landing is a fast-forward; a conflict, or a sprint branch checked out somewhere, stops it with nothing changed. It then runs `git merge --ff-only` on the main checkout when the default branch is checked out there, which git refuses without changing anything if an uncommitted edit would be overwritten (the files are reported and the sprint branch is put back); otherwise it moves the branch with `git update-ref` and its old value checked. It never resets, stashes, checks out or moves a checked-out branch behind a working tree. It then records `ship.land` and moves the sprint to done. A second run changes nothing. The check is `bun test --timeout 120000 test/ship-land.test.ts`.

## Captain for a big sprint

A sprint with at least `ship.big_task_threshold` Tasks (charter, default 3) has a Captain: an orchestrator agent for that sprint, not an extra Agent. `fleetctl ship launch <sprint-id> --captain` gives a smaller Sprint one too; either way the sprint's bridge log says `commanding_officer.rank = "captain"`. A small Sprint has none: one of its Agents commands it. The code is in `src/captain.ts` and `src/captain-cli.ts`.

- `fleetctl captain start <sprint-id> [--class C] [--model M] [--limit N] [--repo DIR] [--ready-timeout SECONDS] [--json]` starts the Captain. The sprint must be launched and not done. A small Sprint is refused with the reason (its Task count against the charter's size rule and who commands it) and nothing starts; a sprint that already has a live Captain is refused, so a sprint has exactly one. The harness is `--class`, else the sprint's own class from its bridge log. It runs in the repo's main folder with no isolated copy, because it writes no code. It reaches the core as `fleetctl fighter` does and never starts one.
- The terminal is named `cpt-<ship>` and carries the labels `fleet.ship`, `fleet.spacedock`, `fleet.role=captain` and `fleet.rank=captain`. Start records it in the bridge log as `[captain]` (`terminal`, `started_at`, `dispatch_limit`, the most Agents it may have active at once, default 3) and appends `captain.start` to the ledger. A failure after the launch closes the terminal, clears the record and appends `captain.start_failed`.
- `fleetctl captain stop <sprint-id>` closes and removes the terminal, clears `[captain]` and appends `captain.stop`; with no Captain it changes nothing.
- The Captain's brief (`renderCaptainBrief`, pure and the same text on every system) says what it owns (the sprint's branch, bridge log and the order of its Tasks; it writes no code and never addresses the owner), lists the sprint's Tasks, which are the only ones it may dispatch and only once what they wait on is done, states the dispatch limit, and lists when it must ask the supervisor (more Agents than the limit, a Task outside the sprint, a merge or landing, an unresolved Agent decision, an exhausted budget shield, anything destructive or security-sensitive). The limit is in the brief and the bridge log; `fleetctl dispatch` does not enforce it.
- Messages use the inbox. `fleetctl captain send <sprint-id> <line> [--to captain|first-mate]` writes to the Captain's inbox (`.fleet/ledger/inbox/<sprint-id>/`, read with `fleetctl inbox list <sprint-id>`) by default, or to the supervisor's (`mate-<sprint-id>`), and appends `captain.message`. `fleetctl captain ack <sprint-id> <number> [--as captain|first-mate]` acknowledges a message by moving it to `handled/` and appends `captain.ack`; a second acknowledgement changes nothing. A message waits in its file for a Captain that is not running. Both refuse a small Sprint.

The check (`test/captain.test.ts`) runs against a scripted core and throwaway repositories, and in a private core with a stand-in harness it launches a sample big Sprint and a small one, runs `captain start` for each (exactly one Captain terminal for the big one and the reason for the small one), sends a message and checks its acknowledgement in the ledger, and stops the Captain; it skips where there is no `hc`. The same command in PowerShell and zsh: `bun test --timeout 120000 test/captain.test.ts`.

## Steering inbox

`.fleet/ledger/inbox/<task>/` holds the steering messages the supervisor sends to an agent: one file per message, numbered in order (`0001.msg`, `0002.msg`, ...), inside the repository's `.fleet/` next to the ledger. A message file is a small header (`from`, `sent`) and a single line of body. Messages are files, so they survive restarts. The repository must be commissioned.

| Command | What it does |
| --- | --- |
| `fleetctl inbox send <task> <line> [--root <path>]` | Write the next numbered message. The number is the highest in use, pending or handled, plus one; the choice and the write happen under the ledger's lock, so concurrent sends get distinct numbers. Then the running Agent of that task in this repository (never a Fighter) is told: the message is typed into its terminal as `Message NNNN from the supervisor: <line> (when it is handled, run: fleetctl inbox ack <task> <n>)`. It prints `sent NNNN;` and whether the agent was told, had no running agent, or could not be reached; the message is saved in every case and the exit code is 0. |
| `fleetctl inbox list <task> [--root <path>]` | One line per pending message in number order: number and body; `no messages` when the inbox is empty. |
| `fleetctl inbox ack <task> <number> [--root <path>]` | Move the message to the task's `handled/` folder. A second acknowledge of the same message succeeds and does nothing; a number that is in neither folder exits non-zero. |

The check runs against throwaway commissioned repositories in a temporary directory, the same command in PowerShell and zsh: `bun test test/inbox.test.ts`.

## Agent briefs

`fleetctl brief render --task <id> [--kind build|scout] [--root <path>]` (default `.`) renders the agent's brief for a task from the plan store and the charter, never typed by hand: the task (its title, priority, status, what it waits on and its description), the rules (the task's isolated copy and branch per the charter's isolated copy location, the merge policy, the harness, shell, budget and the agent's model route), the reporting commands and the definition of done. The text is a template filled with the stored values, kept in one place (`BRIEF_TEMPLATES` in `src/brief.ts`), so later tasks extend the brief there. The isolated copy is the charter's location joined forward-slash and no path of the running machine is in the text, so the same input gives byte-identical text on every system. `--kind` picks the build (default) or the scout template; the item must be a task, and the repository must be commissioned and hold a plan.

The check pins the full text of both templates in a snapshot and renders through the command line against a throwaway commissioned repository in a temporary directory, the same command in PowerShell and zsh: `bun test test/brief.test.ts`.

## Doctor and decommission

`fleetctl doctor [path] [--fix]` checks the health of a commissioned repo and, with `--fix`, repairs what the fleet home mirror can. It exits non-zero while it finds a problem; `doctor ok: <repo>` and exit zero when healthy.

| Problem it finds | Report | `--fix` |
| --- | --- | --- |
| The exclude entry `/.fleet/` is missing, so a `git clean` can take `.fleet/` with it | `missing exclude entry /.fleet/` | re-adds it to the repository exclude file |
| Orphan isolated copies: git still lists a worktree under the isolated copy folder whose folder is gone | `orphan berths: <tasks>` | `git worktree prune` (the branches stay) |
| A missing or invalid charter `.fleet/ops.toml` | `missing charter .fleet/ops.toml` / `invalid charter .fleet/ops.toml: <first problem>` | restores the file from the fleet home mirror, and re-creates the missing silo folders when a `git clean` took the whole `.fleet/` |
| A missing ledger `.fleet/ledger/events.jsonl` while the fleet home mirror holds records | `missing ledger .fleet/ledger/events.jsonl (the fleet home mirror holds N records)` | copies the mirror back, byte-identical |
| An unsupported git version (git 2.20 or newer is required) | `unsupported git version <v>` | none |

A repository right after commission has no ledger records yet, so an empty mirror is not a finding. `git clean -fdx` takes the silo while skipping a live isolated copy (a nested repository); doctor then reports the missing charter and ledger and spares the isolated copy. The repair is only as good as the mirror: `commission` writes the charter mirror, so with no mirror in the fleet home a missing charter is reported, not guessed.

The check runs against throwaway commissioned repositories in a temporary directory — including the acceptance case, deleting `.fleet/ops.toml` by hand and restoring it with `--fix` — the same command in PowerShell and zsh: `bun test test/doctor.test.ts`.

`fleetctl decommission [path] [--force]` takes a repo out of service. It removes, and nothing else:

- every isolated copy: the worktree with the Windows long-path fallback, and the git records of folders that are already gone (`git worktree prune`); the `fleet/cmd/<task>` branches stay, as `berth return --discard` keeps them;
- the `.fleet/` silo;
- the exclude entry `/.fleet/`, keeping every other line of the exclude file;
- the repo's entry in the fleet home registry and its mirror folder in the fleet home.

It refuses, removing nothing, while any isolated copy holds uncommitted changes or commits not merged into the default branch, naming each isolated copy and its branch; `--force` removes them anyway. It works after a `git clean` already took `.fleet/`, and it works when the repo's folder itself was deleted or moved: given the registered path (or the name), it drops the registry entry and the mirror folder. `fleetctl spacedock rm <name|path>` does the same for a missing repo and refuses one whose folder exists. It never touches the repository, its files or its branches.

The check runs against throwaway repositories in a temporary directory, the same command in PowerShell and zsh: `bun test test/decommission.test.ts`.

## The typed herdr-core client

`src/herdr/` is the typed client for herdr-core: JSON-RPC 2.0, one message per line, protocol generation 1. The request and result types for every method, the method table and the generation constant are generated from the committed schema snapshot `src/herdr/schema.json` (the output of the read-only `hc schema`; the hc version it came from is the snapshot's `info.version`). `src/herdr/types.ts` is not edited by hand; `bun run generate:herdr` re-derives it from the snapshot, so updating the snapshot and rerunning the script re-derives the client. A rerun on an unchanged snapshot writes nothing, and the output is byte-stable.

The client speaks the generation recorded in the snapshot and refuses, with a clear error naming both, a core that reports another on `hello`. It takes a transport parameter, so tests run against a fake transport and a fake `hc` executable and never need a running core; the real transport (`openHcSession`) runs one `hc connect` child process, resolving `hc` through PATH with `~/.local/bin/hc` as fallback. Every call the client makes is read-only.

| Command | What it does |
| --- | --- |
| `fleetctl hc discover [--json]` | Print the method names the client knows, from the generated table: one per line, or a JSON array with `--json`. No core is needed; it lists the same names `hc schema` does. |

The check compares the committed snapshot against the generated table and the `fleetctl hc discover` output, and runs the client over a fake transport and a fake `hc` in a temporary directory, the same command in PowerShell and zsh: `bun test test/herdr.test.ts`.

## Secret store

A secret's value lives in the operating system's secret store — Windows Credential Manager on Windows, the Keychain on macOS — through `Bun.secrets`, the one mechanism the spike chose (`docs/spikes/secret-store.md`), kept behind the one Bun-only module so a Node fallback would change only that module's three bodies. Only the metadata — name, kind, owning agent and sharing — is written to the fleet home as `secrets.json`, never the value, so a search of the fleet home finds names but no value. Each secret is one entry in the OS store under the service `fleetctl`, named after the secret. Commands work from any folder: the secret is per fleet (per machine, decision D17), not per repository, and a `FLEET_HOME` override points the metadata at a temporary fleet home.

| Command | What it does |
| --- | --- |
| `fleetctl secret set <name> <value> [--kind <kind>] [--agent <agent>]` | Put the value in the OS store and record the metadata. `kind` defaults to `token`, the owning agent to `fleet`. Re-setting a name replaces its value and updates kind and agent; its sharing is kept. Prints the name, never the value. |
| `fleetctl secret get <name>` | Print the value. A name that is in the fleet home but whose value is gone from the OS store exits non-zero and names it, without printing anything of the value. |
| `fleetctl secret list [--json]` | Metadata only, in name order: name, kind, owning agent, and `shared:` the agents it is shared with. `no secrets` when there are none; `--json` prints the records. |
| `fleetctl secret remove <name>` | Take the value out of the OS store and the metadata out of the fleet home. It also cleans up an orphan value whose metadata is already gone; a name in neither exits non-zero. |
| `fleetctl secret share <name> --with <agent>` | Record the agent in the secret's sharing. A repeat changes nothing and says `already shared`; a name without a secret exits non-zero. |

The value goes through the OS store only: `set` prints the name and no part of the value, `list`, `remove` and `share` never name it, and the fleet home holds metadata alone, so the value is never logged and never written to a file.

The check stores a secret, reads it back, and searches the whole fleet home for the value, finding nothing; it runs against a fake value store, so the tests never write to the real one. One opt-in test, run by setting `FLEETCTL_REAL_SECRET_STORE`, runs the same round trip through the OS's own store under a random throwaway name, confirms the entry in the operating system's own tool, and deletes it afterwards. It is the same command in PowerShell and zsh: `bun test test/secret-store.test.ts`.

### Running with a secret

Three commands use a stored secret without it ever being on a command line (`src/secret-run.ts`). The value is read from the OS store at the moment of the call and handed over in the child's environment or an askpass helper; the child's output is masked, so a program that echoes the value prints `***`.

| Command | What it does |
| --- | --- |
| `fleetctl run --secret <name>[=<VAR>] [--cwd <dir>] -- <program> [args...]` | Run any program with the value in the environment variable `VAR` (default `FLEET_SECRET_<NAME>`). `--secret` can repeat. The program's exit code is passed on. |
| `fleetctl api <url> --secret <name> [--method M] [--header 'Name: value'] [--data <text>\|-] [--auth bearer\|basic\|header:<Name>] [--user U]` | Make an HTTP call with the value as a bearer token (default), basic-auth password or named header. The body goes to standard output; a non-2xx answer exits non-zero. |
| `fleetctl git --secret <name> [--user U] [--cwd <dir>] -- <git args...>` | Run git with the value supplied through an askpass helper: a small script in a private temporary folder that holds no secret and prints the `FLEET_ASKPASS_VALUE` (or `FLEET_ASKPASS_USER`, default `x-access-token`, for a username prompt) of its environment. `GIT_ASKPASS` and `SSH_ASKPASS` point at it (`SSH_ASKPASS_REQUIRE=force`), prompts and other credential helpers are switched off, and the folder is removed afterwards. |

The check is `bun test test/secret-run.test.ts`, the same in PowerShell and zsh: it serves a private bare repository from a local HTTP server that needs the token, clones it through `fleetctl git`, and samples the process list (`ps` on macOS, `Get-CimInstance Win32_Process` on Windows) for the whole clone, finding the repository address but never the token. The Windows half of the plan check is the same test run on Windows.

### Reaching the core

`connectHc` (`src/herdr/transport.ts`) works out where the core listens without calling `hc` (`src/herdr/endpoint.ts`): `HC_SOCKET` if set; otherwise, inside a core terminal with no `HC_SESSION`, `HC_TERMINAL_SOCKET`; otherwise from the session name (`HC_SESSION`, default `default`): the named pipe `\.\pipe\herdr-core-<user>-<session>.sock` on Windows, `<state>/herdr-core/<session>/<session>.sock` on macOS and Linux (`XDG_STATE_HOME` or `~/.local/state`). It connects there directly, and falls back to `hc connect` over standard input and output only when the socket is there but cannot be used (permission denied, or no answer in time); any other direct failure is reported as it is. When nothing is listening it throws `core_not_running` and runs nothing, because `hc connect` starts a core when none exists: fleetctl never starts or stops a core.

| Command | What it does |
| --- | --- |
| `fleetctl hc status [--json]` | Ask the running core for its status (read-only `hello` then `server.status`) and print the version. With no core running it exits 1 with `{"error":{"kind":"core_not_running",...}}` on stderr and starts nothing. |

The check runs against a fake core on a temporary pipe or socket, and also asks the real core (read-only) when one is running, skipping itself otherwise; the same command in PowerShell and zsh: `bun test test/transport.test.ts`. On macOS, `bun run fleetctl hc status --json` against the running core should print its version, and `HC_SESSION=unused bun run fleetctl hc status --json` should exit 1 with `core_not_running`.

## FleetView mod check

`mods/fleet-view/` contains the `fleet-view` mod for `herdr-app`, and `layouts/fleet-view.json` contains its layout.

To verify the mod:
```sh
"<path-to-herdr-app>" check mods/fleet-view
```

The command exits 0 when the mod loads cleanly. On Windows, `<path-to-herdr-app>` is `herdr-app.exe` (installed at `%LOCALAPPDATA%/Programs/herdr-app/herdr-app.exe`); on macOS, it is `/Applications/herdr-app.app/Contents/MacOS/herdr-app`.

## Terminal operations

`src/herdr/terminal.ts` wraps the `terminal.*` methods of the typed client: `run`, `send`, `read`, `wait`, `keys`, `kill`, `remove` (`terminal.rm`) and `label`, built with `createTerminalOps(client)` over any object that has the client's `call`. A program is always started from an argument list: `run(argv, options)` sends `argv` and never the core's `line` parameter, which would run text through that machine's shell. A string, an empty list, a non-string item or a `line` option is refused with `HcArgvError` before anything is sent. Note that the core treats an `argv[0]` that names a template as a template run. `wait` defaults to a 5 second check-in (`ended: false`, `reason: timeout`, the terminal keeps running); the session's request timeout must be longer than the wait you ask for.

The integration test (`test/terminal.test.ts`, helper `test/private-core.ts`) starts its own core in a private `HC_SESSION` with its own state folder (`%LOCALAPPDATA%` on Windows, `XDG_STATE_HOME` under `/tmp` elsewhere, so the socket path stays below macOS's 104 bytes), starts a program, sends it a line, reads the line back, presses keys, waits for the exit code, removes the terminal, and then stops the private core and deletes its folder. It never touches the default session, and it skips itself where there is no `hc` program. The check is the same command in PowerShell and zsh: `bun test test/terminal.test.ts`.

## Machines, remote exec and remote files

Plan task 74: herdr-core's machines are the only machine list. FleetCommand reads no machines file of its own (HyperView's `machines.json` is not read anywhere).

FleetCommand calls each herdr-core machine a machine. `src/sector.ts` wraps, over the typed client, the machine list, run on a machine (`terminal.run` with `on`), exec on a machine (`machine.exec`) and the file read, write and edit methods (`file.read`, `file.write`, `file.edit`), each taking the machine's name as `on`.

| Command | What it does |
| --- | --- |
| `fleetctl sector ls [--json]` | List the Machines the core knows. `--json` prints what `hc machine ls --json` prints. |
| `fleetctl sector import [--file <ssh-config>] [--dry-run] [--json]` | Read an OpenSSH config (default `.ssh/config` in the home folder; plain `Include` files are followed) and list its hosts (wildcard and negated patterns are not hosts). `--dry-run` only lists and needs no core. Without it each host not already a machine is added through herdr-core (`machine.add`, name and destination are the Host alias) and the rows say `added`, `exists` or `failed: <why>`. |
| `fleetctl exec --on <sector> [--cwd <dir>] [--timeout <seconds>] [--line] -- <program> [args...]` | Run the program on that machine without a terminal, print exactly what it wrote, and exit with its code (128 plus the signal when a signal ended it, 124 on a timeout). `--line` joins the words into one line for that machine's shell. |

Neither command creates, signals or removes a terminal; with no core running they exit 1 with `core_not_running`. The unit tests use a fake core; the live tests ask the real core read-only and skip themselves when no core runs or no Machine is connected. The check, the same command in PowerShell and zsh: `bun test test/sector.test.ts`. By hand, on either machine: `bun run fleetctl sector ls --json` should equal `hc machine ls --json`, and `bun run fleetctl exec --on <sector> -- git --version` should print that machine's git version.

## The editor each machine opens (task P8.SS1.SH1.T32)

Settings › Editor picks, per machine, what that machine's Editor tab opens: Automatic (Neovim where it is installed, otherwise the `editor` setting, `$VISUAL`, `$EDITOR`, then vim, vi or nano on the machine), any editor found installed, or a command of the owner's own. Terminal editors (nano, vim, micro, Helix, Emacs) run on the machine in the editor pane; app editors (VS Code, Cursor, Trae, Antigravity, Windsurf, Zed, Sublime Text, Notepad++, Notepad) run on this computer as their own window and reach another machine over SSH where they can (the VS Code family with `--remote ssh-remote+<login> <home>`, Zed with `ssh://`). The catalog and the logic are `src/editor-choice.ts`; the pick is saved in the fleet home's `settings.json` under `editors`.

| Command | What it does |
| --- | --- |
| `fleetctl screen editor list <machine> [--ssh <login>]` | JSON: the editors that machine can use and the saved pick |
| `fleetctl screen editor set <machine> <id>` / `--command <cmd> [--gui]` | Save a pick (an unknown id is refused) |
| `fleetctl screen editor reset <machine>` | Back to Automatic |
| `fleetctl screen editor open <machine> [--ssh <login>] [--dry-run]` | JSON: what the tab opens; an app editor is started here, detached |

The check: `bun test test/editor-choice.test.ts test/fleet-view-t32-editor.test.ts`.

## Sprint class adapters

A sprint class is the blueprint's name for a harness. `src/adapters.ts` holds one plain data entry per class in `SHIP_CLASSES` (program, fixed arguments, the flag that picks a model, the cheapest model, environment, trust prompts), so a third harness is one more entry. Claude Code (`claude-code`) and Codex (`codex`) are the two entries. `launchAgent` starts the class through the terminal operations (an argument list, never a shell line), labels the terminal `fleet.class=<name>`, waits until the core reports the agent idle, answers a trust prompt that shows up on the way, and then sends the first message. A harness that ends or errors before it is idle fails the launch and its terminal is removed.

Antigravity (`antigravity`, ticket P9.SS1.SH2.T8) is the third entry. `fleetctl agent launch antigravity` and `fleetctl dispatch <task> --class antigravity` start the `agy` program in the task's isolated copy with the brief as its first message (passed as `agy -i <brief>`), the model from `--model` (the owner uses `gemini-3.8-flash-medium`, also the class's cheap model). A launch never falls back to another class: a missing `agy` program, or a screen that asks for a sign-in, fails with kind `blocked` and a plain message, and the supervisor reports it as a blocker. The owner's standing limit is at most 5 live Antigravity workers at once: a sixth launch is refused with kind `limit` and the message "at most 5 Antigravity workers may run at once and 5 are running; close one or wait for one to finish". Finished terminals and other classes do not count. The class sets `maxLive`, `requireProgram`, `loginPrompts` and `messageFlag` in `src/adapters.ts`.

Gemini CLI (`gemini`, plan task P8.SS1.SH1.T50) is a class like Antigravity: `fleetctl agent launch gemini` and `fleetctl dispatch <task> --class gemini` start `gemini --approval-mode yolo --skip-trust [--model M] -i <brief>` in the berth (yolo approves the tools an unattended Commander runs; `--skip-trust` trusts the berth for that session only), at most 5 live. A missing program or a sign-in screen fails with kind `blocked`. Gemini CLI 0.56 refuses the Google sign-in for individuals ("This client is no longer supported for Gemini Code Assist for individuals ... migrate to the Antigravity suite of products"), so on this PC every launch is blocked. The owner set Gemini aside for now (2026-11-28); no API key is used for it.

On Windows a class that takes its brief in the argument list (`messageFlag`) is started through the program its npm shim runs (`unwrapNpmShim`: `gemini.cmd` is `node <...>\gemini-cli\bundle\gemini.js`, `opencode.cmd` is `<...>\opencode-ai\bin\opencode.exe`): the core refuses a batch file an argument with a line break ("gemini.CMD is a batch file: it can't take an argument with a line break"), and every brief has them.

Antigravity readiness (plan task P8.SS1.SH1.T50). Dispatch with `--class antigravity` failed on both machines with "antigravity was still blocked after 60000 ms". agy 1.5 opens on a folder-trust menu ("Do you trust the contents of this project?", reported by the core as `blocked` with kind `permission`) in any folder it has not seen, which is every new berth, and the class answered no prompt. The class now selects "Yes, I trust this folder" and presses Enter. A class that takes its brief in the argument list (`messageFlag`) is launched once the core reports it `working`: it goes from its prompts straight to the brief, so waiting for `idle` would wait for the whole brief. agy starts with `--dangerously-skip-permissions`: its auto mode stopped to ask a person before `fleetctl report done` ("an opaque binary ... may notify others") and the Commander sat blocked. The proof is `FLEET_PROOF_CLASS=antigravity bun test --timeout 600000 test/class-dispatch-proof.test.ts` (opt-in, costs model tokens): a scratch Task is dispatched to a real Commander in a private core and the test waits for the Commander's own `fleetctl report done` in the ledger.

Working and idle are what herdr-core reports for the terminal (`status.state`, from the harness's own OSC 7501 report; Claude Code reports it by itself), not screen text. The screen is read only while the agent is not idle yet, to find a trust prompt, which no status word describes. `agent ls` prints `starting` (no status yet), `idle` (the harness says `idle` or `done`), `working`, `blocked`, `error`, `exited` or `unknown` (a status word this build does not know); `--json` also gives the raw word as `status`.

| Command | What it does |
| --- | --- |
| `fleetctl agent ls [--all] [--json]` | The terminals that carry a `fleet.class` label, with class, state, turn and folder. `--all` includes finished ones. |
| `fleetctl agent launch <class> [--name N] [--cwd DIR] [--model M] [--message TEXT]` | Start the class and wait until it is idle; send the message if one is given. |
| `fleetctl agent close <terminal>` | End the program and remove its terminal. |

The check (`test/adapters.test.ts`) runs the adapter against a scripted client, and in a private core (see Terminal operations) against a fake harness (`test/fixtures/fake-harness.mjs`) that reports `idle`, `working` and `done` the way a real one does; it skips where there is no `hc`. It is the same command in PowerShell and zsh: `bun test --timeout 120000 test/adapters.test.ts`. The proof with the real harnesses costs model tokens and is opt-in: `FLEET_PROOF_LAUNCH=1 bun test --timeout 300000 test/ship-proof.test.ts` (or a comma list of class names) launches each installed harness in a private core with its cheapest model and the message "reply with the single word ready", watches `agent ls` go working and then idle, and closes it. Which combinations were proven is recorded in `docs/ship-classes.md`.

## Event subscription

Plan task 31. `subscribeEvents` in `src/herdr/events.ts` wraps `events.subscribe` as an async stream. The first item is the snapshot (`{type: "snapshot", seq, terminals}`); after it come the changes the core reports, in its order (`{type: "change", seq, event, terminal, data}`, with `event` one of `labels`, `status` (a program's OSC 7501 report), `turn`, `created`, `foreground`, `finished`, `removed`, and the others the core sends, passed through). When the connection drops, goes quiet for longer than three heartbeats (45 s), or the core says the subscriber fell behind (`missed`), the stream connects again, takes a fresh snapshot and yields one `{type: "diff", seq, added, changed, removed}` holding only what differs from what it last knew, then carries on with changes. The stream applies the events it passes to its own picture of the terminals, so a change the consumer already saw is not reported again in a diff; an event it does not understand makes that terminal show in the next diff (a terminal may be reported once too often, never missed). An event whose sequence is not above the snapshot's is dropped. The first connection failing is thrown (no core running); later failures are retried until the consumer stops, with `signal` or the generator's `return`.

The connection that sent `events.subscribe` carries only notifications afterwards, so every (re)subscribe uses a connection of its own. The transport therefore delivers notifications: `HcStreamSession` (what `connectHc` returns) adds `onNotification` and `onClose` to `HcSession`.

`fleetctl events [--terminal T] [--children-of T] [--label k=v]... [--json] [--count N] [--timeout SECONDS]` prints the snapshot and then each change as one line (`--json`: one JSON object per line). It only reads, so it is safe on the default session (`HC_SESSION` picks another); it never starts a core. `--count N` ends it with exit code 0 after N changes; `--timeout S` ends it after S seconds, with 0 if no `--count` was given and 1 if fewer than N changes arrived. Exit codes: 0 stopped as asked, 1 failed (no core running, an error from the core) or timed out short of `--count`, 2 bad usage.

The check is `bun test test/events.test.ts`, the same in PowerShell and zsh. Its unit tests run against a fake core. Its acceptance test starts a private herdr-core, runs a program that reports its status the way a harness does, subscribes, and from a second process (`test/fixtures/events-actor.ts`) changes a label and makes the program report a 7501 `blocked` status; the subscription must receive the label change, then the blocked status, with rising sequence numbers. A second test restarts the private core and requires the stream to reconnect and yield a diff. Without an `hc` program those two skip. **The command another script (the phase 1 gate) can use is `bun run verify:events`**, which is `FLEET_EVENTS_REQUIRE=1 bun test test/events.test.ts`: exit code 0 means event subscription works on this machine; any other exit code means it does not, and with `FLEET_EVENTS_REQUIRE=1` a missing `hc` is a failure, not a skip.

## Local models

Plan task 123. `fleetctl agent launch codex --local` starts Codex pointed straight at a local model server, with no StarFleet Command in between (`src/local-route.ts`). Codex and OpenCode (see below) are the classes with a local route: the owner ruled that the oMLX server is used through its OpenAI-compatible API, and Codex speaks that (its Responses wire format, `wire_api = "responses"`, the only one current Codex accepts for a custom provider).

The route has three settings, so another OpenAI-compatible server (Ollama on the Mac Studio, standing in while oMLX is unavailable) is a change of settings and nothing else: the server address (`--local-server`, ending in `/v1`), the model name (`--local-model`) and the name of the key in the secret store (`--local-key`). Two optional ones: the machine the server is on (`--local-on`) and the program to launch (`--local-program`, a private install of Codex). They can also be kept as `server`, `model`, `key`, `on` and `program` in `local-route.json` in the fleet home; a flag overrides the file. The file names the key, never holds its value.

**No key (ticket P9.SS1.SH2.T13):** the key name is optional. A server that asks for none (the Mac's oMLX) needs only the server and the model; no key is read from the secret store and none is sent, and the harness's provider settings name no key variable. A route that does name a key still reads it from the store and hands it over in the environment only.

**Through dispatch:** `fleetctl dispatch <task> --local [--local-model M] [--local-server URL] [--local-key SECRET] [--local-on SECTOR] [--local-program PATH]` is an ordinary dispatch (isolated copy, brief, labels, `ship.dispatch`, the plan showing the task as working) whose agent is Codex on the local route; `local-route.json` applies as for `agent launch`, and `--local` alone names Codex when no `--class` is given. The run is also recorded as `agent.local_model` (no StarFleet Command route or budget). A machine without Codex is refused before an isolated copy is made (`local_route: the codex program was not found on PATH ...`), as is a class other than Codex. The check is `bun test --timeout 120000 test/dispatch-local.test.ts`.

How a run works:

- The server address, the model and the harness settings are given to Codex as `-c` overrides, so no settings folder has to exist. oMLX needs no real key (the owner's rule: none, or any dummy one), so a route normally names none; a key a route does name is read from the secret store (`fleetctl secret set <name> -` reads the value from standard input, so it never sits on a command line) and handed to Codex in its environment only, as `FLEET_LOCAL_MODEL_KEY`. It is in no argument, label, file or ledger record. Codex would otherwise copy its environment into a `shell_snapshots/` file in its home folder, so the route turns that feature off (`features.shell_snapshot=false`); on Windows it also sets `windows.sandbox="unelevated"`, because Codex otherwise stops at a sandbox menu whose first choice needs Administrator permissions.
- On the machine with the server, the harness reaches it on its loopback address. oMLX listens there only. From any other machine (`--local-on <sector>`) the route opens an `ssh -N -L` tunnel to the same destination herdr-core uses for that machine (its `target` in `hc machine ls`) and points Codex at the local end. Only a server on the machine's own loopback address is reached; anything else is refused, so the server is never opened to the network. herdr-core has no port forwarding, so this is a second connection to the same destination, not herdr-core's own; `ssh` must reach the machine without a password (`BatchMode`). The tunnel runs as a terminal in the agent's core, labelled `fleet.role=tunnel`, and the agent is labelled `fleet.tunnel=<its address>`, so `fleetctl agent close` ends both.
- Each run appends one `agent.local_model` record to the ledger of the repo (`.fleet/ledger`, so it must be commissioned; it is checked before anything starts): `class`, `address`, `route: "local"`, `outside_starfleet_command: true`, `model`, `server`, `key_name`, `sector` and `tunnel`. If the record cannot be written the agent is closed again.
- Codex's folder-trust prompt reads "Trust this folder?" in 0.170; the adapter answers both that and the older wording.

The check is `bun test test/local-route.test.ts`, the same in PowerShell and zsh: it runs the route against a scripted core and a fake secret store and looks for the key in every file, argument, label and ledger record. The proof with a real server is opt-in (`test/local-route-proof.test.ts`, settings in its header): it starts a private core, puts the key into the operating system's secret store under a throwaway name, launches Codex through the adapter on the local route in a throwaway commissioned repository, gives it a small task whose check fails, waits for the check to pass and the agent to go working and then idle, reads the ledger, searches the temporary folder and the private core's state folder for the key, and removes the entry. What was proven is in `docs/ship-classes.md`.


**Perplexity in Chrome (plan task P8.SS1.SH1.T50).** Perplexity has no API key and no program that works in a berth; it runs in the owner's Chrome, signed in. The `perplexity` class is Claude Code with Claude in Chrome on (`claude --chrome`): its first message (`perplexityBrief` in `src/adapters.ts`, through the class's `wrapBrief`) tells it to open `https://www.perplexity.ai/search?q=<question>` in a new tab, wait for the answer to show Finished, read it, close the tab and report the answer with `fleetctl report done`, never answering from its own knowledge. At most 5 live. Proof: `FLEET_PROOF_CLASS=perplexity FLEET_PROOF_DESC="Ask Perplexity: what is the capital city of Australia? Report its answer." FLEET_PROOF_EXPECT=canberra bun test --timeout 600000 test/class-dispatch-proof.test.ts`.

**OpenCode, the tunnel and Codex on Windows (plan task P8.SS1.SH1.T50).**

- OpenCode is a class (`opencode`) and takes a local route. It runs as `opencode run --standalone --auto --model <m> <brief>`: the program works the brief and ends. OpenCode 2.4's interactive screen has no model flag and kept the model last picked by hand (seen on the Mac: the free "Seaglass Alpha Free", then "Big Pickle") whatever the settings said, while `run` takes `--model`. `--standalone` runs a private server that reads this launch's settings instead of the background service's; `--auto` approves the tools an unattended Commander runs. It reports no status to herdr-core, so a launch counts once it has run 3 seconds (`RUN_SETTLE_MS`) or ended with exit code 0 (`runsToEnd` in `src/adapters.ts`); `agent ls` shows it `starting` while it runs and `exited` after. On a local route the server is an OpenAI-compatible provider `fleet_local` in `OPENCODE_CONFIG_CONTENT` (settings for this launch only), the model `fleet_local/<model>`. The owner's rule: oMLX workers talk to the Mac's oMLX server through its OpenAI-style API (`http://127.0.0.1:8000/v1`) with no real key (none, or any dummy one); none is stored or read for it. The classes with a local route and how each is pointed at the server are `LOCAL_ROUTES` in `src/local-route.ts`. Needs OpenCode 2.x: the PC's `opencode` (npm) is 1.2.9, which fails at start ("fn3 is not a function") with the plugins in `~/.config/opencode`.
- The tunnel uses the Sector's own name as the ssh destination when this machine's ssh settings name a host for it (`ssh -G <name>` gives another `hostname`): the core's destination for the Mac Studio is `macstudio@MacStudios-Mac-Studio.local`, which often fails to resolve from Windows (ssh exit code 255), while `~/.ssh/config` names `macstudios-mac-studio` at 10.0.0.214. It sets `ConnectTimeout=15`, and a tunnel that ends at once now gives ssh's own last lines in the error.
- A first message that starts no turn gets one more Enter: Codex 0.172 on Windows showed a long brief as "[Pasted Content 1436 chars]" and left it unsent. On Windows the Codex local route also passes `--dangerously-bypass-approvals-and-sandbox`: Codex's unelevated sandbox could not start a process ("CreateProcessAsUserW failed: 5") and it then asked a person to approve `fleetctl report`.
- The proof: `FLEET_PROOF_CLASS=codex FLEET_PROOF_LOCAL_MODEL=Qwen3.8-27B-Uncensored-oQ4e-mtp FLEET_PROOF_LOCAL_ON=macstudios-mac-studio bun test --timeout 600000 test/class-dispatch-proof.test.ts` (opt-in; `FLEET_PROOF_LOCAL_SERVER` is optional; no key) dispatches a scratch Task to a real Commander on the local model and waits for its own `fleetctl report done`.
## Dispatch

`fleetctl dispatch <task> [--kind build|scout] [--class C] [--model M] [--repo DIR] [--ready-timeout SECONDS] [--no-window] [--json]` puts an agent on a Task in one command. It adds no second copy of any step: it composes the isolated copy (`src/berth.ts`), the brief (`src/brief.ts`), the sprint class launch (`src/adapters.ts`) and the event ledger (`src/ledger.ts`); the code is in `src/dispatch.ts` and `src/dispatch-cli.ts`. It reaches the core the way `fleetctl agent` does and never starts one.

In order: read the stored plan and the charter (the harness defaults to the charter's `ship.default_class`); refuse a Task that already has a live terminal labelled `fleet.task=<id>`; take the isolated copy (a sprint that is not launched falls back to the default branch, and the note is printed); render the brief; start the harness in the isolated copy under the name `cmd-<id>` (lower-cased, 32 characters at most) with the labels below, wait until the core reports it idle, answering a trust prompt on the way, and send it the brief as its first message; name the Herdr space and tab; append a `ship.dispatch` event to the ledger. Nothing changes until the plan, the charter and the Task have been read.

The terminal carries these labels, which `hc get <terminal> --json` shows:

| Label | Value |
| --- | --- |
| `fleet.task` | The Task's id. |
| `fleet.ship` | The Task's Sprint (its sprint), left out when it has none. |
| `fleet.spacedock` | The repo's name: the charter's `name`, else the repository's folder name. |
| `fleet.role`, `fleet.kind` | `commander`, and `build` or `scout`. |
| `fleet.class` | The sprint class, from the adapter. |
| `herdr.space` | The Herdr space: the repo's name. |
| `herdr.tab` | The Herdr tab: the Task's id. |

`herdr.space` and `herdr.tab` are the labels the Herdr window reads: a terminal that carries `herdr.space` is shown in that space, an id the window does not know becomes a new space, and `herdr.tab` picks or makes its tab. The window names a new space after the folder of its first terminal, so once the terminal shows in the window dispatch asks `herdr-app` (`ls`, then `do space.rename` and `do tab.rename`) to name that one space after the repo and that one tab `<id> <title>`; it touches only the space and tab with those ids, only when the names differ, and never creates, closes or focuses anything. With no `herdr-app` program or no open window this step is skipped with a warning, and the labels place the terminal when a window starts. `--no-window` skips it.

A step that fails after the isolated copy is taken is undone: the terminal is closed (the one made, and any other live terminal labelled with the Task), the isolated copy is removed if this call made it or returned if it was reused (an isolated copy already held when the call began is left alone), and a `ship.dispatch_failed` event with the stage, the error and what was undone goes to the ledger. The error says all three, including a ledger that could not be written. Returning an isolated copy is retried for a few seconds, because a program that was just closed can hold its folder on Windows.

The check (`test/dispatch.test.ts`) runs dispatch against a scripted client and throwaway repositories, and in a private core (see Terminal operations) against the fake harness, where it checks the labels through `hc get`, the refusal of a second dispatch, and that a harness that dies at start leaves no terminal, no isolated copy and a failure record; it skips where there is no `hc`. It is the same command in PowerShell and zsh: `bun test --timeout 120000 test/dispatch.test.ts`. The proof with the real Claude Code is opt-in and costs model tokens: `FLEET_PROOF_LAUNCH=claude-code bun test --timeout 300000 test/dispatch-proof.test.ts` dispatches a trivial Task to Claude Code with its cheapest model in a private core, watches it go working and then idle, checks the labels, and tears it down with the real `fleetctl teardown` (the agent reports done first). Codex is not proven (see `docs/ship-classes.md`). The window half is not tested against the owner's own window: a private core is not the one the window shows, and a test never creates a terminal in the default session.

## Teardown and recovery

`fleetctl teardown <task> [--force] [--repo DIR] [--json]` is the inverse of dispatch, and `fleetctl recover [--repo DIR] [--json]` rebuilds the map of Tasks to terminals after a core restart. The code is in `src/teardown.ts` and `src/teardown-cli.ts`; they add no second copy of the isolated copy, the terminal close, the ledger or the labels: they use `src/berth.ts`, `closeAgent` in `src/adapters.ts`, `src/ledger.ts` and the `fleet.task` label from `src/dispatch.ts`. Like `dispatch` they reach the core the way `fleetctl agent` does and never start one.

Teardown in order: find the Task's terminals (by the `fleet.task` label, finished ones included) and its isolated copy; with neither, say so and change nothing (a second run is this no-op, and writes no ledger record); look at what removing them would lose and refuse unless `--force`; keep the report in `.fleet/reports/<task>.json` (the agent's reports since its latest dispatch and the last one as `final`; a report that cannot be kept stops the teardown); close and remove the terminals; discard the isolated copy (the worktree goes, so `git worktree list` no longer shows it; its branch `fleet/cmd/<task>` and the commits on it stay); append `ship.teardown` to the ledger. A step that fails stops the rest and the error says what was already done; running it again finishes the job.

Without `--force` it refuses, before changing anything, and the refusal says what would be lost:

| Refused when | What the message says |
| --- | --- |
| The isolated copy has uncommitted changes (untracked files included) | How many and which files; removing the isolated copy throws them away. |
| Commits on the isolated copy's branch are on no other local or remote-tracking branch | How many, which, and that the branch stays; commits on a detached HEAD are said to be lost, because no branch keeps them. |
| The agent's last status report since its dispatch is not `done` (or it made none) | Its last report. A `resolved` record only closes a keyed one and does not count. |

`--force` goes ahead anyway, throws away uncommitted changes, and records what it went past in the `ship.teardown` event (`forced`, `overridden`) and the kept report. A Task with an isolated copy that merged its commits into another branch, committed everything and reported `done` goes without it.

`fleetctl recover` reads the labels on the core's terminals, the ledger and the isolated copies, and prints per Task whether its agent is `running`, `stopped responding` (dispatched, never torn down, no live terminal) or `left over` (a terminal or isolated copy the ledger has no open dispatch for), with the terminal, the isolated copy, the last report and what to run next; `--json` gives the same rows, with the advised commands, in order, under `commands`. Only this repo's tasks show: a terminal counts when its address has no `machine/` part and it was started in one of this repo's isolated copies. The advice is chosen so that following it never ends in a refusal: uncommitted changes in the isolated copy are never advised away; commits on `fleet/cmd/<task>` not yet on the branch they land on are reviewed, accepted (when they land on the default branch and the task is not accepted yet) and merged with `fleetctl ship merge` before `fleetctl teardown`; a branch the merge would refuse (the default branch moved on under `fast-forward`, or a conflict) is brought up to date in its isolated copy first; and cleanup alone is advised only when nothing would be lost, with `--force` only when the agent never reported `done`. It reads only. A core restart keeps its terminals and their labels but not their programs: each comes back as a finished terminal (reason `server_stop`) at the same address, so an agent that stopped responding is found by its label, not by the address in the ledger. Its name is still taken, so dispatching that Task again fails until `fleetctl teardown <task>` (with `--force` when it had not reported `done`) has removed the leftover.

The check (`test/teardown.test.ts`) runs against a scripted client and throwaway repositories with real isolated copies, and in a private core (see Terminal operations) against the fake harness: after `teardown` neither `git worktree list` nor `hc ls` shows the Task and a second run is a no-op; a Task can be dispatched again; and the core is restarted (the private one the test started, never the default session) and the lost Agent is found and torn down. It skips the core tests where there is no `hc`. It is the same command in PowerShell and zsh: `bun test --timeout 120000 test/teardown.test.ts`.

## The phase 1 gate

`fleetctl dev gate 1 [--class <ship class>]` runs the phase 1 gate and prints one `PASS <step>: ...` or `FAIL <step>: ...` line per step, then `gate 1: PASS (18 of 18 steps)` or `gate 1: FAIL (n of 18 steps passed)`; it exits 0 only when every step passed. The code is in `src/dev-gate.ts`. It starts its own private herdr-core (a unique session name and its own state folder, stopped again at the end), points `FLEET_HOME` at a temporary folder, and works in a temporary sample repository, so it never touches the default session, the fleet home or any real repo. The steps run the commands the owner would type, as subprocesses of the same program (the compiled binary, or `bun src/cli.ts`), so the output is the same in PowerShell 7, Git Bash and zsh; only `dispatch` is called in-process, because it needs the gate's Sprint class. A PASS line names no machine-specific text; a FAIL line may name a path.

| Step | What it checks |
| --- | --- |
| `core` | A private core starts (needs `hc` on PATH). |
| `commission` | A sample repository is commissioned: `.fleet/` and its charter exist. |
| `charter` | `fleetctl charter check` accepts the charter. |
| `doctor` | `fleetctl doctor` finds nothing wrong. |
| `task` | A plan is stored and `fleetctl task add` adds a Task to its sprint. |
| `sector` | `fleetctl sector ls --json` equals `hc machine ls --json`. |
| `events` | A label change and a status report arrive in order on the event stream. It starts a program that reports its status the way a harness does, subscribes to its events (`subscribeEvents`), and from another process (`hc label`, `hc send`) changes a label and makes the program report a 7501 `blocked` status; the label change must arrive first. |
| `dispatch` | An agent is dispatched with no warning about an unlaunched Sprint, its isolated copy is under `.fleet/spacedock/`, and `task show` has the task `doing` (working). |
| `agents` | `fleetctl agent ls --json` lists it, and `hc get` shows the labels that place it in the Herdr window (`herdr.space`, `herdr.tab`, `fleet.task`, `fleet.ship`, `fleet.role`). Whether the window shows it cannot be seen from a private core. |
| `status` | The agent is seen `working` and then `idle`. |
| `inbox` | A steering message reaches the agent (its turn advances) and is listed after send, gone after ack, and a second ack changes nothing. |
| `report` | The agent reports `done` from its isolated copy. |
| `ready` | `fleetctl task list` and `fleetctl agent ls` show the task `ready for you` (the plan status `review`), not done. |
| `restart` | `fleetctl recover --json` shows the task `running`; the private core is restarted (`hc server stop`, `hc server start` on its own state), and `fleetctl recover` then names it `stopped responding`, the only task, and, because the gate has committed in the isolated copy, advises `git log`, `fleetctl task accept`, `fleetctl ship merge` and `fleetctl teardown`, in that order; the next steps follow that advice. |
| `accept` | `fleetctl task accept` is refused from the isolated copy and records the owner's words from the repository, and `task show` shows them. |
| `merge` | The commit in the isolated copy is merged into the default branch with no Sprint launched (`fleetctl ship merge`), and a second merge changes nothing. |
| `teardown` | `fleetctl teardown` removes the terminal and the isolated copy, and a second run does nothing. |
| `clean` | No terminal and no isolated copy is left (`agent ls --all`, `hc ls`, `berth ls`, `git worktree list`). |

After every step except `core` and `events`, `git status --porcelain` must be empty on the main checkout (the sample repository's own working tree); a step that leaves anything there fails with what it left. A failing step makes the steps that depend on it fail with `not run, <step> failed`, and whatever was dispatched is torn down (forced) before the core is stopped.

By default the agent is a stand-in harness built into the program (`fleetctl dev harness`: idle at once, working for four seconds after each line it is sent, then done), so a gate run costs no model tokens. `--class claude-code` launches the real harness with its cheapest model and the trivial task instead (about a quarter of a minute more); that run ignores a `.remember/` folder at the repository root, which the owner's own Claude Code hooks can write there.

The check (`test/dev-gate.test.ts`) runs the whole gate and expects every step, `events` included, to pass and the gate to exit 0; it skips where there is no `hc`. It is the same command in PowerShell and zsh: `bun test --timeout 600000 test/dev-gate.test.ts`. The gate itself, the same on both systems: `bun run fleetctl dev gate 1`.

## The phase 2 gate

Plan task 60. `fleetctl dev gate 2 [--window <seconds>]` runs the phase 2 gate and prints one `PASS <step>: ...` or `FAIL <step>: ...` line per step, then `gate 2: PASS (11 of 11 steps)` or `gate 2: FAIL (n of 11 steps passed)`; it exits 0 only when every step passed. The code is in `src/dev-gate2.ts` and it reuses the private core, the stand-in harness and the self-command of `src/dev-gate.ts`. Like gate 1 it starts its own private herdr-core and a temporary fleet home and sample repository, never touches the default session, and costs no model tokens (the stand-in harness is the supervisor, Captain, Agents and Lieutenant).

| Step | What it checks |
| --- | --- |
| `core` | A private core starts (needs `hc` on PATH). |
| `plan` | A sample repo is commissioned with a sprint of three Tasks and one work item. |
| `first-mate` | A supervisor terminal (label `fleet.role=first-mate`) and the watcher are running. |
| `ship` | `fleetctl ship launch` makes the sprint; its bridge log names a Captain (three Tasks is a big Sprint). |
| `captain` | `captain start` gives exactly one Captain terminal with the captain labels. |
| `commanders` | Two Agents of the sprint are dispatched into isolated copies under `.fleet/spacedock/`. |
| `fighter` | `fighter launch` at the work item gives a child of the agent with the `lieutenant` rank; `fighter accept` closes it. |
| `ship-status` | The Captain's `ship report` is read back from the ledger (`shipStatusRecords`). |
| `zero-turn` | The supervisor's turn count is unchanged across the window while the Agents and the Captain report only `working`, and no wake is queued. |
| `wake` | An agent's `blocked` report gives the supervisor a turn within 10 seconds. |
| `teardown` | The Captain stops, the Agents report `done` and are torn down, and no terminal or isolated copy is left. |

After every step except `core`, `first-mate` and `wake`, `git status --porcelain` is empty on the main checkout. The window defaults to 12 seconds; the ten-minute acceptance window with the real Supervisor is `bun run verify:zero-token` (see Zero-token measurement).

The check is `bun test --timeout 600000 test/dev-gate.test.ts`, the same in PowerShell and zsh (it skips where there is no `hc`); the gate itself is `bun run fleetctl dev gate 2`. **Not covered:** the gate runs both fleets' roles on this one machine's private core, because a private core has no second machine; the launch of the sprint from this machine into the other machine's fleet is `fleetctl --fleet <sector> --fleet-cwd <repo> ship launch <ship>` against the live core and is a manual run. The run on Windows is left to the Windows Machine.

## The phase 3 gate

Plan task 81. `fleetctl dev gate 3 [--mod <folder>]` runs the phase 3 gate and prints one `PASS <step>: ...` or `FAIL <step>: ...` line per step, then `gate 3: PASS (5 of 5 steps)` or `gate 3: FAIL (n of 5 steps passed)`; it exits 0 only when every step passed. The code is in `src/dev-gate3.ts`. The run is hermetic: `FLEET_HOME` points at a temporary folder, the sample repo is a throwaway git repository, and every `fleetctl` the screens call runs with an unused herdr-core session name, so the gate never touches the default session, the fleet home or any real repo, and the screens' `fleet ls` falls back to this fleet alone. `--mod` names the fleet-view mod folder to check (default: this repository's `mods/fleet-view`).

The screens are the mod's own modules (`mods/fleet-view/lib.js` and `form.js`) run in an isolated child process of this same program with stand-ins for the `herdr`, `gpui-kit` and `gpui-base` modules: the same data flow the window runs is what the gate checks. The `fleetctl` the mod runs through `herdr.exec` is this same program (the compiled binary, or `bun src/cli.ts`), so the output is the same in PowerShell 7, Git Bash and zsh. A PASS line names no machine-specific path; a FAIL line may name a path.

| Step | What it checks |
| --- | --- |
| `mod` | `herdr-app check` loads the fleet-view mod cleanly (needs the `herdr-app` program; `HERDR_APP_PATH` names it). |
| `commission` | A sample repo is commissioned in a temporary fleet home and is listed by `fleetctl spacedock ls --json`. |
| `screens` | The Repos screens list the local fleet and open the commissioned repo, and loading it gives it a task list. |
| `task` | A task created on the screens (`form.createTaskInSpacedock`) is listed by `fleetctl task list --json`, shows the same fields in `task show`, and its sprint is in the plan. |
| `powershell` | No `powershell` or `pwsh` process started during the run: the watch samples the process list (`tasklist` on Windows, `ps` elsewhere, both started directly with no shell), baselines what is already running so the terminal the gate runs in does not fail it, and fails when one appears afterwards. |

The PowerShell watch runs for the whole gate and is one of the steps: a `powershell` or `pwsh` process that starts while any step runs fails the run, naming the process. Nothing in the mod or the gate may launch PowerShell on either system.

The check is `bun test --timeout 180000 test/dev-gate3.test.ts`, the same in PowerShell and zsh (it skips where there is no `herdr-app` program); the gate itself is `bun run fleetctl dev gate 3`.

## The watcher

Plan task 48. `fleetctl watch` is one background process that subscribes to herdr-core events and follows the ledger of every registered repo, resuming from a saved position. `fleetctl watch` runs it in the foreground (Ctrl-C stops it); `fleetctl watch --background` starts it detached and returns; `fleetctl watch status` and `fleetctl watch stop` ask about it and end it. Its state is in `<fleet home>/watcher/`.

- **One instance.** `watch.pid` is the lock: the process id and a heartbeat (its modified time, touched every 2 s). Taking it runs under the ledger's own lock helper, so two starts at once cannot both win. A second start prints `watcher already running, pid N` and exits 0. A holder whose process is gone, or whose heartbeat is older than 30 s, no longer holds the lock, so a crash or a reboot never blocks the next start.
- **Ledgers.** Every 500 ms each registered repo's `.fleet/ledger/events.jsonl` is read from the saved byte offset, whole lines only. Each valid record is appended to `records.jsonl` as `{spacedock, record}` and then its position is saved in `position.json`, so a stop at any moment, a kill included, loses no record; only a kill between those two steps can repeat one. A repo registered while the watcher runs is picked up on the next pass. A ledger that shrank (restored from its mirror) is read again from the start.
- **Core events.** The stream of `src/herdr/events.ts` (see Event subscription) is written to `core-events.jsonl`. With no core running the watcher retries every 3 s and keeps following the ledgers; it never starts a core. `HC_SESSION` picks the session.
- On Windows `watch stop` ends the process outright (no signal handler runs there); the next start sees the dead process and takes the lock.

The check is `bun test test/watch.test.ts`, the same in PowerShell and zsh. It starts real watcher processes against throwaway repositories and a throwaway fleet home: starting twice leaves one process, and stopping (and killing) and restarting handles every record once, none lost.

## Held tasks

Plan task 54. A decision is a task held for the owner (`src/hold.ts`). A hold is a plan task with a `hold` object (`origin`, `prompt`, `options` with the recommended one first, `reasons`, `state`, and once answered the `answer`); it sits under the origin's Sprint, is `blocked` while open and `done` once answered, and its id is `<origin>.D<n>`.

| Command | Does |
|---|---|
| `fleetctl hold <task> --prompt <q> --option <text> --reason <why> (2 to 4 pairs) --recommend <number\|text> [--recommend ...] [--multi]` | Hold the task for the owner. Each option carries a reason and a recommended flag; fewer than 2 or more than 4 options, an option with no reason, or none recommended is refused. `--multi` lets the answer pick several. The older form (plain `--option`s with one `--reasons`) is kept only for FleetView's own plan-blocked question. A decision from before this shape still reads, its first option recommended. |
| `fleetctl hold answer <id> --option <text\|number> --words <words>` | Store the option chosen and the owner's exact words (kept byte for byte) and release the hold. `fleetctl answer <id> --option ... [--words ...]` also takes several `--option` on a `--multi` decision and records `chosen` (the option texts) and `own` (the owner's own words). |
| `fleetctl hold defer <id> --until <YYYY-MM-DD>` | Put the question off to a date. A deferred hold still gates its origin. |
| `fleetctl hold list [--json]` | The open holds of the repository. |
| `fleetctl bearings [--json\|--schema] [--root <path>]` | The open holds under `decisions`, by repo (every registered repo, or the one `--root` names), each with the work it gates. A deferred hold shows as `deferred` with its date until that day, then as `open`. |

Completing work is refused (`task done`, `plan done`, `plan set --status done`) while a hold that came from it is open or deferred, and a hold itself can only be finished by answering it. The check is `assertCanComplete` in `src/plan-store.ts`. The check is `bun test test/hold.test.ts`, the same in PowerShell and zsh: a held task appears under `decisions` in `fleetctl bearings --json`, completing its origin is refused, and answering releases it.

## Wake classification

Plan task 49. `src/wake.ts` is firstmate's wake classifier (its `fm-classify-lib.sh`) as pure functions: nothing reads a file, the clock or the environment. `classifyWake(event, state)` takes an event (`status` with a new status line; `signal`, an agent ended its turn with no new verb; `stale`, the pane went quiet; the last two carry the task's latest status line) and the task's state (the crew's proof of work, the time, the age of the line, the time since the pause was last surfaced, the pause ceiling and the captain being away) and returns `{action, reason}`:

- `wake`: the supervisor must see it. A line led by `done`, `needs-decision`, `blocked` or `failed`; a declaration with an unknown prefix (`parked:`) or a known verb whose correlation token is missing or wrong, shown as itself; a bare legacy line holding `PR ready`, `checks green`, `ready in branch` or `merged`; a turn end or a stale pane with no proof of work and an actionable last line; a declared pause due for a recheck (its `until` time passed, or the re-surface window of 4 hours since it was last surfaced).
- `absorb`: routine. `working`, `note` and `resolved` lines (a working line never becomes actionable because its prose says `merged`), a declared `paused` line, a `captain-held` transfer, and a stale pane or turn end with positive proof of work, which is checked before the status log so an old `done` cannot override an active run.
- `escalate`: a stale pane that is not provably working and has no actionable last line (it may be wedged), and a pause past its ceiling (only when the charter opts in: a dated pause past its `until` plus the window, an undated one older than 24 hours), which becomes a decision.

The line readers are exported with it (`statusLineVerb` reads through well-formed `corr=<16 hex>` tokens and stops at the first `[`; `statusPrefixUnrecognized`, `statusIsCaptainRelevant`, `statusPausedUntil`, `statusPauseIsOverdue`). A captain-held item is never rechecked while the captain is away. The check is `bun test test/wake.test.ts`, the same in PowerShell and zsh: its rows are cases from firstmate's classification tests (the correlation-token cases, the triage and pause cases), each row naming its source.

## The supervisor contract

Plan task 53. `docs/supervisor-contract.md` is the supervisor's contract, ported from firstmate's: intake, authority, dispatch, reporting and decisions, with the rank names of decision D4 and a `fleetctl` command wherever firstmate had a `bin/fm-*` script. `fleetctl lint agents [file]` (default `AGENTS.md` in the current folder, code in `src/agents-lint.ts`) fails when a backtick span or fenced block names a `fleetctl` command or subcommand that does not exist, or when the file contains `bin/fm-`. It prints `agents ok: <file>` or one `line N: ...` message per problem. `AGENTS.md` at the repository root is the agent contract every agent working in the repo loads (`CLAUDE.md` imports it), and the lint covers both files. The command table is `FLEETCTL_COMMANDS`; a test requires its first words to match the usage line of `fleetctl`, so a new command must be added to both.

The check is the same command in PowerShell, Git Bash and zsh: `bun test test/agents-lint.test.ts test/agent-contract.test.ts && bun run fleetctl lint agents && bun run fleetctl lint agents docs/supervisor-contract.md`.

## Import firstmate projects

`fleetctl import firstmate <home> [--on <sector>] [--dry-run] [--json]` reads a firstmate home's project list (`data/projects.md`) and backlog (`data/backlog.md`) and changes nothing there (decision D8). For each project it plans the folder to commission, `<home>/projects/<name>`, and the tasks to create: each open backlog row (`- [ ]`, not in Done) whose `repo:` names the project. A row in `In flight` becomes a `doing` task, a queued row `todo`, and a row with a `hold` `blocked`; the hold's text, the kind, the date and the row's note lines go in the task's description, whose first line is `firstmate: <id>`. Open rows that name no listed project are reported as `unmatched`. A project whose folder is not there is planned as `skip`.

`--dry-run` prints the plan (as JSON with `--json`) and every project in `projects.md` appears in it, in order. Without it, each project's folder is commissioned in place (`fleetctl commission`) and the tasks are added to its plan store under an epic named for the project and a sprint called "Imported from firstmate"; a task whose id is already in the plan is skipped, so a second run adds nothing. `--on <sector>` reads the home through herdr-core (`file.read`) on that machine, for example a home on Windows from the Mac; it works with `--dry-run` only, so run the import itself on the machine that holds the folders.

The check runs it against throwaway homes and repositories and a fake core, the same command in PowerShell and zsh: `bun test test/import-firstmate.test.ts`. The plan's check is `fleetctl import firstmate <home> --dry-run --json` listing the project names of that home's `data/projects.md`.

## Fighters and their Lieutenants

Plan task 107, decision D15. `fleetctl fighter launch --target <id>` lets an agent start a Fighter at one work item (a plan item of level `item`) of its own Task: a child herdr-core terminal of the agent's terminal, working in the agent's isolated copy, flown by an agent of the rank Lieutenant. The code is in `src/fighter.ts`, `src/fighter-cli.ts` and `src/reservations.ts`; the launch is `launchAgent` (`src/adapters.ts`, which gained an optional `parent`), the isolated copy, plan store and ledger are the existing modules. Like `dispatch` it reaches the core the way `fleetctl agent` does and never starts one.

| Command | What it does |
| --- | --- |
| `fighter launch --target <id> [--parent <terminal>] [--files a,b] [--lease SECONDS] [--shared] [--class C] [--model M] [--repo DIR] [--ready-timeout SECONDS] [--json]` | Start the Fighter. `--parent` defaults to `HC_TERMINAL_ID`, the terminal the command runs in; it must be the live Agent of the work item's Task (its `fleet.task` label). The files are `--files`, else the work item's description line `Files: a, b/**`. |
| `fighter accept --target <id> [--force] [--repo DIR] [--json]` | The agent accepts the work: the work item is marked done, its files are released, the Fighter's terminal is closed and removed, and `fighter.accept` goes to the ledger. A Lieutenant still working is refused unless `--force`; a repeat run changes nothing. |
| `fighter ls [--json]` | The Fighters in the core, with Work item, parent and status. |
| `fighter reservations [--release --target <id>] [--repo DIR] [--json]` | The live file reservations; `--release` frees one work item's. |

Launch in order: read the plan and charter, the agent's terminal and its isolated copy, and refuse a work item that is not a work item, is done, has a live Fighter, names no files, or belongs to another Task than the agent's; reserve the files (a reserved file refuses the launch before anything starts); start the Lieutenant with the brief as its first message; mark the work item `doing`; append `fighter.launch`. A failure after the reservation closes the terminal, releases the files and appends `fighter.launch_failed`.

The terminal carries these labels, which `hc get <terminal> --json` shows next to its `parent` (the agent's terminal):

| Label | Value |
| --- | --- |
| `fleet.target` | The work item's id. |
| `fleet.task`, `fleet.ship`, `fleet.spacedock` | The agent's Task, its sprint (left out when it has none) and the repo. |
| `fleet.role`, `fleet.rank` | `fighter` and `lieutenant`. |
| `fleet.class` | The sprint class, from the adapter. |

**File reservations** (`src/reservations.ts`) are HyperView's `hp reserve` ported: advisory leases on paths or globs relative to the repository root, in `.fleet/ledger/reservations.json`, written under the ledger's lock. They are exclusive by default (`--shared` makes a launch's shared); two owners conflict when their patterns may overlap and either is exclusive (the test is conservative: a false overlap is possible, a missed one is not). Patterns are compared lower-cased with forward slashes, so they mean the same on Windows and macOS; an absolute path or one with `..` is refused. The lease defaults to one hour (`--lease`, at most a day) and a reservation past its lease is gone. A work item's reservations are released when it is accepted, and a reservation of a work item that is already done in the plan never blocks another.

**Git stays with the agent.** The Lieutenant's brief names the work item and its files and forbids git commands and further sub-agents, and says to report with `hc send <Commander's terminal> "<result>"` and stop. The agent alone stages and commits in the isolated copy. The Fighter ends with the agent: it is the agent's child (so the core ends it with its parent) and `fleetctl teardown <task>` closes it with the agent's other terminals; its reservations then run out with their leases.

The check (`test/fighter.test.ts`) runs the reservations and the launch checks against a scripted client and throwaway repositories, and in a private core (see Terminal operations) puts a stand-in Agent in an isolated copy, launches two Fighters at two Work items through the real command, and checks that `hc get` shows each with the agent as parent and its work item and the rank in the labels, that a third Fighter asking for a reserved file is refused, that the Lieutenants' `hc send` reports reach the agent, that both Work items are done in the plan store after acceptance, and that no terminal is left after `teardown`. It skips where there is no `hc`. The same command in PowerShell and zsh: `bun test --timeout 120000 test/fighter.test.ts`. A real Lieutenant is not run in the check.

## The wake queue

Plan task 50. The watcher classifies each ledger record with the rules in `src/wake.ts`; an actionable one (an agent's `blocked`, `needs-decision`, `done` or `failed` report) is appended to a durable queue in `<fleet home>/watcher/wake/pending/`, one file per wake named after its ledger record id, so a record handled twice is queued once. A routine `working` line queues nothing. Claiming a wake renames it to `sent/`, which only one caller can win.

- **Delivery.** While wakes are queued the watcher looks once a second for the supervisor's terminal, the one labelled `fleet.role=first-mate`, and sends one message through herdr-core only when its status is `idle` (the send itself carries `if: idle`). Otherwise the wakes are held; a failed send puts them back. `fleetctl wake deliver` runs one pass by hand and `fleetctl wake ls [--json]` lists what is queued.
- **Claude Code stop hook.** For a Claude Code Supervisor, add `fleetctl wake hook` as a Stop hook command in its settings. When its turn ends with wakes queued the hook prints `{"decision":"block","reason":...}`, which makes Claude Code carry on with the wake text and nothing is typed. While such a supervisor is working the watcher leaves its wakes to the hook; once it is idle there is no turn to end, so the watcher types to it like any other harness.

The check is `bun test --timeout 120000 test/wake-queue.test.ts`, the same in PowerShell and zsh. Unit tests cover the queue, the hook and delivery against a scripted client. The timing test starts a real watcher and a fake harness as the supervisor in a private core and checks that a routine working line produces no message and a blocked report produces exactly one within 10 seconds; it skips where there is no `hc`.

## Portable paths

Each machine's fleet may name one projects folder: `projects_root` in the fleet home's `settings.json`, set with `fleetctl fleet root <folder>` and removed with `fleetctl fleet root --clear` (`src/portable-path.ts`). A folder under it is written `~/<rest>` with forward slashes, so `W:\Code\Github\Firstmate\Projects\REA` on the PC and `~/Documents/GitHub/firstmate/projects/REA` on the Mac are both `~/REA` once each machine has named its folder. With no projects folder set, `~` is the home folder. A folder outside it keeps its full path.

| Command | What it does |
| --- | --- |
| `fleetctl fleet root [--json]` | Print this machine's projects folder and every repo's portable path. |
| `fleetctl fleet root <folder>` | Set the projects folder (it must exist on this machine). |
| `fleetctl fleet root --clear` | Remove it. |

`fleetctl spacedock ls --json` carries `portable` beside `path`, and FleetView shows it (project settings, the sidebar's tooltip and search) for every fleet. `path` stays the folder's own name on the machine that holds it, and is what commands are sent. Any command's `--root` also takes the portable form on every machine (`fleetctl --fleet <sector> task list --root ~/REA`): `findRepoRoot` turns it into that machine's folder, and tries the projects folder too when a shell already turned `~` into the home folder and that folder does not exist. The check is `bun test test/portable-path.test.ts`, the same in PowerShell and zsh. **Not covered:** a run across two real machines; each machine must run `fleetctl fleet root` once before its paths match.

## One home per project

A project's home on this machine is `<projects folder>/<name>`, the folder `fleetctl fleet root` names (on the PC, `W:\Code\Github`, so FleetCommand's home is `W:\Code\Github\FleetCommand`). FleetCommand works a project from its home only (`src/consolidate.ts`, `homeElsewhere` in `src/clones.ts`):

- `fleetctl commission` refuses a copy of a project whose home holds a clone of the same remote, and names the home to commission instead. A copy registered before this rule still commissions, so `doctor --fix` can repair it until it is moved.
- `fleetctl spacedock ls` and `fleetctl doctor` name a clone at the home as the home, not as a stray, and say to run `fleetctl consolidate`.
- `fleetctl consolidate` says, for each registered spacedock, what moving it to its home would do; `--apply` does it. It clones the old copy into the home when there is no clone there (then sets `origin` to the old copy's remote), creates the branches the home lacks and fast-forwards the ones it has behind, copies the old copy's `.fleet/` (plan, ledger, inbox, reports, charter; never its berths) and its fleet-home mirror without replacing a file, points the registry entry at the home (name, description, status and machines kept) and commissions the home. It only adds: no folder, branch or file is deleted, and the old copy is left as it was for the owner to remove by hand. A spacedock is blocked, and nothing is changed for it, when its home has uncommitted changes, is a clone of another remote, already holds a plan or ledger, has a branch that moved on in both copies, or when the old copy still has berths open. It exits 0 when everything is home or moved, 2 when something is blocked and 1 on a failure.
- The standing REA project lives at `<fleet home>/REA`; FleetCommand makes no `projects` folder. A REA project an older build made at `<fleet home>/projects/REA` is used where it is.
- `fleetctl import firstmate` plans each project at its home when a projects folder is set, and skips one with no clone there, instead of the firstmate home's `projects/<name>`.

The check is `bun test test/consolidate.test.ts`, the same in PowerShell and zsh.

## Other fleets

Plan task 58. Each machine that has FleetCommand is its own fleet, with its own ledger, watcher and supervisor (decision D17). `src/fleets.ts` lists them and commands them from here through herdr-core, so a fleet goes on working while this machine is off.

| Command | What it does |
| --- | --- |
| `fleetctl fleet home [--json]` | Prints this machine's fleet home (`--json`: `{"home": ...}`); FleetView asks it where to read its files. |
| `fleetctl fleet ls [--json]` | This machine's fleet (`local`) and one fleet for each connected Machine whose own fleetctl answers `--version`, with its version, that it is reachable, and whether it matches this version. `--json` prints `{fleets, unreachable}`; `unreachable` holds the Machines that did not answer and why. |
| `fleetctl --fleet <sector> [--fleet-cwd <dir>] <command> [args...]` | Run any fleetctl command in that fleet: that machine's own fleetctl runs it through herdr-core's `machine.exec`, and its output and exit code come back unchanged (so `--json` output is its JSON). `--fleet-cwd` is the folder it runs in there, such as a repo's repository. It first asks the machine's `fleetctl --version` and refuses, running nothing, a fleet that does not answer or whose version differs from this one. |

The fleetctl program on the other machine is `fleetctl` on its PATH; set `FLEETCTL_REMOTE_PROGRAM` to name another. A remote command may run up to 600 seconds, the core's limit. `fleetctl --fleet <sector> hq`, `status` and the like need no code of their own: the route carries whatever the other fleet's fleetctl offers, `dispatch`, `inbox list`, `plan`, `watch status` and `agent ls` today and its supervisor commands as they land. Neither command creates, signals or removes a terminal here.

The check is `bun test test/fleets.test.ts`, the same in PowerShell and zsh: a fake core with Machines that answer for their own fleetctl, and a private core that lists only the local fleet. The live check across both machines needs a machine added with `hc machine`: `bun run fleetctl fleet ls --json` lists both fleets, and `bun run fleetctl --fleet <sector> --fleet-cwd <repo> dispatch <task>` starts an agent in a repo of the other fleet.

## Forge and pull requests

`fleetctl pr create (--task <id> | --ship <id>) [--base <branch>] [--remote <name>] [--root <path>]` (code in `src/forge.ts`) opens a pull request for a task's branch (`fleet/cmd/<task>`) or a sprint's integration branch (`fleet/ship/sprint-<ship>`) and prints the pull request's full URL.

- **Forge detection.** The forge comes from the host of the remote's URL (`origin` by default; https, `ssh://` and `user@host:owner/name` forms). `github.com` is GitHub, the only supported forge; GitLab, Bitbucket and any other host are reported as not supported and the command exits 1.
- **Creation.** The branch is pushed with `git push --set-upstream`, then `gh pr create` runs with the plan item's title and a body built from its description (a sprint's body lists its tasks). The base is `--base`, else the task's Sprint branch when it exists, else the default branch. The program is `gh` on PATH, or the one named by `FLEETCTL_GH`. If an open pull request for the branch already exists, its URL is printed.
- **Recording.** The URL is stored in the plan item's optional `pr` field and shown by nothing else; `plan show` reads it back from the plan file.

The check (`bun test test/forge.test.ts`, the same in PowerShell and zsh) runs `fleetctl pr create --task <id>` against a scratch repository with a local bare remote named `origin` and a fake `gh` program, and requires the full URL on stdout and in the plan. It never touches a real remote.

## Stale and wedged agents

Plan task 51. On a slow timer (every 30 s) the watcher reads the screen of each agent terminal that still reports `working` and keeps a hash of it (`src/stale.ts`). A screen whose hash has not changed for the threshold (10 minutes) queues one wake, named after the terminal and the moment its screen last changed, and no more until the screen changes. Reading only: nothing is ever typed into an agent. A terminal that stops working or goes away is forgotten and starts afresh. `runWatcher` takes `staleMs` and `staleScanMs` to change the two times.

The check is `bun test --timeout 120000 test/stale.test.ts`, the same in PowerShell and zsh. Unit tests run the scan against a scripted client with a clock; the hang test starts a real watcher and a fake Agent that prints, then stops printing while still reporting `working`, in a private core, and checks that exactly one wake is queued after the threshold and none before; it skips where there is no `hc`.

## Zero-token measurement

Plan task 52. `fleetctl dev zero-token [--class <ship class>] [--window <seconds>] [--cwd <path>] [--home <path>]` checks that the supervisor spends no model turns while Agents run without an actionable event. It finds the supervisor's transcript through its sprint class adapter (`transcripts` in `src/adapters.ts`: for Claude Code, `<home>/.claude/projects/<cwd with every non-alphanumeric as "-">/`; for Codex, `<home>/.codex/sessions/`), counts its turns (assistant messages, each counted once by message id), waits for the window (default 600 s, ten minutes), counts again, and prints `PASS zero-token: 0 new First Mate turns in 600 s (...)` and exits 0, or prints `FAIL` with the number of new turns and exits 1. `--cwd` is where the supervisor runs (default: the current folder). The code is in `src/zero-token.ts`.

**The command the phase 2 gate script calls is `bun run verify:zero-token`** (add `-- --window <seconds>` to shorten the window). Run it from the supervisor's folder, on each machine, while Agents are working and the watcher is running; the acceptance run is the ten-minute window on Windows and on macOS. Every path comes from the path module.

The check (`test/zero-token.test.ts`) runs against transcripts written to a temporary home, the same command in PowerShell and zsh: `bun test test/zero-token.test.ts`. It needs no model and starts no core.

## Skills

Plan task 55. The skills `/ahoy`, `/bearings` and `/stow` live in `skills/<name>/SKILL.md` (front matter with `name` and `description`, then the instructions). They read `fleetctl bearings --json` and write only through `fleetctl` commands (`hold answer`, `hold defer`, `hold`, `task add`, `inbox send`, `report resolved`): `/ahoy` opens a session with the state of the fleet, `/bearings` answers where things stand for one project or all, `/stow` records the owner's answers and new work.

`fleetctl bearings --json` prints `{decisions, work}`. `decisions` is by repo, each hold with its `prompt`, `options`, `recommendation` (the first option), `reasons`, `state` (`open` or `deferred` with `until`) and the work it `gates`. `work` is by repo with `inFlight` (doing, review or blocked tasks), `queued` (todo and backlog, by priority) and `recent` (the last five done tasks); held decisions are not work. `fleetctl bearings --schema` prints the JSON Schema (`BEARINGS_SCHEMA` in `src/bearings.ts`, with `validateBearings`).

`fleetctl lint skills [folder|file]` (default `skills` in the current folder, code in `src/skills-lint.ts`) checks each skill: front matter that opens and closes with `---`, a `name` of lower-case words joined by `-` that matches its folder, a `description` of at most 1024 characters, a body, and that every `fleetctl` command named in code exists (the table of `fleetctl lint agents`). Line endings are normalized, so a CRLF checkout passes. The check is `bun test test/skills.test.ts && bun run fleetctl lint skills`, the same in PowerShell, Git Bash and zsh: a bearings document validates against its schema and each skill passes the lint.

## Supervisor launcher

Plan task 56. `fleetctl hq [--class C] [--model M] [--cwd DIR] [--json]` (code in `src/hq.ts`) starts or attaches the supervisor. The supervisor is one terminal named `first-mate` with the label `fleet.role=first-mate`, the label the wake delivery looks for. It also carries the two labels that place it in the Herdr window (below).

- **First run.** It finds no live terminal with that label, writes `docs/supervisor-contract.md`, built into the program (`bun run generate:contract` after editing it; a test fails when they differ), into the supervisor's own folder as `AGENTS.md` with a `CLAUDE.md` that loads it, launches the sprint class (default `claude-code`) there (`--cwd`, else `first-mate/` in the fleet home, away from the fleet home's own files; a folder inside a repo is refused), sends it the instruction to read that contract, and makes sure one watcher runs (the same start as `fleetctl watch --background`, which reports an existing one instead of starting another).
- **Later runs.** It finds the labelled terminal, focuses it in the Herdr window (`herdr-app do pane.focus`; with no window open it says so and still succeeds) and checks the watcher. It never opens a second terminal; a run that loses a race for the first start attaches to the winner.
- It starts no core: with none running it reports that and exits 1.

**The rule for the window.** The Herdr window shows a terminal only by its `herdr.space` and `herdr.tab` labels; a terminal without them runs in the core and has no space, tab or pane. So every terminal the owner should see carries both, and the core is asked to keep it (`terminal.keep`):

| Terminal | `herdr.space` | `herdr.tab` | Named in the window |
| --- | --- | --- | --- |
| Agent (`fleetctl dispatch`) | the repo's name | the Task's id | the repo, `<id> <title>` |
| Captain (`fleetctl captain start`) | the repo's name | `cpt-<ship>` (its terminal's name) | the repo, `Captain <ship> <title>` |
| Supervisor (`fleetctl hq`) | `fleet-hq` | `first-mate` | `First Mate`, `First Mate` |

`hq` sets the supervisor's labels at launch. On every run it also adds whichever of the two a running Supervisor lacks (`terminal.label`) and asks the core to keep it, so one started before this rule is placed without a restart; a label that is already there is left alone. The naming is the same best-effort `herdr-app` step dispatch uses (`ls`, then `space.rename` and `tab.rename` on those ids only) and a failure of any of these steps is a warning. FleetView reads `fleet.role=first-mate` as the supervisor, not as an agent with no Task, and pins it first in the Agents tree and in its zone of the map.

The check is `bun test --timeout 120000 test/hq.test.ts`, the same in PowerShell and zsh. In a private core with a stand-in harness it runs `hq` three times: one labelled, kept terminal with both window labels and one watcher after the first run; then, with the window labels and the keep taken off, the same terminal gets them back and is not restarted; then the same terminal focused and still one. The window namer is a recording stand-in, so `herdr-app` is never run. It skips where there is no `hc`. The Captain's labels and keep are checked in `test/captain.test.ts`, and FleetView's treatment in `test/fleet-view-first-mate.test.ts`.

## Pull request verification and approved merge

Nothing is checked on GitHub and nothing is read from it (the owner's rule of 2026-11-19). The code is `src/pr-verify.ts`.

- **Verification.** The watcher (`fleetctl watch`, every 60 s, in the background, no model) runs the charter's `verify.check` on the head commit of each open pull request (a task or Sprint with a stored `pr`, head = its branch tip) on Windows and on macOS, with the two-Machine runner's pieces from `src/verify-sectors.ts` (`.verify-sectors.json` names the paired machine). The local side checks the commit out in a temporary worktree; the paired side runs `git fetch origin` and a detached checkout of the commit first. Each machine gets one `pr.verify` ledger record with `result` `pass`, `fail` or `not-run`. A machine that cannot be reached, has no paired-machine file, or cannot start the check is `not-run`, never a pass; it is tried again on the next pass and a repeated `not-run` writes nothing. A repo without `verify.check` is skipped. `fleetctl pr verify (--task <id> | --ship <id>)` does the same pass once.
- **Approval.** `fleetctl pr approve (--task <id> | --ship <id>)` records a `pr.approve` record for the pull request. Run it only on the owner's word.
- **Merge.** `fleetctl pr merge (--task <id> | --ship <id>) [--root <path>]` merges only when the ledger holds a latest result of `pass` on both machines for the branch's current head commit and an approval for that pull request. Otherwise it exits 1 and names what is missing; a new commit on the branch needs a new pass. It then runs `gh pr merge <url> --match-head-commit <head>` with the flag for `merge.policy` (`--rebase`, `--squash` or `--merge`), records `pr.merge` and queues a wake for the supervisor.

The check (`bun test test/pr-verify.test.ts`, the same in PowerShell and zsh) runs against scratch repositories with a stubbed runner, a stubbed paired machine and a fake `gh`. The machine it runs on is the local Machine and the stub answers for the other, so run it on Windows and on macOS.

## Optional validation gate

`fleetctl gate status [--json]` and `fleetctl gate run <task> [--root <path>] [--json]` (code in `src/gate.ts`) call the existing no-mistakes tool when it is installed.

- **Detection.** The tool is found through program resolution: `no-mistakes` on PATH, or the program named by `FLEETCTL_NO_MISTAKES`; its version is read from `--version`. `gate status --json` prints `available`, and when it can, `path` and `version`; when the tool is missing or will not report a version, `available` is false with a `reason`. It exits 0 either way, so it reports the same on Windows (including a `.cmd` shim) and macOS.
- **Run.** `gate run <task>` starts `no-mistakes axi run --intent -` from the task's isolated copy (branch `fleet/cmd/<task>`), with the task's title and description as the intent on stdin, then appends one `gate.run` record to the ledger: `task`, `branch`, `version`, `status` (`passed` when the tool exited 0, else `failed`), `exit` and the end of the tool's output. It exits 0 only for `passed`, and refuses when the tool is not installed or the task has no isolated copy.
- **Configuration.** The repository's `.no-mistakes.yaml` declares `no_ci: true`: no checks run on GitHub, so the tool must not wait for any.

The check (`bun test test/gate.test.ts`, the same in PowerShell and zsh) uses a fake no-mistakes program in a temporary directory and a scratch repository; it never calls the real tool.

## Verb map from hp to fleetctl

Plan task 65. `docs/verb-map.md` lists every engine command the HyperView screens call, with its fleetctl equivalent, its output shape and a status: implemented, planned or dropped. The screens (`mods/fleet-view/*.js`) reach the engine (`mods/fleet-view/hp.ps1`) through the `hp()` helper, the wrappers around it (`change`, `hpDo`, `act`, the task panel's `run2` steps) and two direct `powershell.exe -File hp.ps1` invocations; `src/verb-map.ts` scans that source for each call, expanding a command word chosen by a ternary, a verb table or a function parameter into every command it can name, and counts the positional arguments.

The fleetctl side is hand-maintained in `docs/verb-map.json` (one entry per command: arguments, what hp prints, the fleetctl equivalent, its output shape, status and a note). A command the screens call with no entry, an entry no screen calls, an argument count that disagrees with the calls, and a command hp.ps1 does not dispatch are all errors, so nothing is silently missed. The scan reads positional arguments only, not option flags.

`bun run generate:verbs` rebuilds the table and writes nothing when it is unchanged; `bun run generate:verbs -- --check` exits non-zero when the committed table is stale. The check is `bun test test/verb-map.test.ts`, the same in PowerShell and zsh: regenerating produces no diff and the table lists every distinct command found in the screens' source. When a screen adds a call, add its entry to `docs/verb-map.json` and regenerate.

## Vice Admiral monitors

Plan task 106 (`src/vice-admiral.ts`). Watcher rules, run with no model, that act as the Vice Admiral of every epic and feature. `fleetctl plan health [--json] [--record] [--root <path>]` prints, for every epic, Feature and sprint, its readiness (a sprint is ready once landed, a feature once it has Sprints and all have landed, an epic once it has Features and all are ready); for a sprint the latest `pr.verify` result of each machine (`windows`, `macos`) for its branch head (`pass`, `fail`, `not-run` or `no-result`) and, for a launched Sprint not yet landed, drift: `behind` (commits of the default branch the sprint branch lacks) and `conflicts` (a `git merge-tree --write-tree` of the default branch into the sprint branch fails); and `findings`. `--record` writes the changes to the ledger; without it nothing is written.

The watcher runs the same pass every 30 seconds (`monitorMs`) over each registered repo and appends only what changed: a `vice.ready` record when an item's readiness changes, and a `vice.finding` record (`data.key`, `item`, `finding`, `state`, `line`, `status` of `open` or `resolved`) when a finding appears or goes away. A pass over an unchanged fleet appends nothing. The findings are a sprint that would conflict with the default branch and a task that is doing, in review or done while a task it comes `after` is not done (both `needs-decision`), a sprint behind the default branch (`working`) and a failed verification (`note`). `wakeFromRecord` classifies a finding with the wake rules like any status line, so only the first kind becomes a wake, once; the rest is recorded and absorbed. Check: `bun test --timeout 120000 test/vice-admiral.test.ts` (the same in PowerShell and zsh): completing the last Sprint of a sample Feature turns it and its epic ready, a sprint branch made to conflict gives exactly one wake, and further passes with nothing changed add no record and no wake, so the supervisor gets no turn.

## Project, agent and source commands

Plan task 66. Three groups of commands over the fleet home (they write `spacedocks.json`, `agents.json` and `sources.json`, never a repository).

- **Project.** `fleetctl spacedock ls [--json]`, `spacedock show <name> [--json]` and `spacedock set <name> [--name <new>] [--desc <text>] [--status active|paused]` (`project` is an alias). `show --json` is the registry record (`name`, `path`, `exists`, `missing`, `gone`, `registered_at`, optional `desc`) plus `status` (default `active`), `berths` (as `berth ls --json`) and `sources`. `set` prints `ok`; a rename carries the repo's sources.
- **Agent.** The roster: `agent join <name> [--role R] [--class C] [--risk low|medium|high]` prints the name; `agent set <name> [--risk L] [--lead on|off] [--autorestart on|off] [--desc T]` prints `ok` (one lead at a time); `agent list [--json]`; `agent rm <name>` prints `removed <name>` and only removes the roster entry (terminals are closed with `agent close`); `agent lead [<name>] [--json]` shows or sets the lead (`{ "lead": name|null }`); `agent card [<name>] [--skills a,b] [--desc T] [--json]` shows or sets a card (`name`, `role`, `skills`, `desc`). `agent ls|launch|close` still work on terminals.
- **Source.** `source add|set <name> [--kind K] [--url U] [--branch B] [--secret NAME] [--local PATH] [--vm MACHINE:/PATH] [--spacedock NAME]` prints `ok`; `source ls|show|rm`. The repo is `--spacedock`, else the one holding the current folder, else the only one registered. `source ls --json` gives `spacedock`, `repository` (the repo's own repository, always the default source), `berths` and `sources`.

The contract tests compare each command's output with the shape in `docs/verb-map.json` (those rows are now implemented): `bun test test/project-agent-source.test.ts`, the same in PowerShell and zsh, in a temporary fleet home and a scratch repository. Running them on Windows is left to the Windows Machine (`bun run verify:sectors`); this change ran on macOS only.

## Reports, usage and machine statistics

Plan task 70. Three read-only commands, each with `--json`, none of which needs PowerShell or any Windows-only or POSIX-only interface:

- `fleetctl report daily [--date YYYY-MM-DD] [--repo <path>] [--json]` summarises one local day (default today): the plan's tasks by status, the Agents' last report of the day for each task, the ledger's events by kind, the decisions open and answered that day, and the day's usage. Outside a repository it holds the usage only.
- `fleetctl usage [--since YYYY-MM-DD] [--json]` totals tokens and estimated cost per day and per agent (`claude`, `codex`), with the charter's default Sprint budget as the limit when there is one. Cost comes from a built-in table of list prices (`src/usage.ts`); a model it does not know is counted in tokens and named under `unpriced`. The logs hold no subscription limit, so `limits.planLimit` is `null`.
- `fleetctl stats [--json] [--path <folder>]` reports this machine's processor (core count, busy share over a 100 ms sample, load average), memory, and the disk holding the folder, through `node:os` and `fs.statfsSync`.

`src/session-logs.ts` reads Claude Code logs (`~/.claude/projects/**/*.jsonl`) and Codex logs (`~/.codex/sessions/**/*.jsonl`) incrementally. A cache in the fleet home (`usage-cache.json`) holds, for each log, the bytes already read and their totals, so a later run reads only what was appended; a log that shrank is read again from the start, and a half-written last line waits for the next run.

The check is `bun test test/reports.test.ts`, the same in PowerShell and zsh: it runs against fixture logs and a scratch repository.

## StarFleet Command service check

Plan task 82 (`src/route.ts`). StarFleet Command is the OmniRoute gateway (decision D9). Nothing here installs, configures or reads keys from it.

- `fleetctl route status [--url <address>] [--sector <name>] [--json]` reads `/api/health` at the address the fleet's `settings.json` names (`starfleet_command`; default `http://127.0.0.1:20128`, OmniRoute's own) and reports reachable (an HTTP 2xx answer) or unreachable, naming the machine that runs it (`starfleet_command_sector`, else this machine's Machine when the address is loopback). Exit code 0 reachable, 1 unreachable; `--json` prints `reachable`, `url`, `health_url`, `sector`, `source`, `http_status`, `ms` and `detail`. When the service answers it also asks the usage record (`/api/usage/history`, with the `starfleet-admin` token) and says whether usage can be read: `usage` in the JSON (`readable`, `status`, `detail`) and a line `usage: readable with the admin key` / `usage: not readable: <why>`, the 401/403 answered with the setup command (`fleetctl secret set starfleet-admin -`).
- `fleetctl route detect [--json]` looks, read-only, for the `omniroute` program on PATH, its data folder (`DATA_DIR`, `~/.omniroute`, `%APPDATA%\omniroute`) and an answering health endpoint, and prints the install steps when none is found.
- `fleetctl route start [--on <sector>] [--program <path>] [-- <args...>]` runs it as one kept terminal (name and label `fleet.role=starfleet-command`, `keep`, `outlive_parent`) in the core's Machine, so it outlives the window; it refuses a second one. `route stop [--on <sector>]` ends and removes that terminal.
- To check or run it in another machine's own fleet: `fleetctl --fleet <sector> route status`.

The check is `bun test test/route.test.ts`, the same in PowerShell and zsh: a fake server on a local port for status, a scripted core for start and stop, and a private herdr-core (skipped without `hc`) that keeps the fake as a terminal and reads reachable, then unreachable once it is stopped. Detection on the Mac Studio found OmniRoute installed and running there (loopback, port 20128, data in `~/.omniroute`); its program is not on PATH, so `route start` there needs `--program`.

## Memory Alpha

Plan task 87. Memory Alpha is the one MemPalace archive for every fleet, held in the machine the owner designates (`memory_alpha_sector` in the fleet settings; the Windows PC at first). Code: `src/memory-alpha.ts`, `src/memory-cli.ts`. FleetCommand only reads the archive's location and side files; it never writes, mines or rebuilds the archive.

- `fleetctl memory designate <sector>` records the designated Machine in this fleet's settings.
- `fleetctl memory adopt [--archive <path>]` run on the designated Machine reads MemPalace's own settings (`MEMPALACE_PALACE_PATH`, then `palace_path` in `~/.mempalace/config.json`, then `~/.mempalace/palace`) and records that archive and its side files (`chroma.sqlite3`, `config.json`, `knowledge_graph.sqlite3` when present) in the settings under `memory_alpha`. It never starts a second archive: a missing folder is refused. From another machine use `fleetctl --fleet <sector> memory adopt`, or `--archive` to record the path.
- Names come from the plan store: one wing per Epic of each commissioned repo and one Deck per Feature, prefixed with the repo (`fleetcommand-p2`, `fleetcommand-p2-ss3`).
- `fleetctl memory hub start [--port N] [--public-address URL]` (on the designated Machine only) starts `mempalace serve --host 127.0.0.1 --port 8765 --idle-timeout 0` as a kept terminal and records the address in the settings. One hub only: a second start is refused.
- `fleetctl memory writer claim <name>|release`: the hub is the one writing process. Any other writer, a second hub, or a writer on another machine is refused.
- `fleetctl memory status [--json]` shows the designated Machine, the archive's path, the one hub (checked with `GET /healthz`, which needs no token) and the wings and Decks.
- `fleetctl memory conduit create <deck> <deck> [--label L]` joins two Decks with a Subspace Conduit, a MemPalace tunnel, in one repo or two. Each Deck is named by its Deck name (`fleetcommand-p2-ss3`); its wing is found from the plan store and sent as the tunnel's wing. `conduit ls <deck> [--json]` shows the Conduits that end at the Deck from either end, and `conduit rm <id>` deletes one. Code: `src/conduit.ts`. FleetCommand never writes the archive: each call is a MemPalace tool call (`mempalace_create_tunnel`, `mempalace_list_tunnels`, `mempalace_delete_tunnel`) sent as JSON-RPC `tools/call` to `<hub>/mcp` on the one hub, so a hub must be recorded. The hub's `/mcp` route and reply shape are taken from MemPalace's tool names and have been checked only against a fake hub, not a real one.

The check is `bun test test/memory-alpha.test.ts` against a sample archive and a fake hub on a local port, the same in PowerShell and zsh; `bun test test/conduit.test.ts` creates a Conduit between Decks of two repos against a fake hub and lists it from both ends. `MEMORY_ALPHA_LIVE_HEALTH=http://<hub>:8765 bun test test/memory-alpha.test.ts` adds one read-only call to the real `/healthz`.

### Filing reports and decisions

Plan task 89. Code: `src/memory-filing.ts`. Each finished Task's report and each answered decision is sent to the hub (the one writer) as an MCP tool call over HTTP (`POST <hub>/mcp`, `mempalace_add_drawer` and `mempalace_search`, with the token from the secret `memory-alpha-token` when one is stored). An entry goes to its epic's wing (the wing), on the Deck of its feature (the room), and its text names its Log Channel: a report is a Captain's Log, a decision an Engineering Spec with the date it was answered. A Task with no Feature above it goes to the epic's `-general` Deck, and one with no Epic to the repo's `-general` wing. An entry has a stable key (`report:<task>`, `decision:<id>`), so filing it twice stores it once.

- `fleetctl teardown <task>` files the Task's reports after the teardown; `fleetctl hold answer` files the answer. With no hub recorded nothing is sent; a hub that fails is a warning and never fails the teardown or the answer.
- `fleetctl memory file report <task> [--repo DIR]` and `fleetctl memory file decision <id> [--repo DIR]` file one by hand (the report from `.fleet/reports/<task>.json`), and `fleetctl memory search <star-sector> <phrase>` searches one wing.

The check is `bun test test/memory-filing.test.ts` against a fake hub on a local port, the same in PowerShell and zsh: after a teardown, a search of the wing for a phrase from the report returns the entry. The hub's tool names and arguments follow MemPalace's tools and have only been run against the fake; they are not yet confirmed against the real hub.

### Harness memory hooks

Plan task 90. `fleetctl memory hooks install --harness claude-code|codex [--file <path>] [--hub <url>] [--agent <name>]` adds MemPalace's session hooks (`SessionStart`, `Stop`, `PreCompact`) to the harness's settings file (`~/.claude/settings.json`, or `~/.codex/hooks.json`), pointed at Memory Alpha's hub (the recorded hub, or `--hub`) through the `MEMPALACE_HUB_URL` value in the file's `env`; `--agent` sets `MEMPALACE_AGENT_NAME`, which names the Service Jacket the diary entry is filed in. Each hook command is MemPalace's own program called directly, for example `mempalace hook run --hook stop --harness claude-code`: no `.sh` script and no `bash`, so it runs the same on Windows. Other settings and hooks are kept, and a second install replaces the first rather than adding to it. Code: `src/memory-hooks.ts`.

The check is `bun test test/memory-hooks.test.ts`, the same in PowerShell and zsh: it installs into scratch settings files and checks the commands. Not verifiable here: that `mempalace` (not installed on the build machine) files the diary entry through the hub, and the names `MEMPALACE_HUB_URL` and `MEMPALACE_AGENT_NAME` and the Codex hooks file are assumptions to confirm against the installed MemPalace on Windows and macOS.

## Rank routes and key provisioning

Plan task 83 (`src/route-sync.ts`). `fleetctl route sync [--dry-run] [--root <path>] [--url <address>] [--json]` makes StarFleet Command match the charter. For each of Captain, Agent and Lieutenant that has a route in the charter's `[routes]`, it creates one combo `fleet-<rank>` (a route may be one model or a comma-separated fallback chain). For each launched Sprint it creates one API key per rank, `fleet-<sprint>-<rank>`, allowed only that rank's combo (`allowedModels`). The Vice Admiral calls no model and the supervisor's route is the owner's, so neither gets one. A rank with no route is reported and the command exits 1.

- The key value is returned once by the service and goes to the secret store under `starfleet-key-<sprint>-<rank>` (kind `key`), never to a file, label or ledger record. A key that exists in the service with no value in the store is reported (revoke it there and sync again).
- Repeatable: it lists the combos and keys, changes only the difference (a combo with other models, a key allowed more than its combo) and a second sync, or `--dry-run`, prints `no changes`. `--dry-run` writes nothing, on the service or in the store.
- It talks to the management API at `/api/combos` and `/api/keys` (the address from `settings.json`, as `route status`); a secret named `starfleet-admin`, if the fleet has one, is sent as the bearer token. The shapes of the two endpoints follow the fake in `test/route-sync.test.ts`; they have not been checked against a real OmniRoute, so a real run may need small changes to those field names.

The check is `bun test test/route-sync.test.ts`, the same in PowerShell and zsh: a fake service on a local port and a fake value store, two launched Sprints in a scratch repository, a sync, a dry run reporting no changes, repair of drift, and a search of the fleet home for the key value.

### StarFleet Command in any machine (plan task 114)

Decision D17: each fleet names the StarFleet Command it uses, its own on the loopback address or one shared from another machine (`src/route.ts`, `src/route-access.ts`).

- `fleetctl route use own` writes the fleet's setting for its own StarFleet Command. `fleetctl route use <sector> [--transport ssh|listen] [--url <address>]` names another machine's. Settings are `starfleet_command`, `starfleet_command_sector` and `starfleet_command_transport` in `settings.json`. **The default transport is `ssh`**: traffic goes over an `ssh -N -L` forward to the destination herdr-core uses for that machine (its `target`), kept open as a herdr-core terminal by `fleetctl route tunnel` (`route tunnel stop` closes it); the service on the machine listens on its loopback address only. `listen` is chosen only by naming the machine's listening address with `--url`; a loopback address is refused for it and a non-loopback one for `ssh`.
- The four access checks are the service's own settings, kept in the `.env` file of its data folder: `REQUIRE_API_KEY=true`, a new dashboard password (`INITIAL_PASSWORD`, not the default `123456`), the signing secrets (`JWT_SECRET`, `API_KEY_SECRET`, long and different) and MCP scope enforcement (`OMNIROUTE_MCP_ENFORCE_SCOPES=true`), plus `HOSTNAME`, its bind address (loopback unless `--listen <host>`). `fleetctl route harden [--data-dir <path>] [--listen <host>] [--rotate]` writes them on the machine that runs the service (owner-only file; strong values already there are kept; output names settings, never values; the new dashboard password is read from that file). The variable names are one table in `src/route-access.ts`; they follow OmniRoute's documented settings and have not been checked against an installed OmniRoute here. The fleet's secret store holds only the sprint keys the agents use (`starfleet-ship-key` by default, `--key` names another), never a provider key, the dashboard password or a signing secret.
- `route start --shared` (or `--listen <host>`) refuses until the checks are on; for another machine run it there: `fleetctl --fleet <sector> route start --shared`.
- `fleetctl route status --json` adds `transport` (`loopback`, `ssh` or `listen`), `remote_url`, `tunnel`, `access` (each check `on` true, false or null when it cannot be told from here), `access_checks_on`, `key_accepted` (a request with the sprint key), and `listens_beyond_loopback` (own mode only). The API and dashboard checks are asked of the running service (a request with no key, a login with the default password); the other two are read from the data folder only on the machine that runs it.
- The check is `bun test test/route-access.test.ts`, the same in PowerShell and zsh: a fake service that reads the same `.env`, a scripted core whose `ssh -L` terminal is carried by a local forwarder. Real ssh forwarding between a Windows and a macOS machine, and `route harden` against an installed OmniRoute, are not proven here and are for the cross-machine check.

Plan task 85 (`src/launch-route.ts`, the `routing` entry of each class in `src/adapters.ts`). Every agent a supervisor launches is routed through StarFleet Command when the fleet's settings name one (`starfleet_command`); a fleet with none launches as before. `dispatch` (Agent), `fighter launch` (Lieutenant) and `captain start` (Captain) call the resolver `makeRouting` and add its environment, arguments and labels to the launch; nothing else about the launch changes.
- **Address.** The one the agent's Machine reaches: as written for this machine's own machine or a `listen` one, and for a shared one in another machine (`ssh`) the forwarded port in the agent's own core (`route tunnel`'s terminal, opened if there is none).
- **Key.** The key of the sprint and rank from `route sync` (secret store name `starfleet-key-<ship>-<rank>`), passed in the environment only (Claude Code: `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`; Codex: a `starfleet` provider in `-c` settings with `FLEET_STARFLEET_KEY`). The terminal carries only labels: `fleet.route=starfleet`, `fleet.route_url`, and `fleet.route_key` (the secret's name).
- **Task tag.** The task id is sent as the `X-Session-Id` header where the harness can (Claude Code: `ANTHROPIC_CUSTOM_HEADERS`; Codex: `http_headers`); a Captain's tag is its sprint id. A class whose `routing` says `taggedByHeader: false`, and a Task with no Sprint or whose Sprint has no key stored, gets a key of its own instead: `fleet-task-<task>`, allowed only the rank's combo, expiring after 24 hours (`expiresAt`), kept as secret `starfleet-task-<task>` and used again by a later launch of the task.
- **Check.** `fleetctl route usage --task <id>` (or `--key <key name>`) lists what StarFleet Command served for it and exits 0 when there is at least one request, 1 when there is none. Which requests have used which key, the header name, the `/api/usage/requests` listing and `expiresAt` are what this build assumes of OmniRoute and have not been checked against an installed one.
- **Proven here.** `bun test test/launch-route.test.ts`, the same in PowerShell and zsh: a fake service keeps each request's session header and key name; the test plays the turn from the very environment and arguments the launch handed to a fake core, for both classes, the Lieutenant rank, the key fallback, the forwarded port and a real `dispatchTask`, and reads the usage back. Not proven here: a real Claude Code or Codex turn through a real OmniRoute, and a run on Windows (the test uses no shell and no path style).

## oMLX as an inference provider

Plan task 121 (`src/providers.ts`). An OpenAI-compatible server such as oMLX on the Mac Studio is a provider behind StarFleet Command. `providers.json` in the fleet home names each provider: its `/v1` address, the name of its key in the secret store (never the value), the machine it runs on (`on`) and the Mac's name for ssh (`host`). Put the key in the store without printing it: `fleetctl secret set <name> -` reads the value from standard input. The key is read from the store for each request and sent in one header; it is in no file, argument or log.

- `fleetctl route provider add <name> --server <address> --key <secret-name> [--on <sector>] [--host <machine>]`, `route provider ls [--json]` and `route provider rm <name>` keep the entries.
- `fleetctl route status [--json]` also probes each provider and lists it with `reachable`, its `models`, `via` (`direct` or `tunnel`), `ms` and `detail`, under `providers`; the exit code still follows StarFleet Command. oMLX listens on the Mac's loopback address only: on the Mac (or when `on` is unset) the server is reached there; from another machine `on` names the Mac's Machine and an `ssh -N -L` tunnel is opened to `host`, else to the destination herdr-core uses for that machine, and closed after the check.
- `fleetctl route complete [--provider <name>] [--model <id>] [--prompt <text>] [--url <address>] [--gateway-key <secret-name>] [--json]` sends a test chat completion to StarFleet Command for `<provider>/<model>` (the first listed model when none is given) and prints the answer; exit 0 when it answered.
- The watcher probes the providers every 60 seconds and appends a line to `watcher/provider-health.jsonl` when one starts or stops answering (the Mac or the server is off).

The check is `bun test test/providers.test.ts`, the same in PowerShell and zsh: a fake server and a fake value store, with a search of the temporary fleet home for the key. What is not done: registering the provider inside OmniRoute itself (its admin interface is not read or written from here, by design), and the run against the real server and key, which needs the Mac Studio's secret record.

## Local models for coding tasks

Plan task 122 (`src/local-models.ts`, `src/local-proof.ts`, `src/spend.ts`). A rank route in the charter may name an oMLX model, alone or ahead of a hosted one: `commander = "omlx/qwen3-coder,starfleet/commander"`. An entry whose first part is a provider from `providers.json` (see the section above) is a local model; `fleetctl route sync` already turns the whole list into the rank's StarFleet Command combo, so nothing else is needed to name one.

- `[routes] local_down = "fallback" | "hold"` in the charter (default `fallback`) says what happens when the local server does not answer or does not list the model. `fallback` goes on to the next entry of the route; `hold` holds the sprint. A route that is a local model alone has nothing to fall back to, so it holds either way.
- `fleetctl route resolve <rank> [--ship <sprint-id>] [--repo <path>] [--json]` says which entry to use now (`status` is `hosted`, `local`, `fallback` or `hold`) and exits 3 when the sprint is held. It writes one ledger record, `route.local_down` (with the sprint, rank, provider, `action` `fallback` or `hold`, and why), when the server first stops answering, and one `route.local_up` when it answers again; asking again while nothing changed writes nothing. No server is called for a route with no local entry.
- `fleetctl dispatch` makes the same check for the `commander` route before it takes an isolated copy: a hold refuses the dispatch (error kind `held`, nothing changed), a fallback is noted on stderr. Dispatching again once the server answers is the resume.
- `fleetctl spend [--ship <sprint-id>] [--repo <path>] [--url <address>] [--json]` totals the requests StarFleet Command recorded for each sprint key (`fleet-<sprint>-<rank>`) by provider and model: requests, input and output tokens, and dollars. A local provider's rows show tokens and no dollar cost, and each sprint line adds the hosted spend against its shield (`budget.shield_usd` of its bridge log); local requests are left out of it. The usage record is read from `/api/usage/history` with the optional `starfleet-admin` token, and the field names are read leniently. That endpoint and its shape are an assumption about the real service, shown only against the fake in the test.
- `fleetctl route prove --class claude-code|codex --model <provider/model> [--url <address>] [--key <secret-name>] [--program <path>] [--timeout <seconds>] [--keep] [--json]` runs the harness headless against the model through StarFleet Command on one small task in a scratch folder (fix `slugify` in `slug.mjs`: it takes a file read, an edit and a command), checks the file in this process, and appends the result to `local-proof.jsonl` in the fleet home. `route prove ls` lists the recorded runs: which harness and model did and did not finish. Claude Code is pointed at the service with `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`, Codex with the same `-c` settings as the local route; the key comes from the secret store.

The check is `bun test test/local-models.test.ts`, the same in PowerShell and zsh: a fake oMLX server that can be stopped and started, a fake StarFleet Command that records usage under the sprint's key, and a stand-in harness that asks the model and fixes the file. It proves the route, the fallback and hold with their single ledger records, the spend lines and the shield, and the proof runner. What is not done and is for the Mac Studio's real server and key: a run of real Claude Code and Codex on a real oMLX model (no result is recorded in this repository; run `route prove` once per harness and model and read `route prove ls`), the real service's usage endpoint, and the run on Windows.

## Subspace Sitrep

Plan task 88. `fleetctl brief render` and `fleetctl dispatch` ask Memory Alpha's hub for the wake-up of the wing of the task's Epic (`POST <hub>/wake-up` with `{"wing": "<star sector>"}`; the answer is the text, or JSON holding `text`) and place it as a block between `--- Subspace Sitrep (begin) ---` and `--- Subspace Sitrep (end) ---` right after the brief's title. MemPalace puts its size at about 600 to 900 tokens. The size estimate (one token per four characters) is written to the ledger as `brief.sitrep` with `task`, `star_sector`, `tokens_estimate` and `chars`. With no hub set up the brief has no block and nothing is said; a hub that cannot be reached leaves the block out, says so on the error stream (a warning in a dispatch), and never stops the work. The hub's wake-up route is an assumption against a fake: it has not been checked against a live MemPalace. Code: `src/sitrep.ts`.

The check is `bun test test/sitrep.test.ts` against a fake hub on a local port, the same in PowerShell and zsh.

## Messaging and mailbox

`src/mailbox.ts` holds messages between agents. A message and an acknowledgement are ledger records (`message.say`, `message.ack`), so the ledger stays the one source of truth. Reads are served by a SQLite index at `.fleet/ledger/mailbox.sqlite` (the standard `node:sqlite` module, bundled with the runtime on both systems). The index is brought up to date from the ledger on every command and rebuilt from the ledger when the file is missing or of another version. The repository must be commissioned. The sender is `--from` or the `FLEET_AGENT` environment variable; `admiral` is the owner's own mailbox. This is separate from the steering inbox above.

| Command | What it does |
| --- | --- |
| `fleetctl say <to> <text> [--from <agent>] [--thread <id>] [--task <id>]` | Send one message. Without `--thread` it starts a thread named by its own id; `--thread` takes a thread id or any message id of it. `--task` records the plan task the message is about (`data.task`); it is not a thread. |
| `fleetctl thread <id> [--json]` | Every message of a thread, oldest first, each with its state (`new` or `acknowledged`). |
| `fleetctl mailbox inbox <agent> [--unread] [--json]` | What the agent was sent, each message once, with its state. |
| `fleetctl mailbox ack <agent> <message-id>...` | Acknowledge messages (a full id or a unique prefix) for their recipient. A second acknowledge succeeds and changes nothing; a message sent to someone else is refused. |
| `fleetctl mailbox view [--json]` | The owner's view: unread mail for `admiral` and unread of total for every agent. |

The check is the same command in PowerShell and zsh: `bun test test/mailbox.test.ts` (two agents exchange a message; the recipient's inbox shows it once and then as acknowledged).

## Deflector shields

Plan task 84 (`src/shield.ts`), decision D16. A sprint's budget is enforced by StarFleet Command, not by the MCP budget-guard tool (which enforces nothing).

- `fleetctl route shield [--dry-run] [--root <path>] [--url <address>] [--json]` sets daily, weekly and monthly dollar limits on every launched Sprint's rank keys (run `route sync` first, which makes the keys). The limits come from the sprint's bridge log `[budget]` table: `daily_usd`, `weekly_usd` and `monthly_usd`, each defaulting to `shield_usd`; they are split equally across the ranks that have a route, and the time is written to `budget.shielded_at`. It uses StarFleet Command's budget interface, `GET`/`POST /api/usage/budget` (`apiKeyId`, `dailyLimitUsd`, `weeklyLimitUsd`, `monthlyLimitUsd`); the shape follows the fake in `test/shield.test.ts` and has not been checked against a real OmniRoute. A second run, or `--dry-run`, reports `no changes`.
- `fleetctl route refused --ship <sprint-id> --rank captain|commander|lieutenant [--limit daily|weekly|monthly] [--root <path>] [--json] -- <failure text>` takes the failure an agent or Lieutenant got. On the first `budget_exceeded` for a sprint it marks the sprint held for budget in its bridge log (`[hold]` with `reason = "budget"`, `limit`, `limit_usd`, `held_at`, `resets_at` and `held_agents`), interrupts the sprint's working agents through herdr-core (`terminal.interrupt`), appends one `budget.exceeded` ledger record (state `blocked`), sends one inbox message to the sprint's Captain (inbox `<sprint-id>`) or commanding Agent (its Task's inbox), and queues one wake for the supervisor (the watcher classifies the record with the same wake rules, `BUDGET_KIND` in `src/wake-queue.ts`, and queues the same wake id once). While the sprint is held, further refusals add nothing and `fleetctl dispatch` refuses new Agents for that sprint.
- **Showing the hold.** `fleetctl ship ls [--json]` and `fleetctl ship show <sprint-id>` include the `hold` object (`reason`, `limit`, `limit_usd`, `resets_at`, `held_agents`). `fleetctl bearings` and `fleetctl bearings --json` (under `heldShips`) name each held sprint, the limit reached and when its window resets.
- **Resuming the sprint.** `fleetctl ship resume <sprint-id> [--budget <usd>] [--daily <usd>] [--weekly <usd>] [--monthly <usd>] [--url <address>] [--force] [--repo <path>] [--json]` updates any raised limits in the bridge log and StarFleet Command, clears the hold once the limit is raised or its UTC window has reset (daily: next UTC midnight, weekly: next Monday UTC, monthly: first of the next UTC month), appends `budget.resumed`, and sends each held live agent one message to continue. Raising a held sprint's limit in its bridge log and running `fleetctl route shield` resumes it the same way, and the watcher (`fleetctl watch`, every 30 s) automatically resumes held Sprints whose window has reset.

The checks are `bun test test/shield.test.ts` and `bun test --timeout 120000 test/shield-hold.test.ts`, the same in PowerShell and zsh: with a 0.01 dollar daily limit reached on a sample Sprint, `fleetctl ship ls --json` and `fleetctl bearings --json` show it held for budget with the limit and reset time, its Agents are interrupted and make no further requests, exactly one wake reaches the supervisor, and raising the limit (or resetting the window) clears the hold and resumes them.

## StarFleet Command unreachable

Plan task 115 (`src/route-watch.ts`, `src/route-hold.ts`). Each fleet watches the StarFleet Command it uses (its own, or a shared one in another machine) and holds the Sprints that depend on it while it is down.

- **Detect.** `route status` and the watcher read `/api/health` through the route the fleet uses and name a `cause` when it does not answer: `sector-offline` (the transport's own state, herdr-core's machine state for that machine, is not `connected`), `tunnel-closed` (no forwarded port is open), `transport-down` (herdr-core cannot be reached to say) or `service-down` (the machine is fine and the service does not answer). `--json` adds `cause`, `sector_state`, `held_ships` and `first_mate`. A fleet whose `settings.json` names no StarFleet Command (`starfleet_command` or `starfleet_command_sector`) is not watched.
- **Hold and resume.** `fleetctl route check [--json]` runs one pass; the watcher runs the same pass every 10 seconds (`routeMs`, `null` never) in the background, so an outage shows within 30 seconds. When it stops answering, every launched Sprint that is not done is held: a `ship.held` record in its repo's ledger, each active Agent told by an inbox message to stop and wait, and `ship ls --json` shows `held` (`since`, `cause`). State is `route-watch.json` in the fleet home. When the check passes again each held sprint gets a `ship.resumed` record and its Agents are told to go on. A pass with nothing changed writes nothing. Holding does not yet refuse a new `dispatch`; that is for a later task.
- **Keep the supervisor reachable.** The supervisor's harness uses its own login: it has no Sprint key (`route sync` makes none) and `hq` gives it no StarFleet Command address, and `route status --json` says so in `first_mate` (`through_starfleet_command: false`). One wake per outage goes through the watcher's wake queue to the terminal labelled `fleet.role=first-mate` in herdr-core, which passes through no model route; it is sent when that terminal is idle (the Stop hook covers a working Claude Code Supervisor).
- The check is `bun test test/route-watch.test.ts`, the same in PowerShell and zsh: a fake service on a local port stopped and started again, a scripted core for the machine state and the supervisor's terminal, and a scratch repository with a launched Sprint. The check against a real shared StarFleet Command from Windows and from macOS (stop it, read the status within 30 seconds, see the sprint held and the message in the supervisor's terminal, start it, see the sprint resume) is not run here and is for the cross-machine check.

## Memory Alpha from every fleet, and its backup

Plan task 116. Code: `src/memory-remote.ts` (route, calls, queue), `src/memory-backup.ts` (copy), `src/memory-remote-cli.ts` (commands, the watcher's tick). FleetCommand still never writes the archive: filing goes through the hub's own `mempalace_add_drawer`, and the backup only reads the archive and writes the destination's copy.

**The route from another machine.** A fleet whose Machine does not host the hub calls it with MemPalace's own remote route: a JSON-RPC `tools/call` POST to `/mcp` with `Authorization: Bearer <token>`. The token is the secret `memory-alpha-token` (`fleetctl secret set memory-alpha-token -`; `--token-secret` names another); `fleetctl memory hub start` passes it to the hub in the terminal's environment, never on a command line. Two routes, set with `fleetctl memory route set`:

- `tunnel` (the default, recorded as such by `memory route`): the hub stays on `127.0.0.1:8765` and the fleet opens `ssh -N -L 127.0.0.1:<free port>:127.0.0.1:8765 <sector>` to the hub's Machine for the length of the call. The machine's name is the ssh host alias herdr-core uses for it (`fleetctl sector import`), so the same host entry, keys and options apply; it is a second channel on that entry, shared with herdr-core's only when `ControlMaster` is set there. Nothing listens on the network.
- `tls`: the hub is started on a network address with `mempalace serve --host 0.0.0.0 --tls-cert <pem> --tls-key <pem>` and the fleet reaches `https://<host>:<port>` directly, trusting the CA file given with `--ca` (a certificate that does not chain to it is refused). Use it when the Machines are on one trusted network and ssh between them is not wanted.

Commands: `fleetctl memory sitrep [--json]` (the Subspace Sitrep: the hub's `mempalace_status`), `memory file --wing W --room R [--source S] <text|->`, `memory search <query> [--limit N] [--json]`, `memory route [show|set ...]`. On the designated Machine the same commands call the recorded hub directly.

**The queue.** `memory file` writes the entry to `<fleet home>/ledger/memory-queue.jsonl` first, then sends it. While the hub does not answer (nothing listening, no ssh connection, HTTP 5xx) it stays there and the command says `queued`; entries are sent oldest first as soon as the hub answers, by the next `memory file`, `fleetctl memory flush [--json]`, or the watcher (every 5 minutes, `memoryMs`). `memory queue [--json]` lists what waits. An entry leaves the queue only after the hub took it; a wrong token or a refused certificate stops the send and keeps everything; an entry the hub rejects for its own content moves to `memory-queue-rejected.jsonl` so it cannot block the rest. The hub's duplicate check makes a repeated send harmless.

**The backup.** `fleetctl memory backup [--to <sector>] [--to-folder <path>] [--json]` runs on the machine that holds the archive (elsewhere it refuses and names `fleetctl --fleet <sector> memory backup`). It pauses the hub (ends its kept terminal, then starts it again on the same port in every case; a hub that was not running is left alone), copies the archive folder and the adopted side files to `<destination fleet home>/memory-alpha-backup/data/`, and prints `copies` with the destination Machine, time, age and `fresh` (newer than one day). Entries filed while the hub is paused are queued and arrive after it starts. The destination's own `fleetctl memory backup recv ...` does the writing, called through herdr-core's machine exec with at most 4 MiB on standard input per call (herdr-core's file write is whole-file and 8 MB at most); the destination Machine therefore needs fleetctl of the same version, as for `--fleet`. Only changed files are sent (size and modification time against the destination's manifest); a file cut short is resumed from the bytes already received when its checksum is still the source's; every file is checked by sha256 before it replaces the old copy. Nothing on the destination is deleted. The default destination is the other of `windows` and `macos`; `--to` is remembered. `--to-folder` copies to a folder on this machine (a second disk), which is not a second machine.

`memory backup status [--json]` asks the destination itself for its last complete copy (falling back to the recorded one, marked `destination_reachable: false`). `memory backup schedule <hours>|off|show` sets the schedule (use 12 or less to keep a copy under a day old); the watcher runs the due backup, so `fleetctl watch` must be running on the machine that holds the archive. No operating-system scheduler is installed.

The check is `bun test test/memory-remote.test.ts test/memory-backup.test.ts`, the same in PowerShell and zsh: a fake hub with the bearer token (also over TLS when `openssl` can make a certificate), an in-process forwarder in place of ssh, a stopped and restarted hub, a sample archive copied to a folder and to a fake destination Machine, cut short and resumed. What these cannot show is a real ssh connection and the real Windows and macOS Machines; run `fleetctl memory sitrep`, a `memory file` with the hub stopped then started, and `fleetctl memory backup --json` on each machine for that.

## Approvals and questions

Plan task 68 (`src/approvals.ts`). Approval requests and answers are append-only ledger records (`approval.ask`, `approval.decide`), so the event ledger stays the source of truth across terminals and restarts. The repository must be commissioned; running from inside an agent isolated copy resolves the repo root automatically.

| Command | What it does |
| --- | --- |
| `fleetctl ask <prompt> [--to <agent>] [--from <agent>] [--task <id>] [--cmd <command>] [--reasons <text>] [--json] [--root <path>]` | Open an approval request (`--to` defaults to `admiral`, the owner; `--from` defaults to `FLEET_AGENT`, else the isolated copy name, else `agent`). When addressed to the owner with a task (`--task`, or inferred from the agent's isolated copy), it also opens a hold (`<task>.D<n>`) in the plan store so the task appears under `decisions` in `fleetctl bearings` and cannot complete until answered. |
| `fleetctl approve <id> [--by <agent>] [--words <text> \| --note <text>] [--json] [--root <path>]` | Approve an open request (by full id, unique id prefix, or linked hold id), recording who answered and the exact words used verbatim. Releases a linked hold. Prints `approved`. |
| `fleetctl reject <id> [--by <agent>] [--words <text> \| --note <text>] [--json] [--root <path>]` | Reject an open request, recording who answered and the exact words used verbatim. Releases a linked hold. Prints `rejected`. |
| `fleetctl wait-approval <id> [--timeout <seconds>] [--poll <ms>] [--json] [--root <path>]` | Block until the request is approved or rejected (through `approve`/`reject`, or by answering a linked hold with `fleetctl hold answer`). Exits 0 on approval, 1 on rejection or error, and 2 on `--timeout`. |

The check is the same command in PowerShell and zsh: `bun test test/approvals.test.ts` (spawns `fleetctl wait-approval` in one process and confirms it stays blocked until `fleetctl approve` — and in another test `fleetctl reject` or `fleetctl hold answer` — runs from a second process).

## Team memory commands

Plan task 69. `fleetctl decide`, `remember`, `recall` and `search` keep and find what the team knows. Code: `src/team-memory.ts`. The commands talk to the `MemoryBackend` interface (`store`, `recall`, `search`), so Memory Alpha can back them later without a change to the commands. The first backend, `LedgerMemory`, keeps each entry as a ledger record (`memory.remember` or `memory.decide`, with `text`, optional `why` and `tags`) and answers reads from a SQLite index at `.fleet/ledger/memory.sqlite` (`bun:sqlite`), brought up to date from the ledger on every command and rebuilt from it when missing or of another version. The repository must be commissioned. The author is `--from` or the `FLEET_AGENT` environment variable, when set. A line is at most 500 characters.

| Command | What it does |
| --- | --- |
| `fleetctl remember <text> [--tag <tag>]...` | Keep one line. |
| `fleetctl decide <decision> [--why <reason>] [--tag <tag>]...` | Keep a decision, with its reason. |
| `fleetctl recall <word>... [--json]` | Entries holding every given word, whole and case-insensitive, newest first (words of the text, the reason and the tags). |
| `fleetctl search <phrase> [--limit N] [--json]` | Entries matching any term of the phrase (a term matches the start of a word), the ones matching most terms first. |

The check is the same command in PowerShell and zsh: `bun test test/team-memory.test.ts` (an entry stored with `remember` is returned by `recall` for one of its words; the index is rebuilt from the ledger after it is deleted). It has run on macOS here; the Windows run is the same command on the Windows Machine.

## hp compatibility command

Plan task 71 (`src/hp.ts`). `fleetctl hp <hp command> ...` runs the fleetctl command an hp command maps to, in the same process, so `hp task list --json` and `fleetctl task list --json` print the same output (`task list` and `plan list` take `--json`: the items as a JSON array). A command spelled the same in both passes through unchanged; the renames (`secret rm`, `task backlog|todo|review`, `worktree prune|diff|merge`, `project new|rm|docs`, `say`, `nudges flush`) are one table in `src/hp.ts`, and `docs/verb-map.md` says which work item commands exist yet. A program started under the name `hp` (a copy of the binary, or a shim) behaves as `fleetctl hp`.

`fleetctl hp install [--dir <folder>]` writes the shims `hp.cmd` (PowerShell and cmd) and `hp` (Bash and Zsh) into the folder, by default the folder of the running fleetctl binary, so hp sits beside fleetctl; each shim calls the `fleetctl` next to it. It prints whether that folder is on PATH and never edits PATH itself. The check is `bun test test/hp.test.ts`, the same in PowerShell and zsh. Run on macOS only: the hp-versus-fleetctl output comparison passes; the Windows run is for the Windows Machine.

## Spend read-back

Plan task 86 (`src/spend.ts`). Extends `fleetctl spend` to read usage from StarFleet Command by key and by task id, group totals by repo, Sprint, rank or task for a period, and reconcile the total against StarFleet Command's own analytics to the cent.

- `fleetctl spend --by spacedock|ship|rank|task [--since <date>] [--until <date>] [--period 24h|7d|30d|today|month|history|all] [--refresh] [--ship <sprint-id>] [--key <key-name>] [--task <task-id>] [--reconcile] [--repo <path>] [--url <address>] [--sector <name>] [--json]` totals requests, input and output tokens, local counts and dollar cost (`cost_usd`, `cost_cents`) per bucket, plus `total` and `reconciliation`.
- **Reading usage.** Queries `/api/usage/history` (falling back to `/api/usage/requests` on 404) with the optional `starfleet-admin` bearer token; `--key` queries by API key name (`key=<name>`), `--task` queries both session-tagged requests (`session=<id>`) and task-scoped keys (`key=fleet-task-<id>`) and deduplicates requests that carry both. Period bounds (`--since` / `--until` as `YYYY-MM-DD` or ISO-8601, or `--period`) are sent as query parameters and enforced client-side. A 401 or 403 from the service is reported as `StarFleet Command is running but FleetCommand is not authorised to read usage` with the setup command (`fleetctl secret set starfleet-admin -`), the same words on the command line and on the Spend page; the service running but refusing the read is told apart from it not running at all.
- **Attribution.** Sprint and rank come from `fleet-<sprint>-<rank>` keys (with task-scoped keys resolved to their rank via `/api/keys` `allowedModels` and to their Sprint via the repos' plan stores), task comes from the `X-Session-Id` header or `fleet-task-<task>` key, and repo comes from the registered repos in the fleet home (`spacedocks.json`, bridge logs and plan stores) plus `--repo`. Rows that cannot be attributed stay in an `unattributed` bucket so the sum of groups always equals the period total.
- **Reconciliation.** Reads StarFleet Command's `/api/usage/analytics` for the same period and compares `spend_cents` against `analytics_cents` (`matched: true` when equal to the cent). `--reconcile` requires the analytics endpoint and exits 1 on a mismatch or missing endpoint. The endpoint paths and field names follow the fakes in `test/spend.test.ts` and have not been checked against a live OmniRoute.

The check is `bun test test/spend.test.ts`, the same in PowerShell and zsh: two commissioned scratch repos, a fake StarFleet Command serving `/api/usage/history`, `/api/usage/requests`, `/api/usage/analytics` and `/api/keys`, verifying all four `--by` groupings, period bounds, key and task queries, sub-cent summing, and cent-exact reconciliation (including mismatch detection). What is not proven here: reconciliation against a live OmniRoute instance and running the test on the Windows Machine.

## FleetView engine call

Plan task 76. `hp()` (aliased as `fleetctl`) in `mods/fleet-view/lib.js` runs `fleetctl` directly with plain argument lists (`buildEngineArgs`), with no PowerShell invocation and no `b64:` argument packing. `parseEngineResult` parses JSON stdout into `json` (keeping trimmed text in `out` for existing callers) and reads both `fleetctl`'s structured `{"error":{"kind","message"}}` stderr shape and plain-text `fleetctl <cmd>: ...` errors. Local stats in `mods/fleet-view/status.js` and interactive key trust in `mods/fleet-view/lib.js` also run `fleetctl` instead of `powershell.exe -File hp.ps1`; the remaining `powershell` references in `mods/fleet-view/*.js` are the Windows-only helpers left for the next task. The check is `bun test test/fleet-view.test.ts` and `herdr-app check mods/fleet-view` on macOS and on Windows.

## The phase 4 gate

Plan task 92 (`src/dev-gate4.ts`). `fleetctl dev gate 4` runs the phase 4 gate and prints one `PASS <step>: ...` or `FAIL <step>: ...` line per step, then `gate 4: PASS (10 of 10 steps)` or `gate 4: FAIL (n of 10 steps passed)`; it exits 0 only when every step passed. Like gates 1 and 2 it starts its own private herdr-core (never touching the default session), uses temporary fleet homes, a throwaway git repository, an in-memory secret backend (never touching the OS keychain or Windows Credential Manager), and local-port fakes standing in for StarFleet Command, oMLX and Memory Alpha. A PASS line names no machine-specific path.

| Step | What it checks |
| --- | --- |
| `core` | A private herdr-core (needs `hc` on PATH) and local fake services start: shared StarFleet Command in the other machine with a TCP forwarder, the fleet's own StarFleet Command, an oMLX provider server, and a Memory Alpha hub in the other machine. |
| `spacedock` | A sample repo is commissioned with `[routes]` (including `omlx/qwen-gate,starfleet/commander`), a plan with an epic, Feature, Sprint and two Tasks, a sprint launched with a `$0.01` budget, and Memory Alpha designated on the other machine. |
| `sitrep` | `fleetctl brief render` places the Subspace Sitrep from the other machine's Memory Alpha hub between its markers near the top and records `brief.sitrep` in the ledger; remote `subspaceSitrep` answers over the tunnel with bearer auth. |
| `shared-route` | The fleet uses the other machine's shared StarFleet Command (`route use <sector>` over `ssh`) through a live tunnel terminal in the private core; `route sync` provisions combos and sprint keys; a dispatched Agent makes a routed turn and `route usage --task` / `--key` show the request under the agent's key with no key value leaked. |
| `filing` | The agent reports `done` from its isolated copy, `teardown` files the Captain's Log report into Memory Alpha in the other machine, a search of the wing finds it on the feature Deck, and refiling is idempotent. |
| `concurrent-writes` | Direct writer claims from the non-designated Machine or a non-hub holder are refused; two writers from different Machines (`macos` and `windows`) concurrently file entries through the one Memory Alpha hub at once and search returns every entry from both Machines. |
| `own-route` | The fleet stops the tunnel, switches to its own StarFleet Command (`route use own`), syncs keys, dispatches a second agent routed directly on loopback, verifies `route usage --key` shows the request in the fleet's own gateway (not the shared one), and tears it down. |
| `budget` | `applyShields` enforces the `$0.01` daily limit on the sprint's keys; a first request passes and the next is refused with HTTP 429 `budget_exceeded`; `recordBudgetRefusal` holds the sprint in its bridge log, records one `budget.exceeded` event, messages the commanding officer and queues one wake for the supervisor. |
| `omlx` | The `omlx` provider is registered, probed (`route status --json`), resolved as local (`resolveRank`), answers a chat completion routed through StarFleet Command (`route complete`), and no key value appears on disk in the fleet home. |
| `clean` | No Agent terminal or isolated copy is left (`agent ls --all`, `berth ls`, `git worktree list`) and the main checkout is clean. |

The check is `bun test --timeout 240000 test/dev-gate4.test.ts`, the same in PowerShell and zsh (the full gate test skips where there is no `hc`); the gate itself is `bun run fleetctl dev gate 4`. **Not covered here:** live OmniRoute, live oMLX, live MemPalace and a real cross-machine SSH link between the macOS and Windows Machines (all exercised here against local-port fakes and local TCP forwarders), and running `fleetctl dev gate 4` on the Windows Machine.

## FleetView screen helpers

Plan task 77. The fleet-view mod holds no platform-specific script: its file picker, clipboard, activity reader and demo workspace writer use Herdr or `fleetctl`, and a search for `powershell` in `mods/fleet-view/*.js` finds nothing.

- `fleetctl screen activity <request.json> <response.txt>` (`src/screen-helpers.ts`) replaces `activity.ps1`: it lists the Claude Code and Codex session logs of the projects in the request and writes only the bytes appended since the offsets the Activity screen sent (the response format is documented in the module header).
- `fleetctl screen write-tree <bundle.json> <root>` writes a `{relative/path: text}` object under a folder (UTF-8, no BOM) and refuses a path that leaves it; the editor's demo workspace uses it. `fleetctl screen sleep <ms>` waits (the mod has no timer outside a view).
- `fleetctl screen events [--root <path>] [--limit N]` prints the last N (default 2000) ledger records of a repo as a JSON array. The screens use it for a repo of another fleet (`--fleet <name> screen events --root <path>`); `loadEvents` in `mods/fleet-view/lib.js` maps every ledger record (`kind`, `actor`, `data.*`) to the event shape the screens read (`type`, `from`, `to`, `text`, `thread`, `task`; the owner's `admiral` is `ty`). The check is `bun test test/fleet-view-events.test.ts`.
- The clipboard uses Herdr's `write_to_clipboard`. The machine import dialog's "Load File…" uses Herdr's `pickFolder` and then reads the first machines file it finds in the chosen folder (`config`, `machines.csv`, `machines.json`, `machines.txt`, `hosts.txt`, `*.conf`). Dropping a file onto the dialog still works. The askpass batch file is gone: git credentials go through `fleetctl git --secret`.

The check is `bun test test/screen-helpers.test.ts`, the same in PowerShell and zsh, plus `herdr-app shot` of the machine import dialog and the Activity screen on each system.

## Repos screen

Plan task 78. `mods/fleet-view/` reads repos from each reachable fleet's registry rather than a read-only firstmate import or `~/.herdr/projects`: `listFleets()` and `listSpacedockGroups()` in `mods/fleet-view/lib.js` run `fleetctl fleet ls --json`, then `fleetctl spacedock ls --json` locally and `fleetctl --fleet <sector> spacedock ls --json` for each other reachable compatible fleet (falling back to this fleet alone when `herdr-core` is not running). `mods/fleet-view/sidebar.js` groups repos by fleet with this fleet first, then each other fleet, and identifies each repo by `<fleet>:<name>` so same-named repositories across fleets do not collide. `mods/fleet-view/form.js` creates tasks (`fleetctl task add --root <path> --parent <ship> --title <title> ...`, initializing an empty plan via `fleetctl plan init` and a default Epic/Feature/Sprint when the repo has no plan yet) and agents (`fleetctl agent join <name> ...`) through the fleet that owns the chosen repo (passing `--fleet <sector>` for remote fleets). The check is `bun test test/spacedocks-screen.test.ts` and `herdr-app check mods/fleet-view` on macOS and on Windows.

## FleetView plan tree, task board and task panel

Plan task 79. The project's `Plan` tab (`mods/fleet-view/planview.js`) runs on the plan store through `fleetctl` only. `fleetctl plan ls` is an alias of `plan list`. The screen reads `fleetctl plan ls --json --root <repo>` (every item with status, priority, `after` dependencies and level) and `fleetctl plan export` (the plan's own `labels`), and `mods/fleet-view/planmodel.js`, which imports nothing from the GUI, turns them into the model: the tree of Epics, Features and Sprints (their tasks and work items open below), the counts of tasks and tasks done at every level, and the board columns (backlog, todo, doing, review, blocked, done, ordered by priority then task number, a task waiting on an unfinished `after` shown as such). The level names are the plan's labels (`Planet`, `Space Station`, `Ship`, `Task`, `Target` in this plan), never fixed strings; a level with no label keeps the default name. Selecting an epic, Feature or Sprint limits the board to the tasks under it.

The task panel opens on a task and has four tabs, each one `fleetctl` or `git` call as an argument list: Chat (`inbox send <task> <text>`), Diff (`berth ls --json` for the task's isolated copy, then `git -C <folder> diff --stat --patch HEAD`), Terminal (`agent ls --json`, the terminal working in that folder) and Merge (`ship merge <task>`, armed by a first click and run by a second).

The check is `bun test test/plan-view.test.ts`, the same in PowerShell and zsh: it imports a plan into a scratch repository, reads `plan ls --json` and `plan export` from the real command and asserts that the tree shows every item, that each epic, Feature and sprint carries the counts of the tasks below it and that the board holds each task once. `herdr-app check mods/fleet-view` loads the screen. The plan's own `plan-tree.json` is not in this repository; the test uses it when the file is at the repository root and otherwise the sample plan in `test/fixtures/plan-sample.json`. Not proven here: the screen drawn on Windows and on macOS (`herdr-app` was not run), and the task panel's calls against a live Agent.
## Fleet topology panel

Plan task 93. `fleetctl topology [--local] [--json]` prints every fleet (this machine's and one for each machine whose own fleetctl answers) as a tree: repos, each repo's launched Sprints, and each sprint's Captain or commanding Agent, its Agents and its Fighters with their Lieutenants, each with the status the core reports. Repos come from the fleet home registry (the same list as `fleetctl spacedock ls --json`), Sprints from `ship ls`, and agents from herdr-core's terminal list, placed by the `fleet.spacedock`, `fleet.ship` and `fleet.role` labels; an agent of a repo that belongs to no launched Sprint is listed as `loose`. A machine is asked with `fleetctl topology --local --json` through herdr-core's exec; a machine that is disconnected, does not answer or has an old or missing fleetctl is listed with `reachable: false` and the reason. Each fleet carries `counts` (repos, sprints, captains, agents, fighters). It only reads and never creates, signals or removes a terminal. The code is `src/topology.ts`.

The panel is the `topology` view of the `fleet-view` mod (`mods/fleet-view/topologyview.js`; the activity bar's "Fleet topology" entry or the palette command): a tree by fleet, repo and sprint with a status colour on each agent, a red mark and the reason on a fleet that cannot be reached, and a counts line under each fleet. Clicking an agent focuses its terminal (`pane.focus`). The check is `bun test test/topology.test.ts` and `herdr-app check mods/fleet-view`. The acceptance check, still to be run by hand with a fleet in each of two Machines, is a `herdr-app shot` on Windows and on macOS whose counts line equals the repo count of that fleet's `fleetctl spacedock ls --json`.
## Fixed bugs

Plan task 128. The screens (`mods/fleet-view/*.js`) now pass only options and verbs `fleetctl` accepts.

- **V1.** `hp()` in `mods/fleet-view/lib.js` translates the HyperView form of `task start|block|done|set`, `agent set|rm`, `secret share`, `say`, `usage` and `project set` through `toFleetctlCalls` before it runs `fleetctl`: `--p <slug>` becomes `--root <spacedock path>` (`--repo` for `usage`, the repo name for `spacedock set`, none for `agent set|rm`, whose roster is fleet-wide), `--as` becomes `--from` for `say` and is dropped elsewhere, `say <text> --to <agent>` becomes `say <agent> <text>`, `secret share` runs once per agent of the repo with `--with`, and `--reason`, `--note` and `--task`, which `fleetctl` does not have, are dropped. A repo that is not in the registry is an error result instead of a command run in the wrong folder.
- **V2.** The status menus (`actions.js`, `taskpanel.js`) call `task set <id> --status <column>` for every column.
- **V11.** `agentPrompt` in `lib.js` names real commands (`fleetctl task list`, `fleetctl mailbox inbox <name>`, `fleetctl agent list`, `fleetctl report`), as do the chat nudges, the pause message and the resume message. `startAgent` still launches `claude` or `codex` in the repo folder rather than through `fleetctl dispatch`, so a started agent still has no isolated copy; that is not changed here, and the live check with a real agent is still to be done.

The check is `bun test test/fleet-view-fleetctl-options.test.ts`, which runs the real `fleetctl` against a throwaway repository.
## Fixed bugs

- FleetView events (plan task 130, V6 and V7): the Chat, Mailbox, Dashboard activity and Search screens read HyperView-shaped event records and only for a local repo. Both reproduced on current main and are fixed (see FleetView screen helpers).
## FleetView plan fields

Plan task 131. `loadProject` in `mods/fleet-view/lib.js` reads `fleetctl ship ls`, `berth ls`, `hold list` and `plan health` (all `--json`, for the repo's repository) next to `plan list`, and `buildPlanView` derives what the screens read: each task's `epic` (its ancestor Epic), `progress` (100 when done; for an epic, Feature or Sprint the share of done Tasks beneath it), `blocked_reason` (an open hold's question, else the unmet `after` of a blocked task), and `worktree` (`branch`, `path`, `state`, `head`) and `agent` from the agent's isolated copy. A repo also carries `spaceStations` (readiness and a `blocked` flag), `ships` (launched, branch, commanding officer, readiness, gate, drift, open holds and `landing`: `in-flight`, `waiting-for-landing` or `landed`), `holds` and `health`. The check is `bun test test/fleet-view-plan.test.ts`, the same on macOS and on Windows.

### Fixed bugs

- V8 (task rows lacked `epic`, `agent`, `worktree`, `progress`, `blocked_reason`): fixed as above. `created`, `started`, `completed`, `lease`, `links` and `evidence` have no source in the plan, isolated copies, Sprint records or ledger, so they stay unset and the screens hide those rows (the supervisor's lease expiry stays inert). `fleetctl task show --json` is not added.
- V9 (Features and Sprints dropped from the screens): fixed as above; the app-side rendering of the new `spaceStations` and `ships` lists still needs a live look.
## Fixed bugs

- **V10 (plan task 132): FleetView read HyperView's `~/.herdr` layout.** `mods/fleet-view/lib.js` now takes machines from `fleetctl sector ls --json`, secrets from `fleetctl secret list --json` (`shared_with` is shown as the agents a secret is shared with), and locks, secret uses and the screens' own files (clipboard, mailbox state, teams, daily report, editor state, and per repo: activity cache, nudges, handoff notes, status under `screen/projects/<slug>/`) from the fleet home that `fleetctl fleet home --json` names (platform default until it answers). The data watch follows the fleet home. The Activity screen matches session logs by the repo's own folder. The text that said data lives in `~/.herdr` or that deleted projects go to `~/.herdr/trash` is gone. The check is `bun test test/fleet-view-data.test.ts`. A live look at the screens on Windows is still to do, as the owner's own `~/.herdr` may hold HyperView data.

## Fixed bugs

- B9: `run|api|git --secret` masked each output chunk alone, so a value split across two chunks leaked; `StreamMasker` in `src/secret-run.ts` holds back a tail that could start a value.
- B10: `run --secret -- <path>.cmd` threw `spawn EINVAL`; the program is now resolved and started through `programInvocation` (cmd.exe for a `.cmd` or `.bat`), and a failure to start is reported with exit 127.
- B11: `secret set` with a value over 2560 bytes crashed on Windows; it now refuses with a clean message, and any other refusal from the OS store is reported the same way.
- B16: `route harden` now removes inherited permissions from the secrets file with `icacls /inheritance:r` and grants only the current user on Windows (mode 0600 elsewhere). Not run on Windows here; the argument list is tested against a fake.

## Fixed bugs

- `pr verify` with no `verify.check` no longer runs `bun install && bun run check` (which could write a lockfile above the fleet home); the pass is skipped with "the charter has no verify.check".
- `pr create` names a local path remote (including a Windows drive path such as `C:/...`) as "a local path, not a forge host" instead of reading the drive letter as a host.

## Fixed bugs

- B17 (plan task 136): a registered repo whose folder was deleted or moved could never leave the registry. `decommission <path|name>` and `spacedock rm <name|path>` now remove the entry and its mirror folder (`bun test test/spacedock-registry.test.ts`).
- B18 (plan task 136): two repos with the same folder name were indistinguishable and `spacedock show|set` (and `source --spacedock`) silently took the first. A name matching several is now an error naming each path, and a repo can be addressed by its path (`spacedock set <path> --name <new>` makes the names unique).

## Blocked alerts

Plan task 94. `src/alerts.ts` raises a notification and a sound, and on macOS the dock badge, when an agent reports `blocked` or a decision opens (`needs-decision`). The running `fleetctl watch` hands each ledger record it handles to `handleRecord`; a `working`, `done`, `failed`, `paused` or `resolved` report raises nothing. Each record raises its alert once: its id is saved in `<fleet home>/watcher/alerts.json` before the notification is sent, so a watcher restart never repeats one. The same file keeps the open alerts; their count is the dock badge, and a `resolved` report with the same key, or a later report from the same Agent that is not blocked, closes one.

- **macOS.** `osascript` shows the notification with the `Glass` sound, then sets the dock tile badge through JXA (`NSApplication.dockTile.badgeLabel`). A command-line process has no dock icon of its own, so the badge is best effort and is cleared with an empty label when the count reaches zero.
- **Windows.** One `powershell` toast (the sound is `SystemSounds.Exclamation`). Linux raises nothing.
- Set `FLEETCTL_NO_ALERTS` in the watcher's environment to turn alerts off.

The check is `bun test test/alerts.test.ts` (the same in PowerShell and zsh): the commands for each platform as data, one alert per record, the badge count, and a real watcher given a blocked report that raises exactly one alert within 5 seconds, using a recording runner so nothing appears on screen. Seeing the real notification on Windows and on macOS needs a person at each machine: run `fleetctl watch --background`, then `fleetctl report blocked "test"` from an isolated copy.
## Pull request list and review screens

Plan task 97. `fleetctl pr list [--json] [--root <path>]` (`src/pr-list.ts`) lists a repo's open pull requests (tasks and Sprints with a stored `pr` that are not done): the item, title, URL, branch, head commit, whether the owner approved it, and `verification` for `windows` and `macos`, the latest `pr.verify` result from the ledger for the head commit (`pass`, `fail`, `not-run`, or `none` when nothing is recorded). Nothing is read from GitHub. The FleetView "Pull requests" tab (`mods/fleet-view/prs.js`, data helpers in `prdata.js`) reads `--json` and shows both machines' results on each row where the old screens showed GitHub's check state; a row opens the single pull request screen. Links open with `explorer.exe`, `open` or `xdg-open` chosen from the running platform (`openArgv`), not the macOS-only `open`. The Nightdrive pull request mods (`~/.config/herdr-app/mods/nightdrive-*`) are not on this machine and their licence is unstated, so the screens are built on the existing fleet-view review screen rather than copied. The check is `bun test test/pr-list.test.ts test/fleet-view-prs.test.ts` on Windows and on macOS; by hand, `fleetctl pr list --json` in a scratch repo after `fleetctl pr verify --task <id>`.

## FleetView forms (task 138)

Fixed bugs:

- Source add and edit send `--vm` only when a VM path is typed and never send `--deployed`, which `fleetctl source` does not have (the "deployed" mark on a VM line is dropped, its path kept).
- Commissioning a repo selects the new one: the typed path is compared with the registered path after normalising separators, dot segments, trailing slashes and drive-letter case, and otherwise the repo that was not in the registry before is chosen.
- Renaming a repo moves the open page, the shared selection and the task panel to the new slug.

`test/fleet-view-forms.test.ts` covers all three.
## Fixed bugs

- B20 (plan task 142): `ship signoff` and `ship land` on a sprint that is not launched threw an unhandled `TypeError` because `src/ship-land.ts` cast `readBridgeLog(...)` to `BridgeLog`; both now check for a missing bridge log and report `fleetctl ship: Ship <id> is not launched` with exit 1 (`bun test test/ship-land.test.ts`).
- B21 (plan task 142): an uncreatable `[berth] location` (such as an unmapped Windows drive or a path under a file) crashed `berth` commands with an uncaught filesystem error in `berthRoot`; `src/berth.ts` now turns that failure into a `BerthError` (`fleetctl berth: cannot make the berth folder <dir>: ...`, exit 1), and `fleetctl charter check` warns when the drive does not exist or an ancestor is not a directory (`bun test test/berth.test.ts test/charter.test.ts`).
## Fixed bugs

- B22 (plan task 143): commands that write the ledger, mailbox or memory index created `.fleet/` in a repository that was never commissioned (or was decommissioned), leaving an untracked folder. They now refuse with "is not commissioned (no .fleet/); run fleetctl commission first" (`requireCommissioned` in `src/ledger.ts`; `bun test test/ledger.test.ts`).
- B23 (plan task 143): `dev zero-token` passed with 0 turns before and after when no Supervisor transcript existed (a mistyped `--cwd` or `--home`). It now prints `FAIL zero-token: no First Mate transcript found at <folder>` and exits 1.
- B25 (plan task 143): `memory designate --bogus` stored the option as the machine. A word starting with `-` is now refused as an unknown option. A name not on the machine list is still accepted: the list needs a running core, which `designate` does not need.
- B24 (plan task 143): not changed. The inconsistent error wording is cosmetic and spread over many commands; it is left for its own task.
## Supervisor timers in the watcher

Plan task 80 (`src/supervisor.ts`, wired into `src/watcher.ts`). Automatic restart, idle-agent nudging, dependency-unblocked nudging, quiet-working stuck checks, expired claim-lease checks, owner task-change nudge flushes and mailbox/chat nudges run in `fleetctl watch` instead of on FleetView screen timers, so they keep working with the Herdr window closed on Windows and on macOS.

- **Thresholds.** Main supervisor pass every 30 s (8 s initial delay): at most 3 auto-restarts in 15 min (then paused with a wake), provider limits guard at `< 10%` (warned once per 30 min), unanswered human messages fresh within 30 min, idle ready/assigned work nudge after 2 min (repeated at most once per 10 min on change), quiet-working stuck check after 20 min (escalated 15 min later), last 40 terminal lines cached under `<fleet home>/watcher/handoff/`. Owner task-change nudges poll every 2.5 s and flush entries older than 5 s. Chat/mailbox nudges poll every 3 s with a 20 s per-agent throttle.
- **Display-only screens and CLI.** `mods/fleet-view/main.js`, `mods/fleet-view/supervisor.js` and `mods/fleet-view/chat.js` run no restart or nudge timers; the screens read `fleetctl watch supervisor --json` (state in `<fleet home>/watcher/supervisor-state.json`) to display what the watcher did, and manual Stop / Start buttons call `fleetctl watch manual-stop <spacedock/agent>` and `fleetctl watch reset-restarts <spacedock/agent>`.
- **Check.** `bun test --timeout 120000 test/supervisor.test.ts` (the same in PowerShell and zsh): unit tests cover every rule and threshold with a scripted core and clock, assert no supervisor/nudge timers remain in the screens, and run a real watcher and fake harness in a private herdr-core (with no Herdr window open; skipped where there is no `hc`) proving an idle agent with an assigned task still receives a nudge. Running on Windows is left to the Windows Machine (`bun run verify:sectors`).
## Tactical board

Plan task 109 (`src/tactical-board.ts`, `src/board-cli.ts`, `mods/fleet-view/boardview.js`). `fleetctl board [--json] [--root <path>]` prints each epic with its Features and Sprints, using the plan's own level names. Readiness, gate state (`windows`, `macos`) and drift come from the Vice Admiral monitors (`computeHealth`); a sprint's velocity is the number of its Tasks that the plan store says are done and that have a `done` report in the ledger in the last 7 days, divided by 7 (`velocity.perDay`, with `done`, `total` and `recent`); a work item is `done` when the plan store says so, `locked` while a terminal labelled `fleet.target=<id>` reports `working` (`holders` names the terminals), and `open` otherwise. `fleetctl plan health --json` now also carries `targets: {total, done}`, and the board's `counts.readyStations` and `counts.doneTargets` are computed from the same health pass, so they equal it. The command reads the terminals from the running core and starts none; with no core every work item that is not done shows as open. The FleetView `Board` project tab (Alt+7) draws `fleetctl board --json` and refreshes every five seconds.

Check: `bun test --timeout 120000 test/tactical-board.test.ts` (the same in PowerShell and zsh) builds a sample plan in a throwaway repository, compares the board's counts with `fleetctl plan health --json`, and shows a work item held by a working Fighter (a fake core) as locked. `herdr-app check mods/fleet-view` loads the mod. The `herdr-app shot` of the Board tab is taken on macOS by `fleetctl dev gate 5 --shot <folder>` (the phase 5 gate below), in a window with a Herdr home of its own, never the machine's live window; on Windows it has not been taken.
## Fixed bugs

- FleetView called commands fleetctl does not have (`lock`, `unlock`, `vm ...`, `project attach|detach|docs|rm`, `worktree merge|prune|diff`, `mr ...`, `task note|assign|release|handoff|rm`, `nudges flush`, `limits`, `maintain`, `install`; see `docs/verb-map.md`). The screens' engine call (`hp()` in `mods/fleet-view/lib.js`) now answers these with "not available in fleetctl yet" without running fleetctl, and the Lock, Unlock, Delete machine, Install SSH key, Merge, Prune worktree and Delete task controls are hidden (`engineHas`). Archive no longer stops on the missing worktree prune. The other controls stay visible and fail with that message until their commands exist.
- An unknown fleetctl command printed its usage on stdout, so the screens showed only "exit code 1". It now goes to stderr (no arguments still prints it on stdout), and the screens name the command that failed.
- `fleetctl hp project rm` with no repo named decommissioned the current folder. It now refuses; `--p <name>` or a path names the repo and hp's `--confirm` is dropped.

## Fixed bugs

Plan task 134. The three bugs below were found on Windows; each has a test in `test/windows-files.test.ts`, except B14, whose check is the temporary folder after a run.

- B12, JSON with a byte order mark: `plan import`, plan reads, `memory hooks install --file` and `screen activity` / `screen write-tree` now drop a leading BOM (`stripBom` in `src/paths.ts`) before `JSON.parse`, as the charter and ssh config readers already did.
- B13, Windows device names: `isReservedWindowsName` (`src/paths.ts`) refuses `CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9` and `LPT1`-`LPT9` with or without an extension, and names ending in a dot or a space. `checkTaskName` (tasks, inbox, mailbox, approvals, sprints), the secret, agent and kind name checks and `screen write-tree` use it. The rule applies on Windows only; macOS and Linux accept those names, and the tests pass the platform to check the rule everywhere.
- B14, leftover temporary folders: the cause was `process.env.FLEET_HOME` still naming a test file's removed temporary folder, so code a later file ran re-created `fleet-home` there. `test/preload.ts` (named in `bunfig.toml`) notes each value given to `FLEET_HOME` and removes those folders at the end of the run. The `fleetctl-*` folders no longer remain on macOS after a full run. Two test files still leave their own folders (`fc-hash-*` and `fc-reports-*`); they are not fleet-home leaks and are left for a later task.

## Fixed bugs

Plan task 137 (found on Windows on 20 Nov), all reproduced on current main before the fix and covered by `test/fleet-view-fleetwide.test.ts`:

- V12: the per-agent token usage never loaded. The screen ran `fleetctl usage --p <slug>` (an option `usage` does not have) and expected `{agents:{<name>:...}}`, but `usage --json` returns days with per-provider totals. It now runs `usage --json --repo <spacedock folder>` and sums the provider totals; an agent gets its provider's totals only when it is the one agent of that provider in the fleet, because the logs do not say which agent wrote what.
- V13: the status bar's local disk figure was the disk of the folder the app was started in. `stats` is now given `--path` with the home folder.
- V14: agents are fleet-wide (one registry in the fleet home) but were counted once per repo in the dashboard's "of N agents" and the sidebar's agent list; both now count each agent once per fleet. Adding an agent whose name is already in the fleet now says so (every repo of that fleet already has it) instead of repeating `already joined`. `agent join` takes no repo, so the repo choice in the form picks the fleet.

## Fixed bugs

Plan task 139, found on Windows on 20 Nov and fixed in `mods/fleet-view/`; the checks are in `test/fleet-view-t139.test.ts`.

- **V18, Activity found no session logs.** The Activity screen sent `~/.herdr/projects/<slug>` as each project's `dir`, a folder no agent works in. It now sends the repo's own `path` (`sessionProjects` in `activity.js`); the helper matches the Claude folders and Codex working folders of that path and of the isolated copies under `.fleet/spacedock`, so Activity, the "working now" lines and per-agent usage fill again. A repo with no folder is skipped.
- **V19, Windows-only code in the mod.** `lib.js` has `hostOs()` (from the home folder's shape) and `openPath()`, which opens a folder or link with `explorer.exe`, `open` or `xdg-open`; the task panel's "Open folder" and the secret wizard's "Open docs" use it. The Editor tab finds tools with `which` (plus the Homebrew folders) off Windows, listens on `/tmp/fv-nvim-<name>.sock` instead of a named pipe (`nvimListenAddress`), removes a stale socket first, and installs with `brew` on macOS (`installCommand`); `where.exe`, `cmd.exe` and `winget` run only on Windows. The local-folder placeholder follows the system. Not proven here: the Editor tab drawn and run on macOS (needs a live check in the app). The unused `hp.ps1` (V23) is not part of this task.
- **V20, the machine list hid unreachable machines.** `fleetctl fleet ls --json` returns `unreachable` with a reason for each machine it could not reach; `parseFleetListing` in `lib.js` now keeps them (also entries with `reachable: false`) and the sidebar shows `"machine X unreachable: reason"` in place of the missing machine.

## Fixed bugs

Plan task 140. `mods/fleet-view/counts.js` (no GUI import, tested by `test/fleet-view-counts.test.ts`) holds the one function per count and the task id helpers; every screen calls it.

- V21, counts that disagreed between screens: open tasks (Epics counted on their own, never as tasks), "Needs you" (open mailbox items, the same rule as the badge; a live agent waiting in its terminal stays a row but is not counted), blocked and in review (mailbox tasks that are not snoozed or done) and agents (each fleet-wide agent once, not once per repo). The sidebar, project overview, task search note and dashboard now use them. Reproduced on current main; the snoozed item in "Needs you" already followed the mailbox rule and only the blocked/review tile was wrong.
- V22, dotted task ids: sort comparators and the task search compare ids as strings (numeric parts in order) or by `ref`, and list rows show `ref` as the short number. Reproduced on current main.
- V23, HyperView leftovers: `mods/fleet-view/hp.ps1`, `ensureInstalled()` and its `fleetctl install` call, the "Reinstall" button, and the text about `~/.herdr/trash`, `hp.ps1` and the Windows Credential Manager are removed or re-pointed; `src/verb-map.ts` no longer reads the engine script. Reproduced on current main.

## FleetView sending, secrets and supervisor commands

Plan task 141. Every FleetView "send" (chat, mailbox, dashboard, task panel, review note, pause/resume, ghost resume) goes through `say(slug, to, text, task)` in `mods/fleet-view/lib.js`, which runs `fleetctl [--fleet <f>] say <to> <text> --from <human> [--thread <task>] --root <spacedock path>` (`to` is `all` when nobody is named). The Tokens wizard saves with `secret set <name> - --kind <kind>`, and the screens pass a secret or machine password as the `input` argument of `hp(...)`, which becomes the child's standard input (`exec`'s `stdin` option) and is never an argument. What the supervisor types into an agent's terminal is built in `mods/fleet-view/nudgetext.js` and names only `fleetctl task show|list|start|add`, `fleetctl report` and `fleetctl say`.

Fixed bugs:

- V24: send used `say <text> --to ...`; now the shape above.
- V25: secret save used unknown options and `--value`; now standard input. The wizard's provider, type, host, user, fields, scopes, expiry and notes are no longer sent, because `secret set` does not store them. The Herdr host must pass `stdin` through `exec`; where it does not, `secret set` receives an empty value and refuses. The `vm add|sudo|password` commands take their password the same way (they remain `hp` verbs, not `fleetctl` ones).
- V26: supervisor nudges told agents to run `hp ...` commands; now the `fleetctl` commands above. The live check in a running Herdr passed on macOS on 21 Nov (herdr-app 0.1.16, herdr-core 0.1.21): with the window open on a Herdr home of its own, a private core and a fleet home of its own, the real `fleetctl watch --background` nudged a stand-in Agent that sat idle on an assigned task after the 2 minute threshold (one `supervisor.nudge` record, shown by `fleetctl watch supervisor --json`), and a second stand-in that prints what it is sent received `Task <id> (<title>) is unblocked (all dependencies done). Run: fleetctl task show <id>` when its dependency was marked done and `New task for you: <id> (<title>). Run: fleetctl task show <id>` when its task became To Do. No nudge named `hp`; `fleetctl task show <id>`, `fleetctl report working <line>` and `fleetctl mailbox inbox <agent> --unread` each exit 0 in that repo; `herdr-app status` reported no error throughout. The stuck, restart and chat nudges were not waited for live (20 minutes and more); their text is covered by `test/supervisor.test.ts`. The supervisor's `nudges flush` and `task release` calls (V3) are unchanged.

The check is `bun test test/fleet-view-send.test.ts`, the same in PowerShell and zsh.

## Sign off and merge from the panel

Plan task 98. Extends pull request approval and the FleetView Pull requests panel (`src/forge.ts`, `src/pr-verify.ts`, `src/pr-list.ts`, `mods/fleet-view/prdata.js`, `mods/fleet-view/prs.js`):

- **Approve through the forge review interface.** `approvePullRequest` (`src/forge.ts`) submits an approving review through `gh pr review <url> --approve` (with optional `--body` sent on stdin via `--body-file -` so line breaks survive Windows `.cmd` shims, and refusing unsupported forges). `fleetctl pr approve (--task <id> | --ship <id>) [--body <text>] [--root <path>]` runs the forge review first and appends `pr.approve` (`actor: "fleet-admiral"`) only after it succeeds.
- **Commanding officer sign-off.** `fleetctl pr list --json` now includes `merged` (true once `pr.merge` is recorded) and `signoff` (`ship`, `officer` of `captain` or `commander`, optional `task`, `signed_off`, `line`, `actor`, `ts`), read from the sprint's bridge log and its latest non-`resolved` `ship.status` record (`fleetctl ship report done`). The FleetView single pull request panel (`mods/fleet-view/prs.js`) displays `Ship sign-off` beside `Fleet Admiral` approval.
- **Two-step merge.** The panel keeps merge as a two-step action (`clickMergePr` / `cancelMergePr` in `mods/fleet-view/prdata.js`): the first click arms confirmation ("Confirm merge" with a Cancel control and a 5 s disarm timer) without calling `fleetctl`; the second click runs `fleetctl pr merge`, which calls `gh pr merge` with `--match-head-commit` and appends `pr.merge`.

The check is `bun test test/pr-verify.test.ts test/pr-list.test.ts test/fleet-view-prs.test.ts` (and `herdr-app check mods/fleet-view`), the same in PowerShell and zsh: it runs real `fleetctl` commands through the panel helpers against throwaway repositories and a stateful fake `gh`, verifying that approving and confirming merge changes the fake GitHub pull request state from `OPEN` to `MERGED` with an `APPROVED` review and writes two ledger records (`pr.approve` and `pr.merge`). **Not covered here:** a live scratch pull request on GitHub and running the check on Windows (left for the cross-machine check and the Windows Machine).

## Verification results on sprint rows

Plan task 99. Each task (and sprint) in `.fleet/ledger/plan.json` carries an optional `verification` object (`head`, `windows`, `macos`, `updated_at`) holding the latest result per machine (`pass`, `fail`, `not-run`, `running`) synced from the watcher's `pr.verify` ledger records (`syncTaskVerifications` in `src/pr-verify.ts`, called when `verifyItem` starts and finishes a check and when `fleetctl watch` handles `pr.verify` records). Nothing is read from GitHub. `fleetctl topology [--local] [--json]` rolls each sprint's tasks' verification results onto `ship.verification` (`mark`: `pass`, `running` or `failed`; `windows`, `macos`, and per-task `tasks`), and the FleetView topology panel (`mods/fleet-view/topologyview.js`) shows the `pass`, `running` or `failed` mark and both machines' results on the sprint's row. The check is `bun test test/ship-verification.test.ts`, the same in PowerShell and zsh (runs against a scratch repository and scratch pull request; no GitHub call). Running it on Windows is left to the Windows Machine.
## Moving StarFleet Command to another machine

Plan task 118, decision D17 (`src/migrate.ts`). `fleetctl migrate starfleet-command --to <sector>` moves the service (OmniRoute) from the machine that runs it to another, with nothing lost and the old copy kept until told otherwise.

- `--dry-run` prints each step and changes nothing (it only reads: the program, version, free disk and secrets on both ends). It exits 1 when a check would refuse. The move is refused when the destination lacks the `omniroute` program, has an older version than the source's, has less free disk than the data folder plus 10% and 16 MiB, or cannot be reached; also when the source's access checks are off or `API_KEY_SECRET` is nowhere to be found.
- The steps: hold the Sprints of every fleet that routes through the service (`ship.held`, as when the route is down); stop the service; copy its data folder (`~/.omniroute`, or `DATA_DIR`) through herdr-core in 512 KiB chunks into a staging folder next to the destination's data folder; read `API_KEY_SECRET` and, when set, `STORAGE_ENCRYPTION_KEY` from the source's secret store (else its `.env`) and put them in the destination's secret store and `.env`; compare every file's SHA-256, one checksum over all of them and the row count of every table of every SQLite file, and stop and put everything back if anything differs; put the staged folder in place (a folder already there is set aside as `<data>.pre-migrate-<time>`, never deleted); start the service with its access checks on (it will not start unless all four are on in the folder's `.env`); set the StarFleet Command setting of every fleet that used it (`starfleet_command_sector`, an ssh forward for a fleet in another machine, its own loopback for the destination's fleet) and name any fleet that could not be reached; resume the Sprints.
- Each machine does its own part: `fleetctl migrate agent <op>` is run on it through herdr-core's exec (this machine's own machine runs the same code in-process). Secret values go on standard input and output only, never in an argument, a ledger record or a settings file. The agent step names are internal.
- The source's data folder is left untouched and its service stopped. `fleetctl migrate --undo` stops the new one, starts the source, puts every fleet's earlier setting back and resumes the Sprints; what the new service recorded since the move is not carried back, and the new copy stays where it is. `--finish` asks (`--yes` answers for it) and removes the source's data folder; after it `--undo` no longer works. The state is `migrate.json` in the fleet home of the machine that ran the move.
- `fleetctl migrate starfleet-command --copy --to <sector>` sets up a second StarFleet Command from the first for a fleet that is to have its own: the source is stopped only for the copy, then started again, both run, and only the destination's fleet is set to use its own. It holds no Sprints and has no undo.
- The moving of Memory Alpha is a separate task and is not part of this command.

The check is `bun test test/migrate.test.ts`, the same in PowerShell and zsh: two stand-in Machines with their own fleet homes, data folders, secret stores and a fake service on a local port. It runs a move from the first to the second, `--undo`, a move there and a move back, `--finish`, `--copy`, a refused destination (no program, older version, too little disk, unreachable), a fleet that cannot be reached, a copy damaged on the way, and the same steps sent as exec of another machine's own fleetctl through a fake core. Sample data is a SQLite file (keys, combos, spend rows), a large binary file and a hardened `.env`. After a move each fleet's `route status --json` names the new Machine, the keys, combos and spend rows are equal, and the held sample Sprint has a `ship.resumed` record. Not proven here, and for the cross-machine check: a real OmniRoute's data folder and version output, the ssh forward between a Windows and a macOS machine, and `fleetctl` installed on both ends. The program's version comes from `omniroute --version` (the first `x.y.z` it prints).
## Spend and usage panel

Plan task 95 (`src/spend-panel.ts`, `mods/fleet-view/spendview.js`). The Spend and usage view (palette command "Spend and usage", view kind `spend`) shows StarFleet Command spend for one day by repo, Sprint, rank and task, each sprint's shield, and Claude Code and Codex usage from the session logs beside it, using the existing chart parts (`ring`, the dash cards and chips).

- `fleetctl spend panel [--date YYYY-MM-DD] [--repo <path>] [--url <address>] [--sector <name>] [--json]` prints the panel's data: `day` (UTC, default today), `total`, `by.spacedock|ship|rank|task`, `ships` (shields) and `agents`. It reads the day's usage once and uses the same functions as `fleetctl spend`, so `total` equals the `total` of `fleetctl spend --period today --json` for the same day.
- **The three states the page tells apart (plan task 160).** The service down, the read not authorised (a 401 or 403), and no spend yet (an answer with zero requests, the total card says `No spend yet today`). A failed read exits 1, prints one error line (the same words `fleetctl spend` says) and, with `--json`, answers on stdout `{"status": "down" | "unauthorised", "day", "message", "error": {"kind", "message"}}`. The Spend view renders the failed read under the heading of its case (`spendCase` in `spendview.js` reads the wording `src/spend.ts` owns) and shows an empty day without an error banner.
- **Outside the gateway.** The session logs record tokens, not the route. For each agent the panel compares its input and output tokens in the logs for the day with what StarFleet Command served for a Claude (`claude`, `anthropic`) or Codex (`codex`, `openai`, `gpt`) model; a surplus is shown as `outside_tokens` and marks the agent `outside_gateway`. It is an estimate: the log day is the same date string as the UTC day, and log tokens that came from a cached or retried reply can show a small surplus.
- **Check.** `bun test test/spend-panel.test.ts`, the same in PowerShell and zsh: a fake StarFleet Command, a scratch repo with one sprint and shield, and fake session logs under a temporary home; it asserts the panel total equals `fleetctl spend --period today --json`, the four groupings each add up to it, the shield, and the outside-gateway mark. Not proven here: the drawn view in the running app (there is no GPUI host in the test; the file parses and is wired into the view switch), the real service's usage endpoint, and a run on the Windows Machine.

### This month and since the first record (P8.SS1.SH1.T47)

`src/spend-history.ts`. The money strip (home Dashboard, every Overview, All machines, the Spend page) shows Spent today, this week, this month and `Since <first record>`; the LCARS status line ends `… · $Z THIS MONTH · ~$W SINCE <MON YYYY>`. The long-range tile always names the day it starts from and says `estimate`, so it never passes for an all-time figure.

- `fleetctl spend --period month [--json]` is the calendar month to date (UTC). When StarFleet Command cannot be read (down or not authorised) it answers, exit 0, with the session-log estimate for the local month (`source: "session-logs"`, `estimate: true`, `gateway_error`), the number the screens show then. `fleetctl spend panel` carries `month` beside `week`.
- `fleetctl spend --period history [--refresh] [--json]` is the estimate since the first record: `since`, `until`, `total` (`tokens`, `cost_usd`), `estimate: true`, `sources[]` (each with `id`, `label`, `since`, `until`, `tokens`, `cost_usd`, `method`, `how`, `priced`, `counted`), `palace`, `palace_read_at`. Sources: this machine's Claude Code and Codex session logs (as Spent today), plus each AI wing of MemPalace (`HISTORY_WINGS`), read only from its Chroma database (`chroma.sqlite3` under MemPalace's `palace_path`) with `bun:sqlite`.
- **Per wing.** Where the files a wing was filed from are Claude Code logs (`claude_code`, `claude_code_2026q1`, `claude_cowork`), their token counts are used; a log under this machine's `~/.claude/projects`, or whose session id is there, is already counted and is skipped; another machine's live logs reached over the network (`\\host\...\.claude\projects`) are left to that machine's fleet. Text-only wings: characters ÷ 4 for tokens, lines marked `> ` (the person) priced as input and the rest as output, at the list price of the model the file's header names, else the wing's default; context sent again each turn is not in the text, so these are floors. Subscription services are priced at API list price and say so (`priced`); LM Studio, Jan and Open WebUI (local) and Pi (a free model) cost $0. Days come from each file's header (`Started:`), its name (`YYYY-MM-DD_…`) or the dates inside it.
- **Computed once.** The MemPalace part is kept in `<fleet home>/spend-history.json` and read again only with `--refresh` or after 7 days; the screens read `fleetctl spend --period history --json` at most every 10 minutes (`HISTORY_TTL`) and never search MemPalace. `FLEETCTL_NO_PALACE=1` (set by the test preload) leaves MemPalace out.
- **Check.** `bun test test/spend-history.test.ts` (a stand-in Chroma database in a temporary folder), `test/spend-panel.test.ts` (the month equals `fleetctl spend --period month`), `test/fleet-view-money.test.ts` and `test/fleet-view-t152.test.ts`.
## Installer for the layout and mods

Plan task 100 (`src/install.ts`). `fleetctl install ui [--ui-dir <dir>] [--home <dir>] [--force] [--json]` copies the packaged `layouts/`, `mods/` and `themes/` into the Herdr home (`--home`, else `HERDR_APP_HOME`, else `~/.config/herdr-app`), merges each installed mod's `keys.json` into the home's `keys.json`, and runs `herdr-app check` on each installed mod.

- **Package location.** `--ui-dir` (or `FLEETCTL_UI_DIR`) wins; otherwise the repository root when running from `src/`, otherwise the folder beside the compiled executable (`bun run release` copies `layouts/`, `mods/` and `themes/` into `dist/` beside the binaries).
- **Upgrades, not overwrites.** A taken entry that already holds the package's content is reported `up to date`. FleetCommand's own older copy is `upgraded` in place, writing only the files whose bytes differ and removing files the package no longer has (a mod folder's `fleetctl.json` and the app's dot folders such as `.gen` stay). An entry counts as FleetCommand's own when it is the mod folder holding the `fleetctl.json` only this command writes, or when its digest still matches what an earlier install recorded in the home's `fleetcommand-ui.json`. Anything else under a taken name (another mod's themes of the same name, a layout edited by hand) is refused and left untouched unless `--force` is passed. Keys missing from `keys.json` are added, matching bindings are left alone, and conflicting bindings prompt before replacing (defaulting to keep when non-interactive, or replacing with `--force`).
- **Mod check.** `herdr-app` is resolved from `HERDR_APP_PATH`, then `PATH`, then the platform's install locations (`%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe` and `~/.local/bin/herdr-app.exe` on Windows; `~/.local/bin/herdr-app`, `~/Applications/Herdr.app/Contents/MacOS/Herdr`, `/Applications/Herdr.app/Contents/MacOS/Herdr` and `/Applications/herdr-app.app/Contents/MacOS/herdr-app` on macOS). When a mod is to be installed or replaced and `herdr-app` is missing, the command exits 1 without modifying the Herdr home.

The check is `bun test --timeout 120000 test/install-ui.test.ts` (the same in PowerShell and zsh): it verifies copying, refusal on taken names, key merging and prompting, `--force`, `--json`, binary-adjacent packaging, cross-platform path resolution, and — where both `herdr-app` and `hc` are installed — a live clean Herdr home in a private core where `fleetctl install ui` is followed by switching to `fleet-view` and checking `herdr-app status` for zero errors.

### One-command upgrade

Plan task 153 (`src/upgrade.ts`, `scripts/upgrade.ts`). `fleetctl upgrade [--to <path>] [--home <dir>] [--ui-dir <dir>]`, run from a new compiled build, places that binary over the `fleetctl` the installed mod runs (its `fleetctl.json`) and the `fleetctl` on `PATH` (each once, never itself; `--to` names the place instead). On Windows the old binary is renamed to `<name>.old` first, because a running program cannot be overwritten. It then runs `install ui` from the package beside the build with the installed path recorded for the screens, and reads the installed program's `--version`. From a source checkout it upgrades the UI only and the screens run that checkout. `bun run upgrade` compiles this system's release build into `dist/`, copies the UI package beside it and runs its `upgrade`. The check is `bun test --timeout 120000 test/upgrade.test.ts`.

## Decisions in the sidebar

Plan task 96. The activity bar's Decisions item (`mods/fleet-view/decisions.js`, palette command `decisions`) lists the open and answered decisions waiting on the owner from `fleetctl bearings --json`, by repo, alongside any uncovered blocked plan tasks ("From the plan"). It reads no firstmate-home or `~/.herdr` files: all data comes from `fleetctl`. Each repo group shows its waiting and decided counts, red/yellow alert state (published on `mp.decisions` for the activity bar badge and header), and filter chips. Each decision shows its prompt, blocking badge, recommendation with reasons, other options and a Decide button opening the decision dialog (`form.js`), which lets the owner pick an option (the recommended one first, marked) and/or type custom instructions and calls `saveDecision` -> `fleetctl answer <id> --root <spacedock> --option <number> [--words <text>]` (or `--words <text>` alone for a custom decision). Answered decisions remain listed with the words they were closed with.

Plan task 111. The Decisions icon in the activity bar shows the alert: yellow while a decision waits and an agent in that repo is still working, red once nothing there is working (the work is stopped on the decision), and no alert (plain icon, no count) after the answer. The count badge and tooltip say which. The test drives `build` with a working, then an idle Agent, and then answers. Seeing the icon needs a person: run `herdr-app shot` on Windows and on macOS with one open decision.

| Command | What it does |
| --- | --- |
| `fleetctl answer <id> [--option <text\|number>] [--words <words>] [--root <path>]` | Close a decision. An option alone records its text as the words; words alone are a custom decision (option `custom`); both are kept as given. Same rules as `hold answer` (an answered decision cannot be answered again), and the answer is filed in Memory Alpha the same way. |

`fleetctl bearings --json` also prints `answered`: by repo, the last 20 answered decisions (`id`, `prompt`, `option`, `words`, `at`), so a closed decision shows the words it was closed with.

The check is `bun test test/decisions.test.ts`, the same in PowerShell and zsh: a decision with three options shows its recommendation, reasons and the three options (recommended first) under its repo in the screen's data, `loadDecisions` and `saveDecision` drive the view's waiting counts, alert state and answers through `fleetctl bearings --json` and `fleetctl answer` without touching any firstmate home or `~/.herdr` file, and choosing an option or sending a custom answer closes it in `fleetctl bearings --json` with those words. The window itself is not driven by the test; open Decisions in `herdr-app` on Windows and on macOS to see the same.
## Moving Memory Alpha to another machine

Plan task 119, decisions D10 and D17 (`src/migrate-memory.ts`, wired into `src/migrate.ts`). `fleetctl migrate memory-alpha --to <sector>` moves the one Memory Alpha archive and hub from the designated Machine to another, building on the StarFleet Command migration steps and the resumable backup receiver (`src/memory-backup.ts`).

- `--dry-run` checks the destination (`mempalace` on PATH, version no older than the source's, free disk for the archive plus 10% and 16 MiB, reachable `fleetctl`) and the source (adopted archive exists), prints each step, and changes nothing. `--copy` is refused because Memory Alpha has one global archive and hub (use `fleetctl memory backup` for a backup copy).
- **The steps:** hold filing in every reachable fleet (`memory-filing-hold.json` in each fleet's `ledger/` folder, respected by `flushQueue` so `fileEntry` and the watcher queue entries on disk instead of hitting the hub); stop the hub on the source so nothing holds the archive; copy the archive folder (`palace/...`) and side files beside it (`side/config.json`, `side/knowledge_graph.sqlite3`) through herdr-core (`fleetctl migrate agent ma-...`) in 512 KiB chunks into `<destArchive>.migrate-incoming` using `receiveManifest`/`receiveChunk` from `src/memory-backup.ts` so a cut-short copy skips completed files and resumes partial files from the bytes already received; prune stale staging files and compare every file's SHA-256, SQLite table row counts and entry count (`chroma.sqlite3`) before going on (if anything differs, unstage, restart the source hub, release filing holds and switch nothing); promote the copy (setting aside any existing non-empty destination folder as `*.pre-migrate-<time>`) and set `palace_path` in the destination's `~/.mempalace/config.json` while keeping its other settings; transfer the bearer token (`memory-alpha-token`) over standard input/output only; verify the SQLite archive opens cleanly on the destination (rebuilding the index with `mempalace repair` if it does not); start the hub in the destination and check its entry count; switch every fleet's `memory_alpha_sector` and route to the new Machine (naming any fleet that could not be reached); release every fleet's filing hold and flush queued entries in order.
- **Undo, finish and keeping entries safe:** the source copy is left untouched and stopped. `fleetctl migrate --undo` holds filing, stops the destination hub, restores every switched fleet's previous Memory Alpha settings, starts the source hub again and flushes any queued entries. `fleetctl migrate --finish [--yes]` refuses unless a backup strictly newer than the move exists (checked on both destination settings and backup file `backup.json`, even with `--yes`), then asks before removing the source copy; after `--finish`, `--undo` no longer works. `mempalace sync` is **never** run after a move and a `sync_hold` is recorded in the destination settings until recorded source paths are checked with `fleetctl migrate memory-alpha --check-sources [--approve] [--json]`, because `mempalace sync` prunes entries whose source files have moved.
- **32 GiB move time:** each move measures transfer throughput and estimates how long a 32 GiB archive would take at that rate (`estimateTransfer`, `copy.estimate_32gb` in `--json`). At typical 1 Gbps LAN (~80 MiB/s) a 32 GiB archive takes ~7 minutes; over 100 Mbps or constrained SSH (~10 MiB/s) ~55 minutes, which is why the copy is resumable after a break.

The check is `bun test test/migrate-memory.test.ts`, the same in PowerShell and zsh: two stand-in Machines (`windows` and `macos`) with separate fleet homes, `.mempalace` folders, SQLite sample archives, secret stores and SQLite-backed fake hubs (`test/fixtures/fake-mempalace-hub.ts`). It covers cross-system archive open and `mempalace repair` fallback, 32 GiB transfer estimate, `--dry-run` and destination refusals, a move from Windows to macOS and a move back where entries are filed before and while each move runs (ending with `fleetctl memory status --json` naming the new Machine in both fleets, matching entry counts, and search finding both before- and during-move entries), `--undo`, `--finish` (refused without a backup newer than the move, confirmed when one exists), mid-file resumable copy after a break, damaged-copy rollback, unreachable fleet reporting, `--check-sources` sync guard, and remote execution over `machine.exec` with no secret in argv. **Not proven here (for the live cross-machine check):** opening a real MemPalace 32 GiB ChromaDB HNSW index copied between the real Windows PC and macOS Mac Studio with `mempalace` installed on both ends, and measuring actual LAN throughput for the 32 GiB archive.

## Fleet selector

Plan task 120 (decision D17; `mods/fleet-view/fleetsel.js`, tested by `test/fleet-selector.test.ts`). A selector bar (this fleet first, then each other fleet from `fleetctl fleet ls --json` with a red mark and the reason on one that cannot be reached, then "All fleets") sits at the top of the topology, spend, decisions, board and pull request panels; the choice is `shared("mp.fleet")` (`local`, a fleet name or `all`; the default is `all`, what the explorer showed before) and also filters the explorer's repo list. Spend and decisions read `fleetctl [--fleet <f>] spend panel --json` and `bearings --json` for each fleet chosen: one fleet's document is shown as it is, and all fleets are added together (`mergeSpendPanels`) or kept as separate groups (`mergeBearings`, each group naming its fleet, so same-named repos of two fleets stay apart). The topology filters `fleetctl topology --json` by fleet. The board and pull request tabs belong to a repo and read and act through `--fleet <owner>`, so choosing a fleet limits which repos are offered. Answering a decision runs `fleetctl --fleet <owner> answer <id> --root <path> ...`, so it closes in the fleet that owns it. The check is `bun test test/fleet-selector.test.ts` (two faked fleets, the same on Windows and macOS). **Not done:** the `herdr-app shot` on Windows and on macOS with a real fleet in each of two Machines was not taken here; and clicking an agent of another fleet in the topology only says which fleet owns the terminal, since a terminal of another machine cannot be focused from this window.
## Bridge colour setting

Plan task 101, decision D11 (`src/colors.ts`, `themes/fleet-view-nightdrive.json`, `themes/lcars-colours.json`, `mods/fleet-view/bridgecolours.js`). Offers the Nightdrive and LCARS colour palettes as an optional setting for the tactical bridge, with no feature or panel depending on either.

- **Theme files.** `themes/fleet-view-nightdrive.json` and `themes/lcars-colours.json` provide complete Herdr theme definitions (terminal palette plus every UI colour role used by `fleet-view`). They are installed automatically alongside `hyper-view-dark.json` and `hyper-view-light.json` by `fleetctl install ui` and packaged beside release binaries by `bun run release`. Neither file name matches a layout file name, so Herdr's Settings offers both on `fleet-view`. Because `~/.config/herdr-app/mods/nightdrive-*` and `~/.config/herdr-app/layouts/lcars.json` are not present on this macOS machine and carry no confirmed upstream licence, both theme files are authored cleanly as standalone colour palettes with no copied mod code.
- **Colour setting.** Stored in `<fleet home>/settings.json` as `bridge_colors` (`"none"`, `"nightdrive"`, or `"lcars"`, default `"none"`). Switchable from the command line (`fleetctl colors [none|nightdrive|lcars] [--home <dir>] [--no-apply] [--json]`), from FleetView's Settings screen (`Bridge colours`), and from the Command Palette (`Bridge colours: None / Nightdrive / LCARS`, or `herdr-app do fleet-view.colors-nightdrive|colors-lcars|colors-none`). Switching sets the `fleet-view` layout root `theme` so Nightdrive and LCARS apply reliably in both light and dark OS appearance modes, and `"none"` restores the default `{ light: "hyper-view-light", dark: "hyper-view-dark" }` look; no panel branches on the colour setting.
- **Check.** `bun test --timeout 120000 test/colors.test.ts` (the same in PowerShell and zsh) validates both theme files, tests `fleetctl colors` and the FleetView colour helpers, verifies panel independence, and (where `herdr-app` and `hc` are installed) installs into an isolated `HERDR_APP_HOME` with a private `herdr-core`, switches the setting to `nightdrive`, `lcars` and `none`, takes a `herdr-app shot` for each and verifies the rendered PNG pixels match each palette with zero mod errors. Running the `herdr-app shot` acceptance check on Windows is left to the Windows Machine.
## Operator guide and FleetView recipe

Plan task 102. `docs/operator-guide.md` documents installing `fleetctl` and the FleetView UI (`fleetctl install ui`), commissioning a repository (`fleetctl commission`, `charter check`, `doctor`, `plan init`, `ship launch`, `dispatch`), daily use (`hq`, `watch`, `bearings`, `board`, `topology`, `inbox`, `hold`, `captain`, `fighter`, `ship merge/signoff/land`, `pr`, `teardown`, `secret`, `route`, `spend` (and authorising FleetCommand to read its usage), `memory`), commanding another fleet (`sector import`, `fleet ls`, `--fleet <sector>`), moving StarFleet Command (`fleetctl migrate starfleet-command --to <sector>`, `--dry-run`, `--undo`, `--finish`, `--copy`) and Memory Alpha (`fleetctl memory backup`, `designate`, `adopt`, `hub start`, `flush`), recovery (`recover`, `doctor --fix`, `route check`, `ship resume`, `spacedock rm`, `decommission`), and a 12-step fresh-account onboarding checklist.

`RECIPE.md` at the repository root (paired with `preview.png`) is the FleetView layout recipe in the six-section order required by Herdr's mod guide (`# FleetView` + preview, `What you see`, `How it behaves`, `Built from`, `Watch out`, `Done when`), written from `layouts/fleet-view.json`, `mods/fleet-view/`, and `themes/`.

The check is `bun test --timeout 120000 test/operator-guide.test.ts` (the same in PowerShell and zsh): it validates the guide's sections, commands, and cleanliness (no secrets or home paths), validates `RECIPE.md`'s section order and file references, and executes the fresh-account onboarding checklist from a clean `FLEET_HOME`, clean `HERDR_APP_HOME`, and scratch git repository in a private `herdr-core` session through to a live dispatched Agent and clean teardown (skipping the live core test where `hc` is absent). Proven on macOS arm64 (all 12 checklist steps and `herdr-app check mods/fleet-view` pass); running and recording the Windows Machine checklist run is left for the Windows Machine (`bun run verify:sectors`).
## LCARS frame as a setting

Plan task 110, decision D11 (`layouts/fleet-view-lcars.json`, `mods/fleet-view/lcars.js`, `docs/lcars-base.md`). The LCARS frame from `jkuepker/herdr-layouts` (`lcars/`, MIT License, bundled Antonio fonts under OFL-1.1, recorded in `docs/lcars-base.md` and `NOTICE`) wraps the `fleet-view` tactical bridge panels (`mp-top` and `mp-status`, keeping every panel ID intact) inside the `fleet-view-lcars` layout.

- **One setting.** `Settings -> Appearance -> LCARS frame` (`Off` / `On`) and the command palette / mod commands (`fleet-view.lcars-frame`, `fleet-view.lcars-frame-on`, `fleet-view.lcars-frame-off`) store `shared("mp.lcarsFrame")` and switch between `fleet-view` (off) and `fleet-view-lcars` (on) via `layout.switch`.
- **Portable link opener.** `openUrl` in `mods/fleet-view/lcars.js` replaces the upstream `open` / `xdg-open` call (which had no Windows case) with `openPath()` from `mods/fleet-view/lib.js` (`explorer.exe` on Windows, `open` on macOS, `xdg-open` on Linux, invoked as an argument list with no shell).
- **Check.** `bun test --timeout 120000 test/lcars-frame.test.ts` (the same in PowerShell and zsh) checks the licence/origin record, layout structure, setting switch, portable link opener across Windows/macOS/Linux, role rendering, and — where `herdr-app` and `hc` are installed — runs `herdr-app check mods/fleet-view` and opens a clean `HERDR_APP_HOME` against a private core to switch the LCARS frame on and off and take `herdr-app shot` screenshots of both states. Running the live check on Windows is left to the Windows Machine.

## Fixed bugs

Plan task 145. A second pass over FleetView, checked by hand on Windows on 20 Nov.

- **V3r (controls for commands fleetctl does not have).** A control whose engine command is in `NO_ENGINE_COMMAND` (`mods/fleet-view/lib.js`) is no longer shown: add, edit, delete, sudo and password for a machine, attach and detach, the task Reassign, `Regenerate AGENTS.md`, the merge-request view, the worktree diff and the hand-over on the agent map check `engineHas()`, and `openForm()` refuses a form whose command is missing (`formAvailable()`). The limits poll and `maintain` are not run. Delete project is `fleetctl decommission <folder>` (it refuses an isolated copy with unlanded work and keeps the repository); `hp(["project", "rm"])` translates to it. Since plan task P1.SS2.SH1.T2 these have a command and their controls are shown again: `task note|assign|handoff|rm`, `berth diff` (the task's Show diff), `spacedock attach|detach` (every machine the core knows toggles), `secret unshare`, `approve` and `reject` with `--root`, and `report daily --all`; `toFleetctlCalls()` names each one. Still not built, so still hidden: machine management (`sector add|set|rm|password|sudo|trust`: a machine or sudo password, and deleting a machine, wait for the owner's decision), `berth merge` (a merge needs the owner's word), merge-request show, approve and comment, `limits` and `maintain`. The checks are `bun test test/fleet-view-controls.test.ts` and `bun test test/screen-commands.test.ts`.
- **V8r (task rows).** The plan now records `created`, `started` (first time `doing`), `completed` and, for `fleetctl task block <id> --reason <text>`, `blocked_reason` (cleared when the task leaves `blocked`); items made before this have none, so those rows stay hidden. `loadProject` adds `links` (the pull request), `evidence` (its verification results), `lease` (a live file reservation, `fleetctl fighter reservations`) and `machine` (the machine of a repo in another fleet). The check is `bun test test/plan-store.test.ts test/fleet-view-plan.test.ts`.
- **V12r (per-agent usage).** `fleetctl usage --under <folder>` totals only the sessions that ran in that folder or inside it (a repo and its isolated copies), counts them (`total.sessions`) and lists each folder (`folders`: provider, folder, tokens, `sessions`); the logs say where a session ran, not which agent, so FleetView gives an agent the folders of its own terminals (`agent ls --json`) and nothing else, and none when it has no terminal. The check is `bun test test/usage-under.test.ts test/fleet-view-fleetwide.test.ts`.

## Fixed bugs

- V24r (FleetView second pass): a message sent with a task failed with `no message <task id>` because FleetView passed the task id as `--thread`, which takes a message id. `fleetctl say` now has `--task <id>`, kept on the message as `data.task`, and FleetView passes it.

## The phase 5 gate

Plan task 103 (`src/dev-gate5.ts`). `fleetctl dev gate 5` runs the phase 5 gate and prints one `PASS <step>: ...` or `FAIL <step>: ...` line per step, then `gate 5: PASS (8 of 8 steps)` or `gate 5: FAIL (n of 8 steps passed)`; it exits 0 only when every step passed. It never touches the default herdr-core session, a real service, a real remote or the OS secret store, and needs no `hc`: two fleets are made on this machine, each with its own fleet home and a commissioned scratch repo with a sprint, and the second fleet is answered through a stand-in for the core's machine exec that runs the real `fleetctl` against that fleet's home. StarFleet Command is a fake on a local port, `gh` is a stateful fake program, and the migration Machines are stand-in agent environments. A PASS line names no machine-specific path.

| Step | What it checks |
| --- | --- |
| `setup` | Two fleets, each with a repo, a sprint and a StarFleet Command stand-in |
| `topology` | `fleetctl topology` gives two reachable fleet groups whose repo counts equal each fleet's `spacedock ls`, and the rendered tree shows both groups and a blocked Agent |
| `board` | `fleetctl board` counts equal `plan health`, and a work item held by a working Fighter is locked |
| `alert` | A real watcher given a blocked report raises exactly one alert within 5 seconds (a recording runner, nothing on screen) |
| `spend` | The spend panel's total equals `fleetctl spend` for the same day, each grouping adds up to it, and the sprint's shield shows |
| `selector` | `--fleet <name> spend panel` gives that fleet's own panel (equal to running it in that fleet), and this fleet's stays its own |
| `migrate-dry-run` | `migrate starfleet-command --dry-run` and `migrate memory-alpha --dry-run` each print their steps and change nothing |
| `pull-request` | The panel's `pr approve` then `pr merge` against a scratch pull request in the fake `gh`: refused first, approved, refused without a pass on both machines, then merged (`OPEN` to `MERGED`) with `pr.approve` and `pr.merge` in the ledger |

The check is `bun test --timeout 240000 test/dev-gate5.test.ts`, the same in PowerShell and zsh; it also checks that the panel's `prApproveArgs` and `prMergeArgs` are the arguments the step runs. The gate itself is `bun run fleetctl dev gate 5`.

**The screenshot of the open window** is the gate's ninth step, run with `bun run fleetctl dev gate 5 --shot <folder>` (`shootGate5Window` in `src/dev-gate5.ts`). It installs the UI into a Herdr home of its own, starts a private core, opens the real window on the first fleet, shows the topology, board, spend, decisions and pull request panels in turn (`herdr-app do fleet-view.topology`, `fleet-view.go:project:<spacedock>@board` and so on), fails if `herdr-app status` reports an error on any of them, and saves `gate5-<panel>.png` for each in the folder; it then quits that window and stops that core. The window and the core in use are never reached. The step names the gate's StarFleet Command stand-in in the fleet's settings first: without that the Spend panel asked the service this machine really runs and showed `answered 401`, which the first screenshot showed. It passed on macOS on 21 Nov (9 of 9 steps; the Spend panel shows the gate's 2 requests and $0.05, the Board the gate's Epic, Feature, Sprint and work item). The pictures are not committed: the Spend panel's Claude Code and Codex tile reads this machine's own session logs. A new Herdr home opens its welcome over the window and `overlay.close` does not close it in herdr-app 0.1.16, so the step (and the LCARS frame test) writes `"frame.welcomed": "finished"` to the home's `shared.json` before the window opens. `test/dev-gate5.test.ts` runs the step where `herdr-app` and `hc` are installed and skips it elsewhere.

**Not covered here:** the content of the pictures is looked at by a person, not asserted (the step asserts that each panel opens with no error and a picture is saved); the Pull requests panel is drawn after the gate's merge, so it shows no open pull request; a live scratch pull request on GitHub, a real second machine over SSH, real OmniRoute and MemPalace programs in the dry runs, and the run on Windows, which is left for the Windows Machine.

## Fixed bugs

Plan task 144, second pass on the bugs re-checked on Windows on 20 Nov; each reproduced on current main before the fix.

- B14r, `bun run test` still left empty temporary folders: the first fix (the `test/preload.ts` notes of plan task 134) stopped the plain leaks but `test/install-ui.test.ts` restores the environment by replacing `process.env` with a plain object, which silently removed the preload's Proxy, so every `FLEET_HOME` set after that went unnoted and code a later file ran re-created `fleet-home` in a folder its owner had removed. The preload now re-applies the wrapper before every test and notes the value already present when it re-wraps, and `install-ui` restores its three variables one by one instead of replacing `process.env` (`bun test test/preload.test.ts test/install-ui.test.ts`; the check is that no `fleetctl-*` folder is left in the temporary folder after a full run, which was the case on macOS with eight folders per run before the fix).
- B24r, inconsistent error messages (B24 of plan task 143, left for its own task then): core failures now name the command and their kind, so `fleetctl sector ls` and `fleetctl hq` print `fleetctl <command>: core_not_running: ...` (`withClient` in `src/sector.ts` takes a command name; `src/hq.ts` prints the error's kind). The a/an slip in the six "not a task" messages is computed with `article` in `src/plan-store.ts`, so `task show P1` says `P1 is an epic, not a task` (`task show`, briefs, `forge`, `hold` and `pr verify`). `say "a b" hi --from al` says `recipient "a b" is not a task or agent name` (`checkAgent` in `src/mailbox.ts` and `src/approvals.ts`). `route shield --dry-run` with no rank routes fails without first printing `no changes` (`src/route.ts` and `src/fleets.ts` pass their names). `charter check` on `location = "C:\berths\x"` names the line: `not valid TOML: line 3: invalid non-hex character in unicode escape` (`TomlSyntaxError` in `src/toml.ts` carries smol-toml's `line`). The tests are in `test/sector.test.ts`, `test/hq.test.ts`, `test/plan-store.test.ts`, `test/mailbox.test.ts`, `test/shield.test.ts` and `test/charter.test.ts`.
- B25r, `memory designate nosuchsector` stored the word: `designate` (`src/memory-alpha.ts`) now checks a name against the core's machine list, the only machine list (the first pass had accepted every name because `designate` needed no running core). `windows` and `macos` are stored without asking anything; a name the core knows is stored; a name it does not know is refused with exit 1, `fleetctl memory: not a known Sector: <name>; the core knows: ...`, and nothing is written; with no core running a name outside the two is refused with `no core is running to check the machine list (windows and macos need none)`. `test/memory-alpha.test.ts` covers all four paths, including the CLI line.
## Fixed bugs

- B26 (plan task 147, found and reproduced on Windows on 20 Nov): the test suite left `fleetctl watch` background processes running, on every full check. `stopWatcher` ended the detached watcher with signals only and released its lock on a `kill(0)` health check; on Windows the signal did not reach the detached process, so a stop reported success while the watcher kept running (a run that died before its stop left one on macOS too). `stopWatcher` (`src/watcher.ts`) now checks the pid with the platform's own tool (`tasklist` on Windows, `kill 0` on POSIX; `src/proc.ts`) and, when the signal did not end the process, ends it outright (`taskkill /F` on Windows, `SIGKILL` on POSIX) and waits until the pid is dead before the lock is released. A test helper records every background process a test starts (`test/track-processes.ts`, wired into `test/preload.ts`) and the run fails at its end, on both systems, naming each pid that is still alive. The checks are `bun test test/watch.test.ts` and `bun test test/hq.test.ts`, where a stopped watcher's pid is now required to be dead.

## Tests that depend on the speed of the machine

Plan task 151, found on Windows on 20 Nov while several suites ran at once. The rule now: a test waits on the event it needs (a pass of the watcher loop, the record, the turn) or polls for the condition with a hang guard far above any busy machine, and never asserts how long something took; the time limits that are the product's own (wake within 10 s, alert within 5 s) are checked by the acceptance gates, which keep their strict limits. The watcher takes an `onPass` hook (called at the end of every pass) so a test can wait for passes. The gates stretch their limits by `FLEET_GATE_SLACK` (`gateSlack` in `src/dev-gate2.ts`; 1 when unset, `6` for every test run through `test/preload.ts`). The tests changed:

- `test/dev-gate3.test.ts` and `src/dev-gate3.ts`: the "no PowerShell process started" step watched the whole machine, so a PowerShell started by another suite on a busy machine failed it. It now counts only a PowerShell that descends from the gate's own process (`sampleParents`, `isDescendant`; where the system cannot give parents it counts all, as before). Two new tests.
- `test/vice-admiral.test.ts` (drift and wakes): a fixed 1.5 s watch is now four passes of the loop (`onPass`).
- `test/wake-queue.test.ts`: the 3 s waits are 30 passes; the "within 10 seconds" assertion is a delivery assertion with a 90 s hang guard (the limit itself is gate 2's `wake` step).
- `test/stale.test.ts`: "none before the threshold" is asserted only for a look taken before the threshold, and the wait for the wake has a 60 s guard.
- `test/alerts.test.ts`: waits for the alert and for passes, not 300 ms, 600 ms and a 6.6 s ceiling (the 5 s limit is gate 5's `alert` step).
- `test/events.test.ts`: "aborting ends the stream at once" is under 30 s, still well below the 60 s staleness timer.
- Hang guards raised to 60 s where a test polls for a result: `test/ship-report.test.ts` (and its 10 s assertion removed), `test/shield-hold.test.ts`, `test/ship-verification.test.ts`, `test/supervisor.test.ts`, `test/install-ui.test.ts`, `test/lcars-frame.test.ts`.
- Looked at and left as they are: sleeps that only check that nothing happens (`test/approvals.test.ts`, `test/ledger.test.ts`, the second waits in `test/shield-hold.test.ts` and `test/supervisor.test.ts`), because a slower machine only gives them more time.

The same fault surfaced on the Mac on 21 Nov (plan task 158), when the full check ran with `hc` on PATH: the watcher-nudge acceptance test, the gate 2 test and the hung-Agent test each failed, while a quiet machine passes them. The product is right on the real core — the wake, the nudge and the gate steps all arrive, and their limits are load-safe — but each test's outer timeout was tighter than the sum of its own worst-case waits, so a loaded machine killed the test mid-run (and a killed gate keeps running in the test process while the later files run, loading them). The outer timeouts and the gate's launch waits now cover the worst case:

- `test/stale.test.ts` and the nudge acceptance test in `test/supervisor.test.ts`: the wait for the wake or the nudge is a 120 s hang guard and the test's own timeout is 300 s, so `launch(40 s) + wait + tail` fits; the product's threshold ("no wake before it", "one after it") is still asserted. Both stop their watcher in `afterAll`, so a test bun kills for timeout leaves no in-process watcher behind.
- `src/dev-gate2.ts`: gate 2's launch waits and the Fighter's accept wait stretch by `gateSlack()` like the wake limit (`GATE_READY_TIMEOUT_MS`, `GATE_FIGHTER_ACCEPT_MS`); the zero-turn window is a measurement of the product and is not stretched. `test/dev-gate.test.ts` gives the gates a 600 s hang guard (the check is `bun test --timeout 600000 test/dev-gate.test.ts`).
- `test/wake-queue.test.ts` (420 s) and `test/shield-hold.test.ts` (300 s) had the same outer-timeout defect and are raised to cover their guards' sum.

The load was not the whole cause. Found on the Mac on 21 Nov in three full checks: `test/fleet-view-t152.test.ts` set the system clock to a date in 2030 with `setSystemTime` and never gave it back, so the clock stood still for every test file that ran after it in the same `bun test`. A test that waits on real time then never ends: the LCARS window test, the watcher-nudge acceptance test, the gate 2 test and the hung-Agent test all timed out in the full check and passed alone, and `bun test test/fleet-view-t152.test.ts test/lcars-frame.test.ts` reproduced it with two files. The file now calls `setSystemTime()` in its `afterAll`. The LCARS window test also takes a 300 s limit of its own, as its waits (window up 30 s, three layout waits of 60 s) add up to more than the default 120 s.

## PC acceptance faults (plan task 155)

- `fleetctl ship ls` and `ship show` print one readable line per Sprint; `--json` gives the data form (FleetView asks for it).
- FleetView: the Activity screen shows an agent's brief as "Session started: <kind> Task <id>" under the agent `cmd-<task>`; the Dashboard fills in as projects load; a dispatched Agent is never tagged "lead"; the status bar's waiting count follows the map's; the Mailbox header count follows the list shown.

## FleetView program starts (task 152)

Plan task 152. FleetView used to start about 27 `fleetctl` programs at once on a refresh (eight per repo), and over ten minutes 2,332 starts with 13 to 21 alive at once on the owner's Windows PC. Now, for every caller in `mods/fleet-view`:

- `fleetctl screen snapshot --root <path> [--name <spacedock>]` (`src/screen-snapshot.ts`) prints one JSON object with everything a refresh of one repo needs: `plan`, `show`, `agents`, `ships`, `berths`, `holds`, `health` and `reservations`, each exactly what its own command prints with `--json` (or `null` when that command failed). `loadProject` in `mods/fleet-view/lib.js` asks for it once per repo; only a fleet whose `fleetctl` is older than the command is asked with the single commands.
- Every call goes through `runFleetctl` (`hp`, `fleetctl`, `fleetctlFor`). A read-only call (`isReadCall`, an allow-list that includes `sector here`, `sector ls`, `usage`, `stats`, `spend panel`, `limits`, `watch supervisor`, `bearings`, `mr show` and `worktree diff`) is shared while in flight and its answer, a failure too, is kept for `READ_TTL` (4 seconds); a change in the fleet home (the watch event) drops answers older than 1.5 seconds (`dropReads`). Any other call (a change, or one with standard input) is never cached and drops every kept answer.
- `execFleetctl` lets at most `MAX_ALIVE` (2) programs be alive at once, whoever asks; the rest wait their turn (`fleetctlAlive()` reports the peak).
- `watchData(cx, reload, every, key, shown)` reads nothing while `shown()` is false or the app window is not the active one (`windowHidden`), and backs off with `idleGate`: after three reads in a row whose answers did not change, a screen reads every 2x, then 4x, then 8x its interval; an event or a changed answer resets it. The attention (mailbox read) and notifier timers use the same gate; the notifier checks once a minute while the window is hidden so notifications still arrive, the attention timer reads nothing. The local stats probe in the status bar runs every 10 seconds and not at all while the window is hidden.
- The check is `bun test test/fleet-view-t152.test.ts`. For the workspace, workspace usage, sidebar, header, status bar, machines, map, dashboard, decisions, spend, attention and activity screens it counts the programs one refresh starts against three scratch repos (at most one per repo, each fleet-wide question once, none on the second and third refresh, never more than two alive), then drives the screens' timers for sixty simulated seconds (at most 45 starts for five screens at once, none with the window hidden), and scans every `fleetctl` call in the mod so a new caller must be classified as a read or a change. Not measured here: the live count on the owner's Windows PC.

## FleetView program starts, measured in the app (task 157)

Plan task 157. Task 152 did not hold in the app: the Mac fleet's older `fleetctl` had no `screen snapshot`, so every Mac repo fell back to eight single commands on every refresh; every screen loaded every repo and the fleet-wide lists for itself; the Activity reader ran every 5 seconds; and a hot reload stranded the two-program cap, so later calls queued for ever. Now:

- `fleetctl screen fleet [--snapshots] [--stats-path <path>] [--json]` (`src/screen-fleet.ts`) answers everything fleet-wide in one program: `fleets` (as `fleet ls`), `groups` (each fleet's `spacedock ls`, `agent list` and `bearings`), `sectors`, `here`, `home`, `supervisor`, `secrets` (names only) and `stats`; with `--snapshots`, `snapshots[<fleet>][<spacedock>]` for every repo. Other fleets are reached in the same program through one herdr-core connection.
- `fleetctl --fleet <sector> screen snapshot ...` returns that fleet's snapshot; when its `fleetctl` is older and has no `screen snapshot`, this program asks it for each part instead. `screen snapshot --events` adds the last 300 ledger records.
- In `mods/fleet-view/lib.js` every screen reads from one store (`fleetData`, `spacedockData`): the fleet refresh at most every `FLEET_EVERY` (30 s), the other repos' snapshots only while a screen wants them and at most every 30 s, the repo on screen at most every `ON_SCREEN_EVERY` (12 s). One refresh of each runs at a time and callers get the last answer; after a call that took more than `SLOW_CALL` (2 s) the next starts no sooner than `SLOW_FACTOR` (10) times its duration; nothing is refreshed while the window is hidden or another layout is shown (`refreshPaused`). A change made from the screens makes the next read a new answer.
- `execFleetctl` keeps at most two programs alive, merges identical reads, counts starts (`fleetctlRate`, shown in the status bar's machines tooltip) and takes back slots a reloaded build left behind once their time limit and 30 seconds have passed.
- The check is `bun test test/fleet-view-t157.test.ts`: the real `main.js` views with their timers and renders on a simulated clock, ten minutes per screen with slow and failing programs, a hidden window, another layout and reloads. The measurement in the app is in the task report; the in-front steady state was not measured in the app.

### A live upgrade and the hidden layout (plan task 161)

- Herdr rebuilds only the shown layout's views when `fleetctl upgrade` replaces the FleetView mod. A view of the other layout (`fleet-view` or `fleet-view-lcars`) keeps the old build. As such a view is rendered again it sees that a newer build of `lib.js` loaded (`staleRenew`), shows "Updating…" and asks once every 10 s for its layout to be rebuilt (`layout.switch` to the shown layout), so the new build runs the next time the layout is shown, without an app restart. The old build's loops end at their next tick (`isCurrentBuild`), including the LCARS clock and poll timers.
- The rebuild request is checked by `bun test test/fleet-view-t161.test.ts`; that Herdr rebuilds on `layout.switch` was not seen in the app (no session with window control).
- LCARS bottom bar counts the fleet's agents (note F11 of the Mac acceptance). Left as they are: the status bar cut off at 640 px (F12, a layout redesign of fixed-width cells, its own task) and the `"Agent 1"` / terminal-name chips in the Tasks filter (F13, the assignee and the terminal are two different names in fleetctl's data).

## Fixed bugs

Plan task 164: the controls the button round (t156) left broken.

- **Unshare from a repo.** `fleetctl secret share|unshare <name> [--with <agent>] [--spacedock <name>]`: a secret record now carries `shared_spacedocks` next to `shared_with`, because the roster is fleet-wide and the agents alone cannot say which repo a secret is shared with. Letting go of the last repo (`--spacedock` without `--with`) also takes the agents out that the repo sharing gave. The screens name the repo on every share and unshare call (`toFleetctlCalls`), and `loadSecrets` turns `shared_spacedocks` into the project list the Edit Secret form, the Share with menu and Project Access tick. `bun test test/secret-store.test.ts test/fleet-view-t164.test.ts`.
- **Task assignee.** `fleetctl task|plan add|set --assignee <agent>` (`none` clears it; tasks only) records who a task is for; `task show` prints it and the screens read it as the task's agent. New Task's Agent picker and the agent page's Assign Task pass it, and Reassign is `task set --assignee`; the Assign task controls are shown again. `dispatch` still decides which Agent works a task. `bun test test/plan-store.test.ts`.
- **New Task dropdowns empty.** The form awaited machines, fleets, projects and secrets one after another, so one slow call (the machines ask Herdr) left Repo, Agent and sprint empty. Each list now arrives on its own and the form takes it at once.
- Already fixed on main before this task, with the cause named in the t156 report: the blank Overview from `go:project:<name>`, the unfinished Secret save, the Remove that left the terminal running, the Approve/Reject buttons under answered questions, the Bridge appearance and colours, and the cut-off board columns. Nothing further was changed for them.

Still needs a look in the real app (the harness cannot see the screens): New Task's Repo, Agent and sprint dropdowns filling in on a slow machine list; Assign Task on an agent page and Reassign on a task panel (the assignee shows as the task's agent); Edit Secret ticking the repos a secret is shared with and unticking one; the Share with menu on a secret.

## The whole suite on Windows in one run (ticket 33)

`bun run test` runs every file in one Bun process and finishes with totals on Windows. Two things made it look broken there, and neither is skipped or deleted:

- A failure that depended on file order. `test/colors.test.ts` restored its environment with `process.env = saved`. On Windows, giving `process.env` a new object cuts it off from the real environment, so a later test that set `TEMP`/`TMP` (`test/copies-outside-repos.test.ts`, "a temp folder that is itself inside a repository fails") no longer changed what `os.tmpdir()` returned and passed or failed depending on which file ran before it. The test now restores the variables in place. Rule for tests: change `process.env` keys, never assign a new object to it.
- Bun itself crashing (a segmentation fault: "panic(main thread): Segmentation fault at address 0xFFFFFFFFFFFFFFFF", no test named) part way through a long run on one PC. It is intermittent: Bun 1.4.2 finished some complete single-process runs (1442 tests, about 11 minutes) and crashed in others, so no single file could be named as the trigger. Smaller processes crash far less but not never: in the first full run of the runner below, one 38-file group crashed 8 s in, then the same files passed in three separate reruns. So `bun run test` now runs `scripts/test-all.ts`, which splits the test files (sorted, none left out) into 4 groups, runs each group as its own `bun test --timeout 120000` process with the same `bunfig.toml` preload, streams their output, adds up pass/skip/fail and prints one `TOTAL:` line. A group that dies without printing Bun's totals (a crash) is run again as two halves, splitting further down to single files, and the totals are added up (the total line notes the split); a single file that crashes Bun on its own is reported as a failure naming that file; a group that reports failing tests is never rerun. The runner exits non-zero if any group fails or any file crashes on its own, and names it. The command is the same on macOS and Windows, and `bun test <file>` still works for a single file. `test/test-all.test.ts` tests the splitting and totals logic. Tests that start the Herdr app or `hc` can take longer than Bun's default 5 s under load, which is why the runner passes `--timeout 120000`. If a group crashes, rerun it; to find a trigger, run that group's files one at a time.

## Waiting for the owner

A step that opens a real Herdr window, takes a screenshot or moves the mouse or focus goes through one shared step, `holdForOwner(what)` (`src/owner-wait.ts`). It reads when the owner last used the keyboard or mouse (Windows: `GetLastInputInfo`; macOS: `HIDIdleTime` from `ioreg`). If that was within the idle time (default 180 seconds), a small always-on-top pop-up in the bottom-right corner, which takes no focus, says what wants to run and counts down (default 30 seconds). The step runs when the countdown ends or he presses "Run now", unless he presses "Hold": then it waits until he presses "Run now" or has been idle for the idle time. With no one at the computer, or when the idle time cannot be read, it runs without asking. The dev gate 5 `--shot` step, and the colours, install and LCARS screenshot tests, use it; a test that opens no window and moves nothing does not.

| Command | What it does |
| --- | --- |
| `fleetctl owner wait <what>` | Hold until the step may run, then print `clear`, `idle`, `run-now` or `off`. Use it before any script step that opens a window. |
| `fleetctl owner set <on\|off> [--countdown <seconds>] [--idle <seconds>]` | The setting, kept in the fleet home's `settings.json` (`owner_wait`, `owner_countdown_seconds`, `owner_idle_seconds`). Turn it `off` on an unattended machine. |
| `fleetctl owner show` | Print the setting. |

The environment overrides the setting: `FLEET_OWNER_WAIT=off|on`, `FLEET_OWNER_COUNTDOWN_SECONDS` and `FLEET_OWNER_IDLE_SECONDS`. The same commands work on the PC and the Mac. The check (`bun test test/owner-wait.test.ts`) uses a stand-in for the idle time and for the pop-up and opens no window.

## One copy of each project per machine

`fleetctl doctor`, `fleetctl spacedock ls --strays` and the watcher (`CLONE_SCAN_EVERY_MS`, every 5 minutes, reading `.git/config` from disk with no git starts) look for other clones of a registered project: the same `origin` remote, found in the registered folder's parent and the configured projects folder (three levels down), its ancestors up to three levels above and the usual code folders under the home folder including `Documents/GitHub` (two levels down), and the folders named in `FLEET_CLONE_ROOTS`. Linked worktrees are never counted, and symlinks or letter-case variants of the registered folder are never reported as strays of itself. Each scan leaves its result in `strays.json` in the fleet home, and the plain `fleetctl spacedock ls` the screens run reads that file, drops any stray already removed from disk, and starts nothing. Doctor reports each stray and, run from a stray, says which copy is registered; both exit non-zero and neither is fixable by `--fix`. `fleetctl upgrade` and `bun run upgrade` refuse to run from a checkout that is not the registered one (changing nothing, before building `dist/`). Nothing here removes a clone: removing one needs the owner's word each time. The screens flag projects with stray clones on the sidebar, Dashboard, Project Overview, Project Settings and Topology (naming both the registered copy and every stray clone), and name the machine on each copy of a project registered on more than one machine while marking the copy with the in-flight Tasks. `bun test test/clones.test.ts test/copies-view.test.ts` covers it.

## The watcher in its own terminal (P8.SS1.SH1.T19)

`fleetctl watch --terminal` makes sure one watcher runs, in its own Herdr terminal (name `fleet-watcher`, label `fleet.role=watcher`, kept open, not detached); `fleetctl hq` starts it the same way. A detached start (`--background`) leaves an orphan if its parent goes, so it is for scripts and tests only. Its git-reading check (the Vice Admiral monitor) runs once a minute (`MONITOR_EVERY_MS`); refs are read from disk (`src/git-refs.ts`), a branch's drift is worked out again only when its commit or the default branch moves, and every git the watcher's checks run is hidden (`windowsHide`). `bun test test/watcher-starts.test.ts` counts git starts per check from git's own trace: 6 branches went from 48 per check to 12 on the first check and 0 on every repeat.

## Process churn on the screens (P8.SS1.SH1.T21)

`src/git-disk.ts` answers the repository top level, the worktree list and a worktree's private git path from disk (no `git` start), and every screen command (`berth ls`, `plan list`, `report`, `charter`, `scratch`) uses it before asking git. One local `fleetctl screen fleet --snapshots` (4 projects, measured with `GIT_TRACE2_EVENT`) went from 71 git starts to 2. FleetView's reads on another machine (`herdr-core exec --on`) are cached 30 s and shared by simultaneous callers (`fmExec`'s `cacheMs` in `mods/fleet-view/lib.js`); `fmRefresh` forgets them. Check: `bun test test/git-disk.test.ts test/fleet-view-remote-cache.test.ts`.

## Look-only view of another window's terminal (P1.SS2.SH1.T17)

Herdr's `terminal.peek` resizes the terminal it shows. A terminal of another machine is usually in a pane of that machine's window too, so the two windows took the size in turn and the Mac's peek of the PC First Mate (211×65 on the PC, 124×35 in the peek) showed a 211-column screen laid into a 124-column grid: garbled. A terminal that is not a pane of this window (the agent page's terminal control and Ctrl+`, the First Mate on another machine, a toast about one) now opens look-only: overlay role `termpeek` (`mods/fleet-view/termpeek.js`) shows the core's text of its screen (`hc read --json`) at the terminal's own size, rows clipped (scroll sideways) and read again every second, Nerd Font icons drawn in Herdr's bundled Symbols Nerd Font. It never resizes the terminal and has no colours or typing. A terminal this window owns keeps Herdr's live view. The check is `bun test test/fleet-view-t17-termpeek.test.ts`.
