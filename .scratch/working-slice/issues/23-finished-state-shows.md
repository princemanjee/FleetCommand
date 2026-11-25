# 23: A finished agent shows as ready for you

**What to build:** When an agent reports it is finished, `fleetctl agent ls` and the plan both show the task as ready for the owner, not idle or backlog. Starting an agent shows the task as working. Nothing an agent reports sets a task to done (tickets 09 and 10). Found in ticket 01, step 5.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] After dispatch, the plan shows the task as working
- [x] After the agent's finished report, `agent ls` and the plan show the task as ready for you
- [x] No agent report sets a task to done

## Try it (the owner runs these)

1. Start an agent on a small scratch task and wait for it to finish: `fleetctl agent ls` and `fleetctl task list` both show it ready for you.

## Comments

Ready for the owner's review. Dispatch moves the task to `doing` in the plan. `fleetctl report done` from the agent's isolated copy moves its task to `review`, which `task list` and `task show` print as "ready for you"; `agent ls` prints "ready for you" in its STATE column for that agent, and `agent ls --json` adds `task` and `task_status`. A done task is left done, and no report state sets done. Verified: test/finished-state.test.ts (report done shows ready for you in the plan and in agent ls; every report state leaves the task short of done; a done, accepted task stays done after another report), test/dispatch.test.ts (the plan shows `doing` after dispatch), and the new `ready` step of `fleetctl dev gate 1` plus a `doing` check in its `dispatch` step (gate 1 passed, 17 of 17 steps).
