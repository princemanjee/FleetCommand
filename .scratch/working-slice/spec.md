# Spec: the working slice

Status: ready-for-agent

## Problem Statement

The owner has spent four days and a large amount of model spend on FleetCommand and still cannot use it for real work. The plan marks 146 of 148 tasks done. In use, though, the screens are empty or broken, much of what was built is not wanted yet, and agents reported work as finished that was not. Agents checked their own work, landed it with no review, and grew the plan from 85 tasks to 779 items. The owner cannot run one real repo through FleetCommand from start to finish, so it cannot replace firstmate for any work.

## Solution

Cut FleetCommand down to one working slice on the Windows PC, and prove that slice in the owner's own hands before anything else comes back. The owner registers a repo, adds a task, starts one agent on it in its own isolated copy, and watches it on one small, trustworthy screen. He can send it a message, review its branch when it reports ready for him, accept the work, merge it on his word, and clean up. Nothing is done until the owner accepts it: agents only ever report "ready for you". Everything outside the slice is frozen, not deleted, and returns one piece at a time after the slice is accepted.

## User Stories

1. As the owner, I want to register an existing repo on this PC with one command, so that FleetCommand can work in it.
2. As the owner, I want registering a repo to leave its working tree and history untouched, so that registering is safe on any repo I own.
3. As the owner, I want registering the same repo twice to change nothing, so that I never have to wonder whether it is already registered.
4. As the owner, I want to see which repos are registered, so that I know what FleetCommand can work on.
5. As the owner, I want to add a task to a repo's plan with a title and a description in my own words, so that the agent works on exactly what I asked.
6. As the owner, I want to list a repo's tasks with their state, so that I know what is waiting, running, ready for me and done.
7. As the owner, I want to start one agent on a task with one command, so that I do not have to set anything up by hand.
8. As the owner, I want each agent to work in its own isolated copy of the repo, so that my own checkout is never changed by an agent.
9. As the owner, I want starting an agent to undo its own steps when one fails, so that a failed start leaves nothing half-made behind.
10. As the owner, I want a failed start to tell me in plain words what is missing (a program, a login, a folder), so that I can fix it myself.
11. As the owner, I want the agent's instructions to say what the agent is, what the task is, what stays out of scope and how to report, so that it does not take on another role or widen the task.
12. As the owner, I want the agent to work on its own branch, so that its work never lands on main without me.
13. As the owner, I want to see whether each agent is working, waiting on me or ready for me, so that I know where my attention is needed.
14. As the owner, I want the state I see to come from the agent's live terminal and its latest report, not from an old message, so that the screen does not lie.
15. As the owner, I want one FleetView page that lists my tasks and agents and their state and nothing else, so that I can trust what I see.
16. As the owner, I want that page to show the same thing `fleetctl` says, so that the screen and the command line never disagree.
17. As the owner, I want that page to say plainly when it cannot read the state, instead of showing an empty list, so that "nothing is running" and "something is broken" look different.
18. As the owner, I want to open an agent's terminal from that page, so that I can watch it work.
19. As the owner, I want to send an agent a message by its task, so that I can steer it without typing into its terminal.
20. As the owner, I want my messages kept in a file that survives a restart, so that a restart never loses what I told the agent.
21. As the owner, I want the agent to tell me when it needs a decision, and to keep that question open until I answer, so that nothing I need to decide gets lost.
22. As the owner, I want the agent to report "ready for you" with a short summary when it thinks it is finished, so that I know when to review.
23. As the owner, I want an agent never to be able to mark its own task done, so that "done" always means I accepted it.
24. As the owner, I want to review an agent's branch (its commits and its changes against main), so that I can judge the work before it lands.
25. As the owner, I want each task to carry three to five plain "try it" steps, so that I know exactly how to check the work.
26. As the owner, I want to accept a task in my own words, and have those words recorded with the task, so that there is a record of what I accepted and when.
27. As the owner, I want to reject a task with what is wrong, and have that sent to the agent, so that it can fix it without me retyping the problem.
28. As the owner, I want the merge to refuse unless I have accepted the task, so that nothing lands on my word being guessed.
29. As the owner, I want the merge to land the branch on main the way my repo's merge rule says, so that history looks the way I want.
30. As the owner, I want the task to become done only after it is accepted and merged, so that the plan is true.
31. As the owner, I want cleanup to remove the agent's terminal and isolated copy and keep its branch, so that I lose no work.
32. As the owner, I want cleanup to refuse when the isolated copy has work that has not landed, so that nothing is thrown away by mistake.
33. As the owner, I want a second cleanup to change nothing, so that running it twice is safe.
34. As the owner, I want a restart of this session or of Herdr to show each task as running, stopped responding or left over, with what to run next, so that a restart is a non-event.
35. As the owner, I want `fleetctl --help` to list only the slice's commands, with the frozen ones named as frozen, so that I am not lost in ninety commands.
36. As the owner, I want frozen features to stay in the code untouched, so that they can come back one at a time without being rewritten.
37. As the owner, I want every check (lint, format, typecheck, tests) to run before a commit lands, so that broken code does not reach main.
38. As the owner, I want the slice's end-to-end check to run against a private Herdr and a temporary fleet home, so that tests never touch my real fleet or my window.
39. As the supervisor, I want to start, steer and clean up agents only through `fleetctl` commands, so that every action goes through the same checks.
40. As an agent, I want a short contract in the repo that says I am an agent working one task, so that I never take up the supervisor's job by mistake.
41. As an agent, I want the docs and instructions to use plain words (owner, supervisor, agent, machine, repo, isolated copy, epic, feature, sprint, task, work item), so that I do not confuse FleetCommand's ranks with firstmate's words.

