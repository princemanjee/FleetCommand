# 27: recover gives the right next step after a restart

**What to build:** After a restart, when a task that stopped responding has commits not yet on main, `fleetctl recover` says to review and merge them first, not to clean up; cleanup is suggested only when nothing would be lost. Found in ticket 02, step 5.

**Blocked by:** 26

**Status:** ready-for-agent

- [ ] A lost task with unmerged commits gets review-and-merge advice naming the commands
- [ ] A lost task with nothing unmerged gets cleanup advice
- [ ] Following the advice never ends in a refusal

## Try it (the owner runs these)

1. Start an agent on a scratch task, let it commit, close and reopen Herdr, and run `fleetctl recover`: it says to review and merge first.

## Comments
