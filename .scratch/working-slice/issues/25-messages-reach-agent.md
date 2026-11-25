# 25: Messages reach the agent

**What to build:** When the owner or supervisor sends a message with `fleetctl inbox send`, the agent learns a message has arrived even when it is idle, reads it and acts on it. Today the message is saved but nothing tells the agent. Found in ticket 02, step 1.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the owner, 2026-11-24 18:33)

- [x] After `inbox send`, an idle agent reads the message within a minute
- [x] The message is still saved first, so a restart never loses it
- [x] Covered by the end-to-end check with the stand-in agent

## Try it (the owner runs these)

1. Start an agent on a small scratch task and let it finish.
2. Send it `fleetctl inbox send <task> "Also add the line 'Second line.' and commit it"`: within a minute it adds the line and reports again.

## Comments

- 2026-11-24, built in the owner's absence on his instruction "run 25, 26, 09, 10, 13 without me" (this reverses decision Q10 for these five tickets; each waits on the owner's acceptance).
- Design chosen by the supervisor, open to the owner's change: `fleetctl inbox send` saves the message first, then types it into the running Commander of that task in that repo (never a Fighter in its isolated copy) as "Message NNNN from the supervisor: <line> (when it is handled, run: fleetctl inbox ack <task> <n>)". It is typed whether the agent is idle or working; a blocked agent is not typed into. Output says whether the agent was told, had no running agent, or could not be reached; the message is saved in every case.
- Checks: inbox tests with a stand-in Herdr (told, Fighter never told, no agent, Herdr unreachable); the end-to-end slice check now waits for the stand-in agent's turn to advance after the message. Full suite 1,352 pass, 0 fail.
- Try-it run by the supervisor with a real Claude agent (Haiku) in the scratch repo: a message sent 3 seconds after the start, while the agent was working, was acted on after its first job ("Add busy line to README"); a message sent while it was idle was acted on at once ("Add idle line to README"). Seen: the agent did not acknowledge either message afterwards, so both still list as pending.
- 2026-11-24 18:33, the owner, for tickets 25, 26, 09, 10 and 13 together: "accept merge push".
