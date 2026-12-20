# 11: Move the docs site into the /docs/ subfolder with a Docs link in the main menu and redirects from old addresses

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The existing pages and acceptance. **Sprint:** Existing pages and acceptance.

**Plan Task:** P24.SS3.SH1.T4

**What to build:** Owner, 19 Dec 02:28: 'move the docs site to a subfolder with a link from the main menu'. Everything documentation (the Docs Library, the manuals site, decisions, ADRs, glossary, guides) lives under /docs/ with its own navigation and a link back to the home page; the site root keeps only the marketing pages. The marketing main menu gets a Docs link to /docs/. Every address that changes gets a redirect page (jekyll-redirect-from is a GitHub Pages plugin; add it to _config.yml and to scripts/pages-site.ts's plugin check). The installers stay at the root. pages-site.ts, check-links.ts and their tests learn the new layout.

**Blocked by:** 02 (Site check: check every link and asset in the built site before any publish)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] Every page that moved is reachable at its old address through a redirect
- [ ] The installers are still served at /install.sh, /install.ps1 and /install.cmd
- [ ] The main menu's Docs link opens /docs/, and the docs navigation links back to the home page
- [ ] The docs and manuals stay in LCARS (owner, D11), and the manuals' search and Mac/PC filter work at their new address
- [ ] The built-site link check passes
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun run pages:publish -- --dry-run and read 0 problems
2. Open .fleet/pages/site/index.html, click Docs in the main menu, and land on the Docs Library
3. Open an old address from the live site's menu (for example the glossary's) in the built site and see it redirect
4. Open .fleet/pages/site/install.sh and see the installer
5. In the built manuals under /docs/, search for 'commission' and switch the Mac and PC filter

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS3.SH1.T4.TG1 | Move, redirects, menu link and check updates | PC · Claude Code · Sonnet |
| P24.SS3.SH1.T4.TG2 | Old-address sweep against the live site's links | PC · Claude Code · Haiku |
