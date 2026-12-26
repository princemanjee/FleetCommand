---
name: stow
description: Record the Fleet Admiral's answer to a decision, defer it, or put new work in the plan, writing through fleetctl so the Commander is told. Use when the Fleet Admiral answers a question, says to decide later, or asks for work to be queued.
---

# Stow

Write what the Fleet Admiral said into the plan with `fleetctl`, never by editing files. Find the open decisions with `fleetctl bearings --json` first.

- **An answer.** Choose the option by its number or text and store the Fleet Admiral's words exactly as given: `fleetctl hold answer <id> --option <text|number> --words <words> --owner-words` (the flag says the words are the Fleet Admiral's own; leave it off a choice of your own). Then send the answer to the Commander with `fleetctl inbox send <task> <line>`, close its open key with `fleetctl report resolved <line> --key <slug>` and reopen the work with `fleetctl task start <task>`.
- **Later.** `fleetctl hold defer <id> --until <YYYY-MM-DD>`. A deferred decision still holds its work.
- **A new question.** `fleetctl hold <task> --prompt <question> --option <text> --reason <why> --option <text> --reason <why> --recommend <number>`, 2 to 4 options each with a reason, `--recommend` marking the advised one(s), `--multi` when several may be chosen.
- **New work.** `fleetctl task add` with its Ship as `--parent`, its priority and `--after` for a true dependency; change it later with `fleetctl task set`.

Confirm with `fleetctl bearings --json` that the decision left the list or moved, and tell the Fleet Admiral the outcome in plain words. A merge, a discard or anything destructive is done only when the Fleet Admiral has named it.
