# 24: Local model servers found and registered with OmniRoute

**Epic:** What reaches a Commander: messages, agent programs, models, skills, secrets. **Feature:** Local model discovery (review #33). **Sprint:** Local model discovery.

**Plan Task:** P18.SS3.SH1.T1

**What to build:** Probe the known local-model ports on the Mac (and the ROG if present) and feed what is found to route sync, keeping the fixed routes: oMLX only through OpenCode, no local models on the PC.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] route sync lists the models found on the Mac
- [ ] The PC is never probed for serving
- [ ] Fixed routes are unchanged
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P18.SS3.SH1.T1.TG1 | Probe and route sync feed with tests; Mac proof | Mac · Claude Code · Sonnet |
