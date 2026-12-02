# 03: Installers published at the short URLs

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** Serve `install.sh`, `install.ps1` and `install.cmd` from the Pages site root (cv.princerehman.com/FleetCommand) through the repository's local Pages publishing, never GitHub Actions. The README, Quick Start and Installation Guide lead with the one-line commands.

**Blocked by:** 01, 02

**Status:** ready for review (P2.SS1.SH1.T21, mirror of P9.SS2.SH4.T3)

- [x] The three files are in the published site root and the Pages tests check them
- [x] README, Quick Start and Installation Guide lead with the one-liners
- [x] No GitHub Actions added
- [x] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests

**Done (ready for review):** `bun run pages:publish` copies `scripts/install.sh`, `install.ps1` and `install.cmd` from the built copy of `HEAD` into the site root (`addInstallers` in `scripts/pages-publish.ts`; `install.cmd` with CRLF) and refuses a site that lacks any of them. `test/pages-publish.test.ts` checks it. A real `bun run pages:publish -- --dry-run` on the Mac staged all three at the gh-pages root; nothing was pushed. The README, the Quick Start, the Installation Guide and the site home lead with the one-liners.
