# 24: Terminal bridge: WebSocket view onto herdr-core terminals

**Epic:** Code, terminals and repos. **Feature:** Live terminals over WebSocket (review #24). **Sprint:** Live terminals over WebSocket.

**Plan Task:** P22.SS2.SH1.T1

**What to build:** fleetctl term serve runs a WebSocket server on localhost with a per-session token. Frames are a kind byte, a 4-byte length and data: OUTPUT, EXIT, HELLO (offset, folder, shell) and PING to the viewer; INPUT, RESIZE and PING from it. Up to 1 MiB of output is replayed on reconnect. herdr-core keeps the terminal (read, send, keys). fleetctl term open <task> [--shell] makes a shell in the Berth with keep: true and a fleet.role=shell label. A look-only mode never resizes. Other Sectors through the same SSH forward as previews.

**Priority:** low

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A test viewer connects, types a command and reads its output
- [ ] After the viewer drops and reconnects, it receives the output it missed
- [ ] A look-only viewer cannot type or resize
- [ ] A wrong or missing token is refused; the server listens on localhost only
- [ ] `bun run check` passes

## Try it

1. fleetctl term open <task> --shell, then fleetctl term serve and connect with the test viewer; disconnect and reconnect and see the missed output

## Migration

- Moves: nothing yet (T25 moves the peek).
- Kept: herdr-core as the holder of every terminal; labels; agentTerminals(); sign-in through hc attach.
- Retired: nothing. Old records: none stored; shell terminals carry fleet.role=shell and stay out of agent lists.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P22.SS2.SH1.T1.TG1 | Framed protocol and WebSocket server with token and replay buffer; tests with a test viewer | Mac · Claude Code · Opus |
| P22.SS2.SH1.T1.TG2 | term open (kept shell in a Berth) and look-only mode; tests with a fake core | Mac · Claude Code · Sonnet |
| P22.SS2.SH1.T1.TG3 | Reach other Sectors through the preview SSH forward; proof Mac to PC; proof note | PC · Claude Code · Sonnet |
