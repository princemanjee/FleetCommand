# 07: Linux containers on the Mac

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** Container definitions kept in the repository for Ubuntu LTS, Debian stable, Fedora and Rocky Linux (native arm64), Arch (official image under amd64 emulation) and Ubuntu (amd64 emulation). One command, run on the Mac, builds and starts them; each has SSH, git, Bun and the repository cloned. All Docker work runs on the Mac (reached at 10.0.0.214), never on the PC. No Alpine.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] All six containers build and start on the Mac from the repository's definitions
- [ ] Each has SSH reachable, git, Bun and the repository cloned
- [ ] One command rebuilds them
- [ ] Nothing Docker-related runs on the PC
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
