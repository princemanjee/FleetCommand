# 13: fleetctl teleport <task> --to <sector>

**Epic:** Sessions that survive: resume, sleep and teleport. **Feature:** Teleport (review #3). **Sprint:** Teleport Mac to PC, then the ROG.

**Plan Task:** P16.SS3.SH1.T1

**What to build:** Check the target (Ship Class, model, disk guard), freeze (interrupt, wait idle, push branch), copy the native session rewriting absolute Berth paths and the Claude project-folder name for the target OS, make the Berth on the target, resume there, tear down the source. ship.teleport {from, to, stage}; ledger-guarded so it activates once.

**Blocked by:** 10 (Resume a lost Commander into its own conversation)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A target without the Ship Class is refused before anything moves
- [ ] A repeated teleport changes nothing
- [ ] Path rewriting is unit-tested for Mac to Windows and Windows to Mac
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P16.SS3.SH1.T1.TG1 | Teleport design: stages, rollback at each stage, path rewriting rules | Mac · Claude Code · Opus |
| P16.SS3.SH1.T1.TG2 | Implementation of the stages and the ledger guard with tests | Mac · Claude Code · Opus |
| P16.SS3.SH1.T1.TG3 | Path rewriting for the Claude project folder and Codex rollout, both directions, with tests | Mac · Claude Code · Sonnet |
