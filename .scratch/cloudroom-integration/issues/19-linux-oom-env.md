# 19: Linux Sectors: agent commands killed first when memory runs out

**Epic:** Safety and fleet health. **Feature:** Linux kill order (review #8). **Sprint:** Linux kill order.

**Plan Task:** P17.SS4.SH1.T1

**What to build:** On Linux Sectors only, dispatch gives agent commands a higher out-of-memory score than the agent program and trims thread counts to the container's CPU quota.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] On a Linux container on the Mac, a Commander's child process has the raised score
- [ ] Thread-count variables match the CPU quota
- [ ] Nothing changes on macOS or Windows
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P17.SS4.SH1.T1.TG1 | Launch env for Linux Sectors with tests and a container proof on the Mac | Mac · Antigravity · Gemini Hydrogen |
