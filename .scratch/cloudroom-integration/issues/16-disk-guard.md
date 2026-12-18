# 16: Disk guard: refuse dispatch on a nearly full disk

**Epic:** Safety and fleet health. **Feature:** Disk guard (review #27). **Sprint:** Disk guard.

**Plan Task:** P17.SS2.SH1.T1

**What to build:** Dispatch preflight reads free space on the Berth's volume; below min_free_disk_gb (default 20) it refuses with ship.dispatch_failed stage disk and a blocked report. fleetctl doctor shows free disk per Sector.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] With the floor set above free space, dispatch refuses and a blocked report names the disk
- [ ] doctor shows free disk with the floor
- [ ] Works on Windows, macOS and Linux
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P17.SS2.SH1.T1.TG1 | Preflight, setting and doctor line with tests | PC · Antigravity · Gemini Neon |
| P17.SS2.SH1.T1.TG2 | Proof on the PC and the Mac with a raised floor | PC · Claude Code · Haiku |
