# Linux containers (on the Mac only)

Six Linux containers where Linux parity is worked on. They are built and run on the Mac (reached at 10.0.0.214), never on the PC: Docker on the PC caused the 2026-11-29 kernel handle leak.

| Container | Distribution | Platform | SSH port on the Mac |
| --- | --- | --- | --- |
| `fc-ubuntu` | Ubuntu LTS (`ubuntu:26.04`) | arm64, native | 2221 |
| `fc-debian` | Debian stable (`debian:stable`) | arm64, native | 2222 |
| `fc-fedora` | Fedora (`fedora:latest`) | arm64, native | 2223 |
| `fc-rocky` | Rocky Linux (`rockylinux/rockylinux:10`) | arm64, native | 2224 |
| `fc-arch` | Arch Linux (the official `archlinux:latest`, x86_64 only) | amd64, emulated | 2225 |
| `fc-ubuntu-x64` | Ubuntu LTS (`ubuntu:26.04`), keeps the x86_64 binary honest | amd64, emulated | 2226 |

No Alpine (its musl C library would become a side project).

## One command

On the Mac, from a checkout:

```sh
bun run linux:containers                 # rebuild and restart all six, then check each over SSH
bun run linux:containers -- --check      # only check the running containers
bun run linux:containers -- --dry-run    # print every step, change nothing
bun run linux:containers -- --only arch  # one container (repeatable)
bun run linux:containers -- --no-join    # build and check, but do not join the fleet
```

It refuses to run anywhere but macOS. It ends with one `pass` or `FAIL` line per container and exits 1 if any fails. A pass means: SSH answered with a key, the machine is the right architecture, git, Bun (pinned to the repository's version) and herdr-core (`hc --version`) are there, and FleetCommand is installed: the clone at `~/Documents/GitHub/FleetCommand` and `~/.local/bin/fleetctl --version` answering. A new container installs FleetCommand at first start, so the check waits for it: up to 10 minutes for a native container and 30 under emulation.

## Each container is a Sector

Every container that passes joins the Mac's fleet as a Sector named after it (`fc-ubuntu`, `fc-debian`, `fc-fedora`, `fc-rocky`, `fc-arch`, `fc-ubuntu-x64`):

1. Its host key (kept in the fleet home's `linux/host-keys/`) goes into the Mac's `~/.ssh/known_hosts` as `[127.0.0.1]:<port>`, because herdr-core's ssh asks nothing. A stale key for that port is replaced; no other line is touched.
2. `hc machine add fleet@127.0.0.1:<port> --name fc-<name>` adds it to the Mac's herdr-core. One already added and connected is left alone; one that is not connected (a rebuilt container starts a new herdr-core, which the old record refuses as "a different core") is removed with `hc machine rm` and added again.
3. `fleetctl sector ls --json` must show it `connected`; the line is `fc-<name> joined ...` or `fc-<name> FAIL  not joined: <why>`.

Then any Commander on the Mac reaches it like any other Sector: `fleetctl sector ls`, `fleetctl exec --on fc-rocky -- uname -a`. The script joins the Mac's core only; to join one from the PC, trust its host key and run `hc machine add fleet@10.0.0.214:<port> --name fc-<name>` there.

## FleetCommand in each, kept current

Each container runs FleetCommand itself, installed the way a Linux user installs it: the Linux line of the installation manual, `scripts/install.sh` with no options, run as `fleet`. At start-up the keeper (`fleet-install`, from `fleet-install.sh`) takes `scripts/install.sh` from the Mac's `main` and runs it, which clones the repository into `~/Documents/GitHub/FleetCommand` (from the Mac's repository, mounted read-only, through `FLEET_INSTALL_REPO_URL`, since nothing signs in to GitHub in a container), builds `fleetctl` and puts it in `~/.local/bin`, and installs Herdr's app and the agent programs (Claude Code, Codex, OpenCode, Antigravity), none of them signed in. `~/FleetCommand` is a link to the clone. Herdr-core is started with `~/.local/bin` and `~/.opencode/bin` on its PATH, so what it starts finds `fleetctl` and the agents by name, and `fleetctl fleet ls` on the Mac reaches each container's `fleetctl`.

It stays current: the keeper looks at the Mac's `main` again every five minutes (`FLEET_CATCHUP_EVERY` seconds, set on the container) and at every start, and when `main` has moved (FleetCommand landed on the Mac) it runs the installer again, which pulls the clone and builds again. Nothing is done while `main` stays. To catch one up at once: `ssh -p <port> fleet@10.0.0.214 fleet-install` (an install already running is waited for, never run twice). Its log is `~/.local/state/fleetcommand/install.log` in the container, one line per install, with the last installer's full output in `last-install.log` beside it.

The installer's one step that needs root, the Herdr app's desktop libraries, is in the image instead (`fleet` has no `sudo`); each Dockerfile installs the list `desktop_libraries()` in `scripts/install.sh` names, and the check `bun test test/linux-containers.test.ts` keeps the two in step. The charter's `sectors:` landing step does not reach the containers: it runs on the paired machines only (`paired_sectors`), which they are not, so they follow the Mac's `main` themselves.

## The test suite on each distribution

```sh
bun run linux:test                    # all six at once, one table
bun run linux:test -- --only fedora   # one container (repeatable)
```

It runs on the Mac against the running containers. In each one, at the same time, it first runs `fleet-install` (the catch-up above; nothing to do when the Mac's `main` is installed already), then `bun run test` on the installed commit in a throwaway worktree of the installed clone under `/tmp` (as an agent's Berth is a worktree of the registered clone on the Mac and the PC), so the install's own files are never touched. Lint, format and typecheck, the rest of `bun run check`, are the same on every system and are left to the Mac. It ends with one table, one line per distribution: the container, distribution, architecture, the `fleetctl` installed, the test totals or why it stopped (not reached, install failed, not on the Mac's `main`), and `PASS` or `FAIL`; then the failing tests by name. It exits 1 if any distribution fails. Each container's install and suite output, and the table as `results.txt`, are kept in `.fleet/linux/test/`. A first run after a rebuild takes longest: the two emulated containers build `fleetctl` slowly.

