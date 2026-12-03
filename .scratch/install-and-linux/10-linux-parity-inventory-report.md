# Report 10: Linux parity inventory (scout)

Issue: `.scratch/install-and-linux/issues/10-linux-parity-inventory.md`. Plan Task P2.SS1.SH1.T28 (mirror of P9.SS2.SH4.T10). Date: 2026-12-02. All work ran on the Mac, in the six Linux containers from `bun run linux:containers`, over SSH. No source change.

## Summary

The engine works on Linux. In all six containers, herdr-core 0.1.22 runs, `fleetctl doctor` passes, and the watcher starts, reports its status and stops. The 12 smoke steps (commission through clean, with dispatch against the fake core) pass in every container. The test suite fails 23 to 27 tests per distribution. They come down to **14 gaps**: 7 in the product, 4 in the tests or the container images, and 3 carried over from Report 11. The biggest gap is that **a Sector is either `windows` or `macos`**. On Linux, `sectorOf()` returns `null`, so the merge guard never records a pass and `pr merge` always refuses. Memory Alpha and Conduits crash or refuse, and `verify:sectors` will not run. That single cause accounts for 16 of the 23 failures common to every distribution.

The gaps are written below as plan Tasks, ready to file. Each one has its evidence and the distributions it affects. A scout changes no plan, so the supervisor files them. Each fix Task carries its own docs work item, as the spec requires.

## What was run

| What | How | Result |
| --- | --- | --- |
| Smoke run (dispatch, report, teardown, etc.) and test suite | `bun run smoke:linux` from branch `fleet/cmd/P2.SS1.SH1.T24` on commit `6a33fc5`. The logs are in that berth under `.fleet/linux/smoke/<c>-suite.log` | smoke 12/12 in all six; suite FAIL in all six (below) |
| Failing tests, re-run | `bun test <file>` in a fresh clone of `main` (`e4362dd`) at `/tmp/scout`, in fc-ubuntu, fc-fedora and fc-ubuntu-x64 | the same failures, except the two flaky ones (G12) |
| `fleetctl doctor` (full, no `FLEETCTL_NO_ESSENTIALS_CHECK`) | throwaway `FLEET_HOME`, private `HC_SESSION`, `hc server start`, a scratch repo after `commission` | `doctor ok` in all six. It reports herdr-app missing and no Ship Class installed, as expected for containers |
| Watcher | `fleetctl watch --background`, then `watch status`, then `watch stop` | started, running and stopped in all six |
| Merge guard | the suite's `pr-verify`, `pr-list`, `ship-verification` and `dev-gate5` tests, plus a reading of `src/pr-verify.ts` and `src/verify-sectors.ts` | **broken on Linux** (G1) |
| Secret store | `fleetctl secret set probe-x abc` | **fails in all six** (G3) |
| Probes for specific causes | `hc run --bg --keep` of the route stand-in server, `/proc/<pid>/environ`, `command -v` of helper programs, and `tar` in fc-ubuntu-x64 | see G4, G9 and G13 |

Suite totals (T24 run): Ubuntu arm64 2507 pass / 24 fail · Debian 2505 / 26 · Fedora 2498 / 27 · Rocky 2499 / 26 · Arch (x86_64, emulated) 2521 / 23 · Ubuntu x86_64 (emulated) 2520 / 24.

## Failing tests by gap

`all` means all six distributions.

| Test | Distributions | Gap |
| --- | --- | --- |
| verification: writes a result for each machine / a failed check is a fail / no paired machine means not run | all | G1 |
| pr list: shows the verification result from each machine | all | G1 |
| pr approve and merge (both tests) | all | G1 |
| verification results on Ship rows | all | G1 |
| dev gate 5: `pull-request` step | all | G1 |
| Memory Alpha: adopt / status / second hub refused | all | G2 |
| filing: report found after teardown / unreachable hub | all | G2 |
| Subspace Conduits: listed from both ends | all | G2 |
| secret (command line): get / remove | all | G3 |
| route in a private core: kept terminal reachable | Fedora, Rocky | G4 |
| dev gate 5: `alert` step | all | G5 |
| usage --json / report daily --json | all | G8 |
| dispatch --local (2) / dispatchTask with a local route (2) | all | G8 |
| a compiled build prints the version | all | G8 |
| fleetctl git: token never in the process list | Fedora, Rocky | G9 |
| two processes, one core: label/7501 order, reconnect | Debian | G9 |
| bug list is newest first | Ubuntu, Debian, Fedora, Rocky (native arm64) | G11 |
| a failed Scan pauses only itself | Fedora (passed on re-run) | G12 |
| end-to-end budget hold in a private core | Ubuntu x86_64 (passed twice on re-run) | G12 |

