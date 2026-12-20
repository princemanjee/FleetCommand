# 03: The watcher stands up a Captain or an Admiral only where the work is big enough

**Plan Task:** (added when D1 to D9 are answered)

**Harness and model:** claude-code, opus

**Blocked by:** 02

**Status:** needs-info (draft, waiting on decisions P10.SS1.SH1.T214.D1 to D9; on D3's recommended option)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

A pure function `standingOrchestrators(plan, charter)` returns which Ships need a Captain (`ship.big_task_threshold` or more open Tasks) and which Planets need an Admiral (2 or more Space Stations that are not done and have a Task in flight). The watcher compares that with the running Captains and Admirals at no token cost. When they differ it queues one wake for the First Mate saying which to start or stop. It never starts an agent itself. Add `fleetctl watch pass --once [--json]`, which runs one watcher pass and prints the wakes it queued, so the rule can be tried without the watcher running. `fleetctl chain <item>` names the rank that holds each layer, which is "First Mate" when no orchestrator stands.

## Acceptance

- [ ] unit tests: a 2-Task Ship needs no Captain and a 3-Task Ship does; a Planet with one active Space Station needs no Admiral
- [ ] a watcher pass with nothing changed queues no wake (the change check)
- [ ] the wake names the Ship or Planet and the rule that fired
- [ ] `fleetctl chain` shows "First Mate (holds this Ship)" when no Captain stands
- [ ] `bun run check` passes

## Try it

1. In a scratch plan, add 3 Tasks to one Ship and run `fleetctl watch pass --once` against a test home: one wake says "start a Captain for <ship>".
2. Mark 2 of them done and run it again: the wake says the Captain may stop.
