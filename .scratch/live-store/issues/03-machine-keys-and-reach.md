# 03: Every machine joins the live store with its own key: fleetctl livestore join, doctor and status lines

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** The live store on the Mac (decisions D1, D6). **Sprint:** Run the store and let every machine reach it.

**Plan Task:** P26.SS1.SH1.T3

**What to build:** fleetctl livestore join on a machine makes its user on the Mac's store (through the existing --fleet path to the Mac), keeps its password in fleetctl secret on that machine only, and checks it can connect, write a key under its own name and read every key. A machine may write only under its own name. fleetctl doctor gains a 'live store:' line (joined or not, reachable, lag); fleetctl status --json gains livestore { up, machines: { name: { joined, lagSeconds } } }.

**Priority:** urgent

**Blocked by:** 02 (Run the live store in Docker on the Mac: fleetctl livestore up, down and status)

**Status:** needs-info (waits on the owner's answers to D1-D7 of P10.SS1.SH1.T166)

**Spec:** .scratch/live-store/spec.md

- [ ] The Mac, the PC, the ROG and one Linux container join; each status line says joined and reachable
- [ ] A machine's attempt to write under another machine's name is refused by the store
- [ ] No password appears in any file, argument, log, report or ledger (grep proves it)
- [ ] `bun run check` passes

## Try it

1. On the PC: fleetctl livestore join, then fleetctl doctor: 'live store: joined, reachable'
2. On the ROG: the same
3. On the Mac: fleetctl status --json and see livestore.machines list all three

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS1.SH1.T3.TG1 | join: make the machine's user on the Mac, keep its key in fleetctl secret, connect check | Mac · Claude Code · Opus |
| P26.SS1.SH1.T3.TG2 | Per-machine write permission in the server config and its test | Mac · Claude Code · Sonnet |
| P26.SS1.SH1.T3.TG3 | doctor line and status --json field, with tests | Mac · Claude Code · Sonnet |
| P26.SS1.SH1.T3.TG4 | Join the PC and the ROG and check reach on Windows | PC · Claude Code · Haiku |
