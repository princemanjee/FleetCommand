# Changelog

What changed in each FleetCommand release. The newest release comes first.

## Unreleased

- `fleetctl sector add` to a PC (bug B40): a Windows machine is told again. Its ssh server already runs every command through `cmd.exe /c`, so the nested `cmd /c ver` arrived as `ver"` and the add stopped with `unknown_os`; it now sends `ver` on its own, and `cmd /c ver` only when the ssh shell is PowerShell. The installer then runs as `powershell -File`, so its output reads as plain lines instead of CLIXML and its exit code comes back. On the PC the installer loads the user's PATH first, so `winget` is found over ssh, and a `gh` that is not signed in no longer ends the install: it builds from a clone instead.
- Windows installer (bug B39): the OpenSSH Server step no longer crashes the install. It tries `Add-WindowsCapability` for one capability name, then `dism.exe`, then `winget install --id Microsoft.OpenSSH.Preview`; waits for the `sshd` service to exist before setting it to Automatic and starting it; and opens port 22 in the firewall when no rule allows it. If every route fails (Features on Demand blocked with `0x800f0954` or `0x800f0950`, the DISM commands failing under PowerShell 7), it prints why and the command to run by hand, marks the step `FAILED` in a new closing Summary, and finishes the rest of the install. `fleetctl sandbox setup --apply` uses the same steps and stops with the same message.
- FleetView Dashboard (bug B38): since herdr-app updated to 0.1.19/0.1.20, the Activity, Tokens per day and Tasks throughput charts drew their bars up over the stat tiles. Each chart now keeps its own height again, so nothing overlaps.
- Landing (bug B37): a task waiting on its catch-up worker now lands as soon as the worker reports done, with nobody running `fleetctl land run`. The worker's `fleetctl report done` starts the landing itself, and `fleetctl land status` says "worker reported done, landing" at once instead of "working". A worker that reports failed or blocked leaves the task stuck at once. The watcher also looks right after such a report instead of up to a minute later.
- `fleetctl ship merge` on a Mac run over a non-interactive ssh command (bug B35): the repository's check now finds bun and node the way an interactive shell does, in Homebrew's `/opt/homebrew/bin`, `~/.bun/bin` and `/usr/local/bin`, instead of failing with "could not start bun: Executable not found in $PATH" or a bare "Node.js" error. A failing check's refusal names its error lines, not only its last line.
- Landing (bug B36): one machine lands accepted work for each spacedock, the one that can push. `fleetctl land setup` checks whether this machine can push to origin and records the landing machine in the charter (`land = { ..., machine = "windows" }`; `--machine` names it by hand). Any other machine never queues, runs or wakes for a landing, so a Mac that cannot push no longer gets stuck at push or sends catch-up workers for work already on main. New: `fleetctl land cancel <task>` drops a task from the landing queue.
- Plans (bug B33): an Epic, Feature or Ship the plan marks done now shows Done on FleetView's Artifacts page and in `fleetctl plan list`, even when a Task under it was left open as stale. It reopens only when a Task under it is added or started after it was finished. The Artifacts map labels a Planet or Space Station Secured on the same rule.
- Accepted work lands by itself (decision D29): with the charter's `[land] auto = true`, which `fleetctl commission` now writes, `fleetctl task accept` merges, marks done, tears down, pushes `main` (unless `[land] push = false`) and runs the charter's `[land] after` steps, one landing at a time per project. A conflict or a failed check sends a catch-up worker on the same branch, and the task lands when it reports done. `fleetctl land status` lists anything accepted and not landed, with how long; `fleetctl land retry <task>` runs a stuck one again; `fleetctl land setup` turns it on in every registered project. Bearings and the Dashboard's Not landed tile show what waits, and the watcher wakes the First Mate after 10 minutes.
- `bun run verify:sectors` (bug B34): needs no hand-made `.verify-sectors.json`. Each paired machine and its FleetCommand checkout come from the fleet: the machine whose fleetctl says it is that paired machine, and the FleetCommand repo registered there. The file and the flags still win when given. Untracked files in another machine's checkout now fail its line with the files named, instead of a test failure, so `bun run release:publish` no longer stops on a stray screenshot.
- FleetView (bug B31): the Ship's Log no longer stops drawing with "this input state has been released". Its reply field belongs to each copy of the screen and is made again when its copy closed; the Dashboard, Mailbox, review and Assimilations fields check theirs the same way.

## 0.7.3 - 2026-12-03

The version now comes from the plan (decision D27): 0.7.3 is seven finished phase epics (P1 to P7) and three finished features in the epics still open (P8.SS1, P8.SS2 and P9.SS1). 0.1.0 below was prepared but never published, so this is the first release a download can find.

