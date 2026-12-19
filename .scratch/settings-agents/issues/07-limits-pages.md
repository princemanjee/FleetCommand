# 07: FleetView: each machine's agent limits on its Settings tab, and Agents > Limits

**Plan Task:** P27.SS2.SH1.T4

**Feature:** Agent limits per machine

**Agent template:** front-end (claude-code, sonnet)

**Blocked by:** 05 (Agent limits: timed overrides of a cap or a machine limit, which end by themselves), plan P27.SS2.SH1.T2; 06 (Agent limits: fleetctl director set writes the [director] table in place), plan P27.SS2.SH1.T3

**Owner decisions:** D1 (P10.SS1.SH1.T170.D1), waiting for the owner; D3 (P10.SS1.SH1.T170.D3), waiting for the owner

**Status:** needs-info

**Spec:** .scratch/settings-agents/spec.md

## What to build

Build mock-up 3 where decision D1 places it, with the per-machine fields decision D3 chooses: each machine's Settings tab gets 'Agents on this machine' (spawn order, cloud and local at least and at most, free-memory floor, local allowed, degraded with why, and what runs there now); Agents > Limits gets the fleet caps per class and per model with how many run now, the active overrides with their end time and an Add form, and the main computer. Read from fleetctl director show --json; write through fleetctl director set and override only.

## Acceptance

- [ ] a change on the page is the same change fleetctl director show reports straight after
- [ ] a refused value shows the charter check's reason and changes nothing
- [ ] the running counts match fleetctl status on the same machine
- [ ] a herdr-app shot on the Mac and the PC shows both places
- [ ] `bun run check` passes

## Try it

1. Open rog > Settings; set its cloud maximum to 2; fleetctl director show --json says 2
2. Open Agents > Limits; add an override of Claude Code to no limit for 5 minutes; see it listed with its end, then gone after it ends
3. Set Opus above the Claude Code cap; see the refusal
