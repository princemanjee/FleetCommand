# 09: Accept a task in your own words

**What to build:** The owner can accept a task with a command that records his words and the time on the task. Showing the task shows the acceptance. The command refuses to run from inside an agent's isolated copy.

**Blocked by:** None (can start immediately)

**Status:** done (accepted by the owner, 2026-11-24 18:33)

- [x] Accepting records the owner's words and the time on the task
- [x] Showing the task shows them
- [x] Run from inside an isolated copy, the command refuses and says why
- [x] Covered by the end-to-end check

## Try it (the owner runs these)

1. Accept a scratch task with the words "looks right".
2. Show the task: your words and the time are on it.
3. From inside an agent's isolated copy, try to accept: it refuses.

## Comments

- 2026-11-24, built in the owner's absence on his instruction "run 25, 26, 09, 10, 13 without me"; waits on his acceptance.
- Design chosen by the supervisor, open to the owner's change: `fleetctl task accept <id> <your words>`. The words and the time go on the task as `accepted` and `task show` prints `accepted: <time> "<words>"`; accepting again replaces them; no words is refused. From inside an agent's isolated copy (a linked worktree) it refuses: "this is an agent's isolated copy (...), and only the owner accepts work; run it from the repository itself". Accepting does not change the task's status (ticket 10 makes done need it; ticket 14 makes merged-and-accepted done).
- Checks: three new tests; the end-to-end slice check has an accept step (refused from the berth, recorded from the repo; 16 steps). Full suite 1,364 pass, 0 fail.
- Try-it run by the supervisor in the scratch repo: `task accept P1.SS1.SH1.T3 "messages and merge look right"` printed the acceptance and `task show` listed it with the time; from an isolated copy of the same task it refused with the message above and changed nothing.
- After review: accepting also refuses from an agent's terminal (asked of Herdr through the terminal's role label: commander, fighter or captain), and refuses when it cannot tell whether it runs in an isolated copy (for example from a folder outside git with --root), instead of guessing. Tests check the plan file is unchanged after each refusal. Known limit: an agent that runs the command from the repository itself in a terminal Herdr does not know as an agent's could still accept; ticket 10 adds that only `task accept` can write an acceptance.
- Try-it after review: accepting from the supervisor's own terminal worked; from a folder outside git with --root it refused ("cannot tell whether this is an agent's isolated copy ...") and changed nothing. The agent's-terminal refusal is covered by a test with a stand-in role, not tried with a real agent.
- Checks after review: the full suite crashed the test runner (the known Bun 1.4.2 segfault on Windows, plan task "the Windows test run crashes the test runner") at the inbox tests on 4 of 4 full runs on this branch, where the ticket 25 and 26 branches ran clean. Run in parts instead: tests before the inbox file 611 pass, the inbox file alone 18 pass (3 of 3 runs), the rest 737 pass; 1,366 pass, 0 fail in all. Whether this change makes the crash more likely is not known.
- 2026-11-24 18:33, the owner, for tickets 25, 26, 09, 10 and 13 together: "accept merge push".
