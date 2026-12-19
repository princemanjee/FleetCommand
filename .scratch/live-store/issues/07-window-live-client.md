# 07: The window's live client: connect over WebSocket, read its pages' keys, follow changes, save the last values

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** The window's live connection (decisions D3, D9, D10). **Sprint:** Live client and shadow reads.

**Plan Task:** P26.SS3.SH1.T1

**What to build:** mods/fleet-view/livestore.js speaks the NATS client protocol over the mod runtime's websocket module (no npm package runs there): CONNECT with the machine's window user (password from fleetctl secret get at start, kept in memory only), read every key of the buckets the pages use, subscribe to their change subjects, and hand each change to FleetView's one source of fleet data in lib.js, which redraws the page on screen. On a break it retries with a back-off (1 s doubling to 30 s) and reads every key again on reconnect. It saves the values it holds to <fleet home>/live/last.json (whole file, by rename) at most every 5 s. Used only on a machine where fleetctl livestore join has run.

**Priority:** urgent

**Blocked by:** 01 (Prove the FleetView window can open a WebSocket to the Mac on the Mac, PC and ROG before anything depends on it), 05 (The watcher feeds the store: ledger records, plan changes and machine state within a second, resent after a break)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] Against a temporary NATS server: every key read, a put reaches the window's memory within 300 ms, a dropped connection is retried and every key read again
- [ ] A wrong password or a refused certificate gives one plain sentence on screen, never the password
- [ ] live/last.json is never read half-written (1000 saves while a reader polls)
- [ ] A machine with no store joined starts no live connection
- [ ] `bun run check` passes

## Try it

1. On the Mac: open FleetView; fleetctl livestore status --json lists the Mac's window as connected
2. Answer a held decision on the PC; it leaves the Mac's Decisions page within 2 s (once Decisions has moved, P26.SS4.SH1.T1), or shows in the shadow check's log now
3. ls -la "$HOME/Library/Application Support/FleetCommand/live/last.json" and see it change as values arrive

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS3.SH1.T1.TG1 | livestore.js: NATS protocol over the websocket module (CONNECT, SUB, MSG, PING/PONG, reads of every key), with tests against a temporary nats-server | Mac · Claude Code · Opus |
| P26.SS3.SH1.T1.TG2 | lib.js store layer holds the live values and redraws on change; last.json save by rename; password read at start | Mac · Claude Code · Sonnet |
| P26.SS3.SH1.T1.TG3 | Reconnect with back-off, plain errors for password and certificate, no-store machines unchanged; tests | Mac · Claude Code · Sonnet |
