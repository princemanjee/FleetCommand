# 29: The supervisor accepts and merges checked work

**What to build:** The supervisor (the First Mate) accepts a task and merges it itself once its checks pass, and answers agents' decisions itself. The agent doing a task still can never accept its own work, and the owner can still accept or reject by hand. The supervisor contract, the agent contract and the docs say so. Pull-request merges and Ship landings stay as they are. The owner's decision of 2026-11-24, replacing Q4 and Q11 of the spec for task acceptance.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `fleetctl task accept` works from the supervisor's terminal and still refuses from an agent's isolated copy and an agent's terminal
- [ ] Its messages and help say only the owner or the supervisor accepts work
- [ ] The supervisor contract tells the supervisor to check, accept, merge, mark done and clean up a finished task, or send the agent the problem, and to answer agents' decisions itself except for the owner's kinds of decision
- [ ] The agent contract, the operator guide and the spec say the same

## Try it (the owner runs these)

1. From the supervisor's terminal, accept a scratch task: it is accepted.
2. From an agent's isolated copy, try to accept: it refuses, saying only the owner or the supervisor accepts work.
3. Read the supervisor contract (`docs/supervisor-contract.md`), section 4: it says how the supervisor checks, accepts and merges a finished task.

## Comments
