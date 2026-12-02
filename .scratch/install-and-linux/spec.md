# Spec: one-line install, `fleetctl sector add`, and Linux parity on the Mac

Status: ready-for-agent

Source: the owner's request on 2026-12-01 ("create a one line install script for the full suite including herdr, make one for each OS, Mac and PC and then ear mark one for linux too / Create a one line add machine script that is also OS agnostic, same task deferment for linux / Create Docker containers for the linux varients (Debian/Ubuntu, Fedor/redhat, arch, etc) On each linux box clone the repo and begin work on the inux parities of this software"), his instruction "RUN DOCKER WORK ON THE MAC not the PC ! IMPORTANT", and two grilling rounds answered "yes to all".

## Problem Statement

Setting up FleetCommand on a new machine takes several manual steps. The Mac and PC installers must already be on the machine (a clone or a copied file), and both stop to send the owner to herdr.dev to install Herdr by hand. Adding a machine to the fleet is two separate steps on two machines: run the installer on the new machine, then run Herdr's machine-add from an existing one, with a different shell command per OS. Linux has a compiled `fleetctl` (x86_64 only) and a smoke run through WSL, but no installer, no way to add a Linux machine, no arm64 build, and no place where Linux parity is worked on and proven. The only Docker host on the PC caused a Windows kernel handle leak, so Linux containers cannot run there.

## Solution

- One line installs the whole suite on a Mac or a PC: Herdr's app and core (through Herdr's own installers), `fleetctl` and FleetView, git and Bun when missing, and the agent programs on the owner's provider routes (Claude Code, Codex, OpenCode, Antigravity). It ends with a checklist of what still needs signing in. It downloads the published release when one exists, otherwise clones and builds. Running it again is safe. The lines are short and served from the owner's Pages site:
  - Mac: `curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh`
  - PC: `irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex`, with a Command Prompt fallback (`install.cmd`) for machines whose security software blocks `irm | iex`.
- One command adds any machine to the fleet from a machine already in it: `fleetctl sector add user@host`. It detects the new machine's OS over SSH, runs the matching installer there, and joins it with Herdr's machine-add.
- The Linux installer and Linux support in `sector add` are planned now and wait on Linux parity.
- Linux parity is worked on now, in Docker containers on the Mac only (reached at 10.0.0.214): native arm64 Ubuntu LTS, Debian stable, Fedora and Rocky Linux; the official Arch image under emulation; and one emulated x86_64 Ubuntu container that keeps the x86_64 binary honest. Each container has the repository cloned and joins the fleet as a Sector; Commanders on the PC and the Mac work on it over SSH, so no sign-ins live in the containers. Parity covers `fleetctl` and Herdr's core first, FleetView second.

## User Stories

One-line install (Mac and PC)

1. As the Fleet Admiral, I want one line to install the whole suite on a Mac, so that a new Mac is ready without cloning or copying anything first.
2. As the Fleet Admiral, I want one line to install the whole suite on a PC, so that a new PC is ready the same way.
3. As the Fleet Admiral, I want the install line short and on my own site, so that it is easy to type and does not change with a branch name.
4. As a PC user whose security software blocks `irm | iex`, I want a Command Prompt fallback line, so that I can still install.
5. As the Fleet Admiral, I want the installer to install Herdr's app and core through Herdr's own installers, so that I never have to visit herdr.dev by hand.
6. As the Fleet Admiral, I want the installer to install `fleetctl` and FleetView, so that the fleet and its screens are ready.
7. As the Fleet Admiral, I want git and Bun installed only when missing, so that a machine that already has them is not disturbed.
8. As the Fleet Admiral, I want the agent programs on my provider routes installed (Claude Code, Codex, OpenCode, Antigravity), so that Commanders can start on the new machine.
9. As the Fleet Admiral, I want the installer never to sign in for me or store a key, so that my credentials stay mine.
10. As the Fleet Admiral, I want the installer to end with a checklist of what still needs signing in, so that I know exactly what is left.
11. As a user, I want the installer to download the published release when there is one, so that I do not need Bun or a clone.
12. As a user, I want the installer to clone and build when no release is published, so that the line works before v0.1.0 is out.
13. As a user, I want running the installer again to be safe and to bring the machine up to date, so that re-running is how I repair or upgrade a machine.
14. As a user, I want each step to print plainly what it is doing and what it skipped, so that I can follow it.
15. As a user, I want a failed step to stop with what went wrong and what to do, so that I am never left with a half-installed machine and no explanation.
16. As a tester, I want a dry run that prints every step and changes nothing, so that the installer can be checked without touching a machine.
17. As the Fleet Admiral, I want the installers to use no GitHub Actions, so that the no-Actions rule holds.

Adding a machine

