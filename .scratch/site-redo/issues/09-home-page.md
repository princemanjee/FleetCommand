# 09: Build the home page: sections, demos, numbers and call to action on the new layout

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T5

**What to build:** Rewrite index.md on _layouts/home.html with the approved copy, the demo material, the feature catalogue (_data/features.yml, grouped as D14 chose), the savings estimates (_data/savings.yml, each with its Estimate label and basis line), the numbers (if any) and the installers already served from the site. Keep the site's tag include. Every section links to its manual. Starts only once the owner has approved the copy.

**Blocked by:** 02 (Site check: check every link and asset in the built site before any publish), 03 (Home page layout and theme in the chosen design systems, hue and light setting), 04 (Demo material: the replayed run recorded from a real session, and the screenshots chosen), 05 (Feature catalogue grouped by job function, every entry checked against the manuals and the code), 06 (Savings and productivity estimates computed from recorded data, each labelled with its basis), 07 (Home page words drafted from the chosen story, wording, sections and call to action, for the owner's approval), 08 (Fleet numbers at publish: counts from the owner's fleet for the home page)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] Every section the owner chose is on the page with the approved words
- [ ] Every savings figure on the page shows the word Estimate and its basis line
- [ ] The built-site link check passes
- [ ] Keyboard only: every link and control reachable with visible focus
- [ ] At 390 px wide nothing overflows sideways
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun run pages:publish -- --dry-run and read 0 problems
2. Open .fleet/pages/site/index.html in Chrome at full width and at a phone width (390 px)
3. Tab through the page with the keyboard only
4. Click the main call to action and the install line's copy button

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T5.TG1 | index.md and section includes on the new layout | PC · Claude Code · Sonnet |
| P24.SS2.SH1.T5.TG2 | Chrome check: widths, keyboard, reduced motion, no-script | PC · Claude Code · Haiku |
