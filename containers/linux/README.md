# Linux containers (on the Mac only)

Seven Linux containers where Linux parity is worked on. They are built and run on the Mac (reached at 10.0.0.214), never on the PC: Docker on the PC caused the 2026-11-29 kernel handle leak.

| Container | Distribution | Platform | SSH port on the Mac |
| --- | --- | --- | --- |
| `fc-ubuntu` | Ubuntu LTS (`ubuntu:26.04`) | arm64, native | 2221 |
| `fc-debian` | Debian stable (`debian:stable`) | arm64, native | 2222 |
| `fc-fedora` | Fedora (`fedora:latest`) | arm64, native | 2223 |
| `fc-rocky` | Rocky Linux (`rockylinux/rockylinux:10`) | arm64, native | 2224 |
| `fc-arch` | Arch Linux (the official `archlinux:latest`, x86_64 only) | amd64, emulated | 2225 |
| `fc-ubuntu-x64` | Ubuntu LTS (`ubuntu:26.04`), keeps the x86_64 binary honest | amd64, emulated | 2226 |
| `fc-kali` | Kali Linux (`kalilinux/kali-rolling`), always the full desktop, with Metasploit | arm64, native | 2227 |

No Alpine (its musl C library would become a side project).

`fc-kali` is a container like the others in every step below. What it has besides: it is always the full desktop (Kali's Xfce over xrdp; `--desktop kali=window` is refused), `fleet` has `sudo` without a password (Kali's tools want root), Metasploit with its PostgreSQL database (started, and `msfdb init` run once, by `kali-start.sh` through the entrypoint's `fleet-start-extra` hook; open a terminal and run `msfconsole`, `db_status` shows it connected), Kali's `kali-linux-headless` tool set, and `NET_ADMIN` and `NET_RAW` so nmap's SYN scan and tcpdump work. Point them only at machines you are allowed to test. Kept across rebuilds: the home (`fc-kali-home`) and Metasploit's database and settings (`fc-kali-msf`, `fc-kali-msf-config`).

## One command

On the Mac, from a checkout:

```sh
bun run linux:containers                 # rebuild and restart all seven, then check each over SSH
bun run linux:containers -- --check      # only check the running containers
bun run linux:containers -- --dry-run    # print every step, change nothing
bun run linux:containers -- --only arch  # one container (repeatable)
bun run linux:containers -- --no-join    # build and check, but do not join the fleet
```

It refuses to run anywhere but macOS. It ends with one `pass` or `FAIL` line per container and exits 1 if any fails. A pass means: SSH answered with a key, the machine is the right architecture, git, Bun (pinned to the repository's version) and herdr-core (`hc --version`) are there, and FleetCommand is installed: the clone at `~/Documents/GitHub/FleetCommand` and `~/.local/bin/fleetctl --version` answering. A new container installs FleetCommand at first start, so the check waits for it: up to 10 minutes for a native container and 30 under emulation.

## Each container is a Sector

Every container that passes joins the Mac's fleet as a Sector named after it (`fc-ubuntu`, `fc-debian`, `fc-fedora`, `fc-rocky`, `fc-arch`, `fc-ubuntu-x64`, `fc-kali`):

1. Its host key (kept in the fleet home's `linux/host-keys/`) goes into the Mac's `~/.ssh/known_hosts` as `[127.0.0.1]:<port>`, because herdr-core's ssh asks nothing. A stale key for that port is replaced; no other line is touched.
2. `hc machine add fleet@127.0.0.1:<port> --name fc-<name>` adds it to the Mac's herdr-core. One already added and connected is left alone; one that is not connected (a rebuilt container starts a new herdr-core, which the old record refuses as "a different core") is removed with `hc machine rm` and added again.
3. `fleetctl sector ls --json` must show it `connected`; the line is `fc-<name> joined ...` or `fc-<name> FAIL  not joined: <why>`.

Then any Commander on the Mac reaches it like any other Sector: `fleetctl sector ls`, `fleetctl exec --on fc-rocky -- uname -a`. The script joins the Mac's core only; to join one from the PC, trust its host key and run `hc machine add fleet@10.0.0.214:<port> --name fc-<name>` there.

## FleetCommand in each, kept current

Each container runs FleetCommand itself, installed the way a Linux user installs it: the Linux line of the installation manual, `scripts/install.sh`, run as `fleet` with `--clone` (a published Linux release would otherwise be downloaded, and the suite runs from the clone). At start-up the keeper (`fleet-install`, from `fleet-install.sh`) takes `scripts/install.sh` from the Mac's `main` and runs it, which clones the repository into `~/Documents/GitHub/FleetCommand` (from the Mac's repository, mounted read-only, through `FLEET_INSTALL_REPO_URL`, since nothing signs in to GitHub in a container), builds `fleetctl` and puts it in `~/.local/bin`, and installs Herdr's app and the agent programs (Claude Code, Codex, OpenCode, Antigravity), none of them signed in. `~/FleetCommand` is a link to the clone. Herdr-core is started with `~/.local/bin` and `~/.opencode/bin` on its PATH, so what it starts finds `fleetctl` and the agents by name, and `fleetctl fleet ls` on the Mac reaches each container's `fleetctl`.

It stays current: the keeper reads one ref of the Mac's repository, `refs/fleet/main` (never the checkout's local `main` and never the branch checked out there), again every two minutes (`FLEET_CATCHUP_EVERY` seconds, set on the container) and at every start. The containers mount the git of the registered FleetCommand spacedock, not of the copy `bun run linux:containers` was run from, and the script sets the ref there before it starts them, so a rebuild from `~/fc-release-check` gives a fresh container the ref with no hand step (task P10.SS1.SH1.T221). The Mac's watcher keeps that ref at origin's `main` (`git fetch origin` every two minutes, into that ref only; `src/fleet-main-ref.ts`), so a push to origin's `main` reaches every container with nobody touching the Mac checkout (task P10.SS1.SH1.T216: the seven stayed on `d41b0dab` while origin was at `44efe56a`, and fc-kali sat on the owner's `feat/kali-desktop`). The keeper also makes the clone itself and keeps it on `main`, pointed at that ref, so the installer's pull never follows the Mac checkout's branch. When the ref has moved it runs the installer again, which pulls the clone and builds again. Nothing is done while `main` stays. An update is paced so the seven do not swamp the Mac (task P10.SS1.SH1.T219: all seven ran `scripts/install.sh` at once after a push and Docker's VM used about 22 cores, load 31 to 33): the keeper updates only once `main` has stayed the same for 10 minutes (`FLEET_UPDATE_QUIET`, 600 s; a newer commit starts the wait again, so two pushes five minutes apart make one update), at most once in 30 minutes (`FLEET_UPDATE_MIN_GAP`, 1800 s), and only while one of two build slots is free (`FLEET_UPDATE_SLOTS`; a folder each in the shared volume `fc-update-slots` at `/run/fleet-slots`, freed at the container's restart or after 90 minutes). The installer runs under `nice -n 19` (`FLEET_UPDATE_NICE`). A container's first install, and a plain `fleet-install`, skip the first two. When the clone is not part of the Mac's `main` (the Mac's `main` was rewritten, or something was committed in the clone), a pull cannot fast-forward it, so the keeper keeps what the clone had on a branch `fleet-install/kept-<time>` and sets its `main` to the Mac's before installing (task P10.SS1.SH1.T107: all six stayed on 0.7.3 for eight days for want of this). To catch one up at once: `ssh -p <port> fleet@10.0.0.214 fleet-install` (an install already running is waited for, never run twice). Its log is `~/.local/state/fleetcommand/install.log` in the container, one line per install, with the last installer's full output in `last-install.log` beside it.

The installer's one step that needs root, the Herdr app's desktop libraries, is in the image instead (`fleet` has no `sudo`, Kali aside); each Dockerfile installs the list `desktop_libraries()` in `scripts/install.sh` names, and the check `bun test test/linux-containers.test.ts` keeps the two in step. The charter's `sectors:` landing step does not reach the containers: it runs on the paired machines only (`paired_sectors`), which they are not, so they follow the Mac's `main` themselves.

The keeper also keeps the watcher running, since a container has no systemd user session and so none of the timer other machines have: every 30 seconds (`FLEET_WATCHER_EVERY`), beside its own round, it starts a watcher when none runs. One stopped with `fleetctl watch stop` stays stopped. The keeper is part of the image, so a container gets a changed one when it is built again (`bun run linux:containers`). Check: `bun test test/t44-container-watcher.test.ts`, which kills the watcher in a throwaway container (task P30.SS1.SH1.T44).

## The test suite on each distribution

```sh
bun run linux:test                    # all seven at once, one table
bun run linux:test -- --only fedora   # one container (repeatable)
```

It runs on the Mac against the running containers. In each one, at the same time, it first runs `fleet-install` (the catch-up above; nothing to do when the Mac's `main` is installed already), then `bun run test` on the installed commit in a throwaway worktree of the installed clone under `/tmp` (as an agent's Berth is a worktree of the registered clone on the Mac and the PC), so the install's own files are never touched. Lint, format and typecheck, the rest of `bun run check`, are the same on every system and are left to the Mac. It ends with one table, one line per distribution: the container, distribution, architecture, the `fleetctl` installed, the test totals or why it stopped (not reached, install failed, not on the Mac's `main`), and `PASS` or `FAIL`; then the failing tests by name. It exits 1 if any distribution fails. Each container's install and suite output, and the table as `results.txt`, are kept in `.fleet/linux/test/`. A first run after a rebuild takes longest: the two emulated containers build `fleetctl` slowly.

