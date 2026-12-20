# 08: Intake: every ask goes through grill, spec and tickets

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, opus

**Blocked by:** 07

**Status:** needs-triage (built on D32; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 3

## What to build

Add `fleetctl ask "<the ask>" [--project <name>] [--new-planet | --under <planet>]`, and FleetView's ask box. It keeps the ask exactly as given and hands it to the Orchestrator. With `--new-planet` (a new goal) it makes a Planet. Otherwise it makes a Space Station under the project's standing Ad hoc Planet, or `--under` a named one; `fleetctl bug add` uses the Bugs Planet. Every one of these starts with an "Intake" Ship holding one grill, spec and tickets Task that uses `grillStages()` from `src/brief.ts` with no Scans. The grill's questions climb as in ticket 07. A grill with nothing open writes "no open questions" with its reasons and goes on. The tickets become Tasks of build Ships, at most 5 Space Stations per Planet, held until the owner's go.

## Acceptance

- [ ] `fleetctl ask "fix the typo on the About page"` makes a Space Station with an Intake Ship and one grill Task, not a bare Task
- [ ] `fleetctl ask "build a billing system" --new-planet` makes a Planet with an Intake Ship
- [ ] `fleetctl bug add` makes the same Intake Ship under the Bugs Planet
- [ ] the build Ships stay held until the go
- [ ] FleetView's "start an agent" (D20) goes through `fleetctl ask` too, so no path makes a build Task without an Intake Task before it
- [ ] `bun run check` passes

## Try it

1. Run `fleetctl ask "build a small wiki for the team" --new-planet --project <scratch project>`: `fleetctl plan list` shows a new Planet with Ship "Intake".
2. Run `fleetctl brief render --task <its grill Task>`: it shows the grill, spec and tickets stages.
3. Run `fleetctl ask "typo on the About page"`: a Space Station with an Intake Ship appears under the Ad hoc Planet.
