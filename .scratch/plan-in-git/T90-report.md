# T90 report: the plan travels with the project in git

## What was built

- `.fleet-plan/plan.json` is the shared plan (`src/plan-share.ts`).
- Every plan write writes it. `fleetctl hold commit` commits it and pushes it with `.fleet-decisions/` under T84's rule.
- A pull is taken in on the next read.
- When both machines changed the plan, git merges the two copies with `fleetctl plan merge-driver`. A checkout with no driver configured falls back to `fleetctl plan sync`.
- The merge (`src/plan-merge.ts`) is three-way and field by field. What it settles by rule is listed by `fleetctl plan conflicts`.
- `fleetctl sync` merges mains that parted only over the plan and decisions, instead of stopping.

## Checks

- `bun run check`: exit 0, 0 failures.
- Dry run on copies of the real plans: nothing lost, and the result is the same whichever machine merges.
  - FleetCommand: 1089 PC items + 220 Mac items → 1309.
  - GambitFighters: 9 + 153 → 162.
  - MPS-Open: 20 + 8 → 28.
  - StartupGenerator: 24 + 29 → 29.
  - wipEout: 93 + 5 → 98.

## Message 0002: same id, different item

Gambit's `P1.SS1.SH1.T1` is the bake-off on the PC and the spec draft on the Mac. Neither overwrites the other.

- One id with a different level or title on each side counts as two items.
- The item with the smaller subtree moves to the next free id. Everything under it moves too, and every reference to it (`parent`, `after`, a decision's task, decision files) is rewritten. A tie moves the incoming side.
- Each move is listed as `[renumbered]` in `fleetctl plan conflicts`.

The real Gambit plans, merged in either order:

- The Mac's Planet P1 (153 items) keeps `P1`. Its spec draft stays `P1.SS1.SH1.T1`.
- The PC's Planet P1, "Model bake-off", becomes `P7`, so the bake-off task is now `P7.SS1.SH1.T1`.
- The PC's P2, "Default epic", becomes `P8`.

PC branches or berths named `fleet/cmd/P1.*` for the bake-off will no longer match the new ids.

## Migrate command for each spacedock (after the install and your backup)

On the first machine:

    fleetctl plan sync --root <path>
    fleetctl hold commit --root <path>      # commits .fleet-plan/ and pushes it

On the other machine:

    git -C <path> pull
    fleetctl plan sync --root <path>        # merges its own plan in; nothing lost
    fleetctl plan conflicts --root <path>   # what disagreed, for you
    fleetctl hold commit --root <path>

Back on the first machine:

    git -C <path> pull
    fleetctl plan sync --root <path>

Each machine keeps its plan from before the merge as `.fleet/ledger/plan.before-shared.json`. The Plan-page proof on both machines follows your migration.
