# 07: Agent templates: the First Mate picks a template for every Task, with a backfill

**Plan Task:** P23.SS1.SH1.T7

**Harness and model:** claude-code, sonnet

**Blocked by:** 02 (Agent templates: write the starter library of 15 templates), plan P23.SS1.SH1.T2; 05 (Agent templates: dispatch --agent, the Task agent field, the brief block and the refusals), plan P23.SS1.SH1.T5

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

fleetctl plan add suggests a template from the Task's title, description and skills (a word match against each template's role and skills; builder when nothing matches) and records it, and the First Mate confirms or changes it with plan set --agent. A one-time fleetctl plan backfill-agents [--dry-run] sets agent on every open Task of every plan, printing each choice. Add the rule to the supervisor contract (docs/supervisor-contract.md, then bun run generate:contract). Once the backfill has run, dispatch refuses a Task with no template instead of using builder.

## Acceptance

- [x] plan add without --agent records a suggested template and prints it
- [x] backfill-agents --dry-run lists a template for every open Task and changes nothing
- [x] the supervisor contract states the rule and fleetctl lint agents passes
- [ ] `bun run check` passes

## Try it

1. Run fleetctl plan add --level task --title "Add a Postgres index for the lobby query" --parent <sprint>: it prints agent database.
2. Run fleetctl plan backfill-agents --dry-run: every open Task gets one template.
