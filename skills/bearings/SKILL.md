---
name: bearings
description: Show the Fleet Admiral the current bearings of one project or the whole fleet - decisions waiting, work in flight, queued work and recent results. Use when asked for status, what is waiting, or what is next.
---

# Bearings

Answer "where do things stand" from `fleetctl bearings --json`, narrowed when the Fleet Admiral names a project.

1. Resolve the spacedock as intake does: `fleetctl spacedock ls` against the request. For one project run `fleetctl bearings --json --root <path>`; otherwise run `fleetctl bearings --json` for every registered spacedock.
2. Read the document by its schema (`fleetctl bearings --schema`):
   - `decisions[].holds[]`: `prompt`, `options`, `recommendation`, `reasons`, `state` (`open` or `deferred` with `until`) and `gates`, the work the decision holds up.
   - `work[]`: `inFlight`, `queued` and `recent` tasks, each with its id, title, status, priority, Ship and `after` dependencies.
3. For where each piece of work is, run `fleetctl status` (or `fleetctl status --root <path>`) once: each Task's last report and age, its open decisions, blockers and waits, the last order sent, and what was decided and finished in the last day. Answer from it; do not open berths, terminals or branches to build a status answer. `fleetctl status --task <id>` is one Task's reports and orders in order.
4. Say it in the Fleet Admiral's nouns, decisions first, each with the evidence, the options and your recommendation. Group the rest by project and say plainly what is blocked and on what.
5. Check live state with `fleetctl agent ls` before raising an old decision again.

This skill only reads. To answer or put off a decision use the stow skill.
