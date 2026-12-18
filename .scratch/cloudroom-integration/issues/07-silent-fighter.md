# 07: A Fighter silent for 10 minutes is reported once to its Commander

**Epic:** Supervisor: the First Mate takes in cloudroom's Director. **Feature:** Keep stopped agents moving (review #9, #11). **Sprint:** Quota continue and silent Fighters.

**Plan Task:** P15.SS4.SH1.T2

**What to build:** The stale check tells a Fighter's parent Commander, once per silence, when the Fighter's screen has not changed for 10 minutes.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A silent Fighter produces one inbox message to its Commander, not a First Mate wake
- [ ] It does not repeat until the Fighter changes and goes silent again
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS4.SH1.T2.TG1 | Rule in the stale check with tests | Mac · Claude Code · Haiku |
