# 01: A plan change made during a plan-home sync is lost

**Plan Task:** P10.SS1.SH1.T174 (found in P10.SS1.SH1.T170)

**Agent template:** back-end (claude-code, opus)

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

## What happened

On the PC (`LAPTOP-TP0NNL4L`), 19 Dec 2026, while the plan home (`prince-desktop`) could not be reached, `fleetctl plan add` and `fleetctl plan block` in `C:\Code\GitHub\FleetCommand` were lost three times within minutes:

1. `plan add` printed `added P27.SS1.SH1.T3`. The very next command, `fleetctl plan block P27.SS1.SH1.T3`, failed with `no such item: P27.SS1.SH1.T3`.
2. `plan block` on P27.SS3.SH1.T3 and P27.SS4.SH1.T3 succeeded, but both were back at `backlog` straight after.
3. `plan add` printed `added P27.SS4.SH1.T4`; the next `fleetctl plan set P27.SS4.SH1.T4` failed with `no such item`.

Each time, adding the entry again stuck. Nothing reported an error or a conflict, so a planner that trusts `added <id>` keeps an id that is not in the plan. `fleetctl plan conflicts` listed nothing for these ids.

## Suspected cause (to be proved first)

Every write in `src/plan-store.ts` takes the plan's lock and renames the file into place atomically. `.fleet-plan/` is git-ignored in that checkout, so git is not the writer. One path writes the plan without that lock:

- `syncWithHome` (`src/plan-home.ts`, called from `src/fleet-sync.ts` around line 495 and from `fleetctl plan sync --home` in `src/plan-home-cli.ts`) reads this machine's shared plan, then `await home.read(...)` over the network, then `writeHere(...)` writes `.fleet-plan/plan.json` and the home base with plain `writeFileSync`. None of this holds the plan's lock. A plan write that lands during the network wait is overwritten by a merge built from the older copy. The next take-in of the shared file then removes it from the local plan as well.

If a test shows that some other path is the writer, fix that one instead and correct this ticket.

## What to build

- A test that reproduces the loss: start `syncWithHome` with a slow fake home, make a plan add during its wait, and show the item is gone afterwards. It must fail before the fix.
- Make the sync's read, merge and write keep every change: hold the plan's lock for the local read and the write, and if the plan changed during the network wait, merge again from the new copy before writing (or retry). Never hold the lock across the network call.
- Check the other unlocked writers in `src/plan-home.ts` and `src/plan-share.ts` (`writeFileSync` of the shared file or its base, outside `writeShared`) and give each the same treatment.
- A plan write that reports `added <id>` must still have that id afterwards; a test runs adds and home syncs at the same time and checks that every reported id survives.

## Acceptance

- [ ] The reproducing test fails on main and passes with the fix
- [ ] 50 adds interleaved with 50 home syncs against a slow fake home lose nothing
- [ ] No lock is held across a network call
- [ ] `bun run check` passes

## Try it

1. In the berth: `bun test test/plan-home-race.test.ts`
2. On the PC with the plan home reachable: in one terminal run `fleetctl plan sync --home` in a loop; in another, `fleetctl plan add --level task --title "race probe N"` 20 times in a scratch spacedock; then `fleetctl plan list` shows all 20
3. The same with the plan home unreachable: all 20 still there
