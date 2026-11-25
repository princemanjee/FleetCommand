# 08: Help shows the slice

**What to build:** `fleetctl --help` lists only the slice's commands, in plain words, each with one line of explanation. Every other command is listed by name under a "frozen" heading and still runs when called.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] Help lists the slice's commands first, one line each
- [x] Every other command is named under "frozen"
- [x] A frozen command still runs when called

## Try it (the owner runs these)

1. Run `fleetctl --help`. It fits on one screen and you can find how to register a repo, add a task, start an agent and clean up.
2. Run one frozen command, for example `fleetctl spend`: it still runs.

## Comments
