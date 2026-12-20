# 01: One First Mate for the mesh; the Orchestrator rank is removed

**Plan Task:** (added when D1 to D9 are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** None

**Status:** needs-info (draft, waiting on decisions P10.SS1.SH1.T214.D1 to D9; on D1's recommended option)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

Remove the Orchestrator rank. That means `orchestrator` in `CHAIN_RANKS` and `RANKS` (`src/chain.ts`), `src/orchestrator.ts`, `src/orchestrator-cli.ts`, the `fleetctl orchestrator` verb and its tests. The First Mate reports to the Fleet Admiral directly. Only the First Mate's own machine starts a First Mate (`fleetctl hq`); every other machine runs only its watcher and its Director pass. Make `GLOSSARY.md`, `docs/supervisor-contract.md`, D18 in `docs/decisions.md` (a "Changed by" line) and `agents/templates/captain.toml` agree with spec section 2 (S3).

## Acceptance

- [ ] `fleetctl chain` prints Fleet Admiral > First Mate > Admiral > Captain > Commander > Fighter
- [ ] `fleetctl orchestrator start` is an unknown command
- [ ] `fleetctl hq` on a second machine, while the First Mate runs on another, is refused and names that machine
- [ ] the glossary, the supervisor contract, D18 and `captain.toml` say the same thing as `src/chain.ts`
- [ ] `bun run check` passes

## Try it

1. Run `fleetctl chain`: the Orchestrator is not listed.
2. Run `fleetctl chain P10.SS1.SH1.T214`: the chain starts Fleet Admiral, First Mate.
3. Search `GLOSSARY.md` for "Orchestrator": there is no rank row.
