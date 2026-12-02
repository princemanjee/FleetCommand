# 02: PC one-line installer

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `install.ps1` (for `irm ... | iex`) and a Command Prompt fallback `install.cmd` install the full suite on a PC, with the same steps, dry run, checklist and re-run safety as the Mac installer. Reuse the existing PC new-machine script's download and clone paths.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The dry run prints the steps in order and changes nothing
- [ ] `install.cmd` runs the same install when `irm | iex` is blocked
- [ ] Herdr app and core via Herdr's official Windows installers, skipped when present
- [ ] Sign-in checklist; no sign-in or key handling
- [ ] The PowerShell parses; no control characters; installer tests pass
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
