# 22: Hedged read-only calls to remote Sectors

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T3

**What to build:** Calls marked idempotent in the herdr RPC client get one duplicate on a fresh connection after 4 seconds without an answer; the first answer wins and the other is dropped.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A test transport that stalls the first call returns the second call's answer
- [ ] Writing calls are never duplicated
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS9.SH1.T3.TG1 | Hedge in the RPC client with idempotent marks and tests | PC · Antigravity · Gemini Neon |
