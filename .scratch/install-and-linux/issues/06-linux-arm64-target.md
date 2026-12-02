# 06: Linux arm64 build target

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `fleetctl` builds for Linux arm64 beside Linux x86_64. The release, release-verify and Linux smoke scripts know the new target.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The release build produces a Linux arm64 binary
- [ ] Release and smoke scripts include the target; their tests pass
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