## Gaps to file as plan Tasks

### Product: `fleetctl` and herdr-core (parity first wave)

**G1. The merge guard cannot pass on a Linux Sector.** All distributions.
- Cause: `src/verify-sectors.ts` has `type Sector = "windows" | "macos"`, and `sectorOf()` returns `null` for `linux`. `verifyItem` (`src/pr-verify.ts:321`) then records every Sector as `not-run` with `unsupported local platform linux`, so `fleetctl pr merge` refuses: `no recorded pass for the head commit on windows (not-run) and macos (not-run)`. `bun run verify:sectors` throws `unsupported local platform "linux": run from Windows or macOS`. The watcher's verify job, `pr list`, the Ship rows and the topology all inherit this.
- Evidence: 8 suite failures in every container (table above), including dev gate 5 `FAIL pull-request`.
- Decision first: the Sector model must grow past two named machines (for example, the Sector name comes from the fleet settings or the herdr-core machine name, and the paired Sectors come from a list). This is a design choice for the owner or supervisor, with an ADR, before the code Task starts.

**G2. Memory Alpha and Subspace Conduits do not work on a Linux Sector.** All distributions.
- Cause: `localSector()` in `src/memory-alpha.ts:131` comes from the same `sectorOf()`, so it is `null` on Linux. `designate(null)` crashes with `TypeError: null is not an object (evaluating 'sector.startsWith')`, `isDesignatedHere` is never true, and `startHub` refuses with `Memory Alpha is written only on the windows Sector`. `BUILTIN_SECTORS` is `["windows","macos"]`. `src/migrate.ts`, `src/migrate-memory.ts`, `src/route.ts:115` and `src/providers.ts` use the same name.
- Evidence: 6 suite failures in every container (memory-alpha, memory-filing and conduit tests).
- Depends on the G1 decision. File it as its own Task, since it touches different modules.

**G3. No secret store on Linux.** All distributions.
- Cause: `src/secret-store.ts:76` uses `Bun.secrets` everywhere except the Mac. On Linux that needs libsecret and a running Secret Service (a D-Bus session plus a keyring). On five images: `libsecret not available`. On Arch, libsecret is present but fails with `Cannot spawn a message bus without a machine-id`. A headless Linux Sector, such as a server or a container, will usually have no keyring.
- Evidence: `fleetctl secret set probe-x abc` fails in all six. The suite's `secret get` and `secret remove` tests fail in all six with `the OS store would not give the value: libsecret not available`.
- Choice for the Task: require a Secret Service and say so plainly in `doctor`, or add a file-backed store for headless Linux, as the Mac already has its own keychain file (B20).

**G4. `fleetctl route start` binds StarFleet Command off loopback on Fedora and Rocky.**
- Cause: confirmed. A program in a herdr-core terminal on Fedora gets `HOSTNAME=fc-fedora` in its environment (read from `/proc/<pid>/environ`). On Ubuntu it does not. The RHEL-family `/etc/profile` exports `HOSTNAME`, and StarFleet Command (like its stand-in `test/fixtures/fake-starfleet.ts`) binds to `HOSTNAME`. So it listens on the container's address, and the loopback health check never answers. `src/route.ts` never sets `HOSTNAME`.
- Evidence: `route in a private core > a kept terminal runs the server` fails twice out of two on Fedora (20 s wait, `health endpoint not answering yet`). Running the stand-in server directly answers `200`.
- Fix direction: `route start` sets the bind address (`HOSTNAME=127.0.0.1` for a loopback route) in the terminal's environment.

