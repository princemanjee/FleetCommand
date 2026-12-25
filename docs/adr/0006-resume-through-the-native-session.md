# A lost Commander is resumed through its agent program's native session; sleep and teleport build on it

Status: accepted. Decided for plan Task P10.SS1.SH1.T128 on 2026-12-18, from review item #1 of the cloudroom review. Spec: `.scratch/cloudroom-integration/spec.md`.

## What was the choice

Today a Commander whose terminal, core or machine stops cannot come back as itself:

- `fleetctl recover` can only advise teardown and dispatch.
- The plain-code supervisor restarts it fresh, typing in the last 20 screen lines as handoff text.

Either way the owner pays again for the context, and the Commander loses what it knew. There were three ways to fix it:

- **Keep the handoff text.** Cheap, but lossy.
- **Save FleetCommand's own transcript and replay it.** This is a second history beside the program's, and it needs a replayer per program.
- **Use each agent program's own resume.** Claude Code `--resume`, Codex `resume` and OpenCode sessions keep the conversation themselves.

## Decision

1. **FleetCommand resumes through the native session.** Dispatch records the session id (`ship.session`), and Claude Code is given its id at launch. A preflight reports `ready`, `empty`, `missing` or `unavailable`. Resume relaunches the program into that session with the same labels, route and key.
2. **Handoff text stays only as the fallback** when the preflight is not `ready`, and the fallback says why.
3. **A message whose delivery is uncertain is never sent again** on resume.
4. **Sleep and teleport are built on resume, not beside it.** Sleep closes a terminal only when the preflight is ready. Teleport copies the native session to another Sector and resumes it there, rewriting its absolute paths.
5. **Order of agent programs:** Claude Code, then Codex, then OpenCode. A Ship Class without a resume entry keeps today's path.

## What it rules out

- A FleetCommand-kept transcript replayed into a fresh program.
- Sleep or teleport for a Commander whose session cannot resume.

## Consequences

- `ShipClass` gains a `resume` entry. Its options are checked against each program's current version before each Ship Class is added.
- Teleport between macOS and Windows needs path rewriting. The proofs run Mac → PC first, then the travel laptop.