18. As the Fleet Admiral, I want `fleetctl sector add user@host` run from any machine already in the fleet, so that adding a machine is one command whatever the new machine's OS.
19. As the Fleet Admiral, I want `sector add` to detect whether the new machine is a Mac, a PC or Linux, so that I do not have to say.
20. As the Fleet Admiral, I want `sector add` to run the matching installer on the new machine, so that it gets the whole suite.
21. As the Fleet Admiral, I want `sector add` to join the machine with Herdr's machine-add, so that it appears in `fleetctl sector ls` and FleetView.
22. As the Fleet Admiral, I want `sector add` to refuse plainly when SSH is not reachable or not set up, with the fix, so that I know to switch on SSH first.
23. As the Fleet Admiral, I want `sector add` on a Linux machine to say Linux support is not ready yet until parity lands, so that it never half-installs.
24. As the Fleet Admiral, I want `sector add` safe to run again on a machine already in the fleet, so that it repairs rather than duplicates.
25. As a reader of the glossary, I want "Sector" to mean a machine (a computer, a virtual machine or a container) that runs a fleet instance and herdr-core, so that a Linux container is a full Sector.

Linux parity on the Mac

26. As the Fleet Admiral, I want every Docker container to run on the Mac and never on the PC, so that the PC's handle leak cannot come back.
27. As a maintainer, I want native arm64 containers for Ubuntu LTS, Debian stable, Fedora and Rocky Linux, so that the common distribution families are covered at full speed.
28. As a maintainer, I want the official Arch image under emulation, so that Arch is covered with a trustworthy image.
29. As a maintainer, I want one emulated x86_64 Ubuntu container, so that the x86_64 Linux binary stays tested.
30. As a maintainer, I want a Linux arm64 build target beside the x86_64 one, so that arm64 Linux machines run a native `fleetctl`.
31. As a maintainer, I want each container to have the repository cloned and to join the fleet as a Sector, so that Commanders can work on it like any other machine.
32. As the Fleet Admiral, I want Commanders to work on the containers from the PC and the Mac over SSH, so that no agent sign-ins or keys are copied into containers.
33. As a maintainer, I want the containers easy to rebuild from a definition kept in the repository, so that a broken container is replaced, not repaired by hand.
34. As a maintainer, I want the Linux smoke run to run against each container, so that parity is a run that passes, distro by distro.
35. As a maintainer, I want the test suite to run inside each container, so that Linux failures show up as named tests.
36. As the Fleet Admiral, I want `fleetctl` and Herdr's core brought to parity first (dispatch, the merge guard, `doctor`, the watcher), so that a Linux machine can do fleet work before it has screens.
37. As the Fleet Admiral, I want FleetView on Linux taken on second, once the Herdr app is confirmed to install there, so that the screens follow the engine.
38. As the Fleet Admiral, I want each parity gap found filed as its own Task, so that progress is visible in the plan.
39. As the Fleet Admiral, I want no Alpine container, so that the musl difference does not become a side project.

Deferred Linux work

40. As the Fleet Admiral, I want the Linux one-line installer planned now and started only when parity lands, so that it installs something that works.
41. As the Fleet Admiral, I want Linux support in `sector add` planned now and started only when parity lands, so that adding a Linux machine works end to end when it ships.

Docs

42. As a reader, I want the README, Quick Start and Installation Guide to lead with the one-line installers, so that the first thing I see is the simplest way in.
43. As a reader, I want `fleetctl sector add` documented in the manuals, so that adding a machine is one documented step.
44. As a reader, I want the Linux containers and how to rebuild them documented in the development guide, so that any maintainer can use them.

## Implementation Decisions

Owner decisions (2026-12-01, "yes to all" to every recommendation in both rounds, plus "RUN DOCKER WORK ON THE MAC not the PC ! IMPORTANT")

- The full suite is: Herdr's app and core (installed through Herdr's own official installers), `fleetctl`, FleetView, git, Bun, and the agent programs Claude Code, Codex, OpenCode and Antigravity. The installer ends with a sign-in checklist and never signs in or stores keys.
- The one-liners are served from the Pages site at cv.princerehman.com/FleetCommand (`install.sh`, `install.ps1`, `install.cmd`), published with the repository's local Pages publishing (no GitHub Actions).
- The installer downloads the latest published release when one exists, otherwise clones and builds with Bun. It is idempotent.
- "OS-agnostic add machine" is `fleetctl sector add user@host`, run from a machine already in the fleet: it detects the target's OS over SSH, runs the matching installer there, and calls Herdr's machine-add. The name follows the glossary (Sector = machine) and the existing `fleetctl sector ls`, and avoids clashing with Herdr's own `hc machine add`.
- The Linux installer and Linux `sector add` are planned now and blocked on Linux parity; the parity work starts now.
- Containers: native arm64 Ubuntu LTS, Debian stable, Fedora, Rocky Linux; the official Arch image under amd64 emulation (the official Arch image is x86_64 only); one emulated x86_64 Ubuntu. No Alpine (musl).
- All Docker work runs on the Mac (Docker 29.9.3, Apple silicon, 96 GB RAM, reached at 10.0.0.214); never Docker on the PC.
- Each container joins the fleet as a Sector with the repository cloned in it. Commanders run on the PC and the Mac and work on containers over SSH; no sign-ins inside containers.
- Linux parity scope: `fleetctl` and herdr-core first (dispatch, the merge guard, `doctor`, the watcher), then FleetView on Linux once the Herdr app is confirmed to install there (Herdr lists Linux x86_64 and arm64 but publishes no Linux app install command).
- The glossary's Sector definition widens to "a machine (a computer, a virtual machine or a container) that runs a fleet instance and herdr-core".
- Plan placement: the installers and `sector add` in a new Space Station under P8; the containers and parity under the existing Linux Space Station P8.SS3.

