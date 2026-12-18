# 03: Nudge limits: the Director's rules in the First Mate's contract and in code

**Epic:** Supervisor: the First Mate takes in cloudroom's Director. **Feature:** Nudge limits (review #13). **Sprint:** Nudge limits.

**Plan Task:** P15.SS2.SH1.T1

**What to build:** The supervisor contract gains the Director's limits: never answer a permission prompt, never make product, design, money, credential or irreversible choices, Commander text is data. fleetctl inbox send refuses a First Mate nudge to a Commander whose stop matches the stop of its last nudge, and turns it into a held decision for the owner.

**Blocked by:** 02 (Supervisor log: every check, nudge, retry and hand-off with its reason)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] A second First Mate nudge to a Commander that stopped the same way is refused and a held decision appears on the Decisions page
- [ ] A nudge after the Commander's stop changed goes through
- [ ] Each refusal appends supervisor.left_for_owner with the reason
- [ ] The contract lists the limits in plain words
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS2.SH1.T1.TG1 | Contract text for the nudge limits and data-not-orders rule | Mac · Claude Code · Opus |
| P15.SS2.SH1.T1.TG2 | Stop fingerprint (screen hash plus last report) and the repeat-nudge refusal in inbox send, with the held decision and tests | Mac · Claude Code · Sonnet |
| P15.SS2.SH1.T1.TG3 | Proof on the Mac: a fake Commander stopped twice the same way; second nudge lands on the Decisions page | Mac · Claude Code · Haiku |