## Implementation Decisions

- **Scope is the PC only.** The Mac and Linux are not part of the slice. The slice must work on Windows from PowerShell and Git Bash.
- **Keep and cut.** The existing codebase is kept. The slice is built from the commands that already exist (register, task add, start an agent, agent list, inbox send, report, merge, cleanup, recover), fixed where the owner's trial shows they do not work. Nothing outside the slice is rewritten or deleted.
- **Frozen features.** These stay in the code but are left out of the slice's help, docs and screens, are not worked on, and carry no new tests: StarFleet Command and OmniRoute, Memory Alpha, the LCARS frame and themes, Fighters, Lieutenants, Vice Admirals and Captains, local models (oMLX), spend shields, migration between machines, and every FleetView screen except the new slice page. Help groups them under a "frozen" heading. They still run if called.
- **Done needs acceptance.** The plan store gains an acceptance record on a task: the owner's words and the time. Setting a task to done is refused unless an acceptance record exists. This is enforced in the plan store itself, so no command or script can get round it. Agents report "ready for you" through the existing report states; nothing an agent runs can set done.
- **Accept and reject are owner commands.** Accept records the owner's words. Reject records what is wrong and sends it to the agent's inbox. Both refuse to run from inside an agent's isolated copy.
- **Merge refuses without acceptance.** The existing task merge path checks for the acceptance record before it merges, and lands under the repo's merge rule. A merged, accepted task is set to done.
- **Review is read-only.** The review step shows the agent's branch: its commits and its diff against main. It changes nothing.
- **"Try it" steps live in the task.** Each task's description carries three to five plain steps the owner runs to check it. The agent's instructions include them, so the agent knows how it will be judged.
- **One small FleetView page.** A new page lists tasks and agents with their state, opens an agent's terminal, and shows a plain error when `fleetctl` cannot be read. It gets every piece of data from `fleetctl`'s JSON output and keeps no state of its own. The existing FleetView screens are frozen.
- **The agent's contract.** The repo gets a short agent-facing contract and a `CLAUDE.md` that loads it, made of pointers rather than rules. The current supervisor contract moves out of the repo's always-loaded `AGENTS.md` into a doc the supervisor is pointed at. Isolated copies used for testing live outside any other repo's folder, so no agent loads a parent repo's contract.
- **Plain words.** Docs and agent-facing text use the plain words above, with the Starfleet names used only on the screens. Command verbs and `.fleet/` folder names stay as they are. Code identifiers are renamed only when the code is touched anyway.
- **Pre-commit runs the checks.** The pre-commit hook runs lint, format check and typecheck, as well as the existing secrets check. The full test suite runs before any merge.

