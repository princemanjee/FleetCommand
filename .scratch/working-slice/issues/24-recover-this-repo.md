# 24: recover lists only this repo's tasks

**What to build:** `fleetctl recover` in a repo lists only that repo's tasks. A task in another repo or on another machine that happens to share a task number is not shown. Found in ticket 01, step 5.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] `recover` shows only tasks whose isolated copy or ledger belongs to the current repo
- [x] A same-numbered task elsewhere is not listed

## Try it (the owner runs these)

1. In the scratch repo, run `fleetctl recover`: only the scratch repo's tasks appear, with nothing from the Mac.

## Comments

Ready for the owner's review. `fleetctl recover` now counts a terminal only when it runs on this machine (no `machine/` in its address) and was started in one of this repo's isolated copies; the ledger and the isolated copies were already this repo's own. Verified by a test with a same-numbered task in a second repo on the same machine, a task only the other repo has, and a same-numbered task on another machine at the same path: none of them shows in this repo, and the other repo sees only its own (`test/teardown.test.ts`, "recover lists only this repo's tasks"). The private-core restart test still finds the real dispatched terminal.