**G5. The watcher raises no alert on Linux.** All distributions.
- Cause: `src/alerts.ts` has only a Mac and a Windows branch ("Linux raises nothing").
- Evidence: dev gate 5 `FAIL alert` (`the alert ran no notification command`) in every container. No image has `notify-send`.
- Fix direction: `notify-send` (libnotify) when it is present, and a plain skip line when it is not.

**G6. No Berth sandbox on Linux.** All distributions. Found by reading the code, not by a failing test.
- Cause: `src/berth-sandbox.ts:59`: `sandboxUnavailable()` returns `linux has no Berth sandbox`. Commanders on a Linux Sector run unconfined.
- Fix direction: a Linux sandbox (for example bubblewrap or Landlock). It needs a design decision. Design: `10-g6-linux-berth-sandbox-report.md` (Landlock through a launcher built into fleetctl). Built by task P2.SS1.SH1.T49 (D28): `src/berth-sandbox-linux.ts`.

**G7. The owner-wait pop-up and idle check do nothing on Linux.** All distributions. Found by reading the code.
- Cause: `src/owner-wait.ts:173` and `:238` handle only Windows (PowerShell) and the Mac (`ioreg`, `osascript`). On Linux the idle check returns `undefined` and no prompt is shown.
- Fix direction: belongs to the FleetView-on-Linux wave (a desktop is needed). On a headless Sector, fall back to a report.
- Fixed (task P2.SS1.SH1.T45): on a Linux desktop the idle time comes from GNOME's or KDE's idle monitor over D-Bus or `xprintidle`, and the pop-up is `zenity`; on a headless machine the step runs at once and prints one line saying so (`fleetctl owner wait` prints `headless`). See "Waiting for the owner" in `docs/development.md`.

### Tests and container images

**G8. The suite depends on the owner's machine.** All distributions. These fail on any clean machine, not only Linux.
- `usage --json` and `report daily --json`: the test sets `process.env.HOME` at run time, but Bun's `os.homedir()` does not follow it. This was checked on the Mac and on Linux, and both return the start-up home. `src/cli.ts:349` passes `homedir()`, so the command reads the real `~/.claude`. It passes on the Mac only because the owner's real logs are there.
- `dispatch --local` and `dispatchTask` with a local route (4 tests): they need a real `opencode` on `PATH` (`the opencode program was not found on PATH`).
- `a compiled build prints the version`: `test/version.test.ts` builds `bun-darwin-arm64` on every non-Windows system and then runs it, so on Linux `spawnSync` returns no output. It should pick the host's Linux target.

**G9. The suite needs `ps` and `node`, which the images lack.**
- `fleetctl git` token test (Fedora, Rocky): `processList()` runs `ps`, and the Fedora and Rocky images have no `procps-ng`, so the listing is `nullnull…`. `src/process-tree.ts`, which the test preload uses to find leftover processes, also needs `ps`.
- Two processes, one core (Debian): the test starts `node` in a core terminal (`spawn_failed: cannot start "node"`). No container has node. Only Debian failed in the T24 run.
- Fix direction: tests use `process.execPath` instead of `node`, and either the Fedora and Rocky images add `procps-ng` or the test reads `/proc`.

**G10. Emulated x86_64 Ubuntu `tar` failure (from Report 11): not reproduced.** In the running `fc-ubuntu-x64` Sector over SSH, and in a throwaway `docker run --rm --platform linux/amd64` of the same image, `tar czf` then `tar xzf` both exit 0. Report 11 saw `Cannot open: Function not implemented` with `HOME=/tmp/h`. File this as a small Task to reproduce it with Herdr's installer, or close it.

**G11. `bug list` ordering ties on fast machines.** Ubuntu, Debian, Fedora and Rocky (native arm64). It is not specific to Linux.
- Cause: `newestFirst` (`src/bugs.ts:238`) sorts by `created` (millisecond ISO), then by the bug number. Bugs from two projects created in the same millisecond sort by number (`alpha:B2` before `beta:B1`), not by the order they were made in.
- Fix direction: a finer or monotonic creation order, or a test that does not depend on timing.
- Also on the Mac: it was the only failure in `bun run check` (twice) in this berth on `main` `e4362dd` (2530 pass, 1 fail).

