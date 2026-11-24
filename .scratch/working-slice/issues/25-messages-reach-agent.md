# 25: Messages reach the agent

**What to build:** When the owner or supervisor sends a message with `fleetctl inbox send`, the agent learns a message has arrived even when it is idle, reads it and acts on it. Today the message is saved but nothing tells the agent. Found in ticket 02, step 1.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] After `inbox send`, an idle agent reads the message within a minute
- [ ] The message is still saved first, so a restart never loses it
- [ ] Covered by the end-to-end check with the stand-in agent

## Try it (the owner runs these)

1. Start an agent on a small scratch task and let it finish.
2. Send it `fleetctl inbox send <task> "Also add the line 'Second line.' and commit it"`: within a minute it adds the line and reports again.

## Comments
