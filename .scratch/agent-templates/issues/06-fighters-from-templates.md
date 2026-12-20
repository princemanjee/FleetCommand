# 06: Agent templates: a Commander starts Fighters from Lieutenant templates

**Plan Task:** P23.SS1.SH1.T6

**Harness and model:** claude-code, sonnet

**Blocked by:** 05 (Agent templates: dispatch --agent, the Task agent field, the brief block and the refusals), plan P23.SS1.SH1.T5

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Add fleetctl fighter launch --target <id> --agent <slug>. Only Lieutenant templates are accepted; the Fighter gets the template's harness, model, effort, skills, tools and MCP through the same launch arguments as dispatch. The Commander's brief lists the Fighter templates it may use (test-runner, code-search, data-entry and any repo ones) with one line each. The Fighter's terminal labels record the template.

## Acceptance

- [x] a Commander template given to fighter launch is refused
- [x] a test-runner Fighter launches on Haiku at low effort with only its allowed tools (live proof)
- [x] the Commander brief lists the Fighter templates
- [x] `bun run check` passes

## Try it

1. From a scratch Commander, run fleetctl fighter launch --target <id> --agent test-runner: the Fighter starts on Haiku, low effort, and can run only the test commands.
2. Run it with --agent database: refused, naming the rank.
