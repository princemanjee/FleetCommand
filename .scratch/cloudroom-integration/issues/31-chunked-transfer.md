# 31: Chunked, checked file transfer between Sectors

**Epic:** Scheduled work, search and links between Sectors. **Feature:** Links between Sectors (review #19, #21, #22). **Sprint:** Hedged calls, previews and transfer.

**What to build:** fleetctl sector push|pull moves large files in checked pieces that resume after a break, reusing the memory-backup chunk-and-hash code.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A 1 GB file moves PC to Mac and its hash matches
- [ ] A broken transfer resumes from the last good piece
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| 1 | push and pull with tests and a PC-to-Mac proof | PC · Antigravity · Gemini Neon |
