# 24: Previews of dev servers on other Sectors

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T5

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
| P15.SS9.SH1.T5.TG1 | Preview forward with tests and a Mac-to-PC proof | Mac · Claude Code · Sonnet |
