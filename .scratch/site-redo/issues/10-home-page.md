# 10: Build the home page: sections, demos, numbers and call to action on the new layout

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T5

**What to build:** Rewrite index.md on _layouts/home.html with the approved copy, the demo material (the replayed terminal session, the FleetView video and the interactive sample fleet, D8), the four stories each in its own section (D4), the feature catalogue (_data/features.yml) in three tabs, by job, by the five areas and by team size (owner, D14: 'ALl the above, use tabs to seperate the views'), the savings estimates (_data/savings.yml, tokens, hours and percentages with no dollar totals, each with its Estimate label and basis line), a savings calculator the visitor fills in (team size and agent hours) that applies the ratios measured on the owner's fleet from _data/savings.yml and shows each ratio's basis (owner, D15), the counts-only numbers (D13) and the installers already served from the site. The tabs and the calculator work by keyboard, and without JavaScript all three feature views show and the calculator's ratios show as a table. Keep the site's tag include. Every section links to its manual. Starts only once the owner has approved the copy.

**Blocked by:** 02 (Site check: check every link and asset in the built site before any publish), 03 (Home page layout and theme in the chosen design systems, hue and light setting), 04 (Demo material: the replayed terminal session and the recorded FleetView video, both from one real run), 05 (Interactive sample fleet: a clickable plan and agent map with sample data in the browser), 06 (Feature catalogue in three views (by job, by the five areas, by team size), every entry checked against the manuals and the code), 07 (Savings and productivity estimates and the calculator's ratios, computed from recorded data, each labelled with its basis), 08 (Home page words drafted from the chosen story, wording, sections and call to action, for the owner's approval), 09 (Fleet numbers at publish: counts only, no money, from the owner's fleet for the home page)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] Every section the owner chose is on the page with the approved words
- [ ] Every savings figure on the page shows the word Estimate and its basis line
- [ ] The feature section has three tabs (by job, by area, by team size), each listing its features; with JavaScript off all three views show
- [ ] The calculator takes team size and agent hours, shows results in tokens, hours and percentages with no dollars, and names the basis of every ratio it applies
- [ ] The built-site link check passes
- [ ] Keyboard only: every link and control reachable with visible focus
- [ ] At 390 px wide nothing overflows sideways
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun run pages:publish -- --dry-run and read 0 problems
2. Open .fleet/pages/site/index.html in Chrome at full width and at a phone width (390 px)
3. Tab through the page with the keyboard only
4. Click the main call to action and the install line's copy button
5. Switch the feature tabs, then fill in the savings calculator and read each result's basis
6. Watch the replayed run, play the FleetView video, and click through the sample fleet on the page

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T5.TG1 | index.md and section includes on the new layout | PC · Claude Code · Sonnet |
| P24.SS2.SH1.T5.TG2 | Feature tabs and the savings calculator seeded from savings.yml | PC · Claude Code · Sonnet |
| P24.SS2.SH1.T5.TG3 | Chrome check: widths, keyboard, reduced motion, no-script | PC · Claude Code · Haiku |