- `bun run version:plan [--write] [--plan <export.json>]` prints the version the plan earns and the epics and features it counted; `--write` sets `package.json` and turns the Unreleased heading here into the version and date.
- Downloads: the release carries the Linux builds too, `fleetctl-linux-x64.tar.gz` and `fleetctl-linux-arm64.tar.gz`, beside the macOS and Windows archives. Linux support is still in progress (P8.SS3): the installers do not run on Linux yet.
- Linux parity: the secret store (Secret Service, or an owner-only file), watcher alerts through `notify-send`, the process tree read from `/proc`, a Berth sandbox through Landlock, and `smoke:linux` against the Mac's Linux containers, which join the fleet as Sectors.
- Sectors: a Sector is named by its herdr-core machine name (ADR 0003), a fleet can pair more than two, and `fleetctl sector set-name` and `fleetctl sector pair` write them.
- The Berth sandbox is a setting, off by default (D25): `sandbox-exec` on macOS and a separate `FleetCommander` account on Windows (D26).
- Docs publish: the answer on the Decisions page runs the publish where Docker answers and shows it running, published or failed.
- `fleetctl --version` reports `0.7.3` with the commit and date of the build.
- One-line installers now sit at the root of the Pages site: `install.sh` for a Mac, `install.ps1` and `install.cmd` for a PC. Each one installs the whole suite and ends with a sign-in checklist. Running it again repairs or updates the machine.
- The installers can install from the published release (`--download` or `-Download`, no Bun needed) or from a clone you build yourself (`--clone` or `-Clone`). Each takes `--dry-run`, which prints every step and changes nothing.
- A Mac or PC downloaded from the release is checked against `SHA256SUMS` before it is installed.
- The macOS download is ad hoc signed, not notarized. A `fleetctl` you download with a browser is stopped by Gatekeeper on its first run. The docs now say how to allow it: click Open Anyway in System Settings, or remove the quarantine mark with `xattr -d com.apple.quarantine`.
- Linux: `fleetctl` runs on Linux. The secrets are kept in the Secret Service where one answers, or in an owner-only file otherwise. Watcher alerts use `notify-send` when it is installed. On Linux the one-line installer (`install.sh`) installs the suite with the system's package manager; no Linux download is published yet, so it clones and builds.
- The Berth sandbox is a setting, off by default: `fleetctl sandbox on` or `off`, or the Settings page in FleetView. On a Mac it uses macOS's `sandbox-exec`. On a PC a low-rights `FleetCommander` account does the job; an administrator sets it up once with `fleetctl sandbox setup --apply`.
- `bun run release:publish` publishes a release from your machine: it checks, builds, packs the macOS and Windows archives, tags the release and creates the pre-release. `--dry-run` prints the commands without running them. It refuses a tag that is already on origin, or a `main` that differs from origin's.
- `fleetctl doctor` prints the machine's essentials first and works from any folder. It exits 1 only when FleetCommand cannot run. A missing optional Ship Class program is information only. The REA lines appear with `--rea`, and by themselves when a Spacedock holds an Assimilation.
- On a release install, `fleetctl doctor` tells you to run the download script, not `bun run upgrade`, which needs a source checkout.
- `fleetctl doctor` warns when the GitHub Pages source is not the `gh-pages` branch.
- The Decisions page: an answer closes its dialog only once the decision is no longer open. If it is still open, the page says why. The answer shows as decided at once.
- A decision of another fleet, shown in a shared group, is recorded on its own fleet.
- Open decisions recorded in the repository's `.scratch/` and `docs/adr/` files are held automatically, and `fleetctl bearings` lists them.
- The docs update decision publishes the manuals once you choose to. The site is built where Docker runs. If the build machine cannot push, the machine where you answered pushes the staged commit over ssh. The decision then shows whether it published, and where.
- FleetView's Ship's Log shows every spacedock and fleet, with honest headings. `fleetctl shipslog --all` reads them all in one call.
- The Tasks page says "No plan yet" with a Start a plan button, instead of an empty list, when a spacedock has no plan.
- Starting an agent from FleetView with a Task dispatches it. An agent started with no Task gets one in the standing Ad hoc Ship.
- The Spacedocks list says when a fleet filter hides other machines.
- A Mac's secrets are kept in FleetCommand's own keychain file, which works from FleetView and over SSH. Run `fleetctl secret migrate` once on a Mac that saved secrets with an older build.
- A branch that changes a guarded file (a lint, test or check config) is refused at merge unless its Task names that file. The charter can add to the list but cannot remove the defaults.

## 0.1.0

The first published release, marked as a pre-release.

- Downloads: `fleetctl` for macOS (Apple silicon) and for Windows (x64), each in an archive with the FleetView layouts, mods, themes and assets, plus a `SHA256SUMS` file. There is no Linux download yet.
- Install on a Mac: `scripts/install.sh` installs the whole suite (Herdr's app and core, Git when missing, `fleetctl` and FleetView, Claude Code, Codex, OpenCode and Antigravity) and ends with a sign-in checklist; `--dry-run` prints every step and changes nothing.
- One-line install: `curl -fsSL https://cv.princerehman.com/FleetCommand/install.sh | sh` on a Mac, `irm https://cv.princerehman.com/FleetCommand/install.ps1 | iex` on a PC, and an `install.cmd` Command Prompt fallback; `bun run pages:publish` publishes the three installers at the Pages site root.
- Install: `scripts/new-machine.sh --download` on a Mac and `scripts/new-machine.ps1 -Download` on Windows install from the release without Bun. `--clone` and `-Clone` keep the clone-and-build install for contributors.
- `fleetctl sector add <user@host>` adds a Mac or a PC to the fleet from a machine already in it: it detects the OS over SSH, runs the matching installer there and joins it with Herdr's machine-add. It refuses an unreachable host with the fix and a Linux machine as not ready yet; running it again repairs.
- `fleetctl --version` reports `0.1.0` with the commit and date of the build.
