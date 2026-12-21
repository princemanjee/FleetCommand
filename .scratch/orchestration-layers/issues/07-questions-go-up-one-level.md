# 07: Questions go up one level at a time

**Plan Task:** P28.SS5.SH1.T1

**Harness and model:** claude-code, opus

**Blocked by:** 05

**Status:** needs-triage (built on D31; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 5

## What to build

A held decision records `with: <level>` (a rank from ticket 01, or `owner`) and a `category`. A `needs-decision` report is held with the level directly above the reporter, and the watcher wakes that level. `fleetctl answer <id> --by <level>` is accepted only from the level that holds it, and only for categories it may answer. `fleetctl hold up <id> "<why>"` passes it one level up and records the path. The owner's categories (taste, money, application submission, destructive or irreversible, outside the ask) may only be passed up at each level, and only the Decisions page answers them. The Decisions page shows the holder and filters to "waiting on me" by default.

## Acceptance

- [ ] a Fighter's question is held with its Commander; a Commander's with its Captain
- [ ] `hold up` from the Captain moves it to the Commodore, and the Ship's Log records the reason
- [ ] `hold up` from an Admiral moves it to the Orchestrator, not to the machine agent or the Director (D34); `hold up` from the Orchestrator moves it to the owner
- [ ] a money question is refused by `answer --by captain` and can only be passed up
- [ ] `fleetctl status` and the Decisions page show which level holds each question
- [ ] `bun run check` passes

## Try it

1. In a test home with a Captain on a Ship, report `needs-decision` from one of its Commanders: `fleetctl status` shows it held by the Captain.
2. Run `fleetctl hold up <id> "outside my Ship"`: it is now held by the Commodore.
3. Open the Decisions page: the holder column shows it, and "waiting on me" hides it.
