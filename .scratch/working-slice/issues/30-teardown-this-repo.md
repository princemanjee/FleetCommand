# 30: Cleanup closes only this repo's agent

**What to build:** `fleetctl teardown <task>` finds the agent's terminal by its task number and its repo together, so cleaning up a task in one repo never closes an agent with the same task number in another repo.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [ ] Teardown closes only terminals whose repo label matches this repo
- [ ] A terminal for the same task number in another repo is left running, and teardown says nothing about it
- [ ] A test shows two repos with the same task number, and teardown in one leaves the other's agent alone

## Try it (the owner runs these)

1. In two scratch repos, add a task to each so both are numbered the same, and start an agent on each.
2. Run `fleetctl teardown <task>` in the first repo: only its agent closes; the second keeps running.
