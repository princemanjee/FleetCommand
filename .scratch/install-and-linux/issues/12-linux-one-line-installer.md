# 12: Linux one-line installer (deferred)

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `install.sh` installs the full suite on Linux once parity lands, with the same steps, dry run and checklist as on the Mac.

**Blocked by:** 01; and every gap Task filed by 10 done

**Status:** ready-for-review

- [x] Dry run on Linux prints the steps and changes nothing
- [x] A real install in a Mac-hosted container ends with `fleetctl doctor` reporting the essentials ok
- [x] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests

## Result

Built on branch `fleet/cmd/P2.SS1.SH1.T43` (plan Task P2.SS1.SH1.T43, mirror of P9.SS2.SH4.T12).

- `scripts/install.sh` now runs on Linux with `apt-get`, `dnf` or `pacman`, with the Mac's steps, `--dry-run` and checklist. Step 1 on Linux is "Git and base tools" (git, tar, unzip, bash), because Herdr's installers need tar. Step 2 installs the Herdr app's desktop libraries (Report 11's lists) before the app. Step 4 always clones and builds, since no Linux release is published (D22). It uses `sudo` unless run as root, and stops with what to do when there is no package manager, or no root and no sudo.
- On a new machine (no `fleetctl` on `PATH`), the clone path passes `--to ~/.local/bin/fleetctl` to `bun run upgrade`. Without it, `fleetctl upgrade` has nothing to replace. This also fixes the clone path on a new Mac.
- `scripts/upgrade.ts` builds this system's binary on Linux (x86_64 or arm64). It used to refuse with "no release binary for linux".
- `FLEET_INSTALL_REPO_URL` clones from another URL, so a test container can clone a git bundle while the repository is private.
- Tests: `test/installers.test.ts` adds 6 Linux dry-run tests (apt-get, dnf as root, pacman, a re-run, `--download`, the refusals). The "not a Mac" refusal test now uses FreeBSD.
- Real installs on the Mac, each in a throwaway container as a user with sudo: `ubuntu:26.04` arm64, `fedora:latest` arm64 and `archlinux:latest` amd64 (emulated). In each, the dry run exited 0, the install finished, a second run skipped every step, and after `hc server start`, `fleetctl doctor` reported the essentials ok and exited 0.
- Not done here: Linux in `fleetctl sector add` (Issue 13). OpenCode installs to `~/.opencode/bin`, which the checklist does not name, so `doctor` shows it as not on `PATH` in a new shell. The same is true on the Mac.
- `bun run smoke:linux`: the 12 smoke steps passed in all six containers, and the suite passed on Ubuntu and Fedora. Under x86_64 emulation, the installer tests first failed on Arch and Ubuntu x64: `hc` is in `/usr/bin` there, and Rosetta writes `~/.cache/rosetta` into the test's home. The test harness now puts only stand-ins and a few plain tools on `PATH`, and leaves the Rosetta cache out. After that, the installer tests pass in both containers. Other failures in that run also fail on `main`: the opencode class and the local-route test, and the spacedocks screen (fc-arch, fc-ubuntu-x64). The flaky Scan test (G12) failed on Debian and Rocky.
