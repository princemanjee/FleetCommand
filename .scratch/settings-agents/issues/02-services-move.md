# 02: Services: fleetctl services move <name> --to <machine>, with rollback

**Plan Task:** P27.SS1.SH1.T2

**Feature:** Which machine hosts which service

**Agent template:** back-end (claude-code, opus)

**Blocked by:** 01 (Services: one fleet-wide services list with a host per service, and fleetctl services list), plan P27.SS1.SH1.T1

**Owner decisions:** D2 (P10.SS1.SH1.T170.D2), waiting for the owner

**Status:** needs-info

**Spec:** .scratch/settings-agents/spec.md

## What to build

Move a movable service to another machine as decision D2 allows (spec section 5, feature 1): check the target is in may_run_on and not locked (or, if D2 allows overriding a lock, ask once and record the rule replaced), stop it on the old host, start it on the new one through its keeper, wait for its probe, point every machine at it (the plan home through fleetctl plan home; OmniRoute's address in every machine's route settings) and record the move in the ledger. If the new host's probe fails within its time, move it back and say why.

## Acceptance

- [ ] a move to a machine outside may_run_on, or of a locked service, is refused with the rule named (unless D2 says otherwise)
- [ ] a move whose new host never answers is rolled back, and the service answers on the old host again
- [ ] every move is a ledger record with from, to, who and the probe result
- [ ] --dry-run lists every step and changes nothing
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/services-move.test.ts
2. fleetctl services move omniroute --to pc --dry-run; read the steps
3. fleetctl services move live-store --to pc; it is refused and names ADR 0012
