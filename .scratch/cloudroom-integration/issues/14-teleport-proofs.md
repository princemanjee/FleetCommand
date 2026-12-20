# 14: Prove teleport Mac to PC, then PC to ROG

**Epic:** Sessions that survive: resume, sleep and teleport. **Feature:** Teleport (review #3). **Sprint:** Teleport Mac to PC, then the ROG.

**Plan Task:** P16.SS3.SH1.T2

**What to build:** Real-machine proofs in throwaway fleet homes: a Claude Code Commander mid-Task moved Mac to PC and keeps its conversation; then PC to ROG.

**Blocked by:** 13 (fleetctl teleport <task> --to <sector>)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] Mac to PC: the resumed Commander remembers its earlier turns; output recorded (not proven 19 Dec: the Mac's login is renewed, but hc 0.1.23 on the Mac cannot add the PC to a private session; see proof-14-teleport.md)
- [x] PC to ROG: the same (run 4 PASS, proof-14-teleport.md)
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P16.SS3.SH1.T2.TG1 | Mac to PC proof | PC · Claude Code · Sonnet |
| P16.SS3.SH1.T2.TG2 | PC to ROG proof | ROG · Claude Code · Sonnet |
