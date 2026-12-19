# 01: Prove the window's folder watch delay on the Mac, PC and ROG before anything depends on it

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** The live store on the Mac (decisions D1, D6). **Sprint:** Run the store and let every machine reach it.

**Plan Task:** P26.SS1.SH1.T1

**What to build:** A measuring step only. In the real FleetView window on each machine, time how long a file renamed into the fleet home takes to reach the page through watchFolder and a redraw (a throwaway debug page view, behind a setting that is off by default, removed afterwards or kept off). Record the delay distribution (median, worst of 100) per machine in .scratch/live-store/measurements.md. If any machine cannot meet 2 s, stop and put D3 option 2 (a WebSocket from the window) back on the Decisions page with the numbers.

**Priority:** urgent

**Blocked by:** None (can start immediately)

**Status:** needs-info (waits on the owner's answers to D1-D7 of P10.SS1.SH1.T166)

**Spec:** .scratch/live-store/spec.md

- [ ] Delay measured 100 times on each of the Mac, the PC and the ROG, median and worst recorded
- [ ] No change left on in FleetView after the measurement
- [ ] If any worst case is over 2 s, a held decision with the numbers exists and the Tasks after this one wait on it
- [ ] `bun run check` passes

## Try it

1. Open .scratch/live-store/measurements.md and read the 'Window watch delay' table: three machines, median and worst
2. On the Mac, open FleetView and check the Decisions page draws as before (nothing left switched on)

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS1.SH1.T1.TG1 | Timing harness: a debug page view written by a script, its arrival timed inside the window | Mac · Claude Code · Sonnet |
| P26.SS1.SH1.T1.TG2 | Run it 100 times on the Mac, the PC and the ROG and record the table | Mac · Claude Code · Haiku |
