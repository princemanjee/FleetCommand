# 27: Skills named on a Task are copied into its Berth

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T8

**What to build:** A skills list on Tasks and agent cards; dispatch copies those skills from the owner's skills library into the Berth's skills folder; fleetctl lint skills checks them.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A Task naming a skill gets it in its Berth at dispatch
- [ ] A missing skill fails dispatch with a clear reason
- [ ] lint skills checks the named skills
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS9.SH1.T8.TG1 | Skills field, dispatch copy and lint with tests | Mac · Claude Code · Sonnet |
