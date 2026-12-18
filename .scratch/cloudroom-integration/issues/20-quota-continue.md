# 20: Keep working after a usage limit resets

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T1

**What to build:** Usage-limit text on Claude Code and Antigravity screens holds the Commander with its reset time; when it resets, or the OmniRoute route recovers, the held Commanders are told to keep working.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A fake screen with a usage-limit line holds the Commander with resets_at
- [ ] At the reset time it is told to keep working, once
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS9.SH1.T1.TG1 | Usage-limit detection and hold, resume at reset, with tests | Mac · Claude Code · Sonnet |
