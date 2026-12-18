# 25: Agent program versions aligned across Sectors

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T6

**What to build:** fleetctl doctor --fleet all reports each Ship Class's version on every Sector and flags drift from the Mac; --align upgrades the others to the Mac's version.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] doctor --fleet all shows a version table per Sector
- [ ] Drift from the Mac is flagged
- [ ] --align brings one drifted program to the Mac's version (proof on the PC)
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS9.SH1.T6.TG1 | Version table and drift flag | PC · Antigravity · Gemini Neon |
| P15.SS9.SH1.T6.TG2 | --align and the PC proof | PC · Claude Code · Sonnet |
