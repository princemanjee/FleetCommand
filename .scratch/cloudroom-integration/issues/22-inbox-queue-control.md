# 22: Cancel, move and send-now for queued messages

**Epic:** What reaches a Commander: messages, agent programs, models, skills, secrets. **Feature:** Inbox receipts (review #2). **Sprint:** Receipts and queue control.

**Plan Task:** P18.SS1.SH1.T2

**What to build:** fleetctl inbox cancel|move|now: cancel an undelivered message, change its place, or interrupt the Commander and deliver it now.

**Blocked by:** 21 (Inbox receipts and idle-only delivery)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] cancel stops an accepted message and records it
- [ ] move changes delivery order
- [ ] now interrupts and delivers at once
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P18.SS1.SH1.T2.TG1 | The three commands with tests and docs | Mac · Claude Code · Sonnet |
