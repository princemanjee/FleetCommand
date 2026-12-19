# 10: Write the chosen built-in skills and ship them with fleetctl

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Built-in skills (review #31). **Sprint:** Built-in skills.

**Plan Task:** P20.SS4.SH1.T1

**What to build:** The skills chosen in D7 written fresh for FleetCommand under skills/<name>/SKILL.md (recommended: decisions, adr-verbatim, risky-changes, create-loop for fleetctl loop, setup-help, file-tree, self-archive as report done plus sleep). No cloudroom names. skillsLibraryDirs searches the built-in folder last, so the owner's library wins. fleetctl install copies them with the binary. fleetctl lint skills passes.

**Priority:** urgent

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] fleetctl lint skills skills/ passes for every built-in
- [ ] A Task with --skills decisions dispatched gets the built-in copied into its Berth
- [ ] With a decisions skill in the owner's library, dispatch copies his, not the built-in
- [ ] `bun run check` passes

## Try it

1. fleetctl plan set <test task> --skills decisions then dispatch it and look in its Berth's .claude/skills/decisions
2. fleetctl lint skills skills/

## Migration

- Moves: nothing; the built-in folder is added as the last library place.
- Kept: the Task skills field, agent cards' skills, the missing_skill refusal, per-class skill folders, and ahoy, bearings and stow.
- Retired: nothing. Old records: none; Tasks naming a skill in the owner's library keep his copy.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS4.SH1.T1.TG1 | Write decisions, adr-verbatim, risky-changes, create-loop, setup-help, file-tree and self-archive (D7: options 1-3), rewritten with FleetCommand paths and no cloudroom names; lint clean | Mac · Claude Code · Sonnet |
| P20.SS4.SH1.T1.TG2 | skillsLibraryDirs searches the built-in folder last; install copies it; tests for the clash order | Mac · Claude Code · Sonnet |
| P20.SS4.SH1.T1.TG3 | Docs: the built-in skills and how to name them on a Task or agent card | Mac · Claude Code · Haiku |
