# 09: "I don't know": report unknown, and proof on done that accept runs again

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, opus

**Blocked by:** None (ticket 07 makes `unknown` climb; before it, `unknown` is held like `needs-decision` today)

**Status:** needs-triage (D8: option 3, `unknown` plus proof on done)

**Spec:** .scratch/orchestration-layers/spec.md, section 6

## What to build

Add the report state `unknown` (`fleetctl report unknown "<what>" --key <slug>`), which holds a question with the three fixed options in spec section 6. Add `fleetctl proof run [--task <id>]`, which runs the Task's try-it commands in the Berth and writes `.fleet/proof/<task>.json` (each command, its exit code and the end of its output). `fleetctl report done` on a build Task needs `--proof <file>` and is refused without it. Add `fleetctl proof check <task>`, which runs the proof's commands again and compares exit codes. `fleetctl task accept` runs it first, and on a mismatch refuses the accept and rejects the Task, showing both outputs. Every brief carries the "I don't know" line.

## Acceptance

- [ ] `report done` without `--proof` on a build Task is refused, and the refusal names `fleetctl proof run`
- [ ] a scout Task may still report done without proof
- [ ] a proof whose command now fails makes `task accept` refuse and reject the Task, with both outputs
- [ ] `report unknown` is held with the three options
- [ ] every rendered brief contains the "I don't know" line
- [ ] `bun run check` passes

## Try it

1. In a test Berth, run `fleetctl report done "finished"`: it is refused.
2. Run `fleetctl proof run`, then `fleetctl report done "finished" --proof .fleet/proof/<task>.json`: it is accepted.
3. Break the code and run `fleetctl proof check <task>`: it fails, showing the passing and the failing output.
