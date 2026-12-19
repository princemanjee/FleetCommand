# 07: Token counts for ACP programs from their usage updates

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Token counts from the agent program's own usage (review #10). **Sprint:** Token counts from the agent program's own usage.

**Plan Task:** P20.SS2.SH1.T3

**What to build:** The ACP host feeds each usage update to the counter, with the flavour's quirks (totals that restart with the process count as resets).

**Priority:** low

**Blocked by:** 02 (Resume, sleep and teleport for ACP programs through session/load), 05 (Token counter with a counter-reset guard, and usage.tokens records)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A fake-ACP Commander's turns produce usage.tokens records
- [ ] A fake program restarting its totals mid-session is counted without a negative or a double
- [ ] `bun run check` passes

## Try it

1. Dispatch to acp-fake in a throwaway fleet home, send two messages, then fleetctl usage --task <id>

## Migration

- Moves: nothing. Kept: everything. Retired: nothing. Old records: none; ACP Tasks are new.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS2.SH1.T3.TG1 | Usage updates from the ACP host into the counter, with tests | Mac · Claude Code · Sonnet |
