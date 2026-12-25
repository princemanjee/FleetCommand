# Test data in the real plans and the real fleet home

Task P30.SS1.SH1.T72, read on the PC on 25 Dec 2026. Nothing listed here was deleted or changed.
Not read: the fleet homes of the Mac, the ROG and the Linux containers.

## How the probe Task got in

- At 16:39:40 UTC the agent on P28.SS2.SH1.T1 ran `cd test && bun test ... agent-template-new.test.ts ...` in its isolated copy.
- Bun reads `bunfig.toml` only from the folder it is started in. There was none in `test/`, so `test/preload.ts` did not run and `FLEET_HOME` still named the real fleet home, as in every agent's shell.
- The test "says it needs a FleetCommand repo when there is none" then found the real one, and `saveTemplate` added its Task there at 16:39:53.
- The same run wrote 23 ledger copies into the real fleet home from 16:39:44 to 16:44:52 (list below).
- The Task's first date, 02:03 UTC, belongs to something else. The agent on P10.SS1.SH1.T229 made a throwaway Task by hand at 02:02:30 (`fleetctl task add --adhoc`), which made P31, and removed that Task. The probe took the same number, P31.SS1.SH1.T1, 14 hours later.

## Plans

| Project | Item | What it is |
| --- | --- | --- |
| FleetCommand | P31.SS1.SH1.T1 "Agent template probe: fleet-wide change", and its decision P31.SS1.SH1.T1.D1 | written by the test |
| FleetCommand | P31, P31.SS1, P31.SS1.SH1 "Ad hoc" | made by the hand run of P10.SS1.SH1.T229; holds only the probe |
| FleetCommand | P8.SS1.SH1.T82 "Decide-button proof" and its decisions D1 to D4 (two say "safe to ignore") | hand-made proofs of 8 to 15 Dec, all done |
| DeskCam | none found | its titles that also stand in test files (Default feature, Default sprint, Owner decisions, Publish the docs update) are the ones fleetctl itself gives |

How it was looked for: every title in both plans against the text of the files in `test/` and `dev/`, words such as probe, throwaway and proof, temporary paths in descriptions, and ledger records that name a temporary folder or a Task the plan lacks.
The other registered projects' plans were read for such words only; nothing was found.

## The real fleet home on the PC (`.fleet/home`)

Copies of throwaway projects' ledgers, in `mirror/`:

- From the run of 16:39 UTC on 25 Dec (23): `FleetCommand-26b88ad6` (9,004 records), `FleetCommand-476de631`, `FleetCommand-b2ca4402`, `repo0-380abe8c`, `repo0-83875348`, `repo0-9256fb41`, `repo1-380abe8d`, `repo1-83875349`, `repo1-9256fb42`, `repo2-8387534a`, `repo2-9256fb43`, `repo3-8387534b`, `repo3-9fc9eb1f`, `repo4-8387534c`, `repo5-8387534d`, `repo6-8387534e`, `repo7-8387534f`, `repo8-83875350`, `repo9-83875351`, `repo9-aca65170`, `repo17-0bc5dbc4`, `repo18-0bc5dbc5`, `repo19-0bc5dbc6`.
- From other runs: `repo-571d33fb` and `standin-cff52e0f` (25 Dec, 16:02 and 15:58 UTC), `remote-app-43bc5990` and `remote-app-b800a79e` (16 Dec).
- Not a registered project, but not clearly test data: `cmd-P30.SS1.SH1.T21-5b98caf4`, `FleetCommand-b321105c`, `StartupGenerator-4e9fcf95`, `wipEout-d6c30c28`.

Also `strays.json` holds an entry for a removed `t75-throwaway` folder (15 Dec), and `berths/repo-48c5e178` is an empty folder of 2 Dec.
