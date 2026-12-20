# 05: Agent limits: timed overrides of a cap or a machine limit, which end by themselves

**Plan Task:** P27.SS2.SH1.T2

**Feature:** Agent limits per machine

**Agent template:** back-end (claude-code, sonnet)

**Blocked by:** 04 (Agent limits: per-model caps, local_allowed and the main computer in the charter, kept by the Director), plan P27.SS2.SH1.T1

**Owner decisions:** None

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Add [[director.overrides]] (target: a class, a class.model or a machine's limit; value: a number or none; until: a time; why) and fleetctl director override <target> <n|none> --until <time> --why <text> | --list | --end <n>. The Director uses an override until its time, then removes it and logs that the normal value applies again (rule pack section 8, the 15 Dec example). The charter check refuses an override with no until, no why, or an until in the past.

## Acceptance

- [ ] an override of claude-code to none until a time lets the Director start past 10 until then, and not after
- [ ] an ended override is removed from the charter and the removal is in the supervisor log
- [ ] an override with no why or no until is refused
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/director-override.test.ts
2. fleetctl director override claude-code none --until "in 2 minutes" --why test --root <temp spacedock>; fleetctl director override --list shows it; after 2 minutes and a pass it is gone