## Remote desktops through Guacamole

Each container also serves a desktop with the FleetCommand window open in it, and Apache Guacamole on the Mac serves those desktops in a web browser, so the owner can use FleetCommand's own window on every distribution.

```sh
bun run linux:desktops                   # start Guacamole, then check every desktop
bun run linux:desktops -- --check        # only check
bun run linux:desktops -- --only fedora  # check one container (repeatable)
bun run linux:desktops -- --no-numbers   # skip the comparison with the PC
bun run linux:desktops -- --pc <sector>  # compare with another Sector (default prince-desktop)
```

Open **http://10.0.0.214:8095/guacamole/** from the home network, or **http://100.66.11.52:8095/guacamole/** (the Mac's tailnet address, or its MagicDNS name `macstudios-mac-studio`) from any machine on the owner's tailnet; the Mac relays for its containers, so nothing else needs Tailscale. Sign in as `fleet` with the password `fleetctl secret get guacamole-password` prints on the Mac (made at random by the first run, and kept only in the secret store). Guacamole lists one connection per container, `fc-<name> (<distribution>)`; open one to get its desktop, and press Ctrl+Alt+Shift for Guacamole's menu (clipboard, keyboard, disconnect). Never forward port 8095 on the router or turn on Tailscale Funnel for it: Guacamole is for the home network and the tailnet only.

