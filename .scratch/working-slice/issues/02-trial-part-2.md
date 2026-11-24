# 02: Trial part 2: message, review, merge, clean up, restart

**What to build:** The owner tries the second half of the slice by hand on the agent started in ticket 01. The result is a written list of what worked and what broke, added under Comments. Nothing is fixed in this ticket.

**Blocked by:** 01

**Status:** ready-for-human

- [ ] Every step below was tried and its result recorded as worked or broke, with what was seen

## Try it (the owner runs these)

1. Send the agent a message with `fleetctl inbox send <task> <text>`; the agent acts on it.
2. When the agent says it is finished, look at its branch: its commits and its changes against main.
3. Merge the branch on main.
4. Clean up with `fleetctl teardown <task>`: the agent's terminal and isolated copy are gone and its branch is kept. Run it again: it changes nothing.
5. Start a second agent, close and reopen Herdr, then run `fleetctl recover`: it names the task as running, stopped responding or left over.

## Comments