**G12. Flaky under parallel load (watch item).** `a failed Scan pauses only itself` (Fedora) and `end-to-end budget hold` (Ubuntu x86_64, emulated) each failed once while all six suites ran together. Each passed on re-run: the Scan test once and the budget hold twice. File one low-priority Task to harden their timing if they fail again.
- Scan test fixed (task P2.SS1.SH1.T53): not load, a millisecond tie. See "Suite failures left on the containers" below.
- Hardened in P2.SS1.SH1.T44. The Scan test's retry could be stamped in the same millisecond as the failed report, and the report then still paused the Scan; a report in the attempt's own millisecond now counts as before it (`src/assimilation.ts`, with a test that pins the tie). The budget hold test now fails plainly when the hold is never reached, and waits for one quiet second, not a fixed 300 ms, before it counts requests while held.

### Carried from Report 11 (Herdr app on Linux, branch `fleet/cmd/P2.SS1.SH1.T27`)

**G13. `fleetctl install ui` on Linux tries the REA tools through `brew` and `pip`.** It prints "brew is not on this machine". The install still succeeds, but the step assumes a Mac. All distributions.

**G14. Without a systemd user manager, herdr-core ends with whatever started it.** `hc server status` in every container shows `keeps_running_after_logout: null`, and `hc` says `no systemd user manager here`. This is fine for Sectors that a remote `hc` serves over SSH. It matters when a Linux machine should keep agents alive on its own. File it as a docs-and-doctor Task: `doctor` should say so, and the docs should name `loginctl enable-linger` on systemd hosts.

Not new Tasks, but to fold into existing ones:
- The desktop libraries the Herdr app needs per distribution family go to **Issue 12** (Linux one-line installer).
- `docs/development.md` "FleetView mod check" should name `~/.local/bin/herdr-app` for Linux, and the spec's line "Herdr publishes no Linux app install command" is out of date. Both belong to the FleetView-on-Linux work.

## Suite failures left on the containers (task P2.SS1.SH1.T53)

Found by the G12 and G6 workers on 3 Dec 2026 (`bun run smoke:linux`). Each was traced to its cause and fixed; none needed marking as not applicable.

