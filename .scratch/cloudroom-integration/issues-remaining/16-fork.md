# 16: Fork an agent's conversation at a message into a new agent

**Epic:** Conversations, questions, the board and workflows. **Feature:** Fork and rewind (review #12). **Sprint:** Fork and rewind.

**Plan Task:** P21.SS3.SH1.T1

**What to build:** fleetctl fork <task> [--at <message>] [--fresh] makes, per D2, a new Ad hoc Task with its own Berth from the source's last pushed commit, and starts the source's program with the conversation copied up to the message: Claude Code through its resume, fork-session and new session id options, stopping at the chosen message; Codex through its own fork. Each option is checked against the program's current version first. ACP programs are refused with a reason. The ledger records ship.fork { from, to, at, session } and ship.session for the new Task; the token counter's first reading only sets the base.

**Priority:** normal

**Blocked by:** 05 (Token counter with a counter-reset guard, and usage.tokens records)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] Forking a Claude Code Task at a message starts a new Task whose agent knows the conversation up to that message and nothing after
- [ ] The source Task and its Berth are unchanged
- [ ] Forking an ACP Task is refused with the reason
- [ ] The fork's first usage reading adds no tokens
- [ ] `bun run check` passes

## Try it

1. In a throwaway fleet home on the Mac: fleetctl fork <task> --at <message id>, then ask the new agent what was said last; it names the chosen message

## Migration

- Moves: nothing; fork reuses ship.session, the preflight and teleport's path rewriting.
- Kept: resume, recover --resume, teleport, task handoff and their ledger kinds.
- Retired: nothing. Old records: any Task with a ship.session and a ready preflight can be forked, including ones from before.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS3.SH1.T1.TG1 | Check Claude Code's and Codex's current fork options; write them into the ticket | Mac · Claude Code · Haiku |
| P21.SS3.SH1.T1.TG2 | fleetctl fork for Claude Code and Codex: new Task and Berth, forked session, ship.fork; tests with a stand-in that records its arguments | Mac · Claude Code · Opus |
| P21.SS3.SH1.T1.TG3 | Proof with the real Claude Code on the Mac; proof note | Mac · Claude Code · Haiku |

## Fork options of the current programs (P21.SS3.SH1.T1.TG1, read 19 Dec 2026 on the PC)

- **Claude Code 2.1.334:** `--resume <id>`, `--fork-session` ("When resuming, create a new session ID instead of reusing the original") and `--session-id <uuid>` are listed in `claude --help`. `--resume-session-at <message id>` is hidden: `claude --resume-session-at` answers "argument missing" (an unknown option answers "unknown option"). It takes the line `uuid` of an assistant reply in the session file. Tried with a throwaway Haiku session: two turns (ALPHA, then BETA), forked with `--resume <A> --fork-session --session-id <B> --resume-session-at <uuid of the first reply>`; the fork named only ALPHA and quoted "Remember the word ALPHA" as the last thing said. The fork's file keeps the copied lines' `uuid` and `message.id`. That was with `-p`: an interactive Claude Code ignores `--resume-session-at` (the first real proof's fork quoted the later message), so fork also cuts the copied session file at the chosen message. Claude Code finds a session by the folder it starts in, so the session file is copied (paths rewritten) into the new Berth's folder first.
- **Codex 0.173.0:** `codex fork [OPTIONS] [SESSION_ID] [PROMPT]` forks a whole session; it has no option to stop at a message, so `--at` is refused for Codex.
