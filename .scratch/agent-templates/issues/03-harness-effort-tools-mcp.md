# 03: Agent templates: effort, tool allow list and MCP off for each harness

**Plan Task:** P23.SS1.SH1.T3

**Harness and model:** claude-code, opus

**Blocked by:** 01 (Agent templates: the format, the loader and fleetctl agent template list|show|check), plan P23.SS1.SH1.T1

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Give each Ship Class in src/adapters.ts the launch arguments for effort, a tool allow list and MCP off unless named (spec section 3 table). claude-code and perplexity: --effort, --tools and --allowedTools, --strict-mcp-config with --mcp-config per named server. antigravity: --effort; find out from agy 1.6 whether --settings can hold a tool allow list and an MCP list for the session only. codex: confirm the model_reasoning_effort key, --sandbox read-only for read-only templates, and a per-launch override that turns the user's MCP servers off. opencode: --variant, and an agent with tool switches and no MCP in the launch settings the route already writes. gemini and pi: report not supported in the dispatch result. Prove each harness on a real launch in a scratch berth, off the real fleet home: the agent's own tool list shows only the allowed tools and no MCP servers it was not given.

## Acceptance

- [x] a launch-argument unit test per Ship Class for effort, tools and MCP
- [x] a live proof per harness that runs on the PC (claude-code, antigravity, codex, opencode) and pi on the Mac, kept in .scratch/agent-templates/proof-03.md with the command and what the agent listed
- [x] for every flag the program does not have, the dispatch result says not supported instead of failing
- [ ] `bun run check` passes

## Try it

1. Dispatch a scratch Task with a template whose tools are Read, Grep and Glob and whose effort is low on claude-code: ask the agent which tools and MCP servers it has; it lists only Read, Grep and Glob and no MCP servers.
2. Do the same on antigravity and codex and compare with proof-03.md.
