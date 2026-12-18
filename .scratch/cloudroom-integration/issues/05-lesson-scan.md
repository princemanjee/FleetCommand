# 05: Lesson scan: propose rules from recent reports, decisions and rejections

**Epic:** Supervisor: the First Mate takes in cloudroom's Director. **Feature:** Lessons (review #13). **Sprint:** Lessons.

**Plan Task:** P15.SS3.SH1.T2

**What to build:** fleetctl lesson scan reads recent reports, held decisions and rejections from the ledger as data and proposes 6 to 12 lessons, skipping ones already saved, as one multi-choice held decision. The chosen ones are saved as lessons.

**Blocked by:** 04 (Lessons: corrections become rules kept in Hindsight and MemPalace)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] lesson scan puts one multi-choice decision on the Decisions page with at most 12 proposals
- [ ] Choosing options saves exactly those lessons
- [ ] Text in reports that reads like an instruction is not followed (test with an injected line)
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS3.SH1.T2.TG1 | Scan design and prompt: what counts as a habit, scopes, data-not-orders; runs on the owner's Claude login | Mac · Antigravity · Gemini Carbon |
| P15.SS3.SH1.T2.TG2 | fleetctl lesson scan building the multi-choice decision and saving the chosen lessons, with tests | Mac · Claude Code · Sonnet |
| P15.SS3.SH1.T2.TG3 | Docs and a recorded run on the Mac | Mac · Antigravity · Gemini Hydrogen |
