# 12: Pages while the store is down: last values with their age, this machine live, others the old way

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** When the store is down, and the proof (decisions D4). **Sprint:** Down behaviour and the final measurement.

**Plan Task:** P26.SS5.SH1.T1

**What to build:** When status.json says disconnected, each page header shows 'as of <time>'. The keeper rewrites this machine's parts of the page views from its own ledgers directly. The store layer reads other machines with today's screen fleet at today's pace. When the store is back the old reads stop and the header note goes.

**Priority:** urgent

**Blocked by:** 09 (Decisions and the Dashboard draw from page views)

**Status:** needs-info (waits on the owner's answers to D1-D7 of P10.SS1.SH1.T166)

**Spec:** .scratch/live-store/spec.md

- [ ] Store stopped: every page still draws, with 'as of' in its header
- [ ] A change made on this machine while the store is down shows on this machine's pages within 2 s
- [ ] Store started again: within 10 s the note goes and no screen fleet program starts after that
- [ ] `bun run check` passes

## Try it

1. On the Mac: fleetctl livestore down, open FleetView on the PC: pages draw and say 'as of'
2. Answer a decision on the PC meanwhile: it leaves the PC's Decisions page at once
3. fleetctl livestore up: the 'as of' note goes within 10 s

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS5.SH1.T1.TG1 | Keeper: local-ledger mode while disconnected | Mac · Claude Code · Opus |
| P26.SS5.SH1.T1.TG2 | Store layer: old reads only while disconnected; header 'as of' note | Mac · Claude Code · Sonnet |
| P26.SS5.SH1.T1.TG3 | Down/up test with a temporary nats-server stopped mid-run | Mac · Claude Code · Sonnet |
