# 14: Agent builder: fleetctl agent template draft, a template drafted from a sentence

**Plan Task:** P27.SS4.SH1.T4

**Feature:** Agent builder

**Agent template:** back-end (claude-code, opus)

**Blocked by:** 12 (Agent builder: fleetctl agent template new from a template and kits), plan P27.SS4.SH1.T2

**Owner decisions:** D5 answered: "ALl the above.  Make options that allow users to cre3ate agents using various methods in a flexible way."

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

The owner's D5 ("ALl the above") includes the describe-the-job way. Add fleetctl agent template draft "<the job in words>" [--from <slug>] [--json]: one short call to a cheap model (claude-code, haiku, effort low, no tools, no MCP; the First Mate's route) with the job, the list of templates, kits, skills (names and one-line descriptions), tools and known MCP servers, asking for a template as JSON. The answer is checked with the same code as fleetctl agent template new --dry-run; names it invents that do not exist are dropped and listed. It never saves; it prints the draft and its check for the user to adjust and save. The call's tokens are recorded like any other run.

## Acceptance

- [ ] a draft names only templates, kits, skills, tools and MCP servers that exist; anything else is dropped and listed
- [ ] a draft never writes a template file
- [ ] with the model unreachable it says so plainly and exits 1
- [ ] the call runs on haiku at low effort with no tools and no MCP servers (shown in --json)
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/agent-template-draft.test.ts (the model call is faked there)
2. fleetctl agent template draft "reviews Godot netcode for desync and proves it in a two-client run"; read the draft and its check
3. fleetctl agent template new from that draft with --dry-run; the same check passes
