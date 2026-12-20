# 03: Home page layout and theme in the chosen design systems, hue and light setting

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T1

**What to build:** A new _layouts/home.html (with its includes) that draws the page as the owner chose: 'A: Hyperreal is the stage, Terminal is the screen' (D1), at hue '263, blue (both systems' default)' (D2), with Hyperreal opening in 'Hybrid (dusk)' (D3; Terminal parts always dark), with the Prism control panel on every page (owner, D12: 'Yes, on every page'). Static HTML with the systems' classes, readable without JavaScript; one Prism panel per page; the guest system's tokens computed from the same Prism state (spec). Sections are empty placeholders here; the home page Task fills them. The main menu carries Product, Features, Savings, Docs (/docs/), GitHub and the main call to action (spec, Page sections).

**Blocked by:** 01 (Copy the Hyperreal 3D and Terminal design systems into the site by a rerunnable script)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] The layout matches the option A mockup (combine-a-stage.png) in structure
- [ ] The page opens at hue 263 with Hyperreal in Hybrid (dusk) and Terminal windows dark
- [ ] With JavaScript off the page still shows every section's text
- [ ] Changing the hue in Prism recolours both systems' parts together
- [ ] AA contrast holds in Hybrid (dusk) and in any light setting a visitor picks in Prism (Prism's AA check)
- [ ] The Prism control panel is on the page, one per page (D12)
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun run pages:publish -- --dry-run, then open .fleet/pages/site/index.html in Chrome
2. Compare it with .scratch/site-redo/mockups/img/combine-a-stage.png and mode-hybrid.png
3. Open the Prism panel, move the hue, and see every part recolour

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T1.TG1 | home.html layout, includes and theme wiring | PC · Claude Code · Opus |
| P24.SS2.SH1.T1.TG2 | Chrome check at 1440 and 390 px wide, in Hybrid (dusk) and each light setting Prism offers | PC · Claude Code · Haiku |
