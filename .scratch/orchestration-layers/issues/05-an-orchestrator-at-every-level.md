# 05: The watcher keeps an orchestrator standing at every active level

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, opus

**Blocked by:** 03, 04

**Status:** needs-triage (built on D31; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

A pure function `standingOrchestrators(plan)` returns every Planet, Space Station and Ship that is not done and has a Task in flight (doing, review or blocked). Each one needs its Admiral, Commodore or Captain. The watcher compares that with the running orchestrators at no token cost. When they differ it queues one wake for the level above: the machine agent to start or stop an Admiral, the Admiral for a Commodore, the Commodore for a Captain. It never starts an agent itself. Add `fleetctl watch pass --once [--json]`, which runs one watcher pass and prints the wakes it queued.

## Acceptance

- [ ] unit tests: a Ship with a Task in flight needs a Captain; a done Ship needs none; a Space Station with no Task in flight needs no Commodore
- [ ] a pass with nothing changed queues no wake (the change check)
- [ ] each wake names the item, the level to start or stop, and who is woken
- [ ] `bun run check` passes

## Try it

1. In a scratch plan, start one Task and run `fleetctl watch pass --once` against a test home: wakes ask for an Admiral, a Commodore and a Captain, each to the level above.
2. Mark the Task done and run it again: the wakes say they may stop.
