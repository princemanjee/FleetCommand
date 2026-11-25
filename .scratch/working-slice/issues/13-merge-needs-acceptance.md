# 13: Merge is refused without your acceptance

**What to build:** Merging a task's branch refuses unless the task carries the owner's acceptance. With it, the merge lands under the repo's merge rule.

**Blocked by:** 09, 26

**Status:** done (accepted by the owner, 2026-11-24 18:33)

- [x] Merging an unaccepted task is refused, and says why
- [x] Merging an accepted task lands its branch on main
- [x] Covered by the end-to-end check

## Try it (the owner runs these)

1. Try to merge a scratch task you have not accepted: it is refused.
2. Accept it, then merge: main now has its commit.

## Comments

- 2026-11-24, built in the owner's absence on his instruction "run 25, 26, 09, 10, 13 without me"; waits on his acceptance.
- Design chosen by the supervisor, open to the owner's change: `fleetctl ship merge <task>` into the default branch (a task whose sprint was never launched, ticket 26) refuses unless the task carries the owner's acceptance, saying "<task> has not been accepted by the owner, so it is not merged; the owner accepts it with fleetctl task accept <task> <your words> (nothing was merged)". Merges into a launched Ship's integration branch (a frozen feature) are not changed.
- Checks: two new merge tests (refused and nothing moves; merges once accepted); the merge tests' repo helper now accepts the task unless told not to; the end-to-end slice check accepts before it merges (16 steps). Full suite in parts: 621 + 739 + inbox 18 = 1,378 pass, 0 fail.
- Try-it run by the supervisor in the scratch repo on the unmerged branch from the restart trial: `ship merge P1.SS1.SH1.T2` refused with the message above and main did not move; after `task accept`, the merge passed the acceptance check and was then refused because main had moved on since that branch started (fast-forward rule, ticket 26), again with nothing moved.
- After review: the check now lives in the plan store (`whileAccepted`, with the refusal wording shared with the done rule), and the default branch moves only while the plan's lock is held and the acceptance re-read, so a reopen that clears the acceptance cannot slip in during a merge. One more test. Full suite in parts: 622 + 739 + inbox 18 = 1,379 pass, 0 fail.
- Still open, for the owner: `fleetctl pr merge --task` (pull requests, a frozen feature that still runs if called) and `fleetctl ship land` (launched Ships, frozen) land work without each task's acceptance.
- 2026-11-24 18:33, the owner, for tickets 25, 26, 09, 10 and 13 together: "accept merge push".
