# 19: Workflows run their agent calls as plan entries

**Epic:** Conversations, questions, the board and workflows. **Feature:** Workflows (review #14). **Sprint:** Workflows.

**Plan Task:** P21.SS4.SH1.T2

**What to build:** Per D3, each agent() call becomes a Task (or Target) in a standing Workflows Ship, dispatched with its Ship Class and model; its result is the done report plus a JSON result file checked against its schema. The ledger records workflow.run and workflow.call. budget() gives calls made, running, the cap and dollars against the run's shield. Commands: fleetctl workflow run <file> [--args <json>] [--budget <usd>], workflow resume|ls|show|stop. Only the owner, or the First Mate on his order, starts one. A loop may name a workflow as its template.

**Priority:** high

**Blocked by:** 18 (Workflow script runner in a deterministic sandbox)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [x] fleetctl workflow run on a two-call sample makes two plan entries, dispatches them and returns their results
- [x] fleetctl workflow resume after a stop dispatches only the unfinished call
- [x] A run past its budget stops and holds, recorded as budget.exceeded
- [x] An agent other than the First Mate is refused
- [ ] `bun run check` passes

## Try it

1. In a throwaway fleet home on the Mac: fleetctl workflow run samples/two-step.js --budget 1, watch both Tasks on the Plans page, then fleetctl workflow show <run>

## Evidence (19 Dec 2026, PC)

- Tests: `bun test test/workflow-run.test.ts` (15 pass): two-call sample makes two Tasks in the Workflows sprint and dispatches each; stop then resume dispatches only call 2, on its existing Task (no new plan entry); a run over `--budget` ends `held` with one `budget.exceeded` record that wakes the supervisor, and `resume --budget` finishes it; `commander`, `captain`, `fighter` terminals and an isolated copy are refused for run, resume and stop, and `first-mate` is allowed; workflow loops. The resume test was checked to fail when replay is broken.
- Live, on the PC (not the Mac): throwaway fleet home with a private herdr-core, real `fleetctl workflow run samples/two-step.js --budget 1` from this branch. Two real Claude Code (haiku) agents were dispatched one after the other (P1.SS1.SH1.T1, then P1.SS1.SH1.T2). Each wrote `.fleet/workflow-result.json` and reported done. Result: `{"files":["README.md","notes.txt","small.json"],"largest":{"file":"notes.txt","bytes":5000}}`. `workflow show` listed both calls with their Tasks and results, and `task list` showed both Tasks. Spend read $0 there because the throwaway home reaches no StarFleet Command usage, so the budget hold was proven by the tests only. The core and agents were stopped afterwards.

## Migration

- Moves: nothing out; a workflow writes into the plan and uses dispatch, caps, shields and landing.
- Kept: every plan level, --after, Ships and bridge logs, Fighters, [[loops]] entries (a loop may now name a workflow), shields and budget.exceeded.
- Retired: nothing. Old records: none; hand-made multi-agent plans stay as they are.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS4.SH1.T2.TG1 | agent() to plan entries in a standing Workflows Ship and dispatch; result files; workflow.run and workflow.call records; tests | Mac · Claude Code · Opus |
| P21.SS4.SH1.T2.TG2 | budget() through call caps and the run's shield; who may start a run; loops naming a workflow; tests | Mac · Claude Code · Sonnet |
| P21.SS4.SH1.T2.TG3 | fleetctl workflow run|resume|ls|show|stop; docs | Mac · Claude Code · Sonnet |