- **The desktops.** `fleet-desktop` (from `fleet-desktop.sh`, started by the entrypoint as `fleet`) serves an Xfce session on TigerVNC's X server (`Xvnc`, display `:0`, VNC port 5900) in five containers. Rocky 10, like RHEL 10, has no X server to serve over VNC (no TigerVNC, no Xvfb), so `fc-rocky` serves Weston, a Wayland desktop, over RDP on port 3389 (`FLEET_DESKTOP_KIND=weston` in its Dockerfile; a self-signed TLS certificate made at first start), with Xwayland as display `:0`. Neither port is published on the Mac: only Guacamole, on the containers' own Docker network (`fc-linux_default`), reaches them, so neither asks a password. `FLEET_DESKTOP=off` on a container leaves its desktop out.
- **The window.** `fleet-desktop` opens the Herdr app the installer put in `~/.local/bin` on display `:0` as soon as it is installed, switches it to the FleetView layout (`herdr-app do layout.switch --name fleet-view`), marks its first-run welcome finished (`frame.welcomed` in the app's `shared.json`, so it never covers the pages), and opens it again within 15 seconds when it closes or crashes. `fleet-desktop window` opens it at once. Its logs are `desktop.log` and `window.log` in `~/.local/state/fleetcommand/`.
- **After a restart.** `docker restart` (and the Mac's own restart) keeps each container's `/tmp` and `/run`, so the entrypoint first clears what the last run's desktop left there: the X servers' locks and sockets (`/tmp/.X*-lock`, `/tmp/.X11-unix/X*`), Weston's Wayland sockets and xrdp's pid files and session sockets (`/run/xrdp`, Fedora's `/run/xrdp*.pid`). Left there, xrdp would not start, Xvnc would not take display `:0`, Rocky's Xwayland would take `:1` where the window does not look, and an xrdp container's window would wait on a session that is gone. `fleet-desktop` also starts Xvnc or Weston again when it stops (Xvnc can fail as it starts under the Mac's amd64 emulation in `fc-ubuntu-x64`).
- **The fleet in each desktop.** `bun run linux:containers` joins every container to the whole fleet (the Mac, the PC and the ROG) so its window shows the same Decisions and Dashboard as the PC: one SSH key for the containers alone (`linux/container/key` in the fleet home, mounted read-only), authorized in the Mac's `~/.ssh/authorized_keys` for Docker's addresses only with one forced command, the relay (`~/.ssh/fleet-container-relay.sh`), which runs a line on the Mac, or with the Mac's own ssh on the PC or ROG. The PC's and ROG's `authorized_keys` are not touched. See `scripts/linux-fleet-join.ts`.
- **Full desktop or FleetCommand only.** `bun run linux:containers -- --desktop <name>=<window|full>` (repeatable) keeps the choice in `linux/desktops.json` and rebuilds just those containers. `window` (the default) is the FleetCommand window alone. `full` is Xfce with Firefox, Thunar and Mousepad over xrdp, with clipboard, sound, resizing, file transfer (Guacamole's `Fleet files` drive) and a home kept across rebuilds (`fc-<name>-home` volume); Kali is always full; Fedora has no sound (no PipeWire module for xrdp there), Rocky 10 gets Weston with Firefox, Nautilus and Text Editor (clipboard only) and Arch gets Xfce over VNC (clipboard and resizing, no sound or file transfer). See `docs/development.md`.
- **Guacamole.** `containers/guacamole/compose.yaml`: `guacd` and the web app (`guacamole/guacd` and `guacamole/guacamole` 1.6.0, project `fc-guacamole`), the web app published on the Mac's port 8095. Its one sign-in is `user-mapping.xml` in the fleet home's `linux/guacamole/`, written at each run with the password's SHA-256 hash only.
- **The check**, one `pass` or `FAIL` line per container: the desktop's display server runs; the FleetCommand window is open in the FleetView layout, with no welcome over it, and reports no error (`herdr-app status` in the container; a window that is not open is opened first); Guacamole signs in with the kept password and lists the container's connection; Guacamole reaches its VNC or RDP port; and `fleetctl screen check --machines <pc>,fc-... --pages decisions,dashboard --choices all` draws the Decisions and Dashboard pages on the PC and on each container, with every fleet chosen, and finds no number that differs from the PC's (redrawn up to three times, as agents start and stop between the draws).

`bun run linux:test` starts Guacamole before the suites and runs this check after them, as a second table (`--no-desktops` leaves it out); a desktop that fails fails the run.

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
- A desktop with the FleetCommand window in it, for Guacamole (above): Xfce on TigerVNC, or Weston on RDP in `fc-rocky`.

Reach one with `ssh -p <port> fleet@10.0.0.214`.

## Files

- `compose.yaml`: the seven services, their platform, image name and port.
- `<distribution>.Dockerfile`: one per distribution (`ubuntu.Dockerfile` serves both Ubuntu containers).
- `entrypoint.sh`: the shared start-up: host key, allowed keys, herdr-core, the keeper, the desktop, then sshd. It runs again at every restart, so each step must work when its files are already there; its check is `bun test test/linux-entrypoint.test.ts`.
- `fleet-desktop.sh`: the desktop and its FleetCommand window, `/usr/local/bin/fleet-desktop` in each container.
- `kali-start.sh`: what `fc-kali` starts besides (PostgreSQL, `msfdb init` once), `/usr/local/bin/fleet-start-extra` there; the entrypoint runs that hook in any image that has it.
- `xrdp-setup.sh`: settles xrdp for the full desktops (session kept, any login, Xfce with sound, `xrdp` in `ssl-cert` so it reads its TLS key).
- `../guacamole/compose.yaml`: Guacamole on the Mac; `scripts/linux-desktops.ts` is `bun run linux:desktops`, its check `bun test test/linux-desktops.test.ts`.
- `fleet-install.sh`: the keeper, `/usr/local/bin/fleet-install` in each container; its check is `bun test test/linux-fleet-install.test.ts`.
- `scripts/linux-test.ts`: `bun run linux:test`; its check is `bun test test/linux-test.test.ts`.
- `scripts/linux-containers.ts`: the command above; the check is `bun test test/linux-containers.test.ts`.

State that is not committed lives in the fleet home's `linux/` folder (`~/Library/Application Support/FleetCommand/linux/` on the Mac, or wherever `FLEET_HOME` points): the `authorized_keys` file written at each run, one SSH host key per container, the containers' fleet key and its relay files (`container/`), the desktop kinds (`desktops.json`, `compose.desktops.yaml`), Guacamole's `guacamole/user-mapping.xml`, kept so a rebuilt container keeps its host key. The containers mount it, so it is never kept in a checkout: an agent's isolated copy is removed at clean-up, and its files with it. Host keys an earlier version kept in the checkout's `.fleet/linux/` are taken over once. After `fleetctl fleet move-home`, run `bun run linux:containers` again so the containers mount the new place.

## Under emulation

The amd64 containers run through Docker Desktop's emulation, where a process cannot install a seccomp filter. So the Arch container switches off pacman's download sandbox and serves SSH with Dropbear instead of OpenSSH 10's `sshd`, which will not run without one. The emulated Ubuntu's `sshd` is not affected, but its GNU `tar` cannot create the files it unpacks there ("Cannot open: Function not implemented"), which stops Herdr's installer, so that container has `bsdtar` first on its PATH as `tar`.

A rebuild replaces the containers: anything changed inside one is gone after `bun run linux:containers`, and the new one installs FleetCommand again at its first start.
