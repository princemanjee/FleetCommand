---
name: self-archive
description: Finish a Task cleanly. Report done with a line that says what was delivered, then stop and wait. Use when the work is committed and the check passes and nothing more is asked of the agent.
---

# Self-archive

Close out your own Task so the supervisor can review it and the copy can be put away.

1. Confirm the work is committed on your task branch and nothing is left uncommitted.
2. Run `bun run check` and read its result. If it fails and you cannot fix it, report `failed` or `blocked` instead; never work around it.
3. Run the Task's try-it steps yourself and look at the result, then commit and run `fleetctl proof run`. It runs the steps' commands and keeps what they said; when the steps name none, give one with `--command "<command>"`. A scout Task needs no proof.
4. Report: `fleetctl report done "<what you delivered>" --proof .fleet/proof/<task>.json`. The line says what was built and how it was seen working. If you could not establish that something works, report `unknown` instead of guessing. Done means ready for review, never accepted; only the supervisor or the owner accepts.
5. Then sleep rather than idle in a loop: `fleetctl screen sleep 600000`, and read `fleetctl inbox list <task>` when you wake. Acknowledge each message with `fleetctl inbox ack <task> <number>`. Do not start new work of your own; an idea for more goes in the report.
