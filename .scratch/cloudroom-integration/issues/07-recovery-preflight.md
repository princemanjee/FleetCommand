# 07: Recovery preflight in fleetctl recover

**Feature:** Native session resume (review #1). **Sprint:** Record, check and resume.

**Plan Task:** P15.SS2.SH1.T2

**What to build:** For each Task, fleetctl recover reports its native session as ready, empty, missing or unavailable, read-only, and its advice says resume when ready.

**Blocked by:** 06 (Record each Commander's native session at dispatch)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] recover shows ready/empty/missing/unavailable per Task with --json
- [ ] A Task whose session file was deleted shows missing and is advised teardown and dispatch
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS2.SH1.T2.TG1 | Preflight per Ship Class and recover output with tests | Mac · Claude Code · Sonnet |
