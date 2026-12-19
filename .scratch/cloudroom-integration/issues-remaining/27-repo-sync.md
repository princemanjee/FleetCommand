# 27: Repo sync: listed repos follow main through the lander

**Epic:** Code, terminals and repos. **Feature:** Automatic commit and repo sync (review #29). **Sprint:** Automatic commit and repo sync.

**Plan Task:** P22.SS3.SH1.T2

**What to build:** [[repo_sync]] entries in the ops settings (repo, branch). The watcher commits a listed repo's changes on a sync branch and lands it through the land queue and merge guard, never pushing straight to main, never force-pushing. fleetctl reposync add|ls|rm|run. The ledger records reposync.run.

**Blocked by:** 26 (Autocommit: the watcher commits an idle agent's leftover work on its Task branch)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A listed test repo's change lands on its main through the land queue
- [ ] A change the merge guard refuses is not landed and is reported
- [ ] fleetctl reposync ls lists the repos and their last run
- [ ] `bun run check` passes

## Try it

1. fleetctl reposync add <test repo>, change a file there, fleetctl reposync run, then fleetctl land status and git log on its main

## Migration

- Moves: nothing. Kept: the land queue, merge guard and land.step records as the only way to main. Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P22.SS3.SH1.T2.TG1 | [[repo_sync]] settings, sync branch and landing through the queue; reposync commands; tests (Waits on decision P10.SS1.SH1.T156.D6 (whether listed repos sync)) | Mac · Claude Code · Sonnet |
| P22.SS3.SH1.T2.TG2 | Proof with a throwaway repo on the Mac; proof note | Mac · Claude Code · Haiku |
