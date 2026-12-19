# 13: Measure every page again on the Mac, the PC and the ROG and record before and after

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** When the store is down, and the proof (decisions D4). **Sprint:** Down behaviour and the final measurement.

**Plan Task:** P26.SS5.SH1.T2

**What to build:** Run scripts/measure-screens.ts on the Mac and its equivalent on the PC and the ROG, cold and warm, store up and store down. Record the table beside the 19 Dec numbers in .scratch/live-store/measurements.md, with every target in the spec marked met or not and why.

**Priority:** urgent

**Blocked by:** 11 (Machines, Ship's Log, Topology, Bugs, Assimilations and Spend draw from the live connection; the fan-out runs only where no store is joined), 12 (Pages while the store is down: the last values only, marked 'as of <time>', until it is back)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] Before/after table for every page on all three machines, store up and down
- [ ] Every spec target marked met or not met, with the number
- [ ] A target not met has a held decision or a Task, not a note
- [ ] `bun run check` passes

## Try it

1. Open .scratch/live-store/measurements.md and read the 'After' table
2. On any machine, click through every page: each draws at once

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS5.SH1.T2.TG1 | Run and record on the Mac | Mac · Claude Code · Haiku |
| P26.SS5.SH1.T2.TG2 | Run and record on the PC and the ROG | ROG · Claude Code · Haiku |
| P26.SS5.SH1.T2.TG3 | Write the result summary for the owner | Mac · Antigravity · Gemini Hydrogen |
