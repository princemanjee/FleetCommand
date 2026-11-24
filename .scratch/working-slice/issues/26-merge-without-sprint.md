# 26: Merge a task without launching a sprint

**What to build:** The owner can merge one task's branch into main with a `fleetctl` command, without first launching its sprint (a frozen feature). The merge lands under the repo's merge rule and changes nothing else. Found in ticket 02, step 3.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] One command merges a single task's branch into main with no sprint launched
- [ ] It refuses, changing nothing, when the branch cannot land cleanly
- [ ] Covered by the end-to-end check

## Try it (the owner runs these)

1. After an agent finishes a scratch task, merge it with the merge command: main now has its commit.

## Comments
