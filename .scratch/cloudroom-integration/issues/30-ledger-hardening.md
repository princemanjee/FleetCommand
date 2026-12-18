# 30: Ledger hardening: fsync, torn-tail cut, snapshots

**Feature:** On need: Linux kill order, ledger hardening, chunked transfer (review #8, #26, #22). **Sprint:** On need.

**Plan Task:** P15.SS10.SH1.T2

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
| P15.SS10.SH1.T2.TG1 | fsync, torn-tail and snapshot design and implementation with tests | PC · Claude Code · Opus |
