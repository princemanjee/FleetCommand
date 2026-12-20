# 14: Delegate a card to an agent from the Plans page board

**Epic:** Conversations, questions, the board and workflows. **Feature:** The board hands Tasks to agents (review #16). **Sprint:** The board hands Tasks to agents.

**Plan Task:** P21.SS2.SH1.T1

**What to build:** fleetctl task delegate <id> [--agent <card>] [--class <c>] [--model <m>] assigns, dispatches and adds a system note 'Dispatched to <agent>'. The Plans page board's card gains a Delegate button (agent card, Ship Class, model) and an agent chip with live state from the terminal and the last report.

**Priority:** low

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] fleetctl task delegate <id> --class claude-code --model sonnet dispatches the Task, sets assignee and adds the note
- [ ] Delegating a Task that is already running is refused with its agent named
- [ ] The board card shows the agent chip and its state
- [ ] `bun run check` passes

## Try it

1. On FleetView's Plans page board, press Delegate on a test card, pick Claude Code and Sonnet, and see the card's chip turn working

## Migration

- Moves: handing out work moves onto the board card.
- Kept: plan.json as the one store (no SQLite); the six status columns and card fields; the tactical board (boardview.js, fleetctl board) unchanged; assignee and every task verb.
- Retired: nothing. Old records: assigned Tasks show their agent chip at once from assignee and the ledger.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS2.SH1.T1.TG1 | fleetctl task delegate (assign, dispatch, system note) with tests | Mac · Claude Code · Sonnet |
| P21.SS2.SH1.T1.TG2 | Board card Delegate button and agent chip | Mac · Antigravity · Gemini Neon |
| P21.SS2.SH1.T1.TG3 | Proof on the Mac; screenshots in the proof note | Mac · Claude Code · Haiku |
