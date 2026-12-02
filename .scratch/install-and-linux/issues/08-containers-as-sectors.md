# 08: Containers join the fleet as Sectors

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** Each container runs herdr-core and joins the fleet from the PC/Mac, visible in `fleetctl sector ls`. Prove one container end to end first, then all six. No agent sign-in or key goes into a container. All Docker work runs on the Mac (reached at 10.0.0.214), never on the PC.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] One container joined and visible in `fleetctl sector ls`, then all six
- [ ] No sign-in or key in any container
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
