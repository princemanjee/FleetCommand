# 08: fleetctl report tells herdr's pane, and agent ls shows a REPORT column

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Reported status in herdr's panes and agent ls (review #25). **Sprint:** Reported status in herdr's panes and agent ls.

**Plan Task:** P20.SS3.SH1.T1

**What to build:** fleetctl report (and the ACP host) call herdr's pane report-agent command when the installed herdr has it: working to working; needs-decision, blocked and paused to blocked; done and failed to idle; the line as the message. Teardown releases the pane. Without the command nothing is sent and nothing fails. fleetctl agent ls gains a REPORT column (last ship.report state and age) beside STATE (OSC 7501).

**Priority:** low

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] With a herdr that has the command, a blocked report shows blocked in herdr's pane list
- [ ] With a herdr without it, fleetctl report works as before and prints no error
- [ ] fleetctl agent ls shows REPORT beside STATE for running agents, read from existing ship.report records
- [ ] `bun run check` passes

## Try it

1. fleetctl report blocked "test" --key t from a test Berth, then look at herdr's pane list and fleetctl agent ls

## Migration

- Moves: nothing; the reported state is a second signal.
- Kept: OSC 7501 as the source of STATE, AgentTerminal.state and the stale check; ship.report records unchanged.
- Retired: nothing. Old records: REPORT is read from the latest ship.report already in the ledger, so running agents show it at once.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS3.SH1.T1.TG1 | Check herdr's current pane report-agent and release-agent commands and flags; write them into the ticket | Mac · Claude Code · Haiku |
| P20.SS3.SH1.T1.TG2 | report.ts and the ACP host call it with the state mapping, de-duplicated, 2 s timeout; release on teardown; tests with a fake herdr | Mac · Claude Code · Sonnet |
| P20.SS3.SH1.T1.TG3 | agent ls REPORT column from the ledger; tests | PC · Claude Code · Haiku |
