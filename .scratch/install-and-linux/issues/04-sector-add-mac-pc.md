# 04: `fleetctl sector add` for Mac and PC targets

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `fleetctl sector add user@host`, run from any machine already in the fleet, connects over SSH, detects the target's OS, runs the matching installer there, then joins it with Herdr's machine-add so it appears in `fleetctl sector ls`. It refuses with the fix when SSH is unreachable, and refuses a Linux target as not ready yet. Running it again on a joined machine repairs, never duplicates. Programs start from argument lists, never a shell string.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] Mac and PC targets detected from stand-in OS output and the right installer chosen
- [ ] Herdr's machine-add is called to join
- [ ] Unreachable host refused with the fix
- [ ] Linux target refused as not ready
- [ ] Tests through the fleetctl command entry with a stand-in SSH/Herdr runner; no real machine touched
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
