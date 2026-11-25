# 05: Assimilations on the map

**What to build:**
- **The cubes:** the map's Borg sector lists every Assimilation from both machines' fleets, using the plan data it already reads. Each one is a cube, lit while running and dimmed once its report is in.
- **The sector label:** "Planned · coming later" goes once doctor reports REA installed on this machine.
- **The Assimilation's screen:** clicking a cube opens it. It shows the program, feature, machine, project and state, and the report, or a plain "no report yet".
- **Agreement:** the screen and `fleetctl` agree on every state.
- **Pictures:** the cube pictures are placeholders until the owner picks them.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** 01, 03

**Status:** ready-for-agent

- [ ] The Borg sector shows one cube per Assimilation, lit or dimmed by state, from both fleets
- [ ] The "Planned" wording goes once REA is installed here
- [ ] The Assimilation screen shows its fields and report, or says plainly there is none yet
- [ ] Tested through the screen readout (`fleetctl screen … --json`)
- [ ] Try it: with the example task from ticket 03, open the map and see its cube in the Borg sector; click it and see "no report yet"
