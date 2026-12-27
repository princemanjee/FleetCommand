# Test data in the real plans and the real fleet home

Task P30.SS1.SH1.T72, read on the PC on 25 Dec 2026. Nothing listed here was deleted or changed.
Not read: the fleet homes of the other machines.
This repository is public, so projects and folders are not named here; the supervisor has the full list.

## How the probe Task got in

- At 16:39:40 UTC the agent on P28.SS2.SH1.T1 ran `cd test && bun test ... agent-template-new.test.ts ...` in its isolated copy.
- Bun reads `bunfig.toml` only from the folder it is started in. There was none in `test/`, so `test/preload.ts` did not run and `FLEET_HOME` still named the real fleet home, as in every agent's shell.
- The test "says it needs a FleetCommand repo when there is none" then found the real one, and `saveTemplate` added its Task there at 16:39:53.
- The same run wrote 23 ledger copies into the real fleet home from 16:39:44 to 16:44:52 (counted below).
- The Task's first date, 02:03 UTC, belongs to something else. The agent on P10.SS1.SH1.T229 made a throwaway Task by hand at 02:02:30 (`fleetctl task add --adhoc`), which made P31, and removed that Task. The probe took the same number, P31.SS1.SH1.T1, 14 hours later.

## Plans

| Project | Item | What it is |
| --- | --- | --- |
| FleetCommand | P31.SS1.SH1.T1 "Agent template probe: fleet-wide change", and its decision P31.SS1.SH1.T1.D1 | written by the test |
| FleetCommand | P31, P31.SS1, P31.SS1.SH1 "Ad hoc" | made by the hand run of P10.SS1.SH1.T229; holds only the probe |
| FleetCommand | P8.SS1.SH1.T82 "Decide-button proof" and its decisions D1 to D4 (two say "safe to ignore") | hand-made proofs of 8 to 15 Dec, all done |
| the second project asked about | none found | the titles it shares with test files are the ones fleetctl itself gives |

How it was looked for: every title in both plans against the text of the files in `test/` and `dev/`, words such as probe, throwaway and proof, temporary paths in descriptions, and ledger records that name a temporary folder or a Task the plan lacks.
The other registered projects' plans were read for such words only; nothing was found.

## The real fleet home on the PC

- 23 copies of throwaway projects' ledgers from the run of 16:39 UTC on 25 Dec, one of 9,004 records.
- 4 such copies from other runs, on 16 and 25 Dec.
- 4 copies that belong to no registered project and are not clearly test data.
- One entry for a removed throwaway folder in the list of stray clones, and one empty folder of 2 Dec.

## Tests that reached the real ones, now mended

- `test/inbox.test.ts` acknowledged a message in the real inbox of the agent that ran it.
- `test/decision-three-cases.test.ts` ended by unsetting `FLEET_HOME`, so `disk-guard` and `route-sync`, later in the same Bun process, used the real fleet home. The preload now puts the run's own back before every test.
- `test/fleet-view-p27-limits.test.ts` and `test/reported-decisions-race.test.ts` started `fleetctl` with `Bun.spawn` and no `env`, which gives the environment the run began with.
- `test/proof-answer.test.ts` kept its stand-in home in `.fleet/`; it is now in `.fleet/test-scratch/`.

## Removing P31

Not run. Every step was rehearsed on 25 Dec with two throwaway machines (a plan home and a second one holding the isolated copy), an origin and the real sync code.
Run them once P30.SS1.SH1.T72 has landed. Nothing here is a git commit: this repository's plan and decisions are kept out of git and go between the machines by sync.

Keep the work first. The probe branch has one commit that is nowhere else, `e763185d`. On the PC, in the FleetCommand checkout:

1. `git fetch origin fleet/cmd/P31.SS1.SH1.T1`
2. `git push origin e763185d123012b0f02083c21bf194db0aec896a:refs/heads/kept/P31.SS1.SH1.T1`
3. `git ls-remote origin refs/heads/kept/P31.SS1.SH1.T1` must show `e763185d...`. Stop here if it does not.

Then the isolated copy and the branch. On the Mac, in its FleetCommand checkout:

4. `fleetctl teardown P31.SS1.SH1.T1 --force` (it keeps the branch)
5. `git branch -D fleet/cmd/P31.SS1.SH1.T1`
6. `git push origin --delete fleet/cmd/P31.SS1.SH1.T1`

Then the plan, on the PC, which is the plan home, in this order:

7. `fleetctl plan rm P31.SS1.SH1.T1.D1`
8. `fleetctl plan rm P31.SS1.SH1.T1`
9. `fleetctl plan rm P31.SS1.SH1`
10. `fleetctl plan rm P31.SS1`
11. `fleetctl plan rm P31`

Run 7 and 8 straight after each other: while the Task is in the plan, a sync puts its decision back from the file. If 8 says the decision still gates it, run 7 again.
The other machines drop P31 at their next sync with the plan home.

Last, the decision's file, `.fleet-decisions/P31.SS1.SH1.T1.D1.json`. Deleted on one machine alone it comes back from any other that has it. With the Task gone it does nothing, but a later Task that gets the same number would take the old decision.

12. Look for it on every machine of the fleet. On 25 Dec the PC had it and the Mac did not; the others were not looked at.
13. Delete it on every machine that has it, one straight after the other.
14. After the next sync, look again on each, and that `fleetctl plan list` shows no P31.
