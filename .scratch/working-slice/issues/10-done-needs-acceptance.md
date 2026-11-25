# 10: Done is refused without your acceptance

**What to build:** A task cannot become done unless it carries the owner's acceptance. The refusal holds through every way a task's state can be set: the done command, setting the status, importing a plan, and anything an agent runs.

**Blocked by:** 09

**Status:** done (accepted by the owner, 2026-11-24 18:33)

- [x] Every path that can set a task to done refuses without an acceptance record, and says so in plain words
- [x] With an acceptance record, done works
- [x] Tests cover each path

## Try it (the owner runs these)

1. Try to mark a scratch task done without accepting it: it is refused and tells you to accept it first.
2. Accept it, then mark it done: it works.

## Comments

- 2026-11-24, built in the owner's absence on his instruction "run 25, 26, 09, 10, 13 without me"; waits on his acceptance.
- Design chosen by the supervisor, open to the owner's change: the rule lives in the plan store's one write path, so every command, screen and script that changes the plan gets it. A task may move to done only with the owner's acceptance (or, for a decision, an answer); only `task accept` may write or change an acceptance, so importing or editing a plan through the commands cannot forge one. Two exceptions: tasks already done in an existing plan stay done (the plans made before this rule), and a plan stored where there was none (the first import, a plan carried over from firstmate) is taken as it is. Known limit: editing plan.json by hand on disk is not prevented.
- Checks: seven new tests (task done, set --status done, add --status done, import --replace, a forged acceptance through import, done after acceptance, an old done task still editable). Eleven older tests that marked tasks done now record an acceptance first. Full suite run in parts because of the known test-runner crash: 618 + 737 + inbox file 18 = 1,373 pass, 0 fail.
- Try-it run by the supervisor in the scratch repo: `task done` and `task set --status done` on an unaccepted task were refused with "cannot be done: the owner has not accepted it; the owner accepts it with fleetctl task accept ..."; after `task accept`, `task done` worked; a plan export edited to give another task a forged acceptance and done status was refused on import ("only fleetctl task accept records the owner's acceptance") and changed nothing.
- Follow-up noted, not done: the supervisor contract still tells the First Mate to keep the plan current with `task done`; it now needs the owner's acceptance first.
- After review, three holes closed: the first-import exception now applies only where no plan file exists (an agent could otherwise remove every item and import a plan with done tasks); a decision can be marked answered only by `hold answer` (an import could otherwise bring a made-up answer that lets a task finish); reopening a done task clears its acceptance, so done needs a new one. Three more tests. Full suite in parts: 621 + 737 + inbox 18 = 1,376 pass, 0 fail. Try-it: reopening the accepted, done T1 in the scratch repo cleared its acceptance and `task done` was refused again.
- Still open, for the owner: `hold answer` and `answer` have no owner check, so an agent can answer a decision it raised; and once a task is accepted, anyone can run `task done` without a merge (ticket 14 covers merged-and-accepted becoming done).
- 2026-11-24 18:33, the owner, for tickets 25, 26, 09, 10 and 13 together: "accept merge push".
