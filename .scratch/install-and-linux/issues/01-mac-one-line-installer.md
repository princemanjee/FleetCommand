# 01: Mac one-line installer

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `install.sh` installs the full suite on a Mac in one line: Herdr's app and core through Herdr's own installers (skipped when present); `fleetctl` and FleetView (download the published release when one exists, otherwise clone and build with Bun); git and Bun when missing; the agent programs Claude Code, Codex, OpenCode and Antigravity; and a closing sign-in checklist. It never signs in or stores a key. `--dry-run` prints every step and changes nothing. Running it again is safe. Reuse the existing Mac new-machine script's download and clone paths (checksums, executable bit) rather than duplicating them.

**Blocked by:** None (can start immediately)

**Status:** ready-for-review

- [x] The dry run prints the steps in order and changes nothing
- [x] Herdr app and core steps call Herdr's official installers and skip when present
- [x] Release download when a release exists, clone and build otherwise
- [x] Sign-in checklist at the end; no sign-in or key handling
- [x] Re-running skips what is already there
- [x] Installer tests (dry run with stand-in tools; no control characters) pass
- [x] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests

## Result

Built on branch `fleet/cmd/P9.SS2.SH4.T1`.

- `scripts/install.sh` (POSIX sh) is the installer. Steps in order: Herdr app, Herdr core, Git, fleetctl and FleetView, agent programs, sign-in checklist. `--dry-run`, `--download`, `--clone`.
- `scripts/new-machine.sh` keeps only the at-the-keyboard parts (Homebrew, gh and its sign-in, Node 26, Remote Login) and runs `install.sh`; the download and clone paths live in `install.sh` alone.
- Installer URLs confirmed live on 2026-12-02: Herdr app and core (`releases.herdr.dev`), Claude Code, Codex (`chatgpt.com/codex/install.sh`), OpenCode 2 (`opencode.ai/v2/install`), Antigravity (`antigravity.google/cli/install.sh`), Bun.
- Tests: `test/installers.test.ts` (15 tests), dry run with stand-in tools; pass on the PC and on the Mac.
- Mac proof: `sh -s -- --dry-run < scripts/install.sh` over SSH on the Mac Studio printed all six steps, skipped everything already there and changed nothing.
- Not done here: a real (not dry) install on a clean Mac, since no clean Mac is at hand; serving the file at the short URL (Issue 03).
- Follow-ups to consider: the repository is private, so on a Mac with no signed-in `gh` the release cannot be read and the clone stops with "sign in to GitHub"; `install.sh` itself does not switch on Remote Login (it names it in the checklist), `new-machine.sh` still does.
