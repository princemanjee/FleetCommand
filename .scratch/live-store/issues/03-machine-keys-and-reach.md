# 03: Every machine joins the live store with its own key: fleetctl livestore join, doctor and status lines

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** The live store on the Mac (decisions D1, D6, D9). **Sprint:** Run the store and let every machine reach it.

**Plan Task:** P26.SS1.SH1.T3

**What to build:** fleetctl livestore join on a machine makes its two users on the Mac's store (through the existing --fleet path to the Mac): a feed user that may write only keys under its own name, and a window user that may only read and watch. It keeps both passwords in fleetctl secret on that machine only, and checks the feed user can write and read over TCP and the window user can read over the TLS WebSocket. fleetctl doctor gains a 'live store:' line (joined or not, reachable, lag); fleetctl status --json gains livestore { up, machines: { name: { joined, lagSeconds } } }.

**Priority:** urgent

**Blocked by:** 02 (Run the live store in Docker on the Mac: fleetctl livestore up, down and status)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] The Mac, the PC, the ROG and one Linux container join; each status line says joined and reachable
- [ ] A machine's attempt to write under another machine's name is refused by the store, and a window user's attempt to write anything is refused
- [ ] No password appears in any file, argument, log, report or ledger (grep proves it)
- [ ] `bun run check` passes

## Try it

1. On the PC: fleetctl livestore join, then fleetctl doctor: 'live store: joined, reachable'
2. On the ROG: the same
3. On the Mac: fleetctl status --json and see livestore.machines list all three

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS1.SH1.T3.TG1 | join: make the machine's feed and window users on the Mac, keep both keys in fleetctl secret, connect checks over TCP and WebSocket | Mac · Claude Code · Opus |
| P26.SS1.SH1.T3.TG2 | Per-machine write permission and read-only window users in the server config, with tests | Mac · Claude Code · Sonnet |
| P26.SS1.SH1.T3.TG3 | doctor line and status --json field, with tests | Mac · Claude Code · Sonnet |
| P26.SS1.SH1.T3.TG4 | Join the PC and the ROG and check reach on Windows | PC · Claude Code · Haiku |
