# 20: FleetView shows workflow runs, their phases and calls

**Epic:** Conversations, questions, the board and workflows. **Feature:** Workflows (review #14). **Sprint:** Workflows.

**Plan Task:** P21.SS4.SH1.T3

**What to build:** The Plans page shows a workflow run's phases and calls under its Ship; the Spend page can group by workflow.

**Priority:** high

**Blocked by:** 19 (Workflows run their agent calls as plan entries)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] A running workflow shows its phases and each call's state on the Plans page
- [ ] The Spend page groups a run's dollars and tokens
- [ ] Proof on the Mac with a real two-call run
- [ ] `bun run check` passes

## Try it

1. Run a sample workflow and open FleetView's Plans page and Spend page

## Migration

- Moves: nothing. Kept: Plans page tree and Spend page dimensions; a workflow grouping is added. Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P21.SS4.SH1.T3.TG1 | Plans page run view with phases and calls; Spend page grouping | Mac · Antigravity · Gemini Neon |
| P21.SS4.SH1.T3.TG2 | Proof on the Mac with a real two-call run; proof note | Mac · Claude Code · Haiku |
