# 12: Pages while the store is down: the last values only, marked 'as of <time>', until it is back

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** When the store is down, and the proof (decisions D4). **Sprint:** Down behaviour and the final measurement.

**Plan Task:** P26.SS5.SH1.T1

**What to build:** Owner D4: "Draw the last values only, marked 'as of <time>', until the store is back". When the live connection is lost, every page keeps the values it holds and its header shows 'as of <time>' (the last change received). No fleet-wide read starts. The window's own change while down follows D8 (recommended: shown at once, nothing else moves). A window opened while the store is down draws live/last.json marked 'as of' (D10, recommended); with no such file the page says the live store cannot be reached. When the connection is back, every key is read again and the note goes.

**Priority:** urgent

**Blocked by:** 09 (Decisions and the Dashboard draw from the live connection)

**Status:** ready (D1-D10 answered by the owner 19 Dec)

**Spec:** .scratch/live-store/spec.md

- [ ] Store stopped: every page still draws its last values, with 'as of' in its header
- [ ] While it is down, no screen fleet or other cross-machine program is started by any page (counted)
- [ ] FleetView restarted while the store is down draws from live/last.json, marked 'as of'
- [ ] Store started again: within 10 s the note goes and the values are current
- [ ] `bun run check` passes

## Try it

1. On the Mac: fleetctl livestore down, then on the PC click through the pages: each draws and says 'as of <time>'
2. Answer a decision on the PC meanwhile: it leaves the PC's Decisions page at once, and nothing else on the page moves until the store is back (D8)
3. fleetctl livestore up: the 'as of' note goes within 10 s

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS5.SH1.T1.TG1 | Store layer: keep last values on a lost connection, header 'as of' note, no fallback reads | Mac · Claude Code · Opus |
| P26.SS5.SH1.T1.TG2 | Own change while down (D8) and opening from live/last.json (D10) | Mac · Claude Code · Sonnet |
| P26.SS5.SH1.T1.TG3 | Down/up test with a temporary nats-server stopped mid-run | Mac · Claude Code · Sonnet |
