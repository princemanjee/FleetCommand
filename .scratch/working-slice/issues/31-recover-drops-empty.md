# 31: Recover leaves out tasks with nothing left

**What to build:** `fleetctl recover` stops listing tasks that have neither a terminal nor an isolated copy, so its list holds only what still needs an action.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [ ] A task with no terminal and no isolated copy is not listed
- [ ] Tasks with a running, stopped or left-over agent are listed as before
- [ ] With nothing to recover, it says so in one plain line

## Try it (the owner runs these)

1. Run `fleetctl recover` in a repo where every agent has been cleaned up: it says there is nothing to recover.
