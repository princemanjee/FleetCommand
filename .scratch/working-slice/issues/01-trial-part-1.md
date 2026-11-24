# 01: Trial part 1: register, add a task, start an agent, see its state

**What to build:** The owner tries the first half of the slice by hand on the current build, on this PC, in a scratch repo made for the trial (never one of his real repos). The result is a written list of what worked and what broke, in his words, added to this file under Comments. Nothing is fixed in this ticket.

**Blocked by:** None (can start immediately)

**Status:** ready-for-human

- [ ] Every step below was tried and its result recorded as worked or broke, with what was seen
- [ ] The scratch repo's own working tree was left unchanged by FleetCommand

## Try it (the owner runs these)

1. In a new PowerShell window, `fleetctl --version` prints a version.
2. Make an empty scratch repo with one commit, then register it with `fleetctl commission <folder>`. Run it a second time: it should change nothing.
3. Start a plan and add one small task in plain words, for example "add a line to the readme".
4. Start one agent on that task with `fleetctl dispatch <task>`. A terminal for it should appear in Herdr.
5. `fleetctl agent ls` shows the agent and whether it is working, waiting on you or finished.

## Comments
