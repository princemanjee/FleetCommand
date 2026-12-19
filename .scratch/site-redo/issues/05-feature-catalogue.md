# 05: Feature catalogue grouped by job function, every entry checked against the manuals and the code

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T6

**What to build:** Write _data/features.yml: one entry per FleetCommand capability as it is today (feature, one plain line, the jobs it helps, the manual section that shows it), starting from the draft table in the spec's 'Features by job function'. Each job group gets an opening line on the guidance that job used to give by hand and who handles it now (spec, Human-in-the-loop language). The grouping D14 chose is a view of this one file. A test in bun run check fails when an entry's manual link does not resolve or an entry has no job. Anything not shipped is removed, never promised.

**Blocked by:** the owner's decision P10.SS1.SH1.T159.D14

**Status:** needs-info (waits on the owner's decisions)

**Spec:** .scratch/site-redo/spec.md

- [ ] Every job group D14 chose has its entries and its opening line
- [ ] Every entry's manual link resolves (test in bun run check)
- [ ] A fact-check note lists, per entry, the manual section or source file that proves it
- [ ] `bun run check` passes

## Try it

1. Open _data/features.yml and read one job group as that person would
2. Run bun test test/site-features.test.ts and see it pass
3. Pick three entries and open their manual links

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T6.TG1 | Catalogue from the manuals with job tags and group openings | PC · Antigravity · Gemini Neon |
| P24.SS2.SH1.T6.TG2 | Link test and fact check against the code | PC · Claude Code · Sonnet |
