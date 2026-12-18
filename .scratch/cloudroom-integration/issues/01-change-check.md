# 01: Change check: wake the First Mate only when something changed

**Epic:** Supervisor: the First Mate takes in cloudroom's Director. **Feature:** Change check and supervisor log (review #13). **Sprint:** Change check and supervisor log.

**Plan Task:** P15.SS1.SH1.T1

**What to build:** The watcher builds a fingerprint of what the First Mate watches and runs a timed sweep every supervisor_sweep_minutes (default 30) that wakes the First Mate only when the fingerprint changed since the last delivered wake. Event wakes still wake at once. Skipped sweeps are recorded.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] With nothing changing, a watcher running for two sweep periods delivers no sweep wake and appends supervisor.sweep_skipped twice
- [ ] A Commander that stops between sweeps produces exactly one sweep wake
- [ ] Terminal reports (done, blocked, needs-decision, failed) still wake at once
- [ ] The setting supervisor_sweep_minutes is documented and read from the fleet settings
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS1.SH1.T1.TG1 | Fingerprint of the watched state (Task states, Commander states, held decisions, unacknowledged inbox, wake queue) as a pure function with tests | Mac · Claude Code · Sonnet |
| P15.SS1.SH1.T1.TG2 | Timed sweep in the watcher gated by the fingerprint; supervisor.sweep_skipped records with a running count | Mac · Claude Code · Sonnet |
| P15.SS1.SH1.T1.TG3 | Proof on the Mac with a throwaway fleet home: two quiet sweeps skipped, one stop woken; record the output | Mac · Claude Code · Haiku |
| P15.SS1.SH1.T1.TG4 | Docs: development guide and supervisor contract explain the change check and the setting | Mac · Antigravity · Gemini Hydrogen |
