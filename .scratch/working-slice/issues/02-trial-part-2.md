# 02: Trial part 2: message, review, merge, clean up, restart

**What to build:** The owner tries the second half of the slice by hand on the agent started in ticket 01. The result is a written list of what worked and what broke, added under Comments. Nothing is fixed in this ticket.

**Blocked by:** 01

**Status:** done (findings confirmed by the owner, 2026-11-24 09:28)

- [x] Every step below was tried and its result recorded as worked or broke, with what was seen

## Try it (the owner runs these)

1. Send the agent a message with `fleetctl inbox send <task> <text>`; the agent acts on it.
2. When the agent says it is finished, look at its branch: its commits and its changes against main.
3. Merge the branch on main.
4. Clean up with `fleetctl teardown <task>`: the agent's terminal and isolated copy are gone and its branch is kept. Run it again: it changes nothing.
5. Start a second agent, close and reopen Herdr, then run `fleetctl recover`: it names the task as running, stopped responding or left over.

## Comments

- 2026-11-24 09:15-09:25, run by the supervisor on the owner's "go", same setup as ticket 01. The restart step used a private Herdr, so the owner's window was never closed. Each result is pending the owner's word that it matches what he has seen.
  1. **Broke.** `fleetctl inbox send` saved the message, but the idle agent never saw it: no new commit, nothing on its screen. Nothing tells an agent a message arrived; it is the same in the current code, not only the installed copy.
  2. **Missing.** There is no review command; plain `git log` and `git diff` against `main` showed the one commit (ticket 12 covers it).
  3. **Broke.** `fleetctl ship merge <task>` refuses with "Ship ... is not launched; run fleetctl ship launch", a frozen feature, so the slice has no working merge. Merged with plain git to continue.
  4. **Worked.** `fleetctl teardown` closed the terminal, removed the isolated copy and kept the branch; a second run said "nothing to tear down". With an unmerged commit it refused and changed nothing; `--force` then worked and still kept the branch.
  5. **Worked, with wrong advice.** After a restart of the private Herdr, `fleetctl recover` named the task "lost" (stopped responding) and said to run `fleetctl teardown`; that teardown then refused because the agent's commit was not merged. The advice should say to merge (or review) first.
- 2026-11-24 09:28, the owner: "yes", the findings match what he has seen.
