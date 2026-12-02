# 09: Linux smoke run against the Mac's containers

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** The Linux smoke runner targets the Mac's containers over SSH instead of WSL, runs the smoke run and the test suite in each, and reports pass or fail per distribution. All Docker work runs on the Mac (reached at 10.0.0.214), never on the PC.

**Blocked by:** 06, 07

**Status:** ready-for-agent

- [ ] Smoke run and test suite run in each container
- [ ] A per-distribution pass/fail report
- [ ] WSL path still works or is replaced cleanly
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
