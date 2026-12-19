# 11: Machines, Ship's Log, Topology, Bugs, Assimilations and Spend draw from the live connection; the fan-out runs only where no store is joined

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** Pages move to the live store (decisions D7). **Sprint:** Decisions and Dashboard first, then the rest.

**Plan Task:** P26.SS4.SH1.T3

**What to build:** The remaining pages switch. The store layer's timed screen fleet refresh is started only on a machine with no store joined (owner D4: no fallback reads while the store is down). The Dashboard's and the Spend page's own per-machine reads move into the store's keys.

**Priority:** urgent

**Blocked by:** 10 (Tasks, Map and Spacedocks draw from the live connection)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] Every page draws warm in under 200 ms on all three machines with 0 cross-machine programs
- [ ] With the store up, an hour of FleetView open starts no screen fleet program (counted)
- [ ] With no store joined (a Linux container), FleetView works as before
- [ ] `bun run check` passes

## Try it

1. On the ROG: click every page in the sidebar; each draws at once
2. On a Linux test container with no store joined: FleetView still shows every page

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS4.SH1.T3.TG1 | Machines, Ship's Log, Topology from the live values | Mac · Claude Code · Sonnet |
| P26.SS4.SH1.T3.TG2 | Bugs, Assimilations, Spend from the live values | Mac · Claude Code · Sonnet |
| P26.SS4.SH1.T3.TG3 | Fan-out refresh only where no store is joined; no-store fleets unchanged; tests | Mac · Claude Code · Opus |
