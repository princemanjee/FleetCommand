# 17: Rewind an agent's conversation, and its Berth only when asked

**Epic:** Conversations, questions, the board and workflows. **Feature:** Fork and rewind (review #12). **Sprint:** Fork and rewind.

**Plan Task:** P21.SS3.SH1.T2

**What to build:** fleetctl rewind <task> --to <message> [--berth] restarts the agent in its conversation cut at the message. With --berth it first saves fleet/backup/<task>-<time>, then resets the Berth to the commit recorded at that message; never main. The ledger records ship.rewind { task, to, berth, backup }. FleetView's Chat tab gets Fork from here and Rewind to here on a message.

**Blocked by:** 16 (Fork an agent's conversation at a message into a new agent)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] After a rewind the agent no longer knows what came after the message
- [ ] Without --berth the Berth is unchanged; with it, the backup branch holds the old commits
- [ ] Rewind refuses on main and on ACP programs
- [ ] The Chat tab's message menu forks and rewinds
- [ ] `bun run check` passes

## Try it

1. In FleetView's Chat tab on a test Task, choose Rewind to here on an earlier message and ask the agent what was said last

## Migration

- Moves: nothing. Kept: the Chat tab and its history. Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS3.SH1.T2.TG1 | fleetctl rewind with optional Berth reset and backup branch; tests (Waits on decision P10.SS1.SH1.T156.D2 (whether rewind exists and what it touches)) | Mac · Claude Code · Opus |
| P21.SS3.SH1.T2.TG2 | Chat tab message menu: Fork from here, Rewind to here | Mac · Antigravity · Gemini Neon |
| P21.SS3.SH1.T2.TG3 | Proof on the Mac; proof note | Mac · Claude Code · Haiku |
