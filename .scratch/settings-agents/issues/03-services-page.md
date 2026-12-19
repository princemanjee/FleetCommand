# 03: FleetView: Machines > Services and a Services tab on each machine

**Plan Task:** P27.SS1.SH1.T3

**Feature:** Which machine hosts which service

**Agent template:** front-end (claude-code, sonnet)

**Blocked by:** 01 (Services: one fleet-wide services list with a host per service, and fleetctl services list), plan P27.SS1.SH1.T1

**Owner decisions:** D1 answered: "Four places: Machines > Services; each machine's Settings tab for its own agent limits; Agents > Limits for fleet caps; Agents > Templates with a New agent button for the builder"; D2 answered: "A host picker and a Move button for services that can move (OmniRoute, plan home, First Mate); live store, Docker services and oMLX shown locked to the Mac with the rule that ties them"

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Build mock-up 2 at Machines > Services (the owner's D1): one table of every service (service, host, state, can run on, action) from fleetctl services list --json, and a Services tab on each machine's page showing what it hosts with each keeper. The host picker and Move button appear on OmniRoute, the plan home and the First Mate (the owner's D2) and run fleetctl services move; a locked row (live store, Docker services, oMLX) shows a lock and its rule. Values come through fleetctl, never from files read by the page.

## Acceptance

- [ ] the table matches fleetctl services list on the same machine, row for row
- [ ] a locked row cannot be moved from the page and its rule is shown
- [ ] a herdr-app shot on the Mac and the PC shows the page and the Mac's Services tab
- [ ] `bun run check` passes

## Try it

1. Open FleetView on the PC, Machines > Services; compare with fleetctl services list
2. Open mac > Services; see only what the Mac hosts
3. Click the live store's host; it is locked and names ADR 0012
