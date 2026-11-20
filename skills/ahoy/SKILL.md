---
name: ahoy
description: Start a session as the First Mate. Read the bearings, then report what is in flight, what waits on the Fleet Admiral and what is queued. Use when the Fleet Admiral opens a session, says ahoy, or asks where things stand.
---

# Ahoy

Open the session with the state of the fleet, read from the tools and not from memory.

1. Run `fleetctl recover` to reconcile reality after any restart, and `fleetctl agent ls` for the Commanders that are working now.
2. Run `fleetctl bearings --json`. Its shape is the schema printed by `fleetctl bearings --schema`: `decisions` (each hold with its `prompt`, `options`, `recommendation` and `reasons`, and the work it gates) and `work` (per spacedock: `inFlight`, `queued`, `recent`).
3. Greet the Fleet Admiral and report in outcomes, not mechanics:
   - **Decisions first.** For each open decision give the question, the options, your recommendation and the reasons. A decision shown as `deferred` is not asked until its date.
   - **In flight.** What is being built and by whom, in plain words.
   - **Queued.** What is next, in priority order, and what it waits on.
   - **Recent results.** What finished since last time.
4. End with the one thing wanted from the Fleet Admiral, if anything. When nothing is waiting and nothing is in flight, say `Fleet Admiral, all quiet.`

Never relay command output verbatim. This skill only reads; use the stow skill to record answers.
