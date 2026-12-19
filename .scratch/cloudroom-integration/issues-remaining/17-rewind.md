# 17: Rewind an agent's conversation, and its Berth only when asked

**Epic:** Conversations, questions, the board and workflows. **Feature:** Fork and rewind (review #12). **Sprint:** Fork and rewind.

**Plan Task:** P21.SS3.SH1.T2

**What to build:** fleetctl rewind <task> --to <message> [--berth] restarts the agent in its conversation cut at the message. With --berth it first saves fleet/backup/<task>-<time>, then resets the Berth to the commit recorded at that message; never main. The ledger records ship.rewind { task, to, berth, backup }. FleetView's Chat tab gets Fork from here and Rewind to here on a message.

**Priority:** normal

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
| P21.SS3.SH1.T2.TG1 | fleetctl rewind with optional Berth reset and backup branch; tests | Mac · Claude Code · Opus |
| P21.SS3.SH1.T2.TG2 | Chat tab message menu: Fork from here, Rewind to here | Mac · Antigravity · Gemini Neon |
| P21.SS3.SH1.T2.TG3 | Proof on the Mac; proof note | Mac · Claude Code · Haiku |

## How it was built (19 Dec 2026, on the PC)

- TG1 and TG2 were built in one berth on the PC (Claude Code, Opus); TG3's proof ran on the PC, not yet on the Mac.
- **Naming the message from the Chat tab.** The Chat tab knows a message's time, not its line id in Claude Code's session file, so `--to` (and fork's `--at`) also take a time: the agent's last reply with text at or before it.
- **The commit recorded at a message.** Nothing recorded a commit per message, so it is read from git: the Berth's newest first-parent commit before the next message the agent got after the chosen one (what it committed while finishing that turn counts), read in the session file the message was first written in.
- **Codex** is refused as well as ACP programs: it has no way to stop a conversation at a message.
- **Origin.** After a Berth reset the backup branch is pushed, then the Task branch with `--force-with-lease` (never main), so report pushes keep working.
- Evidence: `.scratch/cloudroom-integration/proof-17-rewind.md`.
