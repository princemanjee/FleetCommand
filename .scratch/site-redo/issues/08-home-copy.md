# 08: Home page words drafted from the chosen story, wording, sections and call to action, for the owner's approval

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T3

**What to build:** Write the home page's text for the long page the owner chose ('Long: one scroll, about nine sections', D6; spec, Page sections), in 'Plain words first, Starfleet names as flavour' (D5). The story, owner D4: 'Do all the above and seperate so that each tells a version of the story that best suitsa that style of delivery': all four stories, each in its own place and told in the way that suits how it is delivered (spec, The story): one bug from report to merge, told by the replayed terminal session and the FleetView video; the five areas side by side, as the five cards; your machines, your models, your costs, told by the interactive sample fleet (costs in tokens and percentages only, D13 and D15); the Starfleet chain of command, told in How it works. with the one main call to action the owner chose, the one-line installer to copy (D9: 'Install: the one-line installer to copy'; GitHub, the Quick Start and a run as smaller links), in .scratch/site-redo/copy.md. Weave the human-in-the-loop language through the story, the job groups and How it works: what used to need a person, who handles it now, what still comes to a person (spec). Savings copy uses only the figures in _data/savings.yml, in tokens, hours and percentages with no dollar totals (D15), each with its Estimate label and basis, and introduces the visitor calculator; the numbers section names counts only, no money (D13). The feature section has a line for each of its three tabs: by job, by the five areas, by team size (D14). Every claim is a fact about FleetCommand as it is (a link to the manual section that shows it is kept beside each one). Then hold the copy for the owner's approval on the Decisions page (his taste: wording) with the draft linked. Plain, short, no hype; sentence case; no emoji or arrows (both design systems' voice rules).

**Blocked by:** 06 (Feature catalogue in three views (by job, by the five areas, by team size), every entry checked against the manuals and the code), 07 (Savings and productivity estimates and the calculator's ratios, computed from recorded data, each labelled with its basis)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] copy.md covers every section of the long page and tells all four stories, each in its own section
- [ ] Each claim has the manual link that proves it
- [ ] The approval decision is on the Decisions page with copy.md linked
- [ ] `bun run check` passes

## Try it

1. Open .scratch/site-redo/copy.md and read it top to bottom as a visitor
2. Open the Decisions page and find the copy approval with the draft linked

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T3.TG1 | Draft the copy with a manual link per claim | PC · Antigravity · Gemini Neon |
| P24.SS2.SH1.T3.TG2 | Fact check every claim against the manuals and the code | PC · Claude Code · Sonnet |
