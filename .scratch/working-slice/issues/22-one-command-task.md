# 22: Add a task with one command

**What to build:** The owner adds a task to a repo with one command, without first making a plan, an epic, a feature and a sprint. A task with no parent goes into a default sprint that is made the first time it is needed. When a parent is given but wrong, the error says what kind of parent a task takes and how to list them. Found in ticket 01, step 3.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] In a registered repo with no plan, one `fleetctl task add --title ...` adds the task
- [x] Tasks added without a parent all land in the same default sprint
- [x] A wrong parent gets an error naming what a task's parent must be and how to list them

## Try it (the owner runs these)

1. In a freshly registered scratch repo, run `fleetctl task add --title "Add a line to the readme"`: it is added.
2. Run `fleetctl task list`: the task is there.

## Comments

- Ready for the owner's review. `task add` without `--parent` now makes the plan if there is none and puts the task in a default sprint (`Default sprint` under `Default feature` and `Default epic`, found by those titles, made the first time it is needed), all in one locked plan write. A wrong parent says, for example, `P1 is an epic, and a task's parent must be a sprint; list them with fleetctl plan list --level sprint`. `plan add` still needs a parent but now gives the same kind of message. Verified with test/one-command-task.test.ts (through runPlanCommand) and by running both try-it steps in a freshly registered scratch repo with a temporary FLEET_HOME: step 1 printed `added P1.SS1.SH1.T1`, step 2 listed the task; a second task went into the same sprint.
