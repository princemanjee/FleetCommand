# 02: Site check: check every link and asset in the built site before any publish

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** Foundations: the design systems copied in, and the site check. **Sprint:** Foundations.

**Plan Task:** P24.SS1.SH1.T2

**What to build:** Today pages:publish checks the source copy and runs the Jekyll build, but nothing reads the HTML Jekyll writes. Add a check over every page in .fleet/pages/site: every href and src inside the site resolves to a built file (anchors included), and no page loads from another site except links a visitor clicks. pages:publish refuses to push on any fault and prints one PROBLEM line each. bun run check gains a test of the checker on a small built-site fixture (rule 4.6).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] A fixture site with a broken src, a broken href and a missing anchor gives three PROBLEM lines
- [ ] bun run pages:publish -- --dry-run on the Mac builds today's site and reports 0 problems, or lists real ones
- [ ] A publish with a broken link pushes nothing
- [ ] `bun run check` passes

## Try it

1. On the Mac run: bun run pages:publish -- --dry-run and read its last lines: the build, then the built-site link check with its problem count
2. Break one link in a layout on a scratch branch, run the dry run again, and see it refused with a PROBLEM line naming the page and the link

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS1.SH1.T2.TG1 | Built-site link and asset checker with fixture tests | Mac · Claude Code · Sonnet |
| P24.SS1.SH1.T2.TG2 | Dry run on the Mac with Docker, results recorded | Mac · Claude Code · Haiku |
