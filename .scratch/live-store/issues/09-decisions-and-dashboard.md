# 09: Decisions and the Dashboard draw from the live connection

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** Pages move to the live store (decisions D7). **Sprint:** Decisions and Dashboard first, then the rest.

**Plan Task:** P26.SS4.SH1.T1

**What to build:** The Decisions page and the Dashboard draw from the live values in memory; a change made from the window (Decide) is applied on screen at once and confirmed when the store pushes it back. The sidebar's Decisions badge reads the same values. Measured with scripts/measure-screens.ts (extended to draw from the live connection) before and after on the Mac, the PC and the ROG.

**Priority:** urgent

**Blocked by:** 08 (Shadow: the live connection fills memory while pages still read today's way; a check compares the two)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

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
| P26.SS4.SH1.T1.TG1 | Decisions page and badge from the live values; own change applied at once | Mac · Claude Code · Opus |
| P26.SS4.SH1.T1.TG2 | Dashboard from the live values | Mac · Claude Code · Sonnet |
| P26.SS4.SH1.T1.TG3 | measure-screens.ts draws from the live connection; measure before/after on Mac, PC, ROG | Mac · Claude Code · Haiku |
