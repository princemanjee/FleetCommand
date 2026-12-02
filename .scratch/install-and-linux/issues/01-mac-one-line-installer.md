# 01: Mac one-line installer

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `install.sh` installs the full suite on a Mac in one line: Herdr's app and core through Herdr's own installers (skipped when present); `fleetctl` and FleetView (download the published release when one exists, otherwise clone and build with Bun); git and Bun when missing; the agent programs Claude Code, Codex, OpenCode and Antigravity; and a closing sign-in checklist. It never signs in or stores a key. `--dry-run` prints every step and changes nothing. Running it again is safe. Reuse the existing Mac new-machine script's download and clone paths (checksums, executable bit) rather than duplicating them.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The dry run prints the steps in order and changes nothing
- [ ] Herdr app and core steps call Herdr's official installers and skip when present
- [ ] Release download when a release exists, clone and build otherwise
- [ ] Sign-in checklist at the end; no sign-in or key handling
- [ ] Re-running skips what is already there
- [ ] Installer tests (dry run with stand-in tools; no control characters) pass
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
