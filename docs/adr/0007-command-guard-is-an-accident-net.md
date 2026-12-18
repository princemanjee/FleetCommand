# The command guard is an accident net installed in every Berth, not a sandbox

Status: accepted. Decided for plan Task P10.SS1.SH1.T128 on 2026-12-18, from review item #7 of the cloudroom review. Spec: `.scratch/cloudroom-integration/spec.md`.

## What was the choice

Commanders run without permission prompts. FleetCommand already has an optional Berth sandbox (decisions D25, D26, D28), but it is off by default and differs on each operating system. Cloudroom gives its agent programs a small regex hook that refuses a few catastrophic commands. There were three options:

- rely on the sandbox;
- write a broad deny list;
- add a narrow guard that is always on.

## Decision

1. **Dispatch installs a command guard in every Berth.** It is a PreToolUse hook in Claude Code's Berth settings (Bash and PowerShell) and in Codex's hook config, run by one FleetCommand rules module.
2. **It blocks only catastrophic commands:**
   - wiping, formatting or writing straight to a disk;
   - deleting the root or a home folder;
   - deleting a hosted repository;
   - fork bombs.

   It has POSIX and Windows (PowerShell and cmd) rule sets. It never blocks logins or ordinary Berth work.
3. **A refusal** tells the agent not to retry or work around it and to report blocked. It is recorded as `guard.refused` and filed to MemPalace.
4. **Turning it off is an owner-only fleet setting.**
5. **It is not a sandbox.** The Berth sandbox stays the boundary for writes.

## What it rules out

- A broad deny list that slows or blocks ordinary work.
- Calling the guard a security boundary.

## Consequences

- Dispatch begins writing hook settings into Berths, which it has never done before. Berth settings files must not be committed by Commanders (see `docs/what-not-to-commit.md`).
