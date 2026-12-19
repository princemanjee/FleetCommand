# 21: fleetctl git and fs JSON helpers, and tiered diffs

**Epic:** Code, terminals and repos. **Feature:** Code views and JSON helpers (review #23). **Sprint:** Code views and JSON helpers.

**Plan Task:** P22.SS1.SH1.T1

**What to build:** fleetctl git status|files|diff|show|log --task <id> [--file <path>] --json and fleetctl fs tree|read|stat --task <id> [--path <p>] --json, read-only, on any Sector through --fleet. berthDiff becomes a caller of the git module and gives each file a loadMode: auto (500 changed lines or fewer), on_demand, too_large (over 20,000) or binary; patches inline only when there are 10 files or fewer. truncated is still set for older viewers.

**Priority:** low

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] fleetctl git status --task <id> --json and fs tree --task <id> --json answer for a Berth on the Mac from the PC
- [ ] A diff with one 30,000-line file marks it too_large and still returns the rest
- [ ] fleetctl berth diff keeps every JSON field it has today, plus loadMode
- [ ] No command writes to the Berth
- [ ] `bun run check` passes

## Try it

1. fleetctl git diff --task <a running task> --json | head
2. fleetctl fs tree --task <id> --fleet <the Mac's Sector> --json

## Migration

- Moves: berthDiff onto the new git module.
- Kept: fleetctl berth diff and its JSON fields; hp worktree diff; the truncated flag for older FleetView copies.
- Retired: the fixed 2,000-line cut-off as the only limit.
- Old records: none stored; diffs are read live.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P22.SS1.SH1.T1.TG1 | git JSON module and commands (status, files, diff, show, log) with tests | PC · Claude Code · Sonnet |
| P22.SS1.SH1.T1.TG2 | fs JSON commands (tree, read, stat) with size caps and tests | PC · Claude Code · Sonnet |
| P22.SS1.SH1.T1.TG3 | Diff tiers in berthDiff; berth diff output kept; tests | PC · Claude Code · Sonnet |
