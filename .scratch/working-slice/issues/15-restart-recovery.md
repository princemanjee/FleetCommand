# 15: After a restart, each task shows where it stands

**What to build:** After Herdr or the supervisor session restarts, one command names each task as running, stopped responding or left over, with what to run next for each.

**Blocked by:** 01, 02

**Status:** ready-for-agent

- [ ] Each task is named with one of the three states after a restart
- [ ] Each comes with the next command to run
- [ ] Covered by the end-to-end check with a restart of the private Herdr

## Try it (the owner runs these)

1. Start an agent, close and reopen Herdr, then run `fleetctl recover`: the task is listed with its state and what to do next.

## Comments
