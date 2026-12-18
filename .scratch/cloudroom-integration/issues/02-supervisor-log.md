# 02: Supervisor log: every check, nudge, retry and hand-off with its reason

**Feature:** Supervisor: the First Mate takes in cloudroom's Director (review #13). **Sprint:** Change check and supervisor log.

**Plan Task:** P15.SS1.SH1.T2

**What to build:** New ledger kinds supervisor.checked, nudged, retried, left_for_owner and skipped with task, why, sent and rule. The First Mate writes its own through fleetctl supervisor note as its contract requires; the plain-code supervisor's existing records join the same view. fleetctl supervisor log [--since] [--task] [--json].

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] fleetctl supervisor note checked <task> --why <text> appends a supervisor.checked record
- [ ] fleetctl supervisor log lists First Mate and plain-code supervisor records together, newest first, with --since, --task and --json
- [ ] The supervisor contract tells the First Mate to note every check, nudge, retry, hand-off and skip
- [ ] The FleetView view waits on decision D3; the command does not
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS1.SH1.T2.TG1 | Ledger kinds and fleetctl supervisor note with tests | Mac · Claude Code · Sonnet |
| P15.SS1.SH1.T2.TG2 | fleetctl supervisor log reading First Mate and plain-code supervisor records together, with --since, --task, --json | Mac · Claude Code · Sonnet |
| P15.SS1.SH1.T2.TG3 | Supervisor contract: when and how the First Mate notes its actions; regenerate the compiled contract | Mac · Claude Code · Opus |
| P15.SS1.SH1.T2.TG4 | FleetView supervisor log view where decision D3 says (recommended: a Supervisor section on the dashboard); waits on D3 (Waits on the owner's decision P10.SS1.SH1.T128.D3: where the supervisor log shows in FleetView) | Mac · Antigravity · Gemini Neon |
| P15.SS1.SH1.T2.TG5 | Docs: operator guide section for the supervisor log | Mac · Claude Code · Haiku |
