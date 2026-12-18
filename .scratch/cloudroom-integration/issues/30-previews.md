# 30: Previews of dev servers on other Sectors

**Epic:** Scheduled work, search and links between Sectors. **Feature:** Links between Sectors (review #19, #21, #22). **Sprint:** Hedged calls, previews and transfer.

**What to build:** fleetctl preview <task> <port> [--stop] opens an SSH -L forward through the Sector link and prints a localhost URL on the Mac; it opens nothing by itself.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A dev server on the PC is reachable at the printed URL on the Mac
- [ ] --stop closes the forward
- [ ] No browser window opens
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| 1 | Preview forward with tests and a Mac-to-PC proof | Mac · Claude Code · Sonnet |
