# 15: Card comments reach the agent; the agent's replies show on the card

**Epic:** Conversations, questions, the board and workflows. **Feature:** The board hands Tasks to agents (review #16). **Sprint:** The board hands Tasks to agents.

**Plan Task:** P21.SS2.SH1.T2

**What to build:** A card's comments are its Task notes. A note by the owner is delivered to the Task's agent through the inbox with receipts. Agent reports and fleetctl task note --by <agent> show as agent comments; dispatch, accept and reject show as system comments.

**Priority:** low

**Blocked by:** 14 (Delegate a card to an agent from the Plans page board)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A comment typed on a card reaches the running agent and gets inbox receipts
- [ ] The agent's report shows as a comment on the card
- [ ] Existing notes show as comments with the right kind, none rewritten
- [ ] `bun run check` passes

## Try it

1. Type a comment on a delegated card and see the agent answer it; read the reply on the card

## Migration

- Moves: Task notes become the card's comments.
- Kept: task note CLI, notes in plan.json, Changes-tab line comments (already notes), the Task panel history.
- Retired: nothing.
- Old records: existing notes show in place with kind from by (owner, agent, system); past dispatch, accept and reject records show as system comments; no note rewritten.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS2.SH1.T2.TG1 | Owner notes delivered through the inbox; comment kinds from by and the ledger; tests | Mac · Claude Code · Sonnet |
| P21.SS2.SH1.T2.TG2 | Card comments view on the board | Mac · Antigravity · Gemini Neon |
| P21.SS2.SH1.T2.TG3 | Proof on the Mac with a real agent; proof note | Mac · Claude Code · Haiku |
