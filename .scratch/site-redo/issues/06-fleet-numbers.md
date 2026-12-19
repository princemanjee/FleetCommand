# 06: Fleet numbers at publish: counts from the owner's fleet for the home page

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T4

**What to build:** Only if D13 chose numbers. scripts/fleet-numbers.ts reads the plan and the ledger and writes _data/fleet_numbers.yml with what D13 allows (counts: Tasks done, merges, agents run, machines; costs only if D13 chose them). pages:publish runs it before the build. With D13 'none' this Task is closed as not needed.

**Blocked by:** the owner's decision P10.SS1.SH1.T159.D13

**Status:** needs-info (waits on the owner's decisions)

**Spec:** .scratch/site-redo/spec.md

- [ ] The file holds only the allowed fields; a test fails if a money field or a machine name appears when D13 chose counts only
- [ ] pages:publish writes it into the build copy, never into a commit
- [ ] `bun run check` passes

## Try it

1. Run bun scripts/fleet-numbers.ts --print and compare its counts with fleetctl plan list --status done
2. Run the publish dry run on the Mac and see the numbers on the built home page

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T4.TG1 | Numbers script with tests, wired into pages:publish | PC · Claude Code · Sonnet |
