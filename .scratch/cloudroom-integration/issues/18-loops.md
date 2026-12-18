# 18: Loops: scheduled Tasks run by the watcher

**Feature:** Loops and search (review #15, #18). **Sprint:** Loops.

**Plan Task:** P15.SS8.SH1.T1

**What to build:** fleetctl loop add|list|rm "<schedule>" with a Task template, Ship Class, model and budget, kept as [[loops]] in the ops settings. The watcher dispatches each run into a standing Loops Ship (loop.run). A loop Task reports done quietly unless it finds something for the owner. Only the owner or the First Mate on his order adds loops.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A loop set to every minute in a throwaway home dispatches on schedule and records loop.run
- [ ] A quiet run adds nothing to the Decisions page; a finding does
- [ ] A loop over its budget is held
- [ ] A Commander's attempt to add a loop is refused
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS8.SH1.T1.TG1 | Schedule parser and loop store with tests | Mac · Claude Code · Sonnet |
| P15.SS8.SH1.T1.TG2 | Watcher dispatch into the Loops Ship with budget hold | Mac · Claude Code · Sonnet |
| P15.SS8.SH1.T1.TG3 | Report-only-on-change rule in the loop brief and its check | Mac · Claude Code · Sonnet |
| P15.SS8.SH1.T1.TG4 | FleetView loop list | Mac · Antigravity · Gemini Neon |
| P15.SS8.SH1.T1.TG5 | Docs | Mac · Antigravity · Gemini Hydrogen |
