# 03: Installers published at the short URLs

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** Serve `install.sh`, `install.ps1` and `install.cmd` from the Pages site root (cv.princerehman.com/FleetCommand) through the repository's local Pages publishing, never GitHub Actions. The README, Quick Start and Installation Guide lead with the one-line commands.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] The three files are in the published site root and the Pages tests check them
- [ ] README, Quick Start and Installation Guide lead with the one-liners
- [ ] No GitHub Actions added
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
