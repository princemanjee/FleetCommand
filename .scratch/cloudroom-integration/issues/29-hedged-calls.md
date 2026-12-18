# 29: Hedged read-only calls to remote Sectors

**Epic:** Scheduled work, search and links between Sectors. **Feature:** Links between Sectors (review #19, #21, #22). **Sprint:** Hedged calls, previews and transfer.

**What to build:** Calls marked idempotent in the herdr RPC client get one duplicate on a fresh connection after 4 seconds without an answer; the first answer wins and the other is dropped.

**Blocked by:** None (can start immediately)

**Status:** ready-for-review

**Spec:** .scratch/cloudroom-integration/spec.md

- [x] A test transport that stalls the first call returns the second call's answer
- [x] Writing calls are never duplicated
- [x] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| 1 | Hedge in the RPC client with idempotent marks and tests | PC · Antigravity · Gemini Neon |
