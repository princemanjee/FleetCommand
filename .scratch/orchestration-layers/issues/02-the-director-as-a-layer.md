# 02: The Director as a layer: takes the Orchestrator's orders, hands each machine its work

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, opus

**Blocked by:** 01

**Status:** needs-info (draft on D10's recommended option: the Director stays code)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

The Director stays zero-token code (`src/director.ts`). Its orders come only from the Orchestrator: the priorities, caps and placement it sets with `fleetctl director set` and `director override`. Record each start as handing that machine's First Mate its work (a `director.handed` record naming the machine, the Task and the reason), and tell that First Mate in its inbox. A placement it cannot make (no machine has the class signed in, or every cap stays full past `director_wait_minutes`, default 30) becomes a question held `with: orchestrator` (ticket 07) instead of a silent skip. If D10 is answered with option 2, this ticket is rewritten as a Director agent built from a `director` template.

## Acceptance

- [ ] each Director start writes `director.handed` and puts one inbox line for that machine's First Mate
- [ ] a Task no machine can take for longer than the wait is held as one question for the Orchestrator, not one per pass
- [ ] `fleetctl director plan` names the machine each Task would go to and why
- [ ] `bun run check` passes

## Try it

1. In a test home with two machines, run `fleetctl director pass`: the First Mate of the chosen machine has one inbox line naming the Task.
2. Sign the class out on every machine, wait past the limit, run `fleetctl director pass`: `fleetctl status` shows one question held for the Orchestrator.
