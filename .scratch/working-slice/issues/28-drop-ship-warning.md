# 28: No sprint warning when starting one task

**What to build:** Starting an agent on a task no longer prints "Ship ... is not launched; started from the default branch". Starting from the default branch is the normal case for one task. Found in ticket 01, step 4.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] `fleetctl dispatch` on a task in an unlaunched sprint prints no sprint warning

## Try it (the owner runs these)

1. Start an agent on a scratch task: no warning about a sprint.

## Comments

Ready for the owner's review. Dispatch no longer passes on the berth's "Ship ... is not launched; started from the default branch" note (src/dispatch.ts); `fleetctl berth get` still prints it, as before. Verified: test/dispatch.test.ts checks that a dispatch on a task whose Ship is not launched carries no such warning, and the `dispatch` step of `fleetctl dev gate 1` fails on one (gate 1 passed, 17 of 17 steps).
