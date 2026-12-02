# 13: Linux support in `sector add` (deferred)

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `fleetctl sector add` accepts Linux targets: it runs the Linux installer there and joins the machine.

**Blocked by:** 04, 08, 12

**Status:** ready-for-agent

- [ ] A Linux target is detected, installed and joined (proved against a Mac-hosted container)
- [ ] Stand-in tests for the Linux path
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