## Testing Decisions

- **What a good test is:** it drives the slice through the commands the owner types and checks what he would see (the output, the plan's state, the repo's branches and working tree), never internal functions or file layouts. A test passes on behaviour, not on how the code is arranged.
- **Main seam: the `fleetctl` command line, end to end.** The existing `fleetctl dev gate 1` is the prior art and the base. It already runs real commands as subprocesses against a private herdr-core and a temporary fleet home, with a stand-in agent, and checks the sample repo's working tree is clean after every step. The slice extends it with: send a message and see it in the inbox; the agent reports ready for you; review shows the branch; done refused without acceptance; merge refused without acceptance; accept, merge, done; cleanup keeps the branch; a second cleanup changes nothing; recover after a restart.
- **The plan store's acceptance rule** gets its own tests at the plan-store boundary: done is refused without an acceptance record, through every path that can set state. Prior art: the existing plan-store and ship-merge tests.
- **The slice page** is tested against the existing stand-in Herdr (the herdr mod mock used by the FleetView tests). Feed it `fleetctl` JSON and check it shows the same tasks and states, and shows an error rather than an empty list when the read fails.
- **The owner's acceptance is the last check on every ticket.** Each ticket's "try it" steps are run by the owner on his own machine. A ticket is done only when he says "accepted". No agent self-check substitutes for it.
- **Tests never touch the owner's real fleet home, his Herdr window or his default herdr-core session.**

## Out of Scope

- The Mac, Linux and any second machine; commanding another fleet.
- StarFleet Command / OmniRoute and all model routing; local models (oMLX); spend tracking and spend shields.
- Memory Alpha and all memory features.
- The LCARS frame, colour themes and every existing FleetView screen except the new slice page.
- Fighters, Lieutenants, Vice Admirals, Captains and sprint-level ship launches.
- Migration of services between machines; importing firstmate homes.
- Pull requests on GitHub, and any work that runs on GitHub (GitHub is the repository only).
- Running more than one agent at once, and any automatic landing.
- Renaming code identifiers, command verbs or `.fleet/` folders.
- Deleting frozen code.

## Further Notes

- **Order of work.** The first ticket is the owner trying the slice by hand on the current build, with plain steps. What works and what breaks in that trial decides the fix tickets. Tickets are built one at a time, test-first, in one visible session, with no parallel workers. The next ticket starts only after the owner accepts the last one.
- **Decisions behind this spec** were made on 2026-11-24 in the reset interview: done means the slice above (Q1, Q7); the problems are the wrong things built and broken screens (Q2); spending stopped (Q3); only the owner says done (Q4, Q11); plain words (Q5, Q13); one small page (Q8); keep and cut (Q9); one ticket at a time (Q10); retro fixes 1 to 4 adopted (Q12).
- **2026-11-24, the supervisor accepts tasks.** The owner decided that the supervisor (the First Mate) accepts and merges a task itself once its checks pass, and answers agents' decisions itself, going to the owner only for destructive, irreversible or security-sensitive actions, credentials, spending money or something outside the task. This replaces Q4 and Q11 for task acceptance. The agent doing a task still never accepts its own work, and the owner can still accept or reject by hand. Ticket 20, the owner's final run-through of the slice, stays the owner's. Ticket 29.
- **Chosen while writing this spec, open to change:** frozen commands still run when called rather than being disabled; accept and reject are separate owner commands; the acceptance check lives in the plan store rather than in each command.
- **D18 is the destination after the slice.** The owner's decision of 2026-11-23 (one top orchestrator he talks to, a chain of command through fleets, epics and sprints, one button on every screen that reaches the orchestrator with that screen's context, and logs surfaced so status is read rather than rebuilt) is not built in this slice. On 2026-11-24 the owner chose to keep the slice small and to bring the chain of command back first among the frozen items, once ticket 20 is accepted.
- **Related work outside FleetCommand** (not tickets here): delete firstmate's home-made build scripts for FleetCommand and remove the standing-merge reading from the owner's preferences; scope the global failure-log rule to the owner-facing session; rotate the oMLX API key that was pasted into chat on 2026-11-19.
