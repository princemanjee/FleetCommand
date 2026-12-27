---
name: decisions
description: Put a question that needs the Fleet Admiral on the Decisions page with real options and a recommendation, never in chat. Use when a Task is blocked on a choice that is the owner's to make, such as taste, money, a destructive step or anything outside the ask.
---

# Decisions

A choice that is not yours goes to the Fleet Admiral through a report, once, with options. A chat question is never the way.

1. First ask whether the answer is obvious. When one option is clearly right and inside your Task, take it, say so in your report line and carry on.
2. Otherwise ask. The question goes to the level right above you, which answers it or passes it up. Only the owner answers these, so name one when it fits: `--category taste` (look, wording, product direction), `money`, `application` (submitting one), `destructive` (or irreversible), `outside` (outside the ask).
3. Write the question as the outcome wanted, in plain words, then give 2 to 4 real options, each with its own reason:

   `fleetctl report needs-decision "<the question>" --key <slug> --option "<text>" --reason "<why>" --option "<text>" --reason "<why>" --recommend <number>`

   Add `--multi` when more than one option may be chosen. `--recommend` marks the option you advise. Include a path or link for anything the owner must look at.
4. Ask it once. Do not restate it in a later report. Keep working on anything the choice does not gate.
5. Read the answer with `fleetctl inbox list <task>`, acknowledge it with `fleetctl inbox ack <task> <number>`, then close the question with `fleetctl report resolved "<what closed it>" --key <slug>` and act on the answer in the same turn.
6. When a question is held with you, answer it with `fleetctl answer <id> --by <your level> --option <number>`, or pass it one level up with `fleetctl hold up <id> "<why>"`. The owner's categories can only be passed up.
