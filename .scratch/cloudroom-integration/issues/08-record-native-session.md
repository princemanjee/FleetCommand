# 08: Record each Commander's native session at dispatch

**Epic:** Sessions that survive: resume, sleep and teleport. **Feature:** Native session resume (review #1). **Sprint:** Record, check and resume.

**Plan Task:** P16.SS1.SH1.T1

**What to build:** ShipClass gains a resume entry: how the session id is fixed or found, and the resume arguments. Claude Code is given its session id at launch; Codex and OpenCode find theirs after start. Dispatch appends ship.session {task, class, session, berth, sector}. Each item checks the program's current options first.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A Claude Code dispatch appends ship.session with the id the program then uses
- [ ] A Codex dispatch finds and records its rollout id
- [ ] An OpenCode dispatch records its session id
- [ ] Ship Classes without resume record nothing and say so
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P16.SS1.SH1.T1.TG1 | ShipClass resume entry and Claude Code session id fixed at launch, with a fake-program test | Mac · Claude Code · Opus |
| P16.SS1.SH1.T1.TG2 | Codex rollout id finder | Mac · Claude Code · Sonnet |
| P16.SS1.SH1.T1.TG3 | OpenCode session id finder | Mac · Antigravity · Gemini Neon |
