# 12: The ask tool: every agent program can ask the owner a question with options

**Epic:** Conversations, questions, the board and workflows. **Feature:** Questions and prompts as held decisions (review #17). **Sprint:** Questions and prompts as held decisions.

**Plan Task:** P21.SS1.SH1.T1

**What to build:** fleetctl serves an MCP tool ask_owner (up to 4 questions, each with 2 to 4 options, a recommendation and a multi flag; own words always allowed). Dispatch adds it to each Ship Class's MCP configuration through the mcpServer field. A call makes the same ship.report needs-decision and hold as fleetctl report needs-decision, waits for the answer or a timeout, and returns the chosen options and words as the tool result; on timeout it tells the agent to go on with its recommendation and say so. Answers are routed by D9 of 18 Dec (First Mate for routine, the owner for taste, money and irreversible steps).

**Priority:** normal

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A test agent calling ask_owner makes a hold on its Task that shows on the Decisions page
- [ ] fleetctl answer <id> --option 1 returns the chosen option to the waiting tool call
- [ ] A timeout returns the go-on-with-your-recommendation text and the hold stays open
- [ ] Claude Code, Codex, OpenCode and Pi Berths all list the tool after dispatch
- [ ] `bun run check` passes

## Try it

1. Dispatch a test Task to Claude Code with a brief that says to ask you a question; see it on FleetView's Decisions page; answer it; see the agent continue with your answer

## Migration

- Moves: nothing; the tool writes the same ship.report and hold as report needs-decision.
- Kept: fleetctl report needs-decision, hold, answer, decision files and the Decisions page unchanged.
- Retired: nothing. Old records: none to convert.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS1.SH1.T1.TG1 | MCP tool ask_owner in fleetctl: schema, hold creation, wait and timeout; tests through the CLI | Mac · Claude Code · Opus |
| P21.SS1.SH1.T1.TG2 | Dispatch adds the tool to each Ship Class's MCP configuration (check each program's current MCP config format first); tests | Mac · Claude Code · Sonnet |
| P21.SS1.SH1.T1.TG3 | Proof with Claude Code and Codex on the Mac: ask, answer, continue; proof note | Mac · Claude Code · Haiku |
