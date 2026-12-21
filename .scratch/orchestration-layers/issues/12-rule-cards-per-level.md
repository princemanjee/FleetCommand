# 12: A rule card per level, generated from the rule pack, in place of the whole pack

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 01 (the tags in the rule pack are a PRMLLMLibrary Task, opened alongside)

**Status:** needs-triage (D9: option 1, a rule card per rank)

**Spec:** .scratch/orchestration-layers/spec.md, section 9

## What to build

`scripts/rule-cards.ts` reads the rule pack (path from the fleet setting `rule_pack`), keeps each rule tagged for a level (for example `<!-- ranks: commander, fighter -->` on its bullet) and writes `agents/rule-cards/<rank>.md` for every rank of ticket 01. An unknown rank fails the script, and so does a card longer than its line budget. The cards are embedded the way templates are. The brief includes its level's card. Task agents and work item agents launch with global instructions off: `--setting-sources project` for claude-code, and the matching option for every other Ship Class or a note in ADR 0002's table that it has none. The Orchestrator keeps the full pack.

## Acceptance

- [ ] running the script twice gives byte-identical cards
- [ ] a tag naming an unknown rank fails with the line number
- [ ] a Commander's brief contains the commander card, and the launch has global instructions off
- [ ] the Orchestrator's start is unchanged
- [ ] `bun run check` passes

## Try it

1. Run `bun scripts/rule-cards.ts` against a sample pack in `test/fixtures/`: one card per level is written.
2. Run `fleetctl brief render --task <id>`: the commander card is in it, and the job-application rules are not.
