# 09: Accept a task in your own words

**What to build:** The owner can accept a task with a command that records his words and the time on the task. Showing the task shows the acceptance. The command refuses to run from inside an agent's isolated copy.

**Blocked by:** None (can start immediately)

**Status:** ready for the owner (built and checked 2026-11-24, not yet accepted)

- [ ] Accepting records the owner's words and the time on the task
- [ ] Showing the task shows them
- [ ] Run from inside an isolated copy, the command refuses and says why
- [ ] Covered by the end-to-end check

## Try it (the owner runs these)

1. Accept a scratch task with the words "looks right".
2. Show the task: your words and the time are on it.
3. From inside an agent's isolated copy, try to accept: it refuses.

## Comments

- 2026-11-24, built in the owner's absence on his instruction "run 25, 26, 09, 10, 13 without me"; waits on his acceptance.
- Design chosen by the supervisor, open to the owner's change: `fleetctl task accept <id> <your words>`. The words and the time go on the task as `accepted` and `task show` prints `accepted: <time> "<words>"`; accepting again replaces them; no words is refused. From inside an agent's isolated copy (a linked worktree) it refuses: "this is an agent's isolated copy (...), and only the owner accepts work; run it from the repository itself". Accepting does not change the task's status (ticket 10 makes done need it; ticket 14 makes merged-and-accepted done).
- Checks: three new tests; the end-to-end slice check has an accept step (refused from the berth, recorded from the repo; 16 steps). Full suite 1,364 pass, 0 fail.
- Try-it run by the supervisor in the scratch repo: `task accept P1.SS1.SH1.T3 "messages and merge look right"` printed the acceptance and `task show` listed it with the time; from an isolated copy of the same task it refused with the message above and changed nothing.
