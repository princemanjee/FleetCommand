# 04: Real-program proofs for the ACP programs the owner installs

**Epic:** More agent programs, their token counts, status and skills. **Feature:** ACP host and seven more agent programs (review #6). **Sprint:** ACP host and seven more agent programs.

**Plan Task:** P20.SS1.SH1.T4

**What to build:** For each program the owner chose and installed (D1), a real dispatch, an inbox message, an interrupt, a resume and a sleep and wake on the Mac first, then the PC and ROG where it runs. Results recorded as acceptance evidence. Nothing is bought.

**Priority:** urgent

**Blocked by:** 02 (Resume, sleep and teleport for ACP programs through session/load), 03 (Ship Class entries for Hermes, Droid, Kimi, Devin, OpenClaw, Agent Zero and Cursor)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] Each installed program completes a brief, takes an inbox message, resumes after its terminal is killed, and sleeps and wakes
- [ ] A proof note per program records the commands and output
- [ ] Programs not installed are listed as waiting on the owner, not failed
- [ ] `bun run check` passes

## Try it

1. fleetctl dispatch <task> --class <program> on the Mac and watch it answer in FleetView
2. Kill its terminal and run fleetctl resume <task>: the conversation continues

## Migration

- Moves: nothing. Kept: everything. Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS1.SH1.T4.TG1 | Mac proofs for each installed ACP program; proof notes (Waits on the owner installing and signing in to each ACP program he wants (decision P10.SS1.SH1.T156.D1); nothing is bought) | Mac · Claude Code · Sonnet |
| P20.SS1.SH1.T4.TG2 | PC and ROG proofs where each program runs; proof notes (Waits on the owner installing and signing in to each ACP program he wants (decision P10.SS1.SH1.T156.D1); nothing is bought) | PC · Claude Code · Haiku |
