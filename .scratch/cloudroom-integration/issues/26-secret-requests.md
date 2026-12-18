# 26: Secret requests from Commanders

**Epic:** What reaches a Commander: messages, agent programs, models, skills, secrets. **Feature:** Secret requests (review #20). **Sprint:** Secret requests.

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
| 1 | secret request command and .env writer with tests | PC · Claude Code · Sonnet |
| 2 | FleetView request card | PC · Antigravity · Gemini Neon |
