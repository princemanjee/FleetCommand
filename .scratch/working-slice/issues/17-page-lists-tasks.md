# 17: The page lists tasks and their state

**What to build:** One new FleetView page lists the repo's tasks with their state: waiting, working, waiting on you, ready for you, done. It gets everything from `fleetctl`'s JSON output and keeps no state of its own. The existing screens are not changed.

**Blocked by:** 01, 09

**Status:** ready-for-agent

- [ ] The page shows the same tasks and states as `fleetctl task list --json`
- [ ] It refreshes when a task's state changes
- [ ] Tested against the stand-in Herdr

## Try it (the owner runs these)

1. Open the new page and compare it with `fleetctl task list`: the same tasks and states.
2. Accept a scratch task: the page shows it as accepted within a few seconds.

## Comments
