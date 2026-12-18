# 10: Resume a lost Commander into its own conversation

**Epic:** Sessions that survive: resume, sleep and teleport. **Feature:** Native session resume (review #1). **Sprint:** Record, check and resume.

**Plan Task:** P16.SS1.SH1.T3

**What to build:** fleetctl resume <task> and recover --resume relaunch the program into its native session in a new terminal with the same labels, route and key. The plain-code supervisor's restart prefers resume when the preflight is ready. Uncertain inbox messages are never re-sent. A failed resume falls back to today's path with a reason.

**Blocked by:** 09 (Recovery preflight in fleetctl recover)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] After the terminal is killed, fleetctl resume brings the Commander back with its earlier conversation
- [ ] The supervisor's automatic restart uses resume when ready and records supervisor.retried with resume
- [ ] An inbox message delivered but not completed is not typed again
- [ ] A missing session falls back to a fresh launch with handoff text and says why
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P16.SS1.SH1.T3.TG1 | fleetctl resume and recover --resume relaunch path with labels, route and key | Mac · Claude Code · Opus |
| P16.SS1.SH1.T3.TG2 | Supervisor restart prefers resume; fallback with reason; tests | Mac · Claude Code · Sonnet |
| P16.SS1.SH1.T3.TG3 | No re-send of uncertain messages (works with inbox receipts when they land, else by last typed time) | Mac · Claude Code · Sonnet |
