# 03: FleetView: Machines > Services and a Services tab on each machine

**Plan Task:** P27.SS1.SH1.T3

**Feature:** Which machine hosts which service

**Agent template:** front-end (claude-code, sonnet)

**Blocked by:** 01 (Services: one fleet-wide services list with a host per service, and fleetctl services list), plan P27.SS1.SH1.T1

**Owner decisions:** D1 (P10.SS1.SH1.T170.D1), waiting for the owner; D2 (P10.SS1.SH1.T170.D2), waiting for the owner

**Status:** needs-info

**Spec:** .scratch/settings-agents/spec.md

## What to build

Build mock-up 2 where decision D1 places it: one table of every service (service, host, state, can run on, action) from fleetctl services list --json, and a Services tab on each machine's page showing what it hosts with each keeper. The host picker and Move button appear only as D2 allows and run fleetctl services move; a locked row shows a lock and its rule. Values come through fleetctl, never from files read by the page.

## Acceptance

- [ ] the table matches fleetctl services list on the same machine, row for row
- [ ] a locked row cannot be moved from the page and its rule is shown
- [ ] a herdr-app shot on the Mac and the PC shows the page and the Mac's Services tab
- [ ] `bun run check` passes

## Try it

1. Open FleetView on the PC, Machines > Services; compare with fleetctl services list
2. Open mac > Services; see only what the Mac hosts
3. Click the live store's host; it is locked and names ADR 0012
