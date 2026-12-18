# 29: Linux Sectors: agent commands killed first when memory runs out

**Feature:** On need: Linux kill order, ledger hardening, chunked transfer (review #8, #26, #22). **Sprint:** On need.

**Plan Task:** P15.SS10.SH1.T1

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
| P15.SS10.SH1.T1.TG1 | Launch env for Linux Sectors with tests and a container proof on the Mac | Mac · Antigravity · Gemini Hydrogen |
