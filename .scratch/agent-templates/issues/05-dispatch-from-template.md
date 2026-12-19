# 05: Agent templates: dispatch --agent, the Task agent field, the brief block and the refusals

**Plan Task:** P23.SS1.SH1.T5

**Harness and model:** claude-code, sonnet

**Blocked by:** 01 (Agent templates: the format, the loader and fleetctl agent template list|show|check), plan P23.SS1.SH1.T1; 03 (Agent templates: effort, tool allow list and MCP off for each harness), plan P23.SS1.SH1.T3

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Add fleetctl dispatch <task> --agent <slug>, the Task field agent (fleetctl plan add|set --agent), and a card's template (fleetctl agent card <name> --template <slug>), in that order of precedence after --agent. Dispatch takes class, model, effort, skills, tools and MCP from the template; --class and --model override one run only within what the template allows. The brief gets a How you are built block with the six fields. Dispatch refuses everything in spec section 6 (unknown or failing template, wrong rank, read_only on a harness that cannot enforce it, wrong machine, no try-it steps), before anything is created, saying what to run. With no template it uses builder and warns until the backfill in the next ticket is done. The run's detail records the template.

## Acceptance

- [x] unit tests for each refusal and for the precedence order
- [x] the brief of a dispatched Commander shows the six fields
- [x] fleetctl plan show <task> shows the agent field; the run's detail shows the template used
- [ ] `bun run check` passes

## Try it

1. Run fleetctl dispatch <scratch task> --agent database: the brief's How you are built block shows Sonnet, medium, the database skills and tools.
2. Run fleetctl dispatch <scratch task> --agent test-runner: refused, because test-runner is a Fighter template.
3. Remove the Try it line from a scratch Task and dispatch it: refused, naming the missing steps.
