# 19: Workflows run their agent calls as plan entries

**Epic:** Conversations, questions, the board and workflows. **Feature:** Workflows (review #14). **Sprint:** Workflows.

**Plan Task:** P21.SS4.SH1.T2

**What to build:** Per D3, each agent() call becomes a Task (or Target) in a standing Workflows Ship, dispatched with its Ship Class and model; its result is the done report plus a JSON result file checked against its schema. The ledger records workflow.run and workflow.call. budget() gives calls made, running, the cap and dollars against the run's shield. Commands: fleetctl workflow run <file> [--args <json>] [--budget <usd>], workflow resume|ls|show|stop. Only the owner, or the First Mate on his order, starts one. A loop may name a workflow as its template.

**Blocked by:** 18 (Workflow script runner in a deterministic sandbox), 05 (Token counter with a counter-reset guard, and usage.tokens records), 12 (The ask tool: every agent program can ask the owner a question with options)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] fleetctl workflow run on a two-call sample makes two plan entries, dispatches them and returns their results
- [ ] fleetctl workflow resume after a stop dispatches only the unfinished call
- [ ] A run past its budget stops and holds, recorded as budget.exceeded
- [ ] An agent other than the First Mate is refused
- [ ] `bun run check` passes

## Try it

1. In a throwaway fleet home on the Mac: fleetctl workflow run samples/two-step.js --budget 1, watch both Tasks on the Plans page, then fleetctl workflow show <run>

## Migration

- Moves: nothing out; a workflow writes into the plan and uses dispatch, caps, shields and landing.
- Kept: every plan level, --after, Ships and bridge logs, Fighters, [[loops]] entries (a loop may now name a workflow), shields and budget.exceeded.
- Retired: nothing. Old records: none; hand-made multi-agent plans stay as they are.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS4.SH1.T2.TG1 | agent() to plan entries in a standing Workflows Ship and dispatch; result files; workflow.run and workflow.call records; tests (Waits on decision P10.SS1.SH1.T156.D3 (how workflows relate to the plan)) | Mac · Claude Code · Opus |
| P21.SS4.SH1.T2.TG2 | budget() through call caps and the run's shield; who may start a run; loops naming a workflow; tests | Mac · Claude Code · Sonnet |
| P21.SS4.SH1.T2.TG3 | fleetctl workflow run|resume|ls|show|stop; docs | Mac · Claude Code · Sonnet |
