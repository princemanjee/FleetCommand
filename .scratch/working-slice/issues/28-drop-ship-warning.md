# 28: No sprint warning when starting one task

**What to build:** Starting an agent on a task no longer prints "Ship ... is not launched; started from the default branch". Starting from the default branch is the normal case for one task. Found in ticket 01, step 4.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `fleetctl dispatch` on a task in an unlaunched sprint prints no sprint warning

## Try it (the owner runs these)

1. Start an agent on a scratch task: no warning about a sprint.

## Comments
