# 01: The D31 chain in code and docs: nine levels, every layer an orchestrator

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** None

**Status:** needs-triage (built on D31; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

Change the rank table in `src/chain.ts` to the D31 chain: `orchestrator`, `director`, `machine` (the First Mate of each machine), `admiral` (epic), `commodore` (feature), `captain` (sprint), `commander` (task), `fighter` (work item). Each rank reports to the one above. `rankForLevel` maps `feature` to `commodore`, so a Space Station is no longer skipped in `chainOf`. `scopedContext` gains a Space Station case: the Space Station's title and description, and its Ships by id, title and status, with no Task detail. Make `GLOSSARY.md` (plain words: top orchestrator, director, machine agent, epic agent, feature agent, sprint agent, task agent, work item agent), `docs/supervisor-contract.md` section 1 and `agents/templates/captain.toml` (drop "Used for Big Ships only.") agree with spec section 2.

## Acceptance

- [ ] `fleetctl chain` prints the nine levels from Fleet Admiral to Fighter, in D31's order
- [ ] `fleetctl chain <a Task id>` lists Orchestrator, Director, First Mate, Admiral, Commodore, Captain, Commander, each with its item where it holds one
- [ ] `fleetctl chain <a Space Station id>` prints what the Commodore is given, with no Task names
- [ ] the glossary, the supervisor contract and `captain.toml` say the same thing as `src/chain.ts`
- [ ] unit tests for `rankForLevel`, `chainOf` and the new `scopedContext` case
- [ ] `bun run check` passes

## Try it

1. Run `fleetctl chain`: nine levels, with the Director between the Orchestrator and the First Mate.
2. Run `fleetctl chain P10.SS1.SH1.T214`: the Commodore of `P10.SS1` is in the chain.
3. Run `fleetctl chain P10.SS1`: the Commodore's context lists Ships and no Tasks.
