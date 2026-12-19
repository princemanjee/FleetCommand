# 08: FleetView reads page views in shadow and a check compares them with today's reads

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** View keepers and page views (decisions D3). **Sprint:** Keeper and shadow reads.

**Plan Task:** P26.SS3.SH1.T2

**What to build:** mods/fleet-view/lib.js gains a page view reader (local file through readHere, woken by the existing fleet home folder watch). In shadow mode every page still draws from today's reads, and a comparison (fleetctl screen check --here --compare-live) draws each page both ways headless and lists every count or row that differs. Run on the Mac, the PC and the ROG until no difference remains.

**Priority:** urgent

**Blocked by:** 07 (The view keeper: follow the store and keep <fleet home>/live/<page>.json and status.json)

**Status:** needs-info (waits on the owner's answers to D1-D7 of P10.SS1.SH1.T166)

**Spec:** .scratch/live-store/spec.md

- [ ] screen check --here --compare-live on each machine lists 0 differences for every page
- [ ] Pages on screen are unchanged (shadow only)
- [ ] bun test of the fleet-view store layer covers page view present, stale and absent
- [ ] `bun run check` passes

## Try it

1. On the Mac: fleetctl screen check --here --compare-live --json and see differences: []
2. The same on the PC and the ROG through fleetctl exec --on <machine>

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS3.SH1.T2.TG1 | Page view reader in lib.js and its tests | Mac · Claude Code · Sonnet |
| P26.SS3.SH1.T2.TG2 | screen check --compare-live and its test | Mac · Claude Code · Sonnet |
| P26.SS3.SH1.T2.TG3 | Run the comparison on the three machines, fix differences in the page view builders | Mac · Claude Code · Opus |
