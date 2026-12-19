# 11: Docs Library and manuals in the new look, keeping search, the term index, the Mac and PC filter and diagrams

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The existing pages and acceptance. **Sprint:** Existing pages and acceptance.

**Plan Task:** P24.SS3.SH1.T1

**What to build:** As D11 chose (closed as not needed if D11 kept the docs in LCARS or moved them to a later stage). _layouts/default.html and the manuals site template in scripts/docs-site.ts move to the system D1 gives the docs (Terminal under the recommended answers). The manuals keep client-side search, the combined term index, the Mac and PC filter and Mermaid diagrams, offline from file://.

**Blocked by:** 01 (Copy the Hyperreal 3D and Terminal design systems into the site by a rerunnable script), 02 (Site check: check every link and asset in the built site before any publish), 10 (Move the docs site into the /docs/ subfolder with a Docs link in the main menu and redirects from old addresses), the owner's decision P10.SS1.SH1.T159.D1, the owner's decision P10.SS1.SH1.T159.D11

**Status:** needs-info (waits on the owner's decisions)

**Spec:** .scratch/site-redo/spec.md

- [ ] Search, the term index, the Mac and PC filter and a Mermaid diagram all work in the built manuals
- [ ] test/docs-site.test.ts and test/pages-site.test.ts pass, updated where the markup changed
- [ ] The built-site link check passes
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun run pages:publish -- --dry-run and open .fleet/pages/site/docs/ in Chrome
2. In the manuals search for 'commission', switch the Mac and PC filter, and open a page with a diagram
3. Open docs/manuals/site/index.html from disk (bun run docs:site first) and search there too

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS3.SH1.T1.TG1 | default.html and the docs library pages | PC · Claude Code · Sonnet |
| P24.SS3.SH1.T1.TG2 | Manuals site template in docs-site.ts | PC · Claude Code · Sonnet |
