# 05: Assimilations on the map

**What to build:**
- **The cubes:** the map's Borg sector lists every Assimilation from both machines' fleets, using the plan data it already reads. Each one is a cube, lit while running and dimmed once its report is in.
- **The sector label:** "Planned · coming later" goes once doctor reports REA installed on this machine.
- **The Assimilation's screen:** clicking a cube opens it. It shows the program, feature, machine, project and state, and the report, or a plain "no report yet".
- **Agreement:** the screen and `fleetctl` agree on every state.
- **Pictures:** the cube pictures are placeholders until the owner picks them.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** 01, 03

**Status:** done (ready for review)

- [x] The Borg sector shows one cube per Assimilation, lit or dimmed by state, from both fleets
- [x] The "Planned" wording goes once REA is installed here
- [x] The Assimilation screen shows its fields and report, or says plainly there is none yet
- [x] Tested through the screen readout (`fleetctl screen … --json`)
- [ ] Try it: with the example task from ticket 03, open the map and see its cube in the Borg sector; click it and see "no report yet"

## Result

- `fleetctl screen assimilations [--here] [--json]` (`src/assimilations.ts`) is the one readout. It lists every REA task of this fleet and, without `--here`, of the other fleets too (an unreachable fleet is named, not hidden). Each carries program, feature, machine, project, the plan `status` (same word as `task list`), `state` (running, waiting, blocked, report in), `lit`, and the report text or null. It also says whether REA is installed here (`sector.meaning`: "Planned · coming later" until then, "Assimilations" after).
- The report is read from `.scratch/assimilations/<name>/report.md` in the project; `<name>` is the task title as a slug, its id or its number.
- The map (`mods/fleet-view/mapview.js`) draws one Borg cube per Assimilation in the REA sector: lit (green pulse) while it runs, dimmed once its report is in or the task is done. Clicking a cube opens its screen: program, feature, machine, project, state, and the report or "no report yet". The pictures are the existing Borg cube, a placeholder until the owner picks.
- Tests: `test/assimilations.test.ts` (5 tests, scratch fleet home, stub REA), including agreement with `task list --json` and the map's own label and screen rows. Lint, format check and typecheck pass; I ran only the tests I touched (map-stable, verb-map, screen-commands, assimilations).
- No filter, refusal or confirmation added (ADR 0001).
- Not done: the owner's try-it (needs the running FleetView and the real fleet).
