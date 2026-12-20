# 04: Agent templates: a worker loads only its template's skills and the settings it needs

**Plan Task:** P23.SS1.SH1.T4

**Harness and model:** claude-code, opus

**Blocked by:** 03 (Agent templates: effort, tool allow list and MCP off for each harness), plan P23.SS1.SH1.T3

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Carry out the owner's answer to decision D-AT1 (spec section 7). If strict: claude-code and perplexity workers launch with --setting-sources project, only the template's skills in the berth, and the user settings a worker relies on passed back with --settings (no Claude co-author line, the hooks the owner keeps on every session); the same for the other harnesses as far as each allows. If light: keep user settings and plugins, only add the template's skills. Either way, prove that a worker still writes commits with no co-author line.

## Acceptance

- [ ] a strict worker's skill list holds only its template's skills (proof in .scratch/agent-templates/proof-04.md)
- [ ] a commit made by such a worker has no co-author line
- [ ] the hooks the owner keeps on every session still run in the worker
- [ ] `bun run check` passes

## Try it

1. Dispatch a scratch Task with the code-search template and ask the agent to list its skills: only the template's (none) are listed.
2. Dispatch one with the builder template, let it commit, and read the commit: no co-author line.
