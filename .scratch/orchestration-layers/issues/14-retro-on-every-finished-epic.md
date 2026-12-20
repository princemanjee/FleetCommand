# 14: An epic retro runs when a Planet is finished

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 13

**Status:** needs-triage (built on D6's added words; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 7

## What to build

When a Planet's last Space Station is done, the watcher wakes its Admiral to run `fleetctl retro epic <planet>`. It reads every agent retro under the Planet and groups the mistakes that happened more than once (same fix tag and the same words, using the lesson scan's matching). It writes `.fleet/retros/<planet>.md` with each repeated mistake, how many times it happened, and the fix proposed. The Admiral reports it up the chain. Fixes inside the fleet (lessons, project templates, follow-up Tasks) are made the same way as in ticket 13. Fixes to the owner's own rules (the rule pack, his library) reach him as one choice on the Decisions page, listing each proposed change. Nothing is written to his library.

## Acceptance

- [ ] finishing a Planet's last Space Station queues one wake for its Admiral
- [ ] `retro epic` counts a mistake found in three agent retros as one repeated mistake with a count of 3
- [ ] a proposed rule-pack change is held as one Decisions-page choice, not one per change
- [ ] nothing is written outside the repo
- [ ] `bun run check` passes

## Try it

1. In a test plan with three agent retros under one Planet that share a mistake, run `fleetctl retro epic <planet>`: `.fleet/retros/<planet>.md` lists it once, with count 3.
2. Run `fleetctl status`: one decision waits on the owner, listing the proposed rule changes.
