# 07: The check's own script is guarded

Spec: `.scratch/review-fixes-d33728a/spec.md`

**What to build:** When a step of `verify.check` runs a file inside the repository (a check script, or the Makefile behind a make target), treat that file as guarded, so a branch cannot hollow out the check by editing what it runs.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] A branch that edits the script `verify.check` runs is refused unless the Task names it
- [ ] A check step that runs only an outside program adds nothing to the guarded set
