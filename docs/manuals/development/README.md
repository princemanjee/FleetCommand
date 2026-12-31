# FleetCommand Development Manual

This manual is for anyone who changes FleetCommand's code: people and agents.
It says where the code is, how to check it, how to write tests that are safe, and how to add the common things.
For how the parts fit together, read the [Technical Manual](../technical/README.md) first.

This manual gathers the working rules from [`docs/development.md`](../../development.md), which stays in place.
That file has one section per feature with its exact check command. Look there for a feature's full detail.
Words such as berth, spacedock and Ship Class are defined in [the Glossary](../../glossary.md).

## Contents

1. [Set up](#1-set-up)
2. [Repo layout](#2-repo-layout)
3. [The one check: `bun run check`](#3-the-one-check-bun-run-check)
4. [How work flows from a Task to main](#4-how-work-flows-from-a-task-to-main)
5. [Tests with a throwaway `FLEET_HOME`](#5-tests-with-a-throwaway-fleet_home)
6. [The test preload rules](#6-the-test-preload-rules)
7. [Tests that must not depend on machine speed](#7-tests-that-must-not-depend-on-machine-speed)
8. [Tests that need herdr-core](#8-tests-that-need-herdr-core)
9. [Adding a Ship Class](#9-adding-a-ship-class)
10. [Adding a screen to FleetView](#10-adding-a-screen-to-fleetview)
11. [Adding a fleetctl command](#11-adding-a-fleetctl-command)
12. [Generated files](#12-generated-files)
13. [Release and upgrade](#13-release-and-upgrade)
14. [What never to commit](#14-what-never-to-commit)
15. [On a Mac](#15-on-a-mac)
16. [On Windows (PC)](#16-on-windows-pc)
17. [Index](#index)

## 1. Set up

`fleetctl` is TypeScript on Bun (decision D1).

1. Install Bun.
2. In the repository, run `bun install` once.
3. Turn on the git hooks: `git config core.hooksPath .githooks`. `fleetctl doctor` reports a repo whose `core.hooksPath` is unset or wrong, and `fleetctl doctor --fix` sets it.
4. Run `bun run check`. It should pass before you change anything.

| Task | Command |
| --- | --- |
| Run from source | `bun run fleetctl --version` |
| All tests | `bun run test` |
| One test file | `bun test test/<name>.test.ts` |
| Lint | `bun run lint` |
| Format | `bun run format` |
| Type check | `bun run typecheck` |
| Secrets check | `bun run check:secrets` |
| Everything | `bun run check` |

Every command is the same in zsh, Git Bash and PowerShell.

Use standard APIs where one exists, so Node can stand in for Bun. Keep any Bun-only API behind one small module.
Line endings are LF everywhere (`.gitattributes`).

## 2. Repo layout

| Path | What is in it |
| --- | --- |
| `src/` | `fleetctl`. `src/cli.ts` is the entry point. Most commands have a `<name>.ts` (the logic) and a `<name>-cli.ts` (the arguments). |
| `src/herdr/` | The typed herdr-core client: transport, terminal operations, event stream. `types.ts` is generated. |
| `test/` | One `<name>.test.ts` per feature, `test/preload.ts`, helpers such as `test/private-core.ts` and `test/fleet-view-stubs.ts`, and `test/fixtures/`. |
| `mods/fleet-view/` | The FleetView mod for herdr-app: one `.js` file per screen or part, `main.js`, `mod.json`, `keys.json`, icons and fonts. |
| `layouts/` | `fleet-view.json`, the window layout that places the mod's parts. |
| `themes/` | The window themes. |
| `scripts/` | Release, upgrade, generators, the test runner, the Linux smoke run and the Linux containers command. |
| `containers/linux/` | The Linux container definitions, built and run on the Mac only. |
| `dev/` | The dev gates, the zero-token check and the stand-in harness (decision D23). `fleetctl dev` loads them from a source checkout only; a compiled binary has none of them. |
| `docs/` | Decisions, the supervisor contract, feature notes, and these manuals under `docs/manuals/`. |
| `docs/adr/` | Architecture decision records. |
| `skills/` | Agent skills shipped with FleetCommand. |
| `assets/insignia/` | The insignia pictures, drawn from `mods/fleet-view/icons/logo.svg`. |
| `examples/ops.toml` | A sample charter with every key. |
| `spikes/` | Small throwaway experiments, kept for the record. |
| `.githooks/` | `pre-commit` (secrets and home paths) and `commit-msg` (no trailer lines). |
| `.scratch/` | Issues and specs as Markdown (see `docs/agents/issue-tracker.md`). |
| `AGENTS.md`, `CLAUDE.md` | The agent contract every agent in this repo loads. |

```mermaid
flowchart LR
  subgraph code
    src[src/ - fleetctl]
    herdr[src/herdr/ - core client]
    mod[mods/fleet-view/ - screens]
    layouts[layouts/ + themes/]
  end
  subgraph checks
    test[test/ + preload.ts]
    scripts[scripts/test-all.ts]
  end
  subgraph inputs[sources of generated files]
    schema[src/herdr/schema.json]
    contract[docs/supervisor-contract.md]
    verbs[docs/verb-map.json]
  end
  schema -->|generate:herdr| herdr
  contract -->|generate:contract| src
  verbs -->|generate:verbs| vm[docs/verb-map.md]
  mod -->|scanned by generate:verbs| vm
  scripts --> test
  test --> src
  test --> mod
```

## 3. The one check: `bun run check`

`bun run check` runs five steps in order. It stops at the first that fails.

```mermaid
flowchart LR
  a[biome lint] --> b[biome format check] --> c[tsc --noEmit] --> d[bun run test] --> e[fleetctl --version]
```

Run it before you report work as finished. A failure you cannot fix goes in your report; do not work round it.

`bun run test` is `scripts/test-all.ts`. It runs every test file in 4 separate Bun processes and prints one total.
If a Bun process crashes, it splits that group in half and runs each half again, down to single files.
A file that still crashes on its own is named. Nothing is skipped.
Each test has a 120 second limit by default.
`bun run test` also fails when a test leaves a new file in the repository (`strayProblems` in `scripts/test-all.ts`). A test writes into its temporary folder, never into the checkout.

**No GitHub Actions.** Nothing is built or checked on GitHub. `bun run check` runs on your own machines, `bun run verify:sectors` runs it on both, and the merge guard runs it on the merged tree before any merge. `test/no-github-actions.test.ts` fails if any file appears under `.github/workflows`.

**Tests never open a window.** Tests that launch the real `herdr-app` (install ui, colours, LCARS frame, dev gates 3 and 5, the FleetView window test) run only when `FLEET_UI_TESTS=1` is set. `bun run check`, the merge guard and a berth never set it, so a check never opens a window on the owner's desktop. A test that does open one closes every window it opened, even when it fails or times out (`test/ui-app.ts`).

```sh
FLEET_UI_TESTS=1 bun test test/install-ui.test.ts
```

## 4. How work flows from a Task to main

Each Task is built in its own berth (a git worktree) on the branch `fleet/cmd/<task>`.
Only the owner or the First Mate accepts work. An agent never accepts its own.

```mermaid
sequenceDiagram
  participant FM as First Mate
  participant C as Commander (berth)
  participant G as git
  FM->>C: fleetctl dispatch TASK (brief)
  C->>C: read brief, code, docs
  C->>G: commit at each working step on fleet/cmd/TASK
  C->>FM: fleetctl report working (pushes the branch to origin)
  C->>C: bun run check
  C->>FM: fleetctl report done "what was delivered"
  FM->>G: fleetctl berth diff TASK
  FM->>FM: run the try-it steps
  FM->>G: fleetctl task accept TASK WORDS
  FM->>G: fleetctl ship merge TASK (merge guard, then merge.policy)
```

**Never lose work.** A Commander commits at each working step (WIP commits are fine), not only at the end. Every `fleetctl report`, in any state, pushes the berth's `fleet/cmd/<task>` branch to `origin` when the repo has one; the push never prompts, gives up after 60 seconds, and a failure prints one warning while the report still lands. The watcher also pushes every `fleet/cmd/*` branch that differs from origin every 5 minutes, and tells an agent whose berth has held uncommitted changes for 30 minutes to commit. A closed agent is not told.

**The merge guard.** Before `fleetctl ship merge` or `fleetctl berth merge` moves a branch:

1. **Checking rules.** A branch that adds, deletes or changes a guarded file (`biome.json`, `biome.jsonc`, `tsconfig.json`, `Makefile`, `justfile`, `.pre-commit-config.yaml`, and each present ecosystem's lint and test configs, such as `eslint.config.*`, `ruff.toml`, `.golangci.yml` or `clippy.toml`) at any depth (the full list by ecosystem is in the Technical Manual), or changes the `scripts` of a `package.json` or the tool sections of a `pyproject.toml` or `setup.cfg`, is refused unless the Task's title or description names that file.
2. **The repository's check on the merged tree.** The charter's `[verify] check` when set, else the merged tree's `check` script, runs on the commit that would land, in a worktree at `<repo>/.fleet/merge-check/<task>` (never the system temp folder), one `&&` step at a time, after a frozen install of the merged tree's own lockfile. Before starting any process, `package.json` script cycles (such as `a -> b -> a`) are refused. Each step has a 30-minute time limit and its whole process tree is killed on timeout or exit on both Mac and PC. A failing or timed-out step refuses the merge with the step, its exit code and the last 30 lines of output. When the branch it lands on fails the same step without yours, the refusal names it or the machine instead.

A refusal moves nothing, prints `nothing was merged` and writes `ship.merge-refused` to the ledger. `--skip-check "<the owner's words>"` skips both, only on the owner's explicit word; the words are stored on the merge record.

Rules from `AGENTS.md`:

- Work only in your berth and on its branch. Never change or push `main`.
- Read the supervisor's messages with `fleetctl inbox list <task>` and acknowledge each with `fleetctl inbox ack <task> <number>`.
- Report sparsely, with `fleetctl report <state> <line>`.
- An idea for more work goes in a report, not into your branch.
- Commit at each step; every report pushes your branch.
- Never change a guarded file (the list is in the Technical Manual, section 9; it includes `biome.json`, `tsconfig.json` and `package.json` scripts) unless your Task names it; the merge guard refuses it.

![Commanders at work in their berths, one per Task, on the Mac's FleetView Overview](img/mac-agents-in-berths.png)

## 5. Tests with a throwaway `FLEET_HOME`

No test may touch the real fleet home.
The `FLEET_HOME` variable moves the fleet home anywhere. Every test that writes state points it at a new temporary folder.

The usual pattern, from `test/commission.test.ts`:

```ts
import { afterAll } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = realpathSync(mkdtempSync(join(tmpdir(), "fleetctl-commission-")));
process.env.FLEET_HOME = join(base, "fleet-home");
afterAll(() => rmSync(base, { recursive: true, force: true }));
```

- Make throwaway git repositories inside `base`, not inside this repository.
  `src/scratch.ts` refuses a folder inside any git repository, because an agent started there would load that repository's contract.
- Give git a clean config in tests (`GIT_CONFIG_COUNT: "0"`) and set `user.email` and `user.name` in each sample repository.
- Call the code directly (`commission(...)`) or through `main()` from `src/cli.ts` to test the command as a user runs it.
- To try a command by hand without touching your real fleet, give it an empty fleet home and a throwaway repository:
  `FLEET_HOME=$(mktemp -d)/home bun run fleetctl commission <throwaway-repo>`

```mermaid
flowchart TB
  t[test file] -->|sets FLEET_HOME| tmp[(temp/fleetctl-name-xxxx/fleet-home)]
  t -->|git init| repo[(temp/fleetctl-name-xxxx/repo0)]
  t -->|commission, dispatch, report...| code[src/*.ts]
  code --> tmp
  code --> repo
  t -->|afterAll rmSync| gone[temp folder removed]
```

## 6. The test preload rules

`bunfig.toml` loads `test/preload.ts` before every test file. It sets these rules for the whole run.
Bun reads `bunfig.toml` only from the folder you start it in, so run `bun test` from the checkout's top folder (`test/` has a `bunfig.toml` of its own).

The code itself refuses too, with or without the preload (`src/test-guard.ts`, task P30.SS1.SH1.T72).
A test process, or a program a test starts, that would write a plan, a ledger, an inbox or a fleet home outside the temporary folder gets an error that names the test file, and the run ends as failed even if the test catches the error.
A checkout's `.fleet/test-scratch/` is allowed as well.
Reading is never refused, and nor is a program that is no part of a `bun test` run, whatever its `NODE_ENV` says.
New code that writes such a file calls `refuseRealWrite(path, what)` first.

1. **A temporary fleet home for the run.** Before any file loads, `FLEET_HOME` points at a fresh temporary folder. A test that forgets its own still writes into a temporary folder.
2. **The real registry is guarded.** The real fleet home's `spacedocks.json` is read before the run and after it. If it changed, the run fails and names the file.
3. **Every fleet home is cleaned up.** Every value given to `FLEET_HOME` is noted (through a wrapper on `process.env`) and removed at the end, with its parent folder if that is then empty.
4. **Only folders the run made are removed.** A noted folder is removed only if it is inside the temporary folder. It is never removed if it is, holds, or is inside the `FLEET_HOME` the run inherited, or the checkout itself. This protects a Commander's own fleet home.
5. **Gate time limits are stretched.** `FLEET_GATE_SLACK=6`, so a busy machine cannot fail a gate for being slow. The real acceptance run keeps the strict limits.
6. **No icon is swapped.** `FLEETCTL_NO_ICON=1`, so `install ui` and `upgrade` never change a real app icon.
7. **No real Memory Alpha.** `FLEETCTL_NO_PALACE=1`, so `spend --period history` never opens the owner's archive. A test that wants one passes its own env.
8. **No stray processes.** A test that starts a background process records it in `test/track-processes.ts`. At the end of the run, the suite fails if any is still alive.
9. **No real disk reading.** The disk guard reads a stand-in with 500 GB free (`test/disk-standin.ts`), so a run passes on a machine below the `min_free_disk_gb` floor. The floor still applies to it. A test about the floor passes its own reader.

```mermaid
flowchart TD
  start[bun test starts] --> pre[test/preload.ts]
  pre --> snap[read real spacedocks.json]
  pre --> env[set FLEET_HOME temp, FLEET_GATE_SLACK=6, FLEETCTL_NO_ICON=1, FLEETCTL_NO_PALACE=1]
  pre --> wrap[wrap process.env to note every FLEET_HOME]
  env --> files[run test files]
  files --> end_[afterAll]
  end_ --> clean[remove noted homes inside temp only]
  end_ --> cmp{real spacedocks.json changed?}
  cmp -- yes --> fail[fail the run]
  end_ --> procs{tracked process alive?}
  procs -- yes --> fail
```

A test that replaces `process.env` with a plain object (as `install-ui` does) is still covered: the wrapper is put back before every test.

A test that changes the clock with `setSystemTime` must give it back with `setSystemTime()` in `afterAll`.
A frozen clock makes every later file that waits on real time hang.

### A fixed date must not expire

A test that writes a fixed date, and runs code that compares it with the clock, gives that code a fixed `now`
(or builds the date from the current time). Otherwise it starts to fail on every machine on the day the date
gets too old, and blocks every merge.

To find such a test before that day, run the suite with the clock the tests see moved ahead:

```sh
FLEET_TEST_CLOCK_DAYS=60 bun run check
```

In PowerShell: `$env:FLEET_TEST_CLOCK_DAYS=60; bun run check`.

`bun run test:shifted [test files...]` (`scripts/test-shifted.ts`) runs tests 1 day ahead, 8 days ahead and from
1 s before midnight UTC, and names each test that is red only then. With no file it runs every test file: that is
the weekly run. `bun run check` runs `bun run test:shifted --added`, the test files the branch adds.
Check: `bun test test/shifted-run.test.ts`.

The preload `test/shifted-clock.ts` does this; the machine's clock is never set.

- `Date.now()`, `new Date()` and `Date()` are ahead by that many days, in the tests and in the Bun processes they start.
- File times move with the clock, so a file just written still looks new.
- A clock frozen with `setSystemTime` is not moved.
- git reads the machine's clock. A test whose code compares a commit's time with now sets `GIT_COMMITTER_DATE` to `new Date().toISOString()` for that commit.

## 7. Tests that must not depend on machine speed

The rule (plan task 151): a test waits for the event it needs, or polls with a generous hang guard. It never asserts how long something took.

- Wait for a pass of the watcher loop with its `onPass` hook, not with a fixed sleep.
- Use hang guards of 60 seconds or more when polling for a result.
- Make a test's own timeout larger than the sum of its worst-case waits.
- Stop any watcher or core you started in `afterAll`.
- The product's real limits (wake within 10 s, alert within 5 s) are checked by the acceptance gates, not by unit tests.
- A sleep that only checks that nothing happens is fine. A slower machine only gives it more time.

### Tests that must not depend on the owner's machine

The suite passes on a clean machine, a Linux container included (task P2.SS1.SH1.T32).

- **The home folder.** Bun's `os.homedir()` keeps the home the process started with, so setting `process.env.HOME` in a test does not move it. Pass `home` to the code, or run `fleetctl` in a child process with `HOME` and `USERPROFILE` set (`test/reports.test.ts`). Give the child the test's time zone (`TZ`): `bun test` runs in UTC.
- **Agent programs.** Never rely on a real `claude`, `codex` or `opencode` on `PATH`. Pass a `which` stand-in (`local: { which }` for dispatch) or a fake harness.
- **`node`.** Start a script with `process.execPath` (Bun), not `node`.
- **`ps`.** Some Linux images (Fedora, Rocky) have no `ps`. `src/process-tree.ts` reads `/proc` on Linux; a test that lists processes does the same.
- **Compiled builds.** Build for this machine (`bun-<platform>-<arch>`), not a fixed release target, so the copy can run here (`test/version.test.ts`).

## 8. Tests that need herdr-core

Most tests use a fake transport or a fake `hc`, and need no core.
Tests that need a real core start a private one with `startPrivateCore` from `test/private-core.ts`.

- It runs in its own `HC_SESSION` with its own state folder. It never touches the owner's session.
- It is stopped and its folder deleted at the end.
- `findHc()` returns nothing when `hc` is not installed, and such tests skip themselves with `describe.skipIf(findHc() === undefined)`.

Some proofs cost model tokens and run only when asked:

| Proof | Command |
| --- | --- |
| Every installed harness reaches working, then idle | `FLEET_PROOF_LAUNCH=1 bun test --timeout 300000 test/ship-proof.test.ts` |
| Dispatch to real Claude Code | `FLEET_PROOF_LAUNCH=claude-code bun test --timeout 300000 test/dispatch-proof.test.ts` |
| One Ship Class does a whole Task | `FLEET_PROOF_CLASS=<class> bun test --timeout 600000 test/class-dispatch-proof.test.ts` |
| Event subscription works on this machine | `bun run verify:events` |
| The real herdr-app window tests | `FLEET_UI_TESTS=1 bun test test/<name>.test.ts` |

## 9. Adding a Ship Class

A Ship Class is a harness: the program an agent runs in, such as Claude Code.
Each class is one data entry in `SHIP_CLASSES` in `src/adapters.ts`. Adding a class is adding one entry.

```mermaid
flowchart LR
  entry[SHIP_CLASSES entry] --> launch[launchAgent]
  launch -->|argv list| run[terminal.run in berth]
  run --> label[label fleet.class=name]
  label --> wait{core reports idle?}
  wait -- trust prompt on screen --> answer[press the listed keys]
  answer --> wait
  wait -- idle --> msg[send the brief]
  wait -- ended or login prompt --> fail[launch fails, terminal removed]
```

1. Add an entry to `SHIP_CLASSES`. The required fields:
   - `name`: the label value and the CLI argument, such as `claude-code`.
   - `description`: a short name for people.
   - `program`: the program, found through PATH.
   - `args`: arguments that always go first.
   - `modelFlag` and `cheapModel`: the flag that picks a model, and the cheapest model for proof runs.
   - `trustPrompts`: screen text to watch for while starting, and the keys that answer it.
2. Add optional fields only when the harness needs them:
   - `messageFlag` when the program takes the first message as an argument (Antigravity's `-i`).
   - `runsToEnd` when the program does the brief and ends, without reporting status.
   - `loginPrompts` and `requireProgram` so a missing program or a sign-in screen is a blocker, never a fallback to another class.
   - `maxLive` and `workerName` to cap how many run at once.
   - `env`, `wrapBrief`, `routing`, `mcpServer`, `transcripts` for model routes and logs.
3. Add tests to `test/adapters.test.ts`. They run the adapter against a scripted client and the fake harness `test/fixtures/fake-harness.mjs`.
4. If you can, run the real proof, and record what was proven on each system in `docs/ship-classes.md`.
5. Try it: `fleetctl agent launch <class>`, then `fleetctl agent ls`, then `fleetctl agent close <terminal>`.
   Then `fleetctl dispatch <task> --class <class>`.

Status words come from the harness (an OSC 7501 report to herdr-core), not from reading the screen.
A harness that does not report status needs `runsToEnd`.

A launch argument that skips approvals or turns off a harness's sandbox changes [ADR 0002](../../adr/0002-ship-class-approvals-and-the-berth-boundary.md) in the same change.

## 10. Adding a screen to FleetView

FleetView's screens are JavaScript files in `mods/fleet-view/`.
A screen never keeps its own state. It runs a `fleetctl` command with `--json` and draws the answer.

The Board tab (`boardview.js`) is a good small model to copy.

```mermaid
flowchart TB
  tabs[toolbar.js PROJECT_TABS] -->|user clicks Board| ws[workspace.js projectView]
  ws -->|case board| bt[boardTab in boardview.js]
  bt --> ensure[ensure: load at most every ON_SCREEN_EVERY ms]
  ensure -->|fleetctlFor fleet, board, json, root| cli[fleetctl board --json]
  cli --> data[JSON]
  data --> notify[cx.notify - redraw]
  notify --> bt
```

To add a tab to a spacedock's page:

1. **Add the command first.** Give `fleetctl` the read command the screen needs, with `--json`. Test it in `test/`. See [Adding a fleetctl command](#11-adding-a-fleetctl-command).
2. **Write the view.** Make `mods/fleet-view/<name>view.js` that exports a function such as `boardTab(ws, t, p)`.
   - Load data with `fleetctlFor(p.fleet, [...], { json: true, root: ... }, timeoutMs)` from `lib.js`. Passing `p.fleet` makes it work for another machine's fleet too.
   - Keep the loaded data in one global object, and reload no faster than `ON_SCREEN_EVERY` and not while `refreshPaused()`.
   - Call `cx.notify()` when data arrives, so the screen redraws.
   - Build the view with `div`, `h_flex` and `v_flex` and the sizes and colours from `tokens.js` (`T`). Reuse `card`, `iconEl` and `emptyLine`.
   - Reach files only through `safefs.js`, never the app's `fs` directly.
3. **Route to it.** Import it in `workspace.js` and add a `case` in `projectView`.
4. **Show the tab.** Add `["<key>", "<Label>"]` to `PROJECT_TABS` in `toolbar.js`.
5. **Test it.** Load the module under test with the stand-ins in `test/fleet-view-stubs.ts` (`installStubs`), which fake `gpui-kit`, `gpui-base` and `herdr`. Note that `installStubs` replaces the mock for every later file in the run; tests that share one host mock use `test/herdr-mod-mock.ts`.
6. **Check the mod loads.** Run `herdr-app check mods/fleet-view`. It exits 0 when the mod loads cleanly.
7. **Check the verb map.** Run `bun run generate:verbs -- --check`. If it names your new call, add an entry to `docs/verb-map.json` and run `bun run generate:verbs`.
8. **See it in the window.** Run `fleetctl install ui`, open herdr-app, and open the tab. Take a screenshot with `herdr-app shot <file>.png`.

A whole new part of the window (not a tab) is a new role: add it to `ROLES` in `main.js` and add a block with that role to `layouts/fleet-view.json`.

## 11. Adding a fleetctl command

1. Put the logic in `src/<name>.ts` and the argument handling in `src/<name>-cli.ts`.
2. Wire it in `src/cli.ts`.
3. Add it to `FLEETCTL_COMMANDS` in `src/agents-lint.ts`. A test requires the table's first words to match `fleetctl`'s usage line, so a new command goes in both.
4. Never start a program from a shell line. Pass a list of words (`argv`) to the terminal operations.
5. Never start or stop herdr-core from `fleetctl`. With no core, exit 1 with `core_not_running`.
6. Write a test in `test/<name>.test.ts` with a throwaway `FLEET_HOME`.
7. Add a section to `docs/development.md` with the command, what it does, and its check command.

`fleetctl lint agents` fails when `AGENTS.md` names a `fleetctl` command that does not exist.

## 12. Generated files

Some files are made from other files. Never edit them by hand. Each generator writes nothing when the output is unchanged, and has a `--check` mode for tests.

| Generated file | Made from | Command |
| --- | --- | --- |
| `src/herdr/types.ts` | `src/herdr/schema.json` (saved output of `hc schema`) | `bun run generate:herdr` |
| `src/supervisor-contract.generated.ts` | `docs/supervisor-contract.md` | `bun run generate:contract` |
| `docs/verb-map.md` | `docs/verb-map.json` and the screens' source | `bun run generate:verbs` |
| `ui-history.json` | every committed version of the UI files | `bun scripts/generate-ui-history.ts` |

### The manuals site is never committed

`docs/manuals/site/` (the searchable manuals website, with its `search-index.js`) is built by `bun run docs:site` and ignored by git.
A branch never carries it, so two branches that both edit a manual merge without a conflict (bug B25).
`bun run pages:publish` builds it into the copy of `HEAD` it publishes, so GitHub Pages still serves it.
Run `bun run docs:site` only to read the site on your own machine.

### The docs update publishes itself

Merged work that changes the manuals opens one decision, "The manuals changed: publish the docs update?", and there is never more than one.
With `[docs] auto_publish = true` in `.fleet/ops.toml`, it publishes the site by itself instead, on a machine where Docker answers, and says so once in the First Mate chat; only a failed publish then opens the decision.
Choosing either publish runs `bun run pages:publish` once for all of them, on a machine where Docker answers: this one, else the Mac named in `.verify-sectors.json`. The decision then shows on the Decisions page whether it is publishing, published, or why it failed; `fleetctl hold publish-docs <id>` tries again. **Not now** publishes nothing.
A new question offers three choices: **Publish this and later changes** (recommended, a yes that lasts), **Publish this once**, and **Not now**. Only an answer to such a question lasts; an answer given before this counts once. Your answer holds until you change it: after **Publish this and later changes**, later manuals changes publish with no new question; after **Not now**, nothing is published and you are not asked again. To change it, tell the First Mate (`fleetctl hold docs-answer publish|not-now|ask`). A First Mate's own answer does not hold. An answer you type in your own words stops publishing until the First Mate, who is told your words, sets which you meant. A deferred question stops publishing until it is answered. A stop given while the Mac builds holds back the push; a machine with GitHub access pushes by itself as soon as it has built, so a stop given during that build is too late.
When the build machine cannot push, the machine that took the answer brings the staged `gh-pages` commit back over ssh and pushes it, and the decision says where it pushed.
Details: [the docs update decision](../../development.md#the-docs-update-decision-task-p2ss1sh1t20).

### The supervisor contract

`docs/supervisor-contract.md` is the First Mate's contract.
It is built into every compiled `fleetctl`, so `fleetctl hq` needs no file beside the program.
`fleetctl hq` writes it into the First Mate's folder as `AGENTS.md`, with a `CLAUDE.md` that loads it.

```mermaid
flowchart LR
  md[docs/supervisor-contract.md] -->|bun run generate:contract| gen[src/supervisor-contract.generated.ts]
  gen -->|bun run release| bin[fleetctl binary]
  bin -->|fleetctl hq| fm[first-mate/AGENTS.md + CLAUDE.md]
  md -->|fleetctl lint agents| lint{every fleetctl command real?}
```

After you edit the contract:

1. `bun run generate:contract`
2. `bun run fleetctl lint agents docs/supervisor-contract.md`
3. `bun run check` (a test fails if the generated file is stale)

### The herdr-core client

When herdr-core changes its methods, save the new `hc schema` output over `src/herdr/schema.json` and run `bun run generate:herdr`.
Then run `bun test test/herdr.test.ts`.

## 13. Release and upgrade

```mermaid
flowchart LR
  src[source checkout] -->|bun run release| dist[dist/ - 4 binaries + layouts, mods, themes, insignia]
  dist -->|bun run release:verify| ver{prints version, commit, date?}
  src -->|bun run upgrade| up[build this system's binary, then its fleetctl upgrade]
  up --> place[replace installed fleetctl and the one on PATH]
  place --> ui[fleetctl install ui]
  ui --> check[herdr-app check each mod]
```

- `bun run release` builds one single-file program per target into `dist/` with `bun build --compile`: macOS arm64 and x64, Windows x64 and arm64, Linux x64 and Linux arm64. It works from any of the three systems. The version comes from `package.json` and is built in.
- `bun run release:publish` publishes a release from this machine (`--dry-run` only checks and prints). It runs `bun run check` and `bun run verify:sectors`, builds, packs the Windows, macOS and both Linux binaries (the macOS and Linux ones with mode 0755 inside their archives), writes `dist/SHA256SUMS`, tags `v<version>` and creates a GitHub pre-release. It refuses when the tag already exists here or on origin, or when local `main` differs from origin's `main`. A failure after the tag removes the local tag. Nothing is built on GitHub. All six builds are published (decision D27; D22 left Linux out of 0.1.0).
- `bun run release:stage` builds, packs and checksums the same files from any branch and writes the notes and a draft release text (`dist/release-draft.md`, with install steps), then stops: no tag, no push, no GitHub release. Install and prove the staged archives first; publishing is the owner's call.
- `bun run release:verify` runs this system's build with `--version` and checks the output.
- `bun run upgrade` builds this system's program, copies the UI package beside it, and runs its `upgrade`.
- `fleetctl upgrade` replaces the `fleetctl` the installed mod runs and the one on `PATH`, then runs `fleetctl install ui`, then reads the new `--version`. From a source checkout it upgrades the UI only.
- `fleetctl install ui` never overwrites something it did not install. Use `--force` only when you mean it.
- Nothing is built or tested on GitHub. All checks run on the owner's machines.
- `bun run pages:publish` builds the Pages site here (the manuals site first, then the github-pages Jekyll in Docker, under `.fleet/pages/`) and pushes the built files to the `gh-pages` branch. `--dry-run` builds, lists the files and pushes nothing. `--commit <sha>` builds that commit whatever the working tree holds. Docker Desktop must be running. GitHub Pages must serve from `gh-pages` (root); `fleetctl doctor` warns when it does not.
- The one-line installers `scripts/install.sh`, `scripts/install.ps1` and `scripts/install.cmd` are copied to the root of the Pages site by `pages:publish`; a missing one stops it. The Pages site leaves out `dev/`, `src/`, `containers/` and `CHANGELOG.md`.
- `bun run verify:sectors` runs `bun install && bun run check` on every paired Sector (the fleet setting `paired_sectors`, by default `windows` and `macos`): here, and on the others through `hc exec --on`. It prints one pass or fail line for each. A Linux Sector takes part once it is in the list (ADR 0003). It needs no config file: each machine and its FleetCommand checkout come from the fleet (`fleetctl sector here` and `fleetctl spacedock ls` on each machine). On the other machines the tests run in 8 slices, each its own `hc exec` call, since herdr-core ends one call after 600 s. Untracked files in another machine's checkout fail that machine's line with the files named, before any test runs.
- `bun run smoke:linux` runs a Linux smoke test: on the Mac, the smoke steps and the test suite in each of the six Linux containers over SSH, with one pass or FAIL line per distribution (`--only <name>`, `--no-suite`); on Windows, the smoke steps through WSL. It is not part of `bun run check`.
- `bun run linux:containers` rebuilds and starts the six Linux containers (Ubuntu, Debian, Fedora, Rocky, Arch, x86_64 Ubuntu) on the Mac, checks each over SSH and joins each to the Mac's fleet as a Sector (`fc-ubuntu` and so on, shown by `fleetctl sector ls`). It refuses to run anywhere but the Mac. See `containers/linux/README.md`.

## 14. What never to commit

The repository will be public later (decision D6). The full rules are in [`docs/what-not-to-commit.md`](../../what-not-to-commit.md).

- No secrets, keys or tokens. Reach a secret with `fleetctl secret`. Build sample keys at run time in tests.
- No absolute home paths such as `/Users/<name>/` or `C:\Users\<name>\`. Use `~` or `<home>`.
- No personal names. Say "the owner".
- No third-party code without a known licence, recorded in `NOTICE`.
- No trailer lines in commit messages (`Co-Authored-By:`, `Signed-off-by:` and the like). The `commit-msg` hook refuses them.
- Add files by name. Never stage stray folders.

`bun run check:secrets` and the `pre-commit` hook scan for secrets and home paths.

## 15. On a Mac

- Turn on the hooks with `git config core.hooksPath .githooks`. If git says a hook "was ignored because it's not set as executable", run `chmod +x .githooks/pre-commit .githooks/commit-msg`.
- Check the mod with `herdr-app check mods/fleet-view`. If `herdr-app` is not on `PATH`, use `~/Applications/Herdr.app/Contents/MacOS/Herdr` or `/Applications/herdr-app.app/Contents/MacOS/herdr-app`.
- The release build for this system is `dist/fleetctl-macos-arm64`.
- A private herdr-core keeps its state folder under `/tmp`, so the socket path stays under macOS's 104-byte limit.
- macOS links `/var` to `/private/var`. Compare paths with `realpathSync` (the preload keeps both spellings of the temporary folder).
- Pictures for the manuals are taken by `bun scripts/manual-pictures.ts`, and only of its made-up fleet (`docs/what-not-to-commit.md`).
- The Linux containers run here and only here: `bun run linux:containers` rebuilds them, checks each over SSH and joins each to this Mac's fleet as a Sector (`containers/linux/README.md`). Never run Docker on the PC.
- The macOS release binary is ad hoc signed (decision D24). When you test a browser download, follow the Gatekeeper steps in the Installation Guide.
- The Berth sandbox is a fleet setting, off by default (decision D25). On a Mac, `fleetctl sandbox on` needs no setup; on Windows the Commander account must exist first (see On Windows).
- zsh does not split `$files` into words. To run the test files that match a pattern, use `git grep -l <pattern> -- test | xargs bun test`.

## 16. On Windows (PC)

This is the Board tab on the PC, the screen section 10 uses as its model, drawing `fleetctl board --json` of a made-up fleet.

![The Board tab on the PC: Planets, Ships and Targets read from the plan store](img/pc-project-board.png)

### Set up on the PC

- The checkout is `C:\Code\FleetCommand`. Commanders work in `C:\Code\FleetCommand\.fleet\spacedock\cmd-<task>`, each a git worktree on `fleet/cmd/<task>`.
- The owner's PC has Bun 1.4.2 at `%USERPROFILE%\.bun\bin\bun.exe`, Git 2.53 for Windows and PowerShell 7.7.
- The same commands work in PowerShell and Git Bash.
- Keep LF line endings. Do not let an editor turn them into CRLF.
- Never commit `C:\Users\<name>\…` paths. Write `%USERPROFILE%`, `%LOCALAPPDATA%` or `~`. The pre-commit hook refuses them once `git config core.hooksPath .githooks` is set.

### Tests on the PC

- Never assign a new object to `process.env` (`process.env = saved`). On Windows that cuts it off from the real environment, so later changes to `TEMP` or `TMP` no longer reach `os.tmpdir()`. Change keys in place instead.
- A test that opens a window also sets `HERDR_APP_HOME`, uses a private core, and waits for the owner to be idle (`holdForOwner`, which reads `GetLastInputInfo` on Windows).
- `FLEETCTL_NO_ICON=1` from the preload means tests never rewrite the real `herdr-app.exe`. `bun test test/insignia.test.ts` uses a copy of a system program in its place.

### Other PC notes
- Check the mod with `herdr-app.exe check mods/fleet-view`, installed at `%LOCALAPPDATA%\Programs\herdr-app\herdr-app.exe`.
- The release build for this system is `dist/fleetctl-windows-x64.exe`.
- `bun run test` runs the files in 4 processes because one Bun process running every file sometimes crashed with a segmentation fault on Windows (ticket 33).
- Removing a worktree that holds dependencies can fail with "Filename too long". FleetCommand falls back to deleting the folder with long-path names. Berth code runs git with `-c core.longpaths=true` on every call, because berths sit deeper than the repository; do the same in new code that runs git on a berth.
- A program that was just closed can hold its folder for a moment. Retry folder removal for a few seconds instead of failing at once.
- `fleetctl upgrade` renames the running `fleetctl.exe` to `fleetctl.exe.old` before it places the new one, because a running program cannot be overwritten. If the `.old` file is still in use, the old copy gets a dated name.
- A test that checks "no PowerShell process started" counts only processes that come from its own process, not every PowerShell on the machine.
- `fleetctl sandbox setup --apply` changes the PC's accounts and file rights (decision D26). The tests never run it; they use stand-ins for the administrator check and the script run. Run it by hand only on a PC you own.
- `bun run smoke:linux` on Windows needs WSL with git, sh and node. Without WSL it prints `linux smoke: SKIPPED` and exits 0. On the Mac it needs the containers running (`bun run linux:containers`); one SSH does not reach is a `FAIL`. Its test suite runs the last commit, not uncommitted changes.
- `test/pre-commit-hook.test.ts` links the repository's `node_modules` into a scratch repo. In a berth without its own `node_modules` it finds them by walking up the folders; if it still fails with "command not found" for Biome or tsc, run `bun install` in the berth.

## Index

- GitHub Actions (not used): [The one check: `bun run check`](#3-the-one-check-bun-run-check)
- `afterAll`: [Tests with a throwaway `FLEET_HOME`](#5-tests-with-a-throwaway-fleet_home)
- `agents-lint`: [Adding a fleetctl command](#11-adding-a-fleetctl-command)
- berth: [How work flows from a Task to main](#4-how-work-flows-from-a-task-to-main)
- Biome: [The one check: `bun run check`](#3-the-one-check-bun-run-check)
- Board tab: [Adding a screen to FleetView](#10-adding-a-screen-to-fleetview)
- `bun run check`: [The one check: `bun run check`](#3-the-one-check-bun-run-check)
- `bun run test`: [The one check: `bun run check`](#3-the-one-check-bun-run-check)
- commit hooks: [What never to commit](#14-what-never-to-commit)
- `dev/`, `fleetctl dev`: [Repo layout](#2-repo-layout)
- contract generation: [The supervisor contract](#the-supervisor-contract)
- docs update decision: [The docs update publishes itself](#the-docs-update-publishes-itself)
- `.fleet/merge-check`: [How work flows from a Task to main](#4-how-work-flows-from-a-task-to-main)
- `FLEET_GATE_SLACK`: [The test preload rules](#6-the-test-preload-rules)
- `FLEET_HOME`: [Tests with a throwaway `FLEET_HOME`](#5-tests-with-a-throwaway-fleet_home)
- `FLEET_UI_TESTS`: [The one check: `bun run check`](#3-the-one-check-bun-run-check), [Tests that need herdr-core](#8-tests-that-need-herdr-core)
- `FLEETCTL_COMMANDS`: [Adding a fleetctl command](#11-adding-a-fleetctl-command)
- `fleetctlFor`: [Adding a screen to FleetView](#10-adding-a-screen-to-fleetview)
- `FLEETCTL_NO_ICON`, `FLEETCTL_NO_PALACE`: [The test preload rules](#6-the-test-preload-rules)
- fake harness: [Adding a Ship Class](#9-adding-a-ship-class)
- `generate:herdr`: [The herdr-core client](#the-herdr-core-client)
- `generate:verbs`: [Generated files](#12-generated-files)
- generated files: [Generated files](#12-generated-files)
- manuals site: [The manuals site is never committed](#the-manuals-site-is-never-committed)
- hang guard: [Tests that must not depend on machine speed](#7-tests-that-must-not-depend-on-machine-speed)
- `holdForOwner`: [Tests on the PC](#tests-on-the-pc)
- `herdr-app check`: [Adding a screen to FleetView](#10-adding-a-screen-to-fleetview)
- `herdr-app shot`: [On a Mac](#15-on-a-mac)
- `core.hooksPath`: [Set up](#1-set-up)
- `install ui`: [Release and upgrade](#13-release-and-upgrade)
- installers, one-line: [Release and upgrade](#13-release-and-upgrade)
- `installStubs`: [Adding a screen to FleetView](#10-adding-a-screen-to-fleetview)
- `linux:containers`: [Release and upgrade](#13-release-and-upgrade), [On a Mac](#15-on-a-mac)
- merge guard: [How work flows from a Task to main](#4-how-work-flows-from-a-task-to-main)
- Mac notes: [On a Mac](#15-on-a-mac)
- never lose work: [How work flows from a Task to main](#4-how-work-flows-from-a-task-to-main)
- `onPass`: [Tests that must not depend on machine speed](#7-tests-that-must-not-depend-on-machine-speed)
- PC notes: [On Windows (PC)](#16-on-windows-pc)
- preload: [The test preload rules](#6-the-test-preload-rules)
- `process.env` on Windows: [Tests on the PC](#tests-on-the-pc)
- private core: [Tests that need herdr-core](#8-tests-that-need-herdr-core)
- proof runs: [Tests that need herdr-core](#8-tests-that-need-herdr-core)
- release: [Release and upgrade](#13-release-and-upgrade)
- `release:publish`: [Release and upgrade](#13-release-and-upgrade)
- repo layout: [Repo layout](#2-repo-layout)
- `safefs.js`: [Adding a screen to FleetView](#10-adding-a-screen-to-fleetview)
- scratch folders: [Tests with a throwaway `FLEET_HOME`](#5-tests-with-a-throwaway-fleet_home)
- secrets: [What never to commit](#14-what-never-to-commit)
- `setSystemTime`: [The test preload rules](#6-the-test-preload-rules)
- `--skip-check`: [How work flows from a Task to main](#4-how-work-flows-from-a-task-to-main)
- Ship Class: [Adding a Ship Class](#9-adding-a-ship-class)
- `SHIP_CLASSES`: [Adding a Ship Class](#9-adding-a-ship-class)
- Berth sandbox: [On a Mac](#15-on-a-mac), [On Windows (PC)](#16-on-windows-pc)
- `fleetctl sandbox setup`, `FleetCommander`: [On Windows (PC)](#16-on-windows-pc)
- Gatekeeper: [Release and upgrade](#13-release-and-upgrade), [On a Mac](#15-on-a-mac)
- supervisor contract: [The supervisor contract](#the-supervisor-contract)
- `test-all.ts`: [The one check: `bun run check`](#3-the-one-check-bun-run-check)
- left-behind file (`strayProblems`): [The one check: `bun run check`](#3-the-one-check-bun-run-check)
- `track-processes.ts`: [The test preload rules](#6-the-test-preload-rules)
- upgrade: [Release and upgrade](#13-release-and-upgrade)
- `verify:sectors`: [Release and upgrade](#13-release-and-upgrade)
- `workspace.js`: [Adding a screen to FleetView](#10-adding-a-screen-to-fleetview)
- WSL: [On Windows (PC)](#16-on-windows-pc)
