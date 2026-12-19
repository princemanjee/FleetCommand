# 13: Accept the whole site on the Mac and the PC, then hold the publish decision for the owner

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The existing pages and acceptance. **Sprint:** Existing pages and acceptance.

**Plan Task:** P24.SS3.SH1.T3

**What to build:** Run bun run check, then bun run pages:publish -- --dry-run on the Mac. View every changed page in Chrome on the Mac and the PC at 1440 and 390 px, in each light setting in use, with reduced motion on and off, keyboard only, and AA in Prism. Record what was viewed, the check output and screenshots in .scratch/site-redo/proof-acceptance.md. Then hold the docs update decision for the owner with the dry run's commit; nothing is pushed to gh-pages from this Task.

**Blocked by:** 09 (Build the home page: sections, demos, numbers and call to action on the new layout), 10 (Move the docs site into the /docs/ subfolder with a Docs link in the main menu and redirects from old addresses), 12 (About and Creator pages in the home page's style (the hybrid of Hyperreal 3D and Terminal))

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] bun run check passes
- [ ] The dry run reports 0 problems in the built-site link check
- [ ] proof-acceptance.md shows every page at both widths on both machines
- [ ] Home, About and Creator are in the hybrid style; the docs and manuals are in LCARS with search and the Mac/PC filter working (D11)
- [ ] The publish decision is on the Decisions page
- [ ] `bun run check` passes

## Try it

1. Open .scratch/site-redo/proof-acceptance.md and look at every screenshot
2. On the Mac run: bun run pages:publish -- --dry-run yourself and read 0 problems
3. Answer the publish decision on the Decisions page when you are happy

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS3.SH1.T3.TG1 | Check and dry run on the Mac | Mac · Claude Code · Haiku |
| P24.SS3.SH1.T3.TG2 | Chrome walk-through on the Mac and the PC with screenshots | Mac · Claude Code · Sonnet |
