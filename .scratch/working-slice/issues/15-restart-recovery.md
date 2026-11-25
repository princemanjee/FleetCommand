# 15: After a restart, each task shows where it stands

**What to build:** After Herdr or the supervisor session restarts, one command names each task as running, stopped responding or left over, with what to run next for each.

**Blocked by:** 01, 02

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] Each task is named with one of the three states after a restart
- [x] Each comes with the next command to run
- [x] Covered by the end-to-end check with a restart of the private Herdr

## Try it (the owner runs these)

1. Start an agent, close and reopen Herdr, then run `fleetctl recover`: the task is listed with its state and what to do next.

## Comments

Ready for the owner's review. `fleetctl recover` now names each task `running`, `stopped responding` or `left over` (in the table and in `--json`), each with the command to run next. The end-to-end gate (`bun run fleetctl dev gate 1`) has a new `restart` step: recover shows the dispatched task running, the gate stops and starts its private herdr core, and recover then names the task as stopped responding, with the next command, in both the JSON and the table; the gate's later merge, cleanup and clean steps still pass after the restart (17 of 17). The docs and the supervisor contract use the new names.
