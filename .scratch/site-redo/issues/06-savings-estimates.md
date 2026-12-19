# 06: Savings and productivity estimates computed from recorded data, each labelled with its basis

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T7

**What to build:** scripts/savings-estimates.ts reads only recorded data (fleetctl usage, spend shields, the ledger's dispatch, report, decision, nudge, merge and change-check skip records, plan timings, the failure log through fleetctl waste) and writes _data/savings.yml at publish: each figure with the label Estimate and a basis line (source, period, sample size, method), in the form D15 chose. A comparison figure is written only when both sides are recorded. Before using the cloudroom cost sheet the owner named, ask the First Mate where it is (not found on 19 Dec); until then it is not a source. With D15 the calculator, the script writes the measured ratios the calculator applies. pages:publish runs it before the build, into the build copy, never into a commit.

**Blocked by:** the owner's decision P10.SS1.SH1.T159.D15

**Status:** needs-info (waits on the owner's decisions)

**Spec:** .scratch/site-redo/spec.md

- [ ] Every figure in savings.yml has the Estimate label and a basis line naming its source, period, sample size and method
- [ ] A test fails if a figure has no basis or comes from a constant in the script
- [ ] With D15's 'no dollar totals', no money field is written
- [ ] Run twice on the same data, the file is the same
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun scripts/savings-estimates.ts --print and read each figure with its basis
2. Check one figure by hand against its source (for example fleetctl usage --since <the period's start>)
3. Run the publish dry run and see the figures on the built home page

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T7.TG1 | Estimates script with basis lines and tests | Mac · Claude Code · Opus |
| P24.SS2.SH1.T7.TG2 | Hand check of three figures against their sources | Mac · Claude Code · Haiku |
