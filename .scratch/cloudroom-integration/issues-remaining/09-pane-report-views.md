# 09: FleetView shows the reported status and its line

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Reported status in herdr's panes and agent ls (review #25). **Sprint:** Reported status in herdr's panes and agent ls.

**Plan Task:** P20.SS3.SH1.T2

**What to build:** The dashboard and agents view show the reported state and line beside the terminal state; a blocked or waiting report ranks with the needs the dashboard already shows.

**Priority:** low

**Blocked by:** 08 (fleetctl report tells herdr's pane, and agent ls shows a REPORT column)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A Commander that reported blocked shows the report and its line on the agents view
- [ ] Proof screenshots on the Mac
- [ ] `bun run check` passes

## Try it

1. Report blocked from a test Berth and see it on FleetView's agents view within a few seconds

## Migration

- Moves: nothing. Kept: the dashboard's needs ranking and agents view fields; a report field is added. Retired: nothing. Old records: read from the ledger.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS3.SH1.T2.TG1 | Agents view and dashboard show the reported state and line | Mac · Antigravity · Gemini Neon |
| P20.SS3.SH1.T2.TG2 | Proof on the Mac; screenshots in the proof note | Mac · Claude Code · Haiku |
