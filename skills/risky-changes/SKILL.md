---
name: risky-changes
description: Slow down before a change that is hard to undo or reaches outside your isolated copy, such as deleting data, rewriting history, touching main, changing shared settings or sending something out. Use before any such step.
---

# Risky changes

Work only inside your isolated copy and on your task branch. These steps need extra care, and some need the owner.

1. **Name the risk.** Say what could be lost or sent, who would see it and whether it can be undone.
2. **Look before you change.** Read the target first: the file, the branch, the rows, the folder. Run the dry run or list form of a command before the real one.
3. **Keep it reversible.** Commit your work before a risky step. Prefer a new commit to an amend, and a move to a delete. Never force-push, reset hard, or change `main`.
4. **Stay inside the copy.** Never write outside your isolated copy or touch another agent's copy. A secret never goes in a file, a commit or a report; reach one with `fleetctl secret`.
5. **Hand over what is not yours.** A destructive or irreversible step the task did not ask for, a spend, or an outward send needs the owner. Use the `decisions` skill: `fleetctl report needs-decision` with the options and your recommendation, and wait.
6. **Prove it.** After the step, look at the result and run `bun run check`. State plainly what was done and what was seen.
