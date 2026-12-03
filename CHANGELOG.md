# Changelog

What changed in each FleetCommand release. The newest release comes first.

## 0.1.0

The first published release, marked as a pre-release.

- Downloads: `fleetctl` for macOS (Apple silicon) and for Windows (x64), each in an archive with the FleetView layouts, mods, themes and assets, plus a `SHA256SUMS` file. There is no Linux download yet.
- Install on a Mac: `scripts/install.sh` installs the whole suite (Herdr's app and core, Git when missing, `fleetctl` and FleetView, Claude Code, Codex, OpenCode and Antigravity) and ends with a sign-in checklist; `--dry-run` prints every step and changes nothing.
- One-line install: `curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh` on a Mac, `irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex` on a PC, and an `install.cmd` Command Prompt fallback; `bun run pages:publish` publishes the three installers at the Pages site root.
- Install: `scripts/new-machine.sh --download` on a Mac and `scripts/new-machine.ps1 -Download` on Windows install from the release without Bun. `--clone` and `-Clone` keep the clone-and-build install for contributors.
- `fleetctl sector add <user@host>` adds a Mac or a PC to the fleet from a machine already in it: it detects the OS over SSH, runs the matching installer there and joins it with Herdr's machine-add. It refuses an unreachable host with the fix and a Linux machine as not ready yet; running it again repairs.
- `fleetctl --version` reports `0.1.0` with the commit and date of the build.
