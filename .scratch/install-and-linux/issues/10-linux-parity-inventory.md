# 10: Linux parity inventory (scout)

Spec: `.scratch/install-and-linux/spec.md`

**What to build:** Report only, no code change. Run everything in every container (dispatch, the merge guard, doctor, the watcher, the test suite) and file one plan Task per gap found, each with its evidence and the distributions it affects. The fixes come from those Tasks, each with its own docs work item.

**Blocked by:** 08, 09

**Status:** ready-for-agent

- [ ] Every gap filed as its own plan Task with evidence
- [ ] A short summary report under `.scratch/install-and-linux/`
- [ ] No source change
