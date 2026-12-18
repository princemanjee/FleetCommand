# 26: Local model servers found and registered with OmniRoute

**Feature:** Small items (review #9, #11, #19, #20, #21, #32, #33, #30, #28). **Sprint:** Small items.

**Plan Task:** P15.SS9.SH1.T7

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
| P15.SS9.SH1.T7.TG1 | Probe and route sync feed with tests; Mac proof | Mac · Claude Code · Sonnet |
