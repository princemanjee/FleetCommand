# 18: Stray CPU check in doctor

**Epic:** Safety and fleet health. **Feature:** Fleet health in doctor (review #32, #28). **Sprint:** Versions and stray CPU.

**Plan Task:** P17.SS3.SH1.T2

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
| P17.SS3.SH1.T2.TG1 | Check on Windows, macOS and Linux with tests | ROG · Antigravity · Gemini Neon |
