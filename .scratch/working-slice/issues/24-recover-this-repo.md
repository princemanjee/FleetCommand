# 24: recover lists only this repo's tasks

**What to build:** `fleetctl recover` in a repo lists only that repo's tasks. A task in another repo or on another machine that happens to share a task number is not shown. Found in ticket 01, step 5.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `recover` shows only tasks whose isolated copy or ledger belongs to the current repo
- [ ] A same-numbered task elsewhere is not listed

## Try it (the owner runs these)

1. In the scratch repo, run `fleetctl recover`: only the scratch repo's tasks appear, with nothing from the Mac.

## Comments
