# 28: Stray CPU check in doctor

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T9

**What to build:** fleetctl doctor reads the top CPU processes on each Sector with no active Task and flags ones burning CPU.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] doctor flags a busy loop started on an idle Sector
- [ ] Sectors with active Tasks are not flagged
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS9.SH1.T9.TG1 | Check on Windows, macOS and Linux with tests | ROG · Antigravity · Gemini Neon |
