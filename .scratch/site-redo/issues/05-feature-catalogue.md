# 05: Feature catalogue in three views (by job, by the five areas, by team size), every entry checked against the manuals and the code

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**Plan Task:** P24.SS2.SH1.T6

**What to build:** Owner, D14: 'ALl the above, use tabs to seperate the views'. Write _data/features.yml: one entry per FleetCommand capability as it is today (feature, one plain line, the jobs it helps, which of the five areas it belongs to, the team sizes it suits, the manual section that shows it), starting from the draft table in the spec's 'Features by job function'. The one file feeds the three views the home page shows as tabs: by job (developers, DevOps, QA and bug triage, leads and project managers, finance and cost owners, executives), by the five areas (coding, devops, bug tracking, agents, orchestration) with role tags on each feature, and by team size (solo developer, small team, organisation). Each job group gets an opening line on the guidance that job used to give by hand and who handles it now (spec, Human-in-the-loop language); each area and team size gets one line too. A test in bun run check fails when an entry's manual link does not resolve or an entry has no job, no area or no team size. Anything not shipped is removed, never promised.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] Every entry has its jobs, its area and its team sizes, so each of the three views lists it
- [ ] Every job group, area and team size has its opening line
- [ ] Every entry's manual link resolves, and an entry with no job, area or team size fails (test in bun run check)
- [ ] A fact-check note lists, per entry, the manual section or source file that proves it
- [ ] `bun run check` passes

## Try it

1. Open _data/features.yml and read one job group, one area and one team size as that reader would
2. Run bun test test/site-features.test.ts and see it pass
3. Pick three entries and open their manual links

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P24.SS2.SH1.T6.TG1 | Catalogue from the manuals with job, area and team-size tags and group openings | PC · Antigravity · Gemini Neon |
| P24.SS2.SH1.T6.TG2 | Link test and fact check against the code | PC · Claude Code · Sonnet |
