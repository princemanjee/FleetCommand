# 10: A Captain drafts a specialized template when work repeats

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 06

**Status:** needs-triage (built on D6; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 7

## What to build

The watcher counts accepted Tasks by kind (the template plus the top title words, using `agent-suggest`'s word match). When 3 Tasks of one kind were done with `builder`, it queues one wake for the Captain holding the next such Task, naming the three. Add `fleetctl agent template draft --from <task>,<task>,<task>`, which gives those Tasks as examples. The Captain saves the draft with `--scope project` and marks it `trial` until one Task built from it is accepted. `fleetctl agent template list` shows trial templates, and dispatch uses one only for the Task it is proven on.

## Acceptance

- [ ] three accepted `builder` Tasks titled "Add a FleetView tile for ..." give one wake naming them
- [ ] a fourth does not wake again while the proposal is open
- [ ] `template draft --from` puts the three Tasks in the draft call and saves nothing
- [ ] a trial template becomes normal only after its proving Task is accepted
- [ ] `bun run check` passes

## Try it

1. In a test plan, accept three similar `builder` Tasks and run `fleetctl watch pass --once` (ticket 05): one wake proposes a template.
2. Run `fleetctl agent template draft --from <the three ids>`: a draft prints and nothing is saved.
