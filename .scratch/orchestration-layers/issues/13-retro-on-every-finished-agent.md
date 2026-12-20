# 13: A retro runs on every finished agent before its work is accepted

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 09 (the retro reads the proof)

**Status:** needs-triage (built on D6's added words; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 7

## What to build

When an agent at any level reports `done`, or is closed after `failed`, the watcher starts a retro: one short call on the cheapest route in the `retro` Lieutenant template (Haiku, low effort, read-only tools, no MCP servers). It reads the item's reports, held decisions, rejections, proof file and diff from main. It writes `.fleet/retros/<item>.md`, committed on the item's branch, with sections "What went wrong", "Why", "Fix" and "Defects". Each fix is tagged `lesson`, `template` or `task`. `fleetctl task accept` refuses while the retro is missing, or while it lists a defect that has neither a fix commit nor a follow-up Task id. A `lesson` fix is proposed through the lesson scan's Decisions-page choice. A `template` fix is saved as a project `trial` template (ticket 10). A `task` fix opens a Task under the same Ship. Add `fleetctl retro run <item>` and `fleetctl retro show <item>`.

## Acceptance

- [ ] a Commander's `done` starts exactly one retro, and `.fleet/retros/<task>.md` exists on its branch
- [ ] `task accept` is refused while the retro is missing, naming `fleetctl retro run`
- [ ] a retro listing a defect with no fix or follow-up blocks the accept
- [ ] a `task` fix opens one follow-up Task under the same Ship
- [ ] the retro call uses no write tools and no MCP servers
- [ ] `bun run check` passes

## Try it

1. In a test Berth with a stand-in model, report `done` and run `fleetctl retro show <task>`: the four sections are there.
2. Edit the retro to list a defect and run `fleetctl task accept <task> "ok"` in the test home: it is refused, naming the defect.
3. Add a follow-up Task id under the defect and accept again: it is accepted.
