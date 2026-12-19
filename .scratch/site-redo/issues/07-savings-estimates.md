# 07: Savings and productivity estimates and the calculator's ratios, computed from recorded data, each labelled with its basis

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T7

**What to build:** Owner, D15: 'Tokens, hours and percentages; no dollar totals' AND 'A calculator the visitor fills in, seeded from your ratios'. scripts/savings-estimates.ts reads only recorded data (fleetctl usage, spend shields, the ledger's dispatch, report, decision, nudge, merge and change-check skip records, plan timings, the failure log through fleetctl waste) and writes _data/savings.yml at publish: (1) the figures, in tokens, hours and percentages only, never a dollar total, each with the label Estimate and a basis line (source, period, sample size, method); (2) the ratios measured on the owner's fleet that the visitor calculator applies (for example tokens not spent per supervisor pass skipped, unattended agent hours per Task, share of Tasks merged without a redo), each with its basis line. A comparison figure is written only when both sides are recorded. Before using the cloudroom cost sheet the owner named, ask the First Mate where it is (not found on 19 Dec); until then it is not a source. pages:publish runs it before the build, into the build copy, never into a commit.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] Every figure and every calculator ratio in savings.yml has the Estimate label and a basis line naming its source, period, sample size and method
- [ ] A test fails if a figure or ratio has no basis or comes from a constant in the script
- [ ] No money field and no dollar figure is written (D15: no dollar totals)
- [ ] Run twice on the same data, the file is the same
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun scripts/savings-estimates.ts --print and read each figure and each calculator ratio with its basis
2. Check one figure by hand against its source (for example fleetctl usage --since <the period's start>)
3. Run the publish dry run and see the figures on the built home page

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T7.TG1 | Estimates and calculator-ratio script with basis lines and tests | Mac · Claude Code · Opus |
| P24.SS2.SH1.T7.TG2 | Hand check of three figures against their sources | Mac · Claude Code · Haiku |