| Test | Where it failed | Cause | Outcome |
| --- | --- | --- | --- |
| `a build machine that cannot push > the staged commit is brought back and pushed ...` (`test/docs-publish-run.test.ts`) | all six | `pushStagedHere` (`src/docs-publish-run.ts`) makes the new gh-pages commit with `git commit-tree` in a scratch repository. A machine with no git identity (the containers have no `user.email`) refuses: `fatal: unable to auto-detect email address`. The same would happen on any fresh machine that takes the answer. | Product fix: the scratch repository is given the staged commit's author, so the pushed commit keeps the build machine's author and the pushing machine needs no identity. The test now checks the author. |
| `a failed Scan pauses only itself, with the three choices` (`test/assimilation.test.ts`) | Rocky (also Fedora, Ubuntu and Debian in earlier runs; flaky) | Not load. `failedReport` (`src/assimilation.ts`) counts a failed report unless its time is before the retry's `since`. Both are millisecond times, so on a fast machine a failed report and the owner's retry in the same millisecond left the Scan paused after the retry. | Product fix: a retry's `since` is at least one millisecond after the failure it answers. New test `a retry clears the failure it answers, even one stamped at or after the retry's time` fails without the fix. |
| `the opencode class > runs the brief with opencode run ...` (`test/adapters.test.ts`) and `opencode on a local route > the server is a provider ...` (`test/local-route.test.ts`) | Arch, Ubuntu x86_64 (emulated) | The tests name an `opencode` that does not exist, so the `run --help` probe must read as "help cannot be read" and keep `--standalone`. Under Docker's x86_64 emulation on the Mac, Bun reports a program it cannot start as exit 127 with no output, not as `ENOENT`, so `probeProgram` (`src/adapters.ts`) took that empty text as help that names no flag and dropped `--standalone`. | Product fix: exit 127 with no output is also help that cannot be read. New test in `test/b23-opencode-start.test.ts`. |
| `the Mac installer's dry run` (all four tests, `test/installers.test.ts`) | Arch, Ubuntu x86_64 (emulated) | The emulator (Rosetta) writes `~/.cache/rosetta` into whatever home a program starts with, so the test's "the home is unchanged" check saw a change the installer did not make. | Test fix: the home comparison leaves out `.cache/rosetta` only; anything else the installer wrote under `.cache` still fails it. Not marked not-applicable: the dry run is plain `sh` and its behaviour is the same on Linux. |
| `spacedocks screen > viewed from macOS: ...` (`test/spacedocks-screen.test.ts`) | Arch, Ubuntu x86_64 (emulated) | The test spawns the real `fleetctl` about 100 times. The file gave each test 60 s, less than the suite's 120 s; under emulation it took 80 s alone. | Test fix: 240 s per test in that file. |
| `the Mac installer's dry run > on a bare Mac ...` and `... with no release published ...` (`test/installers.test.ts`) | Arch, after the Rosetta fix | The test's base PATH was `/usr/bin:/bin`. The Arch image links `bun` and `hc` into `/usr/bin` (Dropbear's command PATH has no `/usr/local/bin`), so the "bare Mac" found both installed. | Test fix: the base PATH is a private folder linking every program in `/usr/bin` and `/bin` except those the installer looks for (`bun`, `gh`, `hc`, `herdr-core`, `herdr-app`, `brew` and the agent programs). |
| `end-to-end budget hold and resume in a private core > 0.01 daily limit holds Ship ...` (`test/shield-hold.test.ts`) | Arch, with all six suites running (G12; earlier on Ubuntu x86_64) | A race. `recordBudgetRefusal` (`src/shield.ts`) placed the hold with no agents, interrupted the working agents, and only then wrote `held_agents`. The test waits for "held and both idle", so under load it read the hold in between and found `held_agents: []`. | Product fix: the agents are written to the hold before any is interrupted (merged with any a second refusal already added). A run that dies mid-interrupt now also leaves resume the list. Passed alone 3 of 3 on Arch before the fix; it could not be made to fail on demand, so the proof is the full run below. |

Proof: `bun run smoke:linux` on commit `f061db9`, all six containers at once: `linux smoke: PASS (all 6 distributions)`. Smoke 12 of 12 in each; suite 0 fail in each (Ubuntu, Debian, Arch, Ubuntu x86_64: 2725 pass, 48 skip; Fedora, Rocky: 2718 pass, 55 skip). `bun run check` on the Mac: 2726 pass, 47 skip, 0 fail. The run before the last two fixes (commit `e040fd9`) was green in five containers and failed three tests on Arch, the two rows above.

## Not tested here

- A real agent dispatch on Linux. The containers hold no agent program or sign-in, by design. Dispatch ran only against the fake core (smoke) and the suite's private-core tests.
- FleetView on Linux beyond Report 11's Ubuntu arm64 check.
- `fleetctl ship merge` end to end. It cannot pass the guard on Linux until G1 is fixed.

## Suggested order

1. Decide G1 (the Sector model past two machines), then fix G1 and G2.
2. G3 (secrets), G4 (route bind), G5 (alerts).
3. G8 and G9 (suite hygiene), so the per-distribution run can go green.
4. G6, G7, G13 and G14 with the FleetView-on-Linux wave. G10, G11 and G12 as small Tasks.

## Reproduce

These commands run on the Mac only. Replace `<port>` with 2221 to 2226 (see `containers/linux/README.md`):

```sh
ssh -p <port> fleet@127.0.0.1
git clone -q ~/FleetCommand /tmp/scout && cd /tmp/scout && bun install --frozen-lockfile
bun test test/pr-verify.test.ts test/memory-alpha.test.ts test/route.test.ts test/reports.test.ts
export FLEET_HOME=$(mktemp -d) HC_SESSION=probe XDG_STATE_HOME=$(mktemp -d); hc server start
bun src/cli.ts secret set probe-x abc      # G3
bun src/cli.ts watch --background && bun src/cli.ts watch status && bun src/cli.ts watch stop
hc server stop
```
