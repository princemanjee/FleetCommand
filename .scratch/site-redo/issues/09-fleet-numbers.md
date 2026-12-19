# 09: Fleet numbers at publish: counts only, no money, from the owner's fleet for the home page

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T4

**What to build:** Owner, D13: 'Yes, counts only, no money'. scripts/fleet-numbers.ts reads the plan and the ledger and writes _data/fleet_numbers.yml with counts only (Tasks done, merges, agents run, machines): no cost, no token spend, no machine name. pages:publish runs it before the build.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] The file holds only counts; a test fails if a money field, a token-spend field or a machine name appears
- [ ] pages:publish writes it into the build copy, never into a commit
- [ ] `bun run check` passes

## Try it

1. Run bun scripts/fleet-numbers.ts --print and compare its counts with fleetctl plan list --status done
2. Run the publish dry run on the Mac and see the numbers on the built home page

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T4.TG1 | Numbers script with tests, wired into pages:publish | PC · Claude Code · Sonnet |
