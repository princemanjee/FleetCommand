# 23: A finished agent shows as ready for you

**What to build:** When an agent reports it is finished, `fleetctl agent ls` and the plan both show the task as ready for the owner, not idle or backlog. Starting an agent shows the task as working. Nothing an agent reports sets a task to done (tickets 09 and 10). Found in ticket 01, step 5.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] After dispatch, the plan shows the task as working
- [ ] After the agent's finished report, `agent ls` and the plan show the task as ready for you
- [ ] No agent report sets a task to done

## Try it (the owner runs these)

1. Start an agent on a small scratch task and wait for it to finish: `fleetctl agent ls` and `fleetctl task list` both show it ready for you.

## Comments
