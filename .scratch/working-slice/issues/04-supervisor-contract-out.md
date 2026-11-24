# 04: The supervisor contract moves out of AGENTS.md

**What to build:** The First Mate's supervisor contract no longer sits in the repo's always-loaded file. It moves into a doc that the supervisor is pointed at, with every safety boundary kept word for word. Agents no longer load it.

**Blocked by:** 03

**Status:** done (accepted by the owner, 2026-11-24 09:00)

- [x] The always-loaded file no longer says "You are the First Mate"
- [x] Every safety rule of the old contract is present in the new doc
- [x] The repo's agent-contract lint passes against the new doc

## Try it (the owner runs these)

1. Start a fresh session in the repo and ask "are you the First Mate?". It says no.
2. Open the new supervisor doc and check the five prime directives are there.

## Comments

- 2026-11-24, the owner's decisions for this ticket: D1 (a), the First Mate starts in its own folder outside any repo; D2 (i), AGENTS.md is the agent contract and CLAUDE.md imports it. After review, the First Mate's folder is first-mate/ under the fleet home (away from secrets.json), and fleetctl hq copies the contract there on every start, with the release shipping it beside the binary.
- 2026-11-24 09:00, the owner: "accepted".