Modules

- Installers: one installer per system (a POSIX shell script for Mac and, later, Linux; a PowerShell script plus a Command Prompt wrapper for the PC), each with a `--dry-run` that prints every step and changes nothing. They replace or wrap today's new-machine scripts rather than duplicating them; the existing download and clone paths (checksum checks, the executable bit on the Mac binary) are reused.
- Herdr step: calls Herdr's official one-line installers for the app and for herdr-core on Mac and PC; skips when present.
- Pages publishing: the three installer files are copied to the published site root so the short URLs resolve.
- `fleetctl sector add`: a new subcommand beside `sector ls`. It connects over SSH, detects the OS (uname / Windows), streams the matching installer to the target and runs it, then runs Herdr's machine-add to join. Refuses with a plain fix when SSH is unreachable; refuses Linux targets with "not ready" until the parity work flips it on.
- Release targets: add a Linux arm64 build target beside x86_64 (Bun supports it); the release and smoke scripts learn it.
- Linux containers: container definitions kept in the repository (one per distribution), built and run on the Mac, each with sshd, git, Bun and the repository cloned, joinable as a Sector.
- Linux smoke: the existing smoke runner gains a way to run against the Mac's containers (over SSH) in place of WSL.
- Parity work items are discovered by running the smoke run and the test suite in each container; each gap becomes its own Task.

## Testing Decisions

What makes a good test here: drive the thing the way the owner would and assert on what he would see (the steps printed, the commands issued, the exit code, the refusal text), never on internals; never touch the real machine, a real remote machine, the network, real Herdr installers or real agent programs in tests.

Seams (agreed with the owner):

1. The installers' own dry run. Each installer run with `--dry-run` and stand-in tools prints its steps in order (Herdr app and core, release download or clone, git/Bun when missing, agent programs, sign-in checklist) and changes nothing. The existing installer checks stay: no control characters, archive names match the release script, the PowerShell parses. Prior art: the installers test.
2. The `fleetctl` command entry with a stand-in SSH and Herdr runner, for `sector add`: Mac, PC and Linux targets detected from stand-in uname/OS output; the right installer chosen; Herdr's machine-add called; an unreachable host refused with the fix; a Linux target refused as not ready. Prior art: the doctor tests' stand-in runners.
3. The Linux smoke runner pointed at the Mac's containers: per distribution, the smoke run and the test suite pass. This is the parity check, run on the Mac, never on the PC. Prior art: the Linux smoke scripts (today through WSL).
4. The Pages site check: the three installer files are published at the site root. Prior art: the Pages tests.

## Out of Scope

- Any Docker or container work on the PC.
- Alpine or any musl distribution.
- Running Commanders inside containers or putting any sign-in or key into a container.
- Signing in to agent programs or storing keys on the owner's behalf.
- The Linux one-line installer and Linux `sector add` (planned and blocked on parity, not built in this spec's first wave).
- FleetView on Linux before the Herdr app is confirmed to install there.
- Publishing v0.1.0 (still waits for the owner's word).
- GitHub Actions of any kind.

## Further Notes

- The fleet's record for the Mac uses `MacStudios-Mac-Studio.local`, which does not resolve from command-line tools on the PC; SSH by address (10.0.0.214) works. Herdr's own link reaches the Mac either way.
- Herdr's official installers (from herdr.dev): app `curl -fsSL https://releases.herdr.dev/app/install.sh | sh` and `irm https://releases.herdr.dev/app/install.ps1 | iex`; core `curl -fsSL https://releases.herdr.dev/core/install.sh | sh` and `irm https://releases.herdr.dev/core/install.ps1 | iex`. Confirm them at build time.
- Docker on the PC caused the 2026-11-29 kernel handle leak; this is why all containers run on the Mac.
- `.scratch/` is committed and the repository will be public later: no secret or private detail goes in this spec or its tickets.
