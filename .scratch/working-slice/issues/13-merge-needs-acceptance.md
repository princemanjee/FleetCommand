# 13: Merge is refused without your acceptance

**What to build:** Merging a task's branch refuses unless the task carries the owner's acceptance. With it, the merge lands under the repo's merge rule.

**Blocked by:** 09, 26

**Status:** ready-for-agent

- [ ] Merging an unaccepted task is refused, and says why
- [ ] Merging an accepted task lands its branch on main
- [ ] Covered by the end-to-end check

## Try it (the owner runs these)

1. Try to merge a scratch task you have not accepted: it is refused.
2. Accept it, then merge: main now has its commit.

## Comments
