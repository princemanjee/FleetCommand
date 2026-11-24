# 04: The supervisor contract moves out of AGENTS.md

**What to build:** The First Mate's supervisor contract no longer sits in the repo's always-loaded file. It moves into a doc that the supervisor is pointed at, with every safety boundary kept word for word. Agents no longer load it.

**Blocked by:** 03

**Status:** ready-for-agent

- [ ] The always-loaded file no longer says "You are the First Mate"
- [ ] Every safety rule of the old contract is present in the new doc
- [ ] The repo's agent-contract lint passes against the new doc

## Try it (the owner runs these)

1. Start a fresh session in the repo and ask "are you the First Mate?". It says no.
2. Open the new supervisor doc and check the five prime directives are there.

## Comments
