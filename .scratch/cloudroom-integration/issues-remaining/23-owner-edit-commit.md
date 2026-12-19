# 23: The owner edits and commits a fix from FleetView on the Task branch

**Epic:** Code, terminals and repos. **Feature:** Code views and JSON helpers (review #23). **Sprint:** Code views and JSON helpers.

**Plan Task:** P22.SS1.SH1.T3

**What to build:** Per D5, fleetctl fs write and fleetctl git commit --task <id>, allowed only from the owner's FleetView session, refused on main and on public repos, through the Berth's commit hook (no co-author, no trailers where set). The ledger records git.owner_commit. The file view gets Edit and Commit.

**Blocked by:** 22 (Changes tab: tiered loading, file tree and file view)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] The owner edits a line in the file view and commits it on the Task branch; the commit has no co-author line
- [ ] The same commands from an agent's Berth are refused
- [ ] A commit on main is refused
- [ ] `bun run check` passes

## Try it

1. In FleetView's Changes tab open a file of a test Task, edit a line, press Commit, then git log on the Task branch

## Migration

- Moves: nothing. Kept: agents commit as now; the merge guard still decides landing. Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P22.SS1.SH1.T3.TG1 | fs write and git commit for the owner only, refusals, git.owner_commit; tests (Waits on decision P10.SS1.SH1.T156.D5 (view only or edit too)) | Mac · Claude Code · Sonnet |
| P22.SS1.SH1.T3.TG2 | File view Edit and Commit (Waits on decision P10.SS1.SH1.T156.D5 (view only or edit too)) | Mac · Antigravity · Gemini Neon |
| P22.SS1.SH1.T3.TG3 | Proof on the Mac; proof note | Mac · Claude Code · Haiku |
