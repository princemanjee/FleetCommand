# 12: Sleep idle Commanders and wake them on the next message

**Epic:** Sessions that survive: resume, sleep and teleport. **Feature:** Idle sleep (review #4). **Sprint:** Sleep and wake.

**Plan Task:** P16.SS2.SH1.T1

**What to build:** The watcher closes a Commander's terminal after sleep_after_minutes (default 30) idle with nothing queued and a ready preflight, appending ship.sleep; an inbox message resumes it first (ship.wake). agent ls and FleetView show asleep.

**Blocked by:** 10 (Resume a lost Commander into its own conversation)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] An idle Commander is put to sleep after the setting and its memory is freed
- [ ] A message to it resumes it and is then delivered
- [ ] agent ls and FleetView show asleep
- [ ] A Commander with a session that is not ready is never put to sleep
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P16.SS2.SH1.T1.TG1 | Sleep pass and wake-on-message with tests | Mac · Claude Code · Sonnet |
| P16.SS2.SH1.T1.TG2 | Asleep state in agent ls and FleetView | Mac · Antigravity · Gemini Neon |
| P16.SS2.SH1.T1.TG3 | Mac proof with a short setting | Mac · Claude Code · Haiku |
