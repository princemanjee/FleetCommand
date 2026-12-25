# Cloudroom's ideas are re-implemented on the owner's own resources, never run on its service

Status: accepted. Decided for plan Task P10.SS1.SH1.T128 on 2026-12-18. The owner's words that day: implement cloudroom's ideas in FleetCommand on his own resources (OmniRoute, Hindsight, MemPalace, his skills, his machines), never cloudroom's paid service; all 22 of them, in the review's order. Spec: `.scratch/cloudroom-integration/spec.md`.

## What was the choice

Cloudroom (`github.com/davidondrej/cloudroom`) is Apache-2.0. FleetCommand is MIT (decisions D6 to D8). Three choices were open:

- copy cloudroom's code in, which makes the repo carry two licences;
- run parts of cloudroom beside FleetCommand;
- take only the ideas.

Several of cloudroom's features also depend on its paid website: cloud sandboxes, its cron, its relay, credits, lesson counts and telemetry.

## Decision

1. **Ideas are re-implemented in FleetCommand's own code** (TypeScript on Bun, decision D1). No cloudroom process runs in the fleet.
2. **When a file does port cloudroom code**, it keeps cloudroom's Apache-2.0 header and says what was changed, and the repo's `NOTICE` gains cloudroom's notice. The commit that adds it names the file.
3. **Nothing uses cloudroom's service.** Each of its paid pieces maps to one the owner already runs:

   | Cloudroom's paid piece | What FleetCommand uses instead |
   | --- | --- |
   | sandboxes | Sectors and Berths |
   | cron | each Sector's watcher |
   | relay | Sector SSH |
   | credits and model plugins | OmniRoute routes, keys and budget shields |
   | lesson store | Hindsight and MemPalace |
   | built-in skills | the owner's skills library |
4. **The names "Cloudroom", "room-cli" and "cloudroom.dev"** never appear in FleetCommand's commands, screens or Ship Class names (Apache-2.0 grants no trademark).
5. **The scope is the review's 22 features** (its section 6), in its section 7 order with the Director first. Review items outside the 22 are planned only when the owner asks for them.
6. **Claude Code stays off OmniRoute**, as the rule pack sets. Where cloudroom runs a model for a helper (deep search, the lesson scan), FleetCommand runs Claude Haiku on the owner's own login.

## What it rules out

- Running cloudroom's core, GUI server or host daemon in the fleet.
- Any feature that needs a cloudroom account, its website or its credits.
- Copying cloudroom code without its licence header and notice.

## Consequences

- Every feature in Planets P15 to P19 is new FleetCommand code, tested in FleetCommand's own suite.
- Hindsight gets its first FleetCommand integration (the lesson store, ADR 0004).
