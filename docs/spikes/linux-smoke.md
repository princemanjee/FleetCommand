# Linux smoke tests through WSL

Plan task 117, decision D12. Question: does fleetctl run on Linux, from a binary built on Windows, through the phase 1 gate's commission, dispatch and teardown steps?

Setup: Windows 11 (x64), Bun 1.4.2, WSL 2 distribution `kali-linux` (kernel 6.6, x86_64) with git 2.50, sh and node. The distribution has no `hc` (herdr-core) and no Bun. Run with `bun run smoke:linux`; `scripts/linux-smoke-run.ts` (over `scripts/linux-smoke.ts`) builds `fleetctl-linux-x64` with `bun build --compile --target=bun-linux-x64`, copies it into a temporary directory in the distribution, runs the steps there with `HOME` and `FLEET_HOME` inside that directory, and removes it. Nothing was installed or configured in the distribution or on Windows.

## Result

All 12 steps passed. The output below is the run, unedited apart from the run's folder name.

```
fleetctl linux smoke (through WSL)
distribution: Linux 6.6.87.2-microsoft-standard-WSL2
PASS version: fleetctl --version prints the package version
PASS commission: a sample repository is commissioned, .fleet/ and its charter exist
PASS charter: fleetctl charter check accepts the new charter
PASS doctor: fleetctl doctor finds nothing wrong
PASS task: a plan is stored and a task is added to its Ship
PASS fake-core: the fake core is listening on its socket
PASS dispatch: a Commander is dispatched into .fleet/spacedock/ and its berth exists
PASS agents: fleetctl agent ls --json lists the Commander
PASS inbox: a steering message is listed after send, gone after ack
PASS report: the Commander reports done from its berth and the ledger takes it
PASS teardown: fleetctl teardown closes the terminal and removes the berth, and a second run does nothing
PASS clean: no terminal and no berth is left, and git worktree list shows only the repository
cleanup: removed /tmp/fleetsmoke-XXXXXX in the distribution
linux smoke: PASS (12 of 12 steps)
Not tested on Linux:
- A real herdr-core: the distribution has no `hc` program, so dispatch and teardown ran against scripts/linux-smoke/fake-core.mjs. It keeps terminals in memory and starts no program, so no real terminal was opened, no program ran in one, and herdr-core's own behaviour on Linux (sockets, labels, status reports) was not exercised.
- Gate 1 steps `core` (a private herdr-core), `sector`, `events` and `status`: each needs a real core (`hc machine ls`, the event stream, a harness that reports `working` then `idle`).
- The Herdr window naming of a dispatched Commander (needs the `herdr-app` program).
- A real Ship Class: no harness (claude-code, codex) was launched; the fake core never runs the class's program.
- The test suite (`bun run check`) on Linux: the distribution has no Bun, and the smoke test runs only the compiled binary.
- Linux arm64: only the x64 binary is built.
- Every fleetctl command not named above, and the operating system secret store (needs a Linux secret service).
```

`fleetctl --version` printed `0.1.0`, the `package.json` version. After the run `/tmp/fleetsmoke-*` did not exist in the distribution and no `fake-core` process was left.

## What the core was

Dispatch and teardown need a terminal core, and the distribution has none. The steps ran against `scripts/linux-smoke/fake-core.mjs`, a small JSON-RPC server (node, a Unix socket, `HC_SOCKET`) that keeps terminals in memory. It answers `hello` and the `terminal.run`, `get`, `list`, `read`, `send`, `keys`, `label`, `kill` and `rm` calls the two commands make, and starts no program. So the run proves fleetctl's own side of commission, dispatch (berth, brief, labels, ledger) and teardown on Linux; it does not prove a real terminal. The compiled binary used the same socket client it uses for a real core.

## Not tested on Linux

- A real herdr-core: the distribution has no `hc` program, so dispatch and teardown ran against scripts/linux-smoke/fake-core.mjs. It keeps terminals in memory and starts no program, so no real terminal was opened, no program ran in one, and herdr-core's own behaviour on Linux (sockets, labels, status reports) was not exercised.
- Gate 1 steps `core` (a private herdr-core), `sector`, `events` and `status`: each needs a real core (`hc machine ls`, the event stream, a harness that reports `working` then `idle`).
- The Herdr window naming of a dispatched Commander (needs the `herdr-app` program).
- A real Ship Class: no harness (claude-code, codex) was launched; the fake core never runs the class's program.
- The test suite (`bun run check`) on Linux: the distribution has no Bun, and the smoke test runs only the compiled binary.
- Linux arm64: only the x64 binary is built.
- Every fleetctl command not named above, and the operating system secret store (needs a Linux secret service).

## Release build

`bun run release` now builds three artifacts into `dist/`: `fleetctl-windows-x64.exe`, `fleetctl-macos-arm64` and `fleetctl-linux-x64`. On Windows `bun run release:verify` ran the Windows binary (`0.1.0`), and the Linux binary printed `0.1.0` in WSL. The macOS binary was built here but not run, since this is not a Mac; it is produced by the same command as before and was last run on macOS in `docs/spikes/cross-compile.md`.

## Where it skips

`bun run smoke:linux` prints `linux smoke: SKIPPED (<reason>)` and exits 0 on macOS and on Windows without WSL or without a distribution holding git, sh and node. `test/linux-smoke.test.ts` covers the skip logic and the release target in the default suite (no process is started). The fake-core test and a real run run only with `FLEET_LINUX_SMOKE=1`; the default suite crashed Bun with a segmentation fault when they ran in it.

## Re-run

After the test was made opt-in, `FLEET_LINUX_SMOKE=1 bun test test/linux-smoke.test.ts` (7 pass, including the fake core and a real run) and `bun run smoke:linux` were run again: 12 of 12 steps passed, with the same output as above.
