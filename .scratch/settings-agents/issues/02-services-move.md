# 02: Services: fleetctl services move <name> --to <machine>, with rollback

**Plan Task:** P27.SS1.SH1.T2

**Feature:** Which machine hosts which service

**Agent template:** back-end (claude-code, opus)

**Blocked by:** 01 (Services: one fleet-wide services list with a host per service, and fleetctl services list), plan P27.SS1.SH1.T1

**Owner decisions:** D2 answered: "A host picker and a Move button for services that can move (OmniRoute, plan home, First Mate); live store, Docker services and oMLX shown locked to the Mac with the rule that ties them"

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Move a movable service to another machine (spec section 5, feature 1; the owner's D2: OmniRoute, the plan home and the First Mate move; the live store, Docker services and oMLX stay locked to the Mac). Check the target is in may_run_on and the service is not locked (a locked one is always refused, naming its rule), stop it on the old host, start it on the new one through its keeper, wait for its probe, point every machine at it (the plan home through fleetctl plan home; OmniRoute's address in every machine's route settings) and record the move in the ledger. If the new host's probe fails within its time, move it back and say why.

## Acceptance

- [ ] a move to a machine outside may_run_on, or of a locked service (live store, Docker services, oMLX), is refused with the rule named
- [ ] a move whose new host never answers is rolled back, and the service answers on the old host again
- [ ] every move is a ledger record with from, to, who and the probe result
- [ ] --dry-run lists every step and changes nothing
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/services-move.test.ts
2. fleetctl services move omniroute --to pc --dry-run; read the steps
3. fleetctl services move live-store --to pc; it is refused and names ADR 0012
