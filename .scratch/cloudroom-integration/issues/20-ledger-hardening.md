# 20: Ledger hardening: fsync, torn-tail cut, snapshots

**Epic:** Safety and fleet health. **Feature:** Ledger hardening (review #26). **Sprint:** Ledger hardening.

**Plan Task:** P17.SS5.SH1.T1

**What to build:** Ledger writes are synced to disk; a torn last line is cut off on recovery; past a size setting a snapshot plus replay keeps reads fast.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A ledger with a torn last line recovers to the last whole record
- [ ] Reads of a large ledger use the snapshot
- [ ] All existing ledger tests pass
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P17.SS5.SH1.T1.TG1 | fsync, torn-tail and snapshot design and implementation with tests | PC · Claude Code · Opus |
