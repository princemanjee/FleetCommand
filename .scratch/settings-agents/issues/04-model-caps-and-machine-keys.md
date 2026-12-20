# 04: Agent limits: per-model caps, local_allowed and the main computer in the charter, kept by the Director

**Plan Task:** P27.SS2.SH1.T1

**Feature:** Agent limits per machine

**Agent template:** back-end (claude-code, opus)

**Blocked by:** None (can start immediately)

**Owner decisions:** None

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Add to the charter's [director] table (src/director-charter.ts): [director.model_caps] keyed "<class>.<model>" (rule pack section 8: claude-code.fable 3, opus 5, sonnet 7, haiku 9; antigravity carbon 1, neon 3, hydrogen 5), local_allowed per machine (the ROG's local agent only if authorized) and primary (the owner's main computer, whose agents go to the ROG, or to the PC when the ROG is primary; rule pack section 7). The Director (src/director.ts) keeps every one: no start past a model cap, no local agent where local_allowed is false, and the primary machine's share deferred. The charter check refuses a model cap above its class cap. Update examples/ops.toml and docs/development.md.

## Acceptance

- [ ] with opus capped at 5 and 5 Opus agents running, the Director starts the next Opus Task as no Task and says why in its log
- [ ] a machine with local_allowed = false gets no local agent
- [ ] with primary = pc, a Task that would go to the PC goes to the ROG
- [ ] a model cap above its class cap is refused by the charter check with the key named
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/director.test.ts
2. fleetctl director plan --json on the PC: each model cap is listed with how many run now, and a Task held by a model cap gives that reason
