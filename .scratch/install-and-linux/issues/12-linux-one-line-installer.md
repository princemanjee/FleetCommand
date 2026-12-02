# 12: Linux one-line installer (deferred)

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** `install.sh` installs the full suite on Linux once parity lands, with the same steps, dry run and checklist as on the Mac.

**Blocked by:** 01; and every gap Task filed by 10 done

**Status:** ready-for-agent

- [ ] Dry run on Linux prints the steps and changes nothing
- [ ] A real install in a Mac-hosted container ends with `fleetctl doctor` reporting the essentials ok
- [ ] Docs work item: as soon as the implementation and its tests pass, update every doc this change touches (manuals, README, development guide, glossary as needed) in this same ticket, rebuild the manuals site and Pages copies if they changed, and run the docs tests
