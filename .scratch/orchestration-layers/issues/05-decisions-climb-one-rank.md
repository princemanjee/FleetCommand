# 05: Decisions climb one rank at a time

**Plan Task:** (added when D1 to D9 are answered)

**Harness and model:** claude-code, opus

**Blocked by:** 03

**Status:** needs-info (draft, waiting on decisions P10.SS1.SH1.T214.D1 to D9; on D5's recommended option)

**Spec:** .scratch/orchestration-layers/spec.md, section 5

## What to build

A held decision records `with: captain|admiral|first-mate|owner` and a `category`. A `needs-decision` report goes to the nearest standing orchestrator above the reporter, and the watcher wakes that rank. `fleetctl answer <id> --by captain|admiral` is accepted only from that rank and only for categories it may answer. `fleetctl hold up <id> "<why>"` passes the decision one rank up. The owner's categories (taste, money, application submission, destructive or irreversible, outside the ask) go straight to `owner`, and only the Decisions page answers them. The Decisions page shows the holder and filters to "waiting on me" by default.

## Acceptance

- [ ] a Commander's decision under a standing Captain is held `with: captain`, and the Captain is woken
- [ ] with no Captain or Admiral it is held `with: first-mate`, as today
- [ ] a decision in the money category is held `with: owner` and `--by captain` is refused
- [ ] `hold up` moves it one rank, and the Ship's Log records the reason
- [ ] `bun run check` passes

## Try it

1. In a test home with a Captain on a Ship, report `needs-decision` from one of its Commanders: `fleetctl status` shows it with the Captain.
2. Run `fleetctl hold up <id> "outside my Ship"`: it moves to the First Mate.
3. Open the Decisions page: the holder column shows it, and "waiting on me" hides it.
