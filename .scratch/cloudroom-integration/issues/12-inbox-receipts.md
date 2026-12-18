# 12: Inbox receipts and idle-only delivery

**Feature:** Inbox receipts (review #2). **Sprint:** Receipts and queue control.

**Plan Task:** P15.SS4.SH1.T1

**What to build:** Each message carries a request id; ledger inbox.accepted, inbox.delivered and inbox.completed. Delivery goes through the watcher and waits for idle. The id makes delivery idempotent across watcher restarts. inbox list and FleetView show each message's state.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A message to a working Commander stays accepted until it goes idle, then is delivered once
- [ ] A watcher restart between claim and type never types it twice
- [ ] completed is recorded when the Commander next goes idle or reports
- [ ] inbox list --json and FleetView show the state
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS4.SH1.T1.TG1 | Receipt model, request ids and ledger kinds | Mac · Claude Code · Opus |
| P15.SS4.SH1.T1.TG2 | Idle-gated, idempotent delivery in the watcher with restart test | Mac · Claude Code · Sonnet |
| P15.SS4.SH1.T1.TG3 | inbox list states and the FleetView message state | Mac · Antigravity · Gemini Neon |
