---
name: create-loop
description: Set up a recurring Task with fleetctl loop, choosing the schedule, the Task template and a budget. Use when the owner wants work to run again on a timetable, such as a check every hour or a report every morning.
---

# Create a loop

A loop starts a fresh Task on a schedule. Only the owner, or the First Mate on his order, adds one; from a Commander's copy the command is refused, so a Commander proposes it and does not run it.

1. Settle three things: when it runs, what each run does, and the most it may spend.
2. Schedule: `"every 5 minutes"` (also hours, days) or a five-field cron line, read as UTC. Pick the longest interval that still serves the purpose.
3. Template: one Task a stranger could do, with its own try-it steps. State what done means so a run can end.
4. Add it:

   `fleetctl loop add "<schedule>" "<Task template>" --id <name> --class <ship class> --model <model> --budget <USD>`

   `--budget` is the most the loop's runs may spend in 24 hours; a loop over it is held.
5. Check it with `fleetctl loop list`, and remove one with `fleetctl loop rm <id>`.
6. Never create a loop to look busy. Each run costs tokens; add one only for work that needs repeating.
