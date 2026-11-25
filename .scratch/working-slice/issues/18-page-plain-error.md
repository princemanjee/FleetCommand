# 18: The page shows a plain error instead of an empty list

**What to build:** When the page cannot read `fleetctl`, it says so in plain words and names what is missing, so "nothing is running" and "something is broken" never look the same.

**Blocked by:** 17

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] With `fleetctl` unreadable, the page shows an error naming the cause, not an empty list
- [x] When `fleetctl` is back, the page recovers without a reload
- [x] Tested against the stand-in Herdr

## Try it (the owner runs these)

1. Rename `fleetctl` for a moment: the page says it cannot find it.
2. Put it back: the page shows the tasks again.

## Comments

Ready for the owner's review. When the page cannot read `fleetctl` it shows one plain sentence in red instead of the list: "Cannot find fleetctl (<the program it runs>): <reason>. Put fleetctl back on your PATH, or run fleetctl install ui again; the page tries again every few seconds." A slow answer says fleetctl did not answer in time; a failed command names the command and fleetctl's own message (for example "fleetctl spacedock ls failed: ..."); an answer that is not a JSON list says the page cannot read it. A repo whose task list fails shows the reason under that repo. Each read starts afresh, so the tasks come back at the next read (within about 3 seconds) without a reload. Verified by `test/tasks-page.test.ts`: the messages for each cause, and against the stand-in Herdr a fleetctl that cannot be started gives the "Cannot find fleetctl" message and no rows, then with the real fleetctl back the same loaded page shows the same tasks as `fleetctl task list --json`. Not run in the owner's window.
