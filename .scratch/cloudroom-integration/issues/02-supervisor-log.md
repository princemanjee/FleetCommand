# 02: Supervisor log: every check, nudge, retry and hand-off with its reason

**Epic:** Supervisor: the First Mate takes in cloudroom's Director. **Feature:** Change check and supervisor log (review #13). **Sprint:** Change check and supervisor log.

**Plan Task:** P15.SS1.SH1.T2

**What to build:** New ledger kinds supervisor.checked, nudged, retried, left_for_owner and skipped with task, why, sent and rule. The First Mate writes its own through fleetctl supervisor note as its contract requires. The Ship's Log (fleetctl shipslog and its FleetView page) shows them, with the plain-code supervisor's existing records, as First Mate lines beside the agents' conversation. No new page, dashboard section or reading command (owner, decision D3).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] fleetctl supervisor note checked <task> --why <text> appends a supervisor.checked record
- [ ] fleetctl shipslog and its --json show First Mate and plain-code supervisor records with their reasons, in time order with the conversation
- [ ] FleetView's Ship's Log page shows the same lines, seen on the Mac
- [ ] The supervisor contract tells the First Mate to note every check, nudge, retry, hand-off and skip
- [ ] No new FleetView page, dashboard section or reading command is added
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS1.SH1.T2.TG1 | Ledger kinds and fleetctl supervisor note with tests | Mac · Claude Code · Sonnet |
| P15.SS1.SH1.T2.TG2 | fleetctl shipslog reads supervisor records (First Mate and plain-code supervisor) as First Mate lines, with --json, and tests | Mac · Claude Code · Sonnet |
| P15.SS1.SH1.T2.TG3 | Supervisor contract: when and how the First Mate notes its actions; regenerate the compiled contract | Mac · Claude Code · Opus |
| P15.SS1.SH1.T2.TG4 | FleetView Ship's Log page shows the supervisor lines with their reasons (decision D3); seen on the Mac | Mac · Antigravity · Gemini Neon |
| P15.SS1.SH1.T2.TG5 | Docs: operator guide section for the supervisor log in the Ship's Log | Mac · Claude Code · Haiku |
