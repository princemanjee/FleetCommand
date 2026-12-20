# 05: Token counter with a counter-reset guard, and usage.tokens records

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Token counts from the agent program's own usage (review #10). **Sprint:** Token counts from the agent program's own usage.

**Plan Task:** P20.SS2.SH1.T1

**What to build:** A pure function turns cumulative readings into deltas { input, cached, cacheWrite, output }: input excludes cache reads (Codex input minus cached); if output falls below the last reading the delta is zero and the base moves; after resume, teleport or fork the first reading only sets the base. The watcher appends usage.tokens { task, session, class, model, turn, input, cached, cacheWrite, output, source } per turn with a non-zero delta, from the Claude and Codex transcript readers, Pi, and Gemini and Antigravity files where per-turn readings exist. fleetctl usage backfill writes records for every past ship.session from its transcript, marked source backfill, skipping sessions that already have records.

**Priority:** normal

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A reading feed with a reset in the middle never yields a negative or doubled count
- [ ] A resumed session's first reading adds nothing
- [ ] fleetctl usage backfill run twice in a row writes records only the first time
- [ ] For each backfilled Task the new total matches what fleetctl plan detail showed before, or the difference is listed
- [ ] `bun run check` passes

## Try it

1. bun test test/token-count.test.ts
2. On a copy of a real fleet home (never the live one): fleetctl usage backfill, then again, and see the second run write nothing
3. fleetctl events --kind usage.tokens --task <id> shows one record per turn

## Migration

- Moves: the per-Task token numbers become ledger records; session-logs.ts readers become one source of readings.
- Kept: fleetctl usage and its flags and JSON fields; usage-cache.json byte offsets; OmniRoute spend and shields as the source of dollars.
- Retired: the Codex reader's skip-when-total-unchanged rule, replaced by the reset guard.
- Old records: fleetctl usage backfill carries every past ship.session over, marked backfill, rerunnable; sessions started outside FleetCommand stay counted by the transcript reader as today. Nothing deleted.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS2.SH1.T1.TG1 | Pure delta function with the reset guard and restored-history flag, table tests | Mac · Claude Code · Sonnet |
| P20.SS2.SH1.T1.TG2 | Watcher pass writing usage.tokens from each reader; resume, teleport and fork set the restored flag | Mac · Claude Code · Sonnet |
| P20.SS2.SH1.T1.TG3 | fleetctl usage backfill (rerunnable) and its before-and-after check against plan detail | Mac · Claude Code · Sonnet |
| P20.SS2.SH1.T1.TG4 | Run the backfill on a copy of a real fleet home and record the before-and-after numbers | Mac · Claude Code · Haiku |
