# 26: Autocommit: the watcher commits an idle agent's leftover work on its Task branch

**Epic:** Code, terminals and repos. **Feature:** Automatic commit and repo sync (review #29). **Sprint:** Automatic commit and repo sync.

**Plan Task:** P22.SS3.SH1.T1

**What to build:** After a Commander has been idle with uncommitted work for autocommit_after_minutes (default 30), the watcher commits it as 'WIP: <task> autocommit' through the Berth's commit hook and pushes the Task branch. The ledger records berth.autocommit { task, files, sha }; pushes now record berth.push. Never on main, never in a public repo, never while the agent is working. If the commit fails, today's nudge is sent instead.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] An idle test Berth with a changed file gets one WIP commit and a push after the setting's time
- [ ] A working agent's Berth is not committed
- [ ] A Berth on main or in a public repo is never committed
- [ ] A failed commit sends the old nudge
- [ ] `bun run check` passes

## Try it

1. In a throwaway fleet home: leave a changed file in an idle test Berth, set autocommit_after_minutes to 1, wait, then git log on its branch and fleetctl events --kind berth.autocommit

## Migration

- Moves: the 30-minute commit nudge (commitNudge, UNCOMMITTED_WARN_MS) becomes the autocommit; the nudge stays as the fallback.
- Kept: the 5-minute push of moved fleet/cmd/* branches and the push on each report; the public-repo refusal; the commit hook.
- Retired: the nudge as the first response to uncommitted work.
- Old records: today's pushes write nothing; from now on berth.push and berth.autocommit are recorded. Nothing older to carry over.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P22.SS3.SH1.T1.TG1 | Watcher autocommit pass with the idle, main and public-repo rules; berth.autocommit and berth.push records; tests (Waits on decision P10.SS1.SH1.T156.D6 (what automatic commit covers)) | Mac · Claude Code · Sonnet |
| P22.SS3.SH1.T1.TG2 | Fallback to the nudge on a failed commit; setting docs | PC · Claude Code · Haiku |
| P22.SS3.SH1.T1.TG3 | Proof on the Mac with a throwaway fleet home; proof note | Mac · Claude Code · Haiku |
