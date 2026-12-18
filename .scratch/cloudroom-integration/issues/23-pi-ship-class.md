# 23: Pi Ship Class through OmniRoute

**Epic:** What reaches a Commander: messages, agent programs, models, skills, secrets. **Feature:** Pi Ship Class (review #5). **Sprint:** Pi on OmniRoute.

**Plan Task:** P18.SS2.SH1.T1

**What to build:** A SHIP_CLASSES entry for Pi; its route writes Pi's custom-provider file in the Berth with OmniRoute's OpenAI-compatible endpoint and the Task's OmniRoute key; runs as a TUI in herdr. Check Pi's current options and status reporting first.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] fleetctl dispatch --class pi on the Mac runs a small Task to done on an OmniRoute model
- [ ] No key appears in the Berth's committed files or the brief
- [ ] doctor lists Pi with its version
- [ ] Proved on the PC after the Mac
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P18.SS2.SH1.T1.TG1 | Read Pi's current CLI, provider file and status output; write the findings into the ticket | Mac · Antigravity · Gemini Neon |
| P18.SS2.SH1.T1.TG2 | Ship Class entry and provider-file route with tests | Mac · Claude Code · Sonnet |
| P18.SS2.SH1.T1.TG3 | Install Pi on the Mac and prove a dispatch to done | Mac · Claude Code · Sonnet |
| P18.SS2.SH1.T1.TG4 | PC install and proof | PC · Claude Code · Haiku |
