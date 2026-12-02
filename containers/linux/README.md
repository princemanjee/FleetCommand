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
```

It refuses to run anywhere but macOS. It ends with one `pass` or `FAIL` line per container and exits 1 if any fails. A pass means: SSH answered with a key, the machine is the right architecture, and git, Bun (pinned to the repository's version) and the clone at `~/FleetCommand` are there.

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
- The repository at `/home/fleet/FleetCommand`, cloned at first start from the Mac's own repository (mounted read-only at `/srv/fleetcommand.git`, which stays its `origin`), with `bun install` run.

Reach one with `ssh -p <port> fleet@10.0.0.214`.

## Files

- `compose.yaml`: the six services, their platform, image name and port.
- `<distribution>.Dockerfile`: one per distribution (`ubuntu.Dockerfile` serves both Ubuntu containers).
- `entrypoint.sh`: the shared start-up: host key, allowed keys, the first clone, then sshd.
- `scripts/linux-containers.ts`: the command above; the check is `bun test test/linux-containers.test.ts`.

State that is not committed lives in the checkout's `.fleet/linux/`: the `authorized_keys` file written at each run and one SSH host key per container, kept so a rebuilt container keeps its host key.

## Under emulation

The amd64 containers run through Docker Desktop's emulation, where a process cannot install a seccomp filter. So the Arch container switches off pacman's download sandbox and serves SSH with Dropbear instead of OpenSSH 10's `sshd`, which will not run without one. The emulated Ubuntu's `sshd` is not affected.

A rebuild replaces the containers: anything changed inside one (outside the repository's own pushes) is gone after `bun run linux:containers`.
