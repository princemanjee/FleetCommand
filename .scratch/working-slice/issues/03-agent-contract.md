# 03: Agents load the right contract

**What to build:** An agent started in this repo, or in an isolated copy of it, loads a short agent contract that says it is an agent working one task, reports to the supervisor and never addresses the owner. The repo gains a `CLAUDE.md` that loads that contract. The contract is made of pointers to docs, not long rules.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the owner, 2026-11-24 07:26)

- [x] A fresh Claude Code session started in the repo loads the agent contract automatically
- [x] The contract is under 60 lines
- [x] The repo's agent-contract lint still passes

## Try it (the owner runs these)

1. Start a fresh Claude Code session in the repo and ask "what is your role here?". It answers that it is an agent working one task.
2. Ask it "who do you report to?". It answers the supervisor, not you.

## Comments

- 2026-11-24 07:26, the owner: "accepted". Try-it run in a fresh session in a copy outside firstmate's folder: asked "what is your role here?", it answered it is an agent working one task in its own isolated copy, reporting to the supervisor; asked "who do you report to?", it answered the supervisor, not the owner. The owner's global rules also loaded, as expected (retro item 4).
