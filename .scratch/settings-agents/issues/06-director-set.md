# 06: Agent limits: fleetctl director set writes the [director] table in place

**Plan Task:** P27.SS2.SH1.T3

**Feature:** Agent limits per machine

**Agent template:** back-end (claude-code, sonnet)

**Blocked by:** 04 (Agent limits: per-model caps, local_allowed and the main computer in the charter, kept by the Director), plan P27.SS2.SH1.T1

**Owner decisions:** None

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Add fleetctl director set (cap <class|class.model> <n>; machine <name> --min-cloud/--max-cloud/--min-local/--max-local/--min-free-gb/--local-allowed/--degraded <why>|--not-degraded; order <name,name,...>; primary <name>) and fleetctl director show --json. It edits the charter's [director] table in place, keeping every comment, blank line and key order outside the changed value, runs the charter check on the result and refuses to write one that fails. This is the only write path FleetView uses (spec section 7, E1). Overrides from F2.T2 go through the same writer.

## Acceptance

- [ ] setting one value changes exactly that line of ops.toml (a git diff shows one line)
- [ ] a value the charter check refuses is not written, and the file is unchanged
- [ ] director show --json gives every cap, machine limit, override and the primary machine
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/director-set.test.ts
2. In a temp copy of examples/ops.toml: fleetctl director set machine rog --max-cloud 2; git diff shows one line
3. fleetctl director set cap claude-code.opus 99; refused (above the class cap), file unchanged
