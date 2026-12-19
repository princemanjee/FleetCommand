# 09: Decisions and the Dashboard draw from page views

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** Pages move to the live store (decisions D7). **Sprint:** Decisions and Dashboard first, then the rest.

**Plan Task:** P26.SS4.SH1.T1

**What to build:** The Decisions page and the Dashboard read their page views when status.json says connected; a change made from the window (Decide) is applied on screen at once and confirmed when the page view catches up. The sidebar's Decisions badge reads the same page view. Measured with scripts/measure-screens.ts (extended to report page-view draws) before and after on the Mac, the PC and the ROG.

**Priority:** urgent

**Blocked by:** 08 (FleetView reads page views in shadow and a check compares them with today's reads)

**Status:** needs-info (waits on the owner's answers to D1-D7 of P10.SS1.SH1.T166)

**Spec:** .scratch/live-store/spec.md

- [ ] Warm click to Decisions or the Dashboard draws in under 200 ms on all three machines, with 0 cross-machine programs
- [ ] A decision answered on the PC leaves the Mac's and the ROG's Decisions page within 2 s
- [ ] The after-landing screen check still passes on all three machines
- [ ] `bun run check` passes

## Try it

1. On the Mac: open FleetView, click Decisions, then Dashboard: both draw at once
2. Answer a decision in FleetView on the PC; watch it leave the Mac's Decisions page within 2 seconds
3. Read the before/after table in .scratch/live-store/measurements.md

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS4.SH1.T1.TG1 | Decisions page and badge from the page view; own change applied at once | Mac · Claude Code · Opus |
| P26.SS4.SH1.T1.TG2 | Dashboard from the page view | Mac · Claude Code · Sonnet |
| P26.SS4.SH1.T1.TG3 | measure-screens.ts reports page-view draws; measure before/after on Mac, PC, ROG | Mac · Claude Code · Haiku |
