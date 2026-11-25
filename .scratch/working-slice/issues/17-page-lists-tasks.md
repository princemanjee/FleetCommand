# 17: The page lists tasks and their state

**What to build:** One new FleetView page lists the repo's tasks with their state: waiting, working, waiting on you, ready for you, done. It gets everything from `fleetctl`'s JSON output and keeps no state of its own. The existing screens are not changed.

**Blocked by:** 01, 09

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] The page shows the same tasks and states as `fleetctl task list --json`
- [x] It refreshes when a task's state changes
- [x] Tested against the stand-in Herdr

## Try it (the owner runs these)

1. Open the new page and compare it with `fleetctl task list`: the same tasks and states.
2. Accept a scratch task: the page shows it as accepted within a few seconds.

## Comments

Ready for the owner's review. The page is FleetView's new "Tasks" view (`mods/fleet-view/tasksview.js`, data in `tasksmodel.js`): the top icon of the activity bar, or `Ctrl+K` then "Tasks". It reads `fleetctl spacedock ls --json` and `fleetctl task list --json --root <repo>` for each registered repo, keeps only the last answer, reads again when the answer is over 3 seconds old and redraws itself 3 seconds on. Plan status words: backlog/todo = waiting, doing = working, blocked or an open hold = waiting on you, review = ready for you, an acceptance record = accepted, done = done. Verified by `test/tasks-page.test.ts`: the page run against the stand-in Herdr with the real `fleetctl` and a throwaway repo shows the same task ids, titles and order as `fleetctl task list --json` with the right state words, and after `task accept` it shows "accepted" at its next refresh. `herdr-app check mods/fleet-view` passes. Not run in the owner's window: the try-it steps are the owner's.
