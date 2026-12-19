# 01: Services: one fleet-wide services list with a host per service, and fleetctl services list

**Plan Task:** P27.SS1.SH1.T1

**Feature:** Which machine hosts which service

**Agent template:** back-end (claude-code, sonnet)

**Blocked by:** None (can start immediately)

**Owner decisions:** None

**Status:** ready-for-agent

**Spec:** .scratch/settings-agents/spec.md

## What to build

Replace the Mac-only <fleet home>/mac-services.json with a fleet-wide <fleet home>/services.json of the same shape plus host (a Sector, or every), may_run_on and locked (the rule that ties it) per service (spec section 5, feature 1). Read mac-services.json as the Mac's list until migrated, and migrate it with a one-shot fleetctl services migrate that is safe to run again (ADR 0010). Add the plan home as a row whose host is the existing plan_home_sector setting, the live store as a locked Mac row (ADR 0012, D6), the Docker services and oMLX as locked Mac rows (rule pack section 7) and the watcher as host every. Add fleetctl services list [--json]: every service, its host, whether it answers (each host's last watcher check) and its keeper. Each machine's watcher checks only the services it hosts. Add Service, Host, Movable and Locked to GLOSSARY.md.

## Acceptance

- [ ] fleetctl services list shows every service of the example file with its host, state and keeper, on the Mac and on the PC
- [ ] the plan home row's host is whatever fleetctl plan home says, with no second copy
- [ ] a services file where a locked service names a host outside may_run_on is refused with the rule named
- [ ] fleetctl services migrate run twice makes the same services.json; check, ensure and install still work from it
- [ ] the watcher on the PC does not probe the Mac's services
- [ ] `bun run check` passes

## Try it

1. In the berth: bun test test/t116-mac-services.test.ts test/services-list.test.ts
2. On the Mac: fleetctl services migrate, then fleetctl services list; see OmniRoute, the Docker services, the watcher and the plan home with a host each and up or down
3. On the PC: fleetctl services list --json; the Mac's rows carry the Mac's last check, not a probe from the PC
