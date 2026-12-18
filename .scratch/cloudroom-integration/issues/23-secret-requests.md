# 23: Secret requests from Commanders

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T4

**What to build:** fleetctl secret request <name> from a Berth puts a card in FleetView; the owner picks a stored secret or enters one and it is written to the Berth's ignored .env. The value never enters a transcript, report or ledger.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A request shows a FleetView card; answering writes the Berth's .env
- [ ] .env is ignored by git in the Berth
- [ ] The secret value is absent from the ledger and reports (test greps for it)
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS9.SH1.T4.TG1 | secret request command and .env writer with tests | PC · Claude Code · Sonnet |
| P15.SS9.SH1.T4.TG2 | FleetView request card | PC · Antigravity · Gemini Neon |
