# 17: Agent program versions aligned across Sectors

**Epic:** Safety and fleet health. **Feature:** Fleet health in doctor (review #32, #28). **Sprint:** Versions and stray CPU.

**Plan Task:** P17.SS3.SH1.T1

**What to build:** fleetctl doctor --fleet all reports each Ship Class's version on every Sector and flags drift from the Mac; --align upgrades the others to the Mac's version.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [x] doctor --fleet all shows a version table per Sector
- [x] Drift from the Mac is flagged
- [ ] --align brings one drifted program to the Mac's version (proof on the PC)
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P17.SS3.SH1.T1.TG1 | Version table and drift flag | PC · Antigravity · Gemini Neon |
| P17.SS3.SH1.T1.TG2 | --align and the PC proof | PC · Claude Code · Sonnet |
