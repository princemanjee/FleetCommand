# 22: Changes tab: tiered loading, file tree and file view

**Epic:** Code, terminals and repos. **Feature:** Code views and JSON helpers (review #23). **Sprint:** Code views and JSON helpers.

**Plan Task:** P22.SS1.SH1.T2

**What to build:** FleetView's Changes tab loads auto files at once, on-demand files on a click, names too-large and binary files, and adds a file tree and file view of the Berth.

**Priority:** low

**Blocked by:** 21 (fleetctl git and fs JSON helpers, and tiered diffs)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A large diff opens fast and loads big files on click
- [ ] The file tree and file view show any file in the Berth
- [ ] Line comments still work
- [ ] `bun run check` passes

## Try it

1. Open a Task with a big change in FleetView's Changes tab; click a large file; open the file tree

## Migration

- Moves: the Changes tab's diff onto tiered loading.
- Kept: the scope switch, header counts, line comments and MR review.
- Retired: the 'Diff truncated (very large file)' note as the only treatment of big files. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P22.SS1.SH1.T2.TG1 | Changes tab tiered loading, file tree and file view | Mac · Antigravity · Gemini Neon |
| P22.SS1.SH1.T2.TG2 | Proof on the Mac with a large change; screenshots in the proof note | Mac · Claude Code · Haiku |
