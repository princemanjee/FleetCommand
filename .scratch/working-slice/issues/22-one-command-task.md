# 22: Add a task with one command

**What to build:** The owner adds a task to a repo with one command, without first making a plan, an epic, a feature and a sprint. A task with no parent goes into a default sprint that is made the first time it is needed. When a parent is given but wrong, the error says what kind of parent a task takes and how to list them. Found in ticket 01, step 3.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] In a registered repo with no plan, one `fleetctl task add --title ...` adds the task
- [ ] Tasks added without a parent all land in the same default sprint
- [ ] A wrong parent gets an error naming what a task's parent must be and how to list them

## Try it (the owner runs these)

1. In a freshly registered scratch repo, run `fleetctl task add --title "Add a line to the readme"`: it is added.
2. Run `fleetctl task list`: the task is there.

## Comments
