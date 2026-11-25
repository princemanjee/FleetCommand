# 26: Merge a task without launching a sprint

**What to build:** The owner can merge one task's branch into main with a `fleetctl` command, without first launching its sprint (a frozen feature). The merge lands under the repo's merge rule and changes nothing else. Found in ticket 02, step 3.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the owner, 2026-11-24 18:33)

- [x] One command merges a single task's branch into main with no sprint launched
- [x] It refuses, changing nothing, when the branch cannot land cleanly
- [x] Covered by the end-to-end check

## Try it (the owner runs these)

1. After an agent finishes a scratch task, merge it with the merge command: main now has its commit.

## Comments

- 2026-11-24, built in the owner's absence on his instruction "run 25, 26, 09, 10, 13 without me"; waits on his acceptance.
- Design chosen by the supervisor, open to the owner's change: no new command. `fleetctl ship merge <task>` on a task whose sprint was never launched merges into the default branch under the charter's `merge.policy` (fast-forward by default; merge-commit; squash as one commit "<task>: <title>"; pull-request refused). It refuses, changing nothing, on a conflict, on a main that moved on under fast-forward, and on uncommitted changes in the copy where main is checked out; that copy moves with the merge.
- Checks: seven new merge tests on throwaway repos (each rule, moved-on main, conflict, uncommitted changes, pull-request, merging twice). Full suite 1,359 pass, 0 fail.
- Try-it run by the supervisor in the scratch repo: the real agent's branch from the ticket 25 try-it (three commits) merged into main with no sprint launched; the readme in the owner's copy of main showed all four lines; a second merge said "already part of main"; cleanup then went through because the work had landed.
- After review: a main that is being rebased is refused (moving the branch underneath a rebase would break it); untracked files in the owner's copy no longer stop a merge (the fast-forward still refuses one it would overwrite); the end-to-end slice check now has a merge step (15 steps); a refused default-branch merge is recorded like a refused Ship merge. Left as is: a file the owner ignores (for example a local .env) is overwritten if the task's branch tracks it, as a plain git fast-forward would. Full suite 1,361 pass, 0 fail.
- 2026-11-24 18:33, the owner, for tickets 25, 26, 09, 10 and 13 together: "accept merge push".
