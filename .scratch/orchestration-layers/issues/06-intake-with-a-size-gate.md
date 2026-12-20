# 06: Intake: fleetctl ask sizes an ask into a Task or a Planet that starts with a grill

**Plan Task:** (added when D1 to D9 are answered)

**Harness and model:** claude-code, opus

**Blocked by:** 04

**Status:** needs-info (draft, waiting on decisions P10.SS1.SH1.T214.D1 to D9; on D2's recommended option)

**Spec:** .scratch/orchestration-layers/spec.md, section 3

## What to build

`fleetctl ask "<the ask>" [--project <name>] [--as task|planet]`, and FleetView's ask box, keeps the ask exactly as given. It sizes the ask with one short call on the First Mate's cheap route (no tools, no MCP servers), and the answer is `task` or `planet` with a one-line reason. `task` adds a Task to the Ad hoc Ship. `planet` adds a Planet with an "Intake" Ship holding one grill, spec and tickets Task, which uses the grill brief from `src/brief.ts` with no Scans. Its tickets become Tasks under at most 5 Space Stations, and the build Ships are held until the owner's go, as Assimilation's Build is. The ask and the reason are kept on the item.

## Acceptance

- [ ] with a stand-in sizer, "fix the typo on the About page" becomes a Task in the Ad hoc Ship
- [ ] "build a billing system with invoices and refunds" becomes a Planet with an Intake Ship and one grill Task
- [ ] `--as` overrules the sizer, and the reason says so
- [ ] the build Ships of a Planet from intake stay held until the go
- [ ] `bun run check` passes

## Try it

1. Run `fleetctl ask "build a small wiki for the team" --project <scratch project>`: a new Planet with Ship "Intake" appears in `fleetctl plan list`.
2. Run `fleetctl brief render --task <its grill Task>`: it shows the grill, spec and tickets stages.
3. Run `fleetctl ask "typo on the About page"`: a single Task appears in the Ad hoc Ship.
