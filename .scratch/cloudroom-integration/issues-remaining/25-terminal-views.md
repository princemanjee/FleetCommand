# 25: FleetView live terminals; the peek moves onto the bridge

**Epic:** Code, terminals and repos. **Feature:** Live terminals over WebSocket (review #24). **Sprint:** Live terminals over WebSocket.

**Plan Task:** P22.SS2.SH1.T2

**What to build:** The Task panel's Terminal tab offers a live shell in the Berth over the bridge that survives FleetView reconnecting. termpeek.js moves from one-second hc read polling to the bridge in look-only mode, never resizing (P1.SS2.SH1.T17 stays fixed).

**Priority:** low

**Blocked by:** 24 (Terminal bridge: WebSocket view onto herdr-core terminals)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] The owner types in a Berth shell from FleetView, closes FleetView, reopens it, and the shell and its output are still there
- [ ] The peek of another machine's agent shows live output without polling and without resizing it
- [ ] `bun run check` passes

## Try it

1. Open a Task's Terminal tab in FleetView, start a long command, close and reopen FleetView, and see it still running
2. Peek at an agent on the PC from the Mac and see live output

## Migration

- Moves: termpeek.js from polling to the bridge (look-only).
- Kept: the no-resize rule, a window's own live pane view, the Terminal tab.
- Retired: the one-second hc read polling loop. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P22.SS2.SH1.T2.TG1 | Terminal tab live shell over the bridge | Mac · Antigravity · Gemini Neon |
| P22.SS2.SH1.T2.TG2 | termpeek.js onto the bridge in look-only mode | Mac · Claude Code · Sonnet |
| P22.SS2.SH1.T2.TG3 | Proof on the Mac and from the Mac to the PC; proof note | Mac · Claude Code · Haiku |
