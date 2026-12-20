# 05: Interactive sample fleet: a clickable plan and agent map with sample data in the browser

**Epic:** Site redo: a marketing home page in Hyperreal 3D and Terminal. **Feature:** The home page. **Sprint:** Home page.

**What to build:** Owner, D8: 'An interactive sample fleet'. A small in-browser demo, drawn as a Terminal screen in a Hyperreal slab (D1), where a visitor clicks through a sample plan (epic, feature, sprint, Task, work item) and an agent map of sample machines and agents, and opens a Task to see its reports, its decision and its merge. The sample data is a static JSON file in assets/demo/sample-fleet.json shaped like FleetCommand's own plan and ledger records (made from a real run's shape with every name, path and cost replaced by sample ones) and labelled 'Sample data' on screen. No network calls; keyboard reachable; without JavaScript a static picture of the sample plan with a caption shows instead.

**Blocked by:** 01 (Copy the Hyperreal 3D and Terminal design systems into the site by a rerunnable script)

**Status:** ready-for-agent

**Spec:** .scratch/site-redo/spec.md

- [ ] The sample fleet loads from assets/demo/sample-fleet.json with no network call and is labelled 'Sample data'
- [ ] A visitor can open the plan, the agent map and one Task's reports, decision and merge, by mouse and by keyboard
- [ ] No real machine name, home path, key or cost is in the sample data (test in bun run check)
- [ ] Without JavaScript the static picture and caption show
- [ ] `bun run check` passes

## Try it

1. Open assets/demo/sample-fleet.html (the test page) in Chrome and click through the plan, the agent map and a Task
2. Do the same with the keyboard only
3. Turn JavaScript off, reload, and see the static picture

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| 1 | Sample data shaped like plan and ledger records, with a privacy test | PC · Claude Code · Sonnet |
| 2 | Clickable plan, agent map and Task view in the Terminal screen | PC · Claude Code · Opus |
| 3 | Chrome check: mouse, keyboard, no-script, 390 px | PC · Claude Code · Haiku |
