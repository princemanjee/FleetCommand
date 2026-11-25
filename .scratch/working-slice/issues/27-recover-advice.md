# 27: recover gives the right next step after a restart

**What to build:** After a restart, when a task that stopped responding has commits not yet on main, `fleetctl recover` says to review and merge them first, not to clean up; cleanup is suggested only when nothing would be lost. Found in ticket 02, step 5.

**Blocked by:** 26

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] A lost task with unmerged commits gets review-and-merge advice naming the commands
- [x] A lost task with nothing unmerged gets cleanup advice
- [x] Following the advice never ends in a refusal

## Try it (the owner runs these)

1. Start an agent on a scratch task, let it commit, close and reopen Herdr, and run `fleetctl recover`: it says to review and merge first.

## Comments

Ready for the owner's review. For a task whose agent stopped responding (or a left-over one), `fleetctl recover` now looks at its isolated copy and the plan and advises, naming the commands: commits not yet on the default branch get `git log --oneline main..fleet/cmd/<task>`, then `fleetctl task accept <task> <your words>` (only when not accepted yet), then `fleetctl ship merge <task>`, and only then `fleetctl teardown <task>` (`--force` only when the agent never reported done, by which point nothing would be lost). With nothing unmerged and nothing uncommitted it advises cleanup alone. Uncommitted changes are never advised away, and when main has moved on (so a fast-forward merge would be refused) it advises bringing the branch up to date in the isolated copy first. `--json` lists the same commands, in order, under `commands`.

Verified in `test/recover-advice.test.ts`, which runs the advised commands themselves, in order, and fails on any refusal: unmerged commits (merged, cleaned up, recover then empty), accepted and done (no accept, no force), nothing unmerged (cleanup), uncommitted changes (no cleanup until committed, then merged), main moved on (rebase, then merge). The end-to-end gate's `restart` step checks this advice after a real restart of its private core, and the gate's accept, merge and cleanup steps then follow it (17 of 17).
