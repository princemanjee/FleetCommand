# A new tool takes over the old tool's data; it never keeps a second copy

Status: accepted. Decided for plan Task P10.SS1.SH1.T156 on 2026-12-19. Spec: `.scratch/cloudroom-integration/spec-remaining.md`.

The owner's words that day: "If there is an overlapping tool, plan a migration of features and data from the existing displays and fields in the existing display, view, tool, function etc, to the new version of the tool."

## What was the choice

Each of the eleven remaining cloudroom features overlaps something FleetCommand already has. Cloudroom keeps its own stores:

- a SQLite task board;
- a workflow database;
- a pending-interaction table;
- its own terminals.

Copying those would leave two places holding the same thing, and the two would drift apart.

## Decision

1. **The existing store stays the one record:**
   - The plan stays in `plan.json`, with no task-board or workflow database.
   - Questions, approvals and permission prompts become held decisions.
   - Terminals stay in herdr-core. The WebSocket bridge is a view onto them.
   - Tokens are ledger records (ADR 0009).
2. **Every overlap has a migration** in the spec: what moves into the new tool, what is kept, what is retired, and how old records are carried over.
3. **Old records are carried over in place or by a rerunnable one-shot pass:**
   - Running the pass again changes nothing.
   - Nothing is deleted.
   - Old readers keep working: a record kind retired as a place to look is still written while anything reads it.
4. **Each carry-over pass is tested twice in a row.** It is also run once against a copy of a real fleet home, with its before-and-after numbers recorded.

## What it rules out

- A new store beside an old one for the same thing.
- A migration that deletes old records, or rewrites ones it does not need to.

## Consequences

- New fields are optional, and their absence reads as the old meaning. For example, a hold with no `kind` is a decision.
