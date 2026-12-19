# 01: Agent templates: the format, the loader and fleetctl agent template list|show|check

**Plan Task:** P23.SS1.SH1.T1

**Harness and model:** claude-code, sonnet

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/agent-templates/spec.md

## What to build

Add the agent template format of spec section 4 (agents/templates/<slug>.toml, required fields, per-repo overrides in <repo>/.fleet/agents/), a loader that reads the built-in copy (embedded into fleetctl by a rerunnable generate script, like the insignia) and the repo's own, and fleetctl agent template list|show|check [slug]. The check refuses everything listed in spec section 6 for templates. Allow plugin skill names (plugin:skill) and resolve them at any depth under the plugin's skills folder in the plugin cache and the synced plugin folder. fleetctl lint skills also checks templates.

## Acceptance

- [ ] fleetctl agent template check on a template missing effort prints which field is missing and exits non-zero
- [ ] a template naming a skill that does not exist is refused, with the skill and template named
- [ ] a plugin skill such as mattpocock-skills:tdd resolves on the PC
- [ ] a read_only template with Edit on its tool list is refused
- [ ] a repo template with the same slug as a built-in one wins, and list says which copy is used
- [ ] unit tests for every refusal
- [ ] `bun run check` passes

## Try it

1. Run fleetctl agent template list: it prints each template's slug, rank, harness, model and effort.
2. Copy a template into <repo>/.fleet/agents/ and delete its effort line; run fleetctl agent template check <slug>: it names the missing field and fails.
3. Change a skill to does-not-exist and check again: it names the skill and fails.
