# 04: The feature agent (Commodore) of a Space Station

**Plan Task:** (added when the open decisions are answered)

**Harness and model:** claude-code, sonnet

**Blocked by:** 01, 03

**Status:** needs-triage (built on D31; waits for the owner's go)

**Spec:** .scratch/orchestration-layers/spec.md, section 2

## What to build

Add `fleetctl commodore start|stop|send|ack|brief <space-station>`, modelled on `src/admiral.ts`. The terminal is `cmd-ss-<id>`, labelled `fleet.role=commodore` and `fleet.rank=commodore`, with one per Space Station. Its brief is its template plus `scopedContext` of the Space Station. Inboxes: `.fleet/ledger/inbox/com-<id>/` from its Admiral and from its Captains, and `.fleet/ledger/inbox/adm-<planet>/` going up. Change the Captain's report target from the Admiral to its Commodore (`fleetctl captain send <ship> <line> --to commodore`), and the Admiral's orders to Captains to go through the Commodore. `fleetctl topology` and FleetView's Fleet topology panel show the Commodore between the Admiral and the Captains.

## Acceptance

- [ ] a second `commodore start` on the same Space Station is refused
- [ ] a Captain's report reaches its Commodore's inbox, not the Admiral's
- [ ] the Commodore's brief names Ships and no Tasks
- [ ] `fleetctl topology` shows the Commodore level
- [ ] `bun run check` passes

## Try it

1. Against a test core, run `fleetctl commodore start <a Space Station> --headless`, then `fleetctl commodore brief <it>`: Ships by title and status, no Tasks.
2. Run `fleetctl captain send <a Ship under it> "status" --to commodore`, then `fleetctl inbox list com-<it>`: the line is there.
