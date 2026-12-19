# Token counts come from the agent program's own usage; OmniRoute stays the source of dollars

Status: accepted. Decided for plan Task P10.SS1.SH1.T156 on 2026-12-19, from review item #10 of the cloudroom review. Spec: `.scratch/cloudroom-integration/spec-remaining.md`.

## What was the choice

FleetCommand counts tokens in two places:

- **OmniRoute** records each request it routes, with its cost.
- **FleetCommand** reads Claude and Codex transcripts each time a page needs them (`src/session-logs.ts`).

The two can disagree:

- A program that does not go through OmniRoute appears only in transcripts. Claude Code stays off OmniRoute under the rule pack.
- Transcripts cover only two programs.
- Neither reader guards against a program's running total going back to zero.
- A conversation copied in by resume or teleport can be counted twice.

## Decision

1. **Tokens come from the agent program's own usage,** turn by turn, for every program that reports it. The watcher writes one `usage.tokens` record per turn with a non-zero change.
2. **A running total that falls is a reset, not a negative.** When the output total drops below the last reading, the change is zero and the base moves to the new reading. After resume, teleport or fork copies a conversation in, the first reading only sets the base.
3. **OmniRoute stays the source of dollars,** with its spend records and shields unchanged. The Spend page shows both, and flags a Task where they disagree by more than `token_drift_percent`.
4. **Past sessions are carried over** by a rerunnable backfill from their transcripts, marked as backfilled.

## What it rules out

- Pricing tokens in FleetCommand where OmniRoute already prices them.
- Reading a page's token numbers straight from transcripts when records exist.

## Consequences

- The plan detail's token fields name `ledger:usage.tokens` as their source.
- Workflow budgets and fork read the same records.
