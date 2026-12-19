# 10: Tasks, Map and Spacedocks draw from the live connection

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** Pages move to the live store (decisions D7). **Sprint:** Decisions and Dashboard first, then the rest.

**Plan Task:** P26.SS4.SH1.T2

**What to build:** The three pages that read every spacedock's snapshot (today's 15 MB read) switch to the live values; the per-spacedock snapshot is read only for the spacedock open in the center view.

**Priority:** urgent

**Blocked by:** 09 (Decisions and the Dashboard draw from the live connection)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] Each draws warm in under 200 ms on all three machines with 0 cross-machine programs
- [ ] screen fleet --snapshots is no longer started while the store is up (a counter in the measure script proves it)
- [ ] The after-landing screen check passes on all three machines
- [ ] `bun run check` passes

## Try it

1. On the PC: click Tasks, Map and Spacedocks in turn: each draws at once
2. Mark a task done on the ROG; it moves on the PC's Tasks page within 2 s

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS4.SH1.T2.TG1 | Tasks page from the live values | Mac · Claude Code · Sonnet |
| P26.SS4.SH1.T2.TG2 | Map and Spacedocks pages from the live values | Mac · Claude Code · Sonnet |
| P26.SS4.SH1.T2.TG3 | Measure before/after on Mac, PC, ROG | PC · Claude Code · Haiku |