## The smoke run and the test suite in each

```sh
bun run smoke:linux                    # every container: the Linux smoke steps, then bun run test
bun run smoke:linux -- --only debian   # one container (repeatable)
bun run smoke:linux -- --no-suite      # the smoke steps only
```

It runs on the Mac against the running containers (start them first with `bun run linux:containers`) and ends with one `pass` or `FAIL` line per distribution and the failing tests by name. The suite runs this checkout's commit in a throwaway clone under `/tmp`; each container's output is kept in `.fleet/linux/smoke/<container>-suite.log`. See "Linux smoke test" in `docs/development.md`.

## What is in each container

- `sshd` with key login only (no passwords, no root), user `fleet`. The allowed keys are the Mac's `~/.ssh/authorized_keys` and `~/.ssh/*.pub`, so whatever already reaches the Mac (the PC's Commanders, the Mac itself) reaches the containers. No private key, token or sign-in is ever put in a container.
- git and Bun.
- herdr-core (`hc`), from Herdr's official installer, pinned to the fleet's version (`HC_VERSION` in each Dockerfile) and started for `fleet` at boot.
- FleetCommand, installed by the Linux installer at first start and kept on the Mac's `main` (above): the clone at `/home/fleet/Documents/GitHub/FleetCommand` (its `origin` is the Mac's repository, mounted read-only at `/srv/fleetcommand.git`), `fleetctl`, Herdr's app and the agent programs in `~/.local/bin` (OpenCode in `~/.opencode/bin`).
- The Herdr app's desktop libraries, the installer's one step that needs root.

Reach one with `ssh -p <port> fleet@10.0.0.214`.

## Files

- `compose.yaml`: the six services, their platform, image name and port.
- `<distribution>.Dockerfile`: one per distribution (`ubuntu.Dockerfile` serves both Ubuntu containers).
- `entrypoint.sh`: the shared start-up: host key, allowed keys, herdr-core, the keeper, then sshd. It runs again at every restart, so each step must work when its files are already there; its check is `bun test test/linux-entrypoint.test.ts`.
- `fleet-install.sh`: the keeper, `/usr/local/bin/fleet-install` in each container; its check is `bun test test/linux-fleet-install.test.ts`.
- `scripts/linux-test.ts`: `bun run linux:test`; its check is `bun test test/linux-test.test.ts`.
- `scripts/linux-containers.ts`: the command above; the check is `bun test test/linux-containers.test.ts`.

State that is not committed lives in the fleet home's `linux/` folder (`~/Library/Application Support/FleetCommand/linux/` on the Mac, or wherever `FLEET_HOME` points): the `authorized_keys` file written at each run and one SSH host key per container, kept so a rebuilt container keeps its host key. The containers mount it, so it is never kept in a checkout: an agent's isolated copy is removed at clean-up, and its files with it. Host keys an earlier version kept in the checkout's `.fleet/linux/` are taken over once. After `fleetctl fleet move-home`, run `bun run linux:containers` again so the containers mount the new place.

## Under emulation

The amd64 containers run through Docker Desktop's emulation, where a process cannot install a seccomp filter. So the Arch container switches off pacman's download sandbox and serves SSH with Dropbear instead of OpenSSH 10's `sshd`, which will not run without one. The emulated Ubuntu's `sshd` is not affected, but its GNU `tar` cannot create the files it unpacks there ("Cannot open: Function not implemented"), which stops Herdr's installer, so that container has `bsdtar` first on its PATH as `tar`.

A rebuild replaces the containers: anything changed inside one is gone after `bun run linux:containers`, and the new one installs FleetCommand again at its first start.
