# 06: Spend page, dashboard and plan detail read the native token counts

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Token counts from the agent program's own usage (review #10). **Sprint:** Token counts from the agent program's own usage.

**Plan Task:** P20.SS2.SH1.T2

**What to build:** Plan detail's token fields read usage.tokens first (detail_sources ledger:usage.tokens), transcripts only when a Task has none. The Spend page's Claude and Codex log usage block becomes Tokens by Task for every program, beside OmniRoute dollars, with a flag where they disagree by more than token_drift_percent (default 10). The dashboard's per-day tokens panel is fed by the records. fleetctl usage --task <id>. HISTORY_CACHE_VERSION rises so the 7-day cache rebuilds.

**Priority:** low

**Blocked by:** 05 (Token counter with a counter-reset guard, and usage.tokens records)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] fleetctl plan detail <id> shows tokens with source ledger:usage.tokens for a Task with records
- [ ] The Spend page shows Tokens by Task for Claude, Codex, Pi and ACP Tasks, and flags a seeded disagreement
- [ ] fleetctl usage --task <id> --json totals match the records
- [ ] `bun run check` passes

## Try it

1. Open FleetView's Spend page and find Tokens by Task beside the dollars
2. fleetctl plan detail <a done task> and read the tokens line and its source

## Migration

- Moves: plan detail token fields and the Spend page's log usage numbers onto usage.tokens.
- Kept: OmniRoute spend panels, Shields ring, dimensions; the dashboard tokens panel (new feed); planmodel 'Tokens spent' text.
- Retired: the separate Claude and Codex log usage block (its numbers live on in Tokens by Task).
- Old records: shown from the backfilled records; the spend-history cache rebuilds on its version bump.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS2.SH1.T2.TG1 | item-detail and fleetctl usage --task read usage.tokens first; tests | Mac · Claude Code · Sonnet |
| P20.SS2.SH1.T2.TG2 | Spend page Tokens by Task with drift flag; dashboard panel feed; cache version bump | Mac · Antigravity · Gemini Neon |
| P20.SS2.SH1.T2.TG3 | Proof: FleetView Spend page and plan detail on the Mac; screenshots in the proof note | Mac · Claude Code · Haiku |
