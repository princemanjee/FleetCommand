# 11: Disk guard: refuse dispatch on a nearly full disk

**Feature:** Safety guards: command guard and disk guard (review #7, #27). **Sprint:** Command guard and disk guard.

**Plan Task:** P15.SS3.SH1.T2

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
| P15.SS3.SH1.T2.TG1 | Preflight, setting and doctor line with tests | PC · Antigravity · Gemini Neon |
| P15.SS3.SH1.T2.TG2 | Proof on the PC and the Mac with a raised floor | PC · Claude Code · Haiku |
