# 18: Workflow script runner in a deterministic sandbox

**Epic:** Conversations, questions, the board and workflows. **Feature:** Workflows (review #14). **Sprint:** Workflows.

**Plan Task:** P21.SS4.SH1.T1

**What to build:** A runner for scripts that start with export const meta = { name, description, phases } and call agent, parallel, pipeline, phase, log and budget, in a WebAssembly build of QuickJS with no clock, random or eval, a step deadline and a size cap. The call key chains the previous key, the prompt, class, model and schema, so a rerun reuses calls whose key matches up to the first that does not. Tested with a fake agent function.

**Priority:** high

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A script with parallel and pipeline runs against the fake agent in the right order
- [ ] A rerun after a stop replays the finished calls and runs only the rest
- [ ] Date, Math.random and eval are not available to a script
- [ ] A failed call becomes null in parallel and pipeline
- [ ] `bun run check` passes

## Try it

1. bun test test/workflow-sandbox.test.ts
2. Run the sample script twice against the fake agent and see the second run replay every call

## Migration

- Moves: nothing. Kept: everything. Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS4.SH1.T1.TG1 | Pick the QuickJS WebAssembly package and check its current interface (Context7 or its docs); write the choice into the ticket | Mac · Claude Code · Sonnet |
| P21.SS4.SH1.T1.TG2 | Sandbox, script API and call-key chain with replay; tests with a fake agent | Mac · Claude Code · Opus |
| P21.SS4.SH1.T1.TG3 | Schema checking of call results with repair attempts; tests | Mac · Claude Code · Sonnet |
