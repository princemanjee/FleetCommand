# 29: The supervisor accepts and merges checked work

**What to build:** The supervisor (the First Mate) accepts a task and merges it itself once its checks pass, and answers agents' decisions itself. The agent doing a task still can never accept its own work, and the owner can still accept or reject by hand. The supervisor contract, the agent contract and the docs say so. Pull-request merges and Ship landings stay as they are. The owner's decision of 2026-11-24, replacing Q4 and Q11 of the spec for task acceptance.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] `fleetctl task accept` works from the supervisor's terminal and still refuses from an agent's isolated copy and an agent's terminal
- [x] Its messages and help say only the owner or the supervisor accepts work
- [x] The supervisor contract tells the supervisor to check, accept, merge, mark done and clean up a finished task, or send the agent the problem, and to answer agents' decisions itself except for the owner's kinds of decision
- [x] The agent contract, the operator guide and the spec say the same

## Try it (the owner runs these)

1. From the supervisor's terminal, accept a scratch task: it is accepted.
2. From an agent's isolated copy, try to accept: it refuses, saying only the owner or the supervisor accepts work.
3. Read the supervisor contract (`docs/supervisor-contract.md`), section 4: it says how the supervisor checks, accepts and merges a finished task.

## Comments

- 2026-11-24, ready for the owner's review. The supervisor's terminal could already accept (only agent roles were refused); a new test proves it with the role `first-mate`, and the agent-terminal and isolated-copy refusals stay, now saying "only the owner or the supervisor accepts work". The supervisor contract's second prime directive is now "Merge only work you have checked and accepted"; pull-request merges and Ship landings still wait for the owner's word there. `ship merge` was added to the command list the contract lint knows, since the contract now names it.
- Checks: tests before the inbox file 611 pass, the inbox file 18 pass, the rest 724 pass and 2 fail; the 2 (install ui and LCARS frame against the real herdr-app) fail the same way on main a5082f8. Lint, format, typecheck, secrets check and `generate:contract --check` pass; `fleetctl dev gate 1` 16 of 16.
- Try-it: steps 1 and 2 were run through the command with a stand-in terminal role, not from a real First Mate or agent terminal; step 3 read back.
