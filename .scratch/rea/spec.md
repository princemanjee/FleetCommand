# Spec: REA in FleetCommand (Assimilations)

Status: ready-for-agent

Source: the owner's decisions of 2026-11-25 in `report.md` beside this file; ADR 0001 (no refusal layer on REA tasks).

## Problem Statement

The owner wants to see a feature in someone else's program and understand how it works, down to the binary, so he can build something like it in his own projects. REA ("Reverse Engineer Anything") does that work as an MCP server for agents, but today it sits apart from FleetCommand.
- It is a raw clone on the Mac, registered with no worker and installed on neither machine.
- Nothing in the plan can say "this task is reverse-engineering".
- The map's Borg-cube sector says only "REA · Planned · coming later".

FleetCommand is meant to be a single install that brings all of the owner's tools together, and REA is not part of it yet.

## Solution

REA becomes part of the FleetCommand install on both machines, the Mac first. It is upstream's published `rea-agents` package at a fixed version.

**Install and health check**
- `fleetctl doctor` reports the REA version on each machine.
- It also lists which analysis programs that machine has. FleetCommand installs the free ones itself and only names the paid ones it lacks. It never pays for anything.

**REA tasks**
- The owner can make a **REA task**, screen name **Assimilation**: "understand how this program does this feature".
- He starts one from the map: clicking the Borg-cube sector opens "New Assimilation". It asks what to understand, which program, which machine and which project.
- The First Mate starts a worker on it, by default Claude Sonnet, on the machine that has the program.
- Only that worker gets REA's tools, and FleetCommand adds no refusals or checks on the owner's words.

**The findings report**
- The worker writes a findings report and changes no code. The report covers how the feature works, where in the program it lives, the evidence, how sure the worker is, and suggested follow-up tasks.
- The report is committed in the project and shown on the Assimilation screen.
- Follow-up tasks enter the plan only when the owner says so.

**On the map**
- Each Assimilation is a cube in the Borg sector, lit while it runs and dimmed once its report is in.

## User Stories

1. As the owner, I want REA installed by FleetCommand's own install and upgrade, so that I never set it up by hand on either machine.
2. As the owner, I want FleetCommand to install a fixed REA version, so that REA only changes when an upgrade moves it on purpose.
3. As the owner, I want an upgrade that moves the REA version to say so in plain words, so that I know when REA changed.
4. As the owner, I want REA on the Mac first and then on the PC, so that the machine with my REA clone and analysis tools works first.
5. As the owner, I want `fleetctl doctor` to show the REA version on each machine, so that I can see both machines match.
6. As the owner, I want `fleetctl doctor` to list each analysis program REA can use, and whether this machine has it, so that I know what each machine can study.
7. As the owner, I want FleetCommand to install the free analysis programs itself, so that a machine can study native programs without my help.
8. As the owner, I want FleetCommand never to buy, subscribe to or install a paid program, only to name the paid ones a machine lacks, so that nothing costs me money without my doing.
9. As the owner, I want a failed REA install to name in plain words what is missing (Node version, npm, a program), so that I can fix it myself.
10. As the owner, I want a failed REA install never to fail the rest of the FleetCommand install or upgrade, so that REA trouble cannot break my other tools.
11. As the owner, I want to see both machines' REA state from either machine, so that I do not have to go to the other one to check.
12. As the owner, I want to make a REA task from the command line with `fleetctl task add --kind rea`, so that I can start an Assimilation without the screen.
13. As the owner, I want a REA task to record which program to study, which feature to understand and which machine runs it, so that the worker has what it needs.
14. As the owner, I want a REA task to sit under the project it serves, so that its findings sit beside the work that uses them.
15. As the owner, I want a REA task that serves no project to go under a standing "REA" project, so that it still has a home.
16. As the owner, I want the "REA" project created the first time it is needed, so that I never set it up by hand.
17. As the owner, I want a worker on a REA task to get REA's tools, so that it can actually study the program.
18. As the owner, I want a worker on an ordinary task not to get REA's tools, so that ordinary workers stay lean and cheap.
19. As the owner, I want REA tasks to run on Claude Sonnet by default, so that long analysis sessions are handled reliably.
20. As the owner, I want to be able to run a small, narrow REA task on the Mac's oMLX models, so that simple jobs cost nothing.
21. As the owner, I want a REA task to run on the machine I chose, so that the worker can reach the program and the analysis tools there.
22. As the owner, I want FleetCommand to refuse to start a REA task on a machine whose REA is missing or broken, naming what is missing, so that a worker never starts without its tools.
23. As the owner, I want my words to reach the REA worker as I wrote them, with no added refusal wording, filter or confirmation step, so that Assimilations work as I asked (ADR 0001).
24. As the owner, I want a REA task that the model itself declines to be reported to me as declined, in the model's words, so that I know what happened.
25. As the owner, I want the worker to produce a findings report and change no code, so that studying a program and changing my code stay separate.
26. As the owner, I want the report to say how the feature works, where in the program it lives, the evidence and how sure the worker is, so that I can judge it.
27. As the owner, I want the report to end with suggested follow-up tasks, so that I can turn findings into work.
28. As the owner, I want follow-up tasks to enter the plan only when I say so, so that I stay in charge of what gets built.
29. As the owner, I want the report committed in the project as `.scratch/assimilations/<name>/report.md`, so that it is kept and both machines can see it.
30. As the owner, I want a REA task to count as finished only when its report exists, so that "done" means there are findings to read.
31. As the owner, I want the First Mate to check and accept a REA task as it does other work, so that REA tasks follow the same landing rules.
32. As the owner, I want to click the Borg-cube sector on the map to open "New Assimilation", so that I can start one where I see them.
33. As the owner, I want "New Assimilation" to ask what to understand, which program, which machine and which project, so that one box sets the whole task up.
34. As the owner, I want "New Assimilation" to offer only machines in my fleet and projects in my fleet, so that I cannot pick something that does not exist.
35. As the owner, I want "New Assimilation" to show a machine's REA state beside its name, so that I do not pick a machine that cannot run it.
36. As the owner, I want submitting "New Assimilation" to have the First Mate start the worker, so that I do not have to start it separately.
37. As the owner, I want each Assimilation to show as a cube in the Borg sector, so that I see my REA work on the map.
38. As the owner, I want a cube lit while its Assimilation runs and dimmed once its report is in, so that I can tell at a glance which are finished.
39. As the owner, I want the Borg sector to stop saying "Planned · coming later" once REA is installed, so that the map tells the truth.
40. As the owner, I want to open an Assimilation from its cube and see its report, so that I read the findings in FleetCommand.
41. As the owner, I want an Assimilation's screen to say which program, feature, machine and project it is for, and its state, so that I know what I am looking at.
42. As the owner, I want an Assimilation with no report yet to say so plainly, not show an empty page, so that "still working" and "broken" look different.
43. As the owner, I want the screen and `fleetctl` to agree on every Assimilation's state, so that the screen never lies.
44. As the owner, I want Assimilations on both machines to show on the map from either machine, so that I see all REA work in one place.
45. As the owner, I want to pick the cube pictures myself later, so that the look stays mine.
46. As the owner, I want REA's updates to go through FleetCommand's upgrade, not REA's own updater, so that both machines stay on the same version.

## Implementation Decisions

**REA comes with the install**
- REA is upstream's `rea-agents` npm package, pinned to one exact version recorded in FleetCommand. There is no fork and no vendored copy. Moving the pin is a deliberate FleetCommand change.
- Install and upgrade install REA's command globally at the pinned version. Agents reach it through its MCP server.
- The REA step reports and continues on failure: install and upgrade still finish, and doctor shows the fault.
- REA needs Node.js 22.19+, 24.11+ or 26+ with npm. The install checks this and names what is missing. It does not install Node itself.

**Analysis programs**
- There is one table of the outside programs REA can use, each marked free or paid, with how to detect it on macOS and on Windows.
- The free ones FleetCommand may install: Ghidra (plus the JDK it needs), Frida, JADX.
- The paid ones it only names: Hopper, IDA, JEB.
- The table is a single source of truth that both doctor and the "New Assimilation" box read.
- Installing a free program uses the machine's package manager (Homebrew on the Mac, winget on the PC).

**Doctor**
- `fleetctl doctor` gains a REA section with:
  - the pinned version and the installed version;
  - whether the MCP server answers;
  - each analysis program as present or missing, marked free or paid.
- `--json` carries the same data.
- The section also reads across the link (`--fleet <machine>`), as the other cross-fleet reads do.

**REA task**
- A plan task gains an optional `kind`, where "rea" marks a REA task.
- A REA task also records its target program, the feature to understand and the machine that runs it.
- `fleetctl task add --kind rea` takes these, and existing tasks with no kind are unchanged.
- When the chosen project is "none", the task goes into a standing "REA" project. That project is created and commissioned on first use, on the machine that runs the task.

**Starting a worker**
- Only a REA task's launch gets the REA MCP server. It is added per launch, through the worker runtime's own per-session MCP configuration, never through the machine-wide agent configuration, so ordinary workers never see it.
- The default worker runtime for a REA task is Claude Code on Sonnet. Codex on oMLX is allowed when chosen.
- Starting a worker is refused, with the missing piece named, when the chosen machine's REA is missing or broken.

**The REA brief**
- It carries the owner's words verbatim and adds no refusal, filter or caution wording (ADR 0001).
- It tells the worker to produce only the findings report, to change no code, and to end the report with suggested follow-up tasks.

**The findings report**
- The report goes in the project at `.scratch/assimilations/<name>/report.md` (the owner's decision) and is committed on the task's branch.
- A REA task can be reported finished only when that file exists.
- Its sections are: Summary, How it works, Where it lives, Evidence, Confidence, Suggested follow-up tasks.
- Follow-up tasks are not added to the plan automatically.

**Screens**
- The map's REA sector lists Assimilations from the plan data it already reads. Each one is a cube, lit while running and dimmed once done.
- The "Planned" wording goes once doctor reports REA installed on this machine.
- Clicking the sector opens "New Assimilation", which submits through the same command `fleetctl task add --kind rea` uses, and then dispatch.
- An Assimilation's screen shows its fields, its state and the report.
- The cube pictures are placeholders until the owner picks them.

**Landing**
- REA tasks land through the First Mate's normal check-and-land path. The report is what gets checked.

## Testing Decisions

- **What a good test is:** a good test drives FleetCommand from outside and checks what the owner would see. It never reaches into internals.

**Seam 1: the `fleetctl` command line**
- doctor's REA section, text and `--json`, reports the version, the MCP check and each program as present, missing, free or paid.
- A missing Node or npm is named.
- An install whose REA step fails still finishes.
- `task add --kind rea` stores the kind, program, feature and machine; with no project it lands in the REA project, which is created once.
- The launch command for a REA task includes the REA MCP server, and an ordinary task's launch does not.
- Starting a REA task on a machine whose REA is missing is refused, with the missing piece named.
- The REA brief contains the owner's words verbatim and no refusal wording.
- A REA task with no report cannot be reported finished.
- A fake `rea` program and fake analysis programs on PATH stand in for the real ones. No test needs the real REA, Ghidra or network access.

**Seam 2: the screen readout (`fleetctl screen … --json`)**
- The REA sector lists Assimilations as cubes with lit or dimmed state.
- The "Planned" wording goes once REA is installed.
- "New Assimilation" offers only fleet machines and projects.
- An Assimilation's screen shows its report, or says plainly that there is none yet.

**Prior art**
- Doctor's existing tests and the cross-fleet read tests.
- The dispatch and brief tests for launch commands.
- The screen snapshot tests used by the other FleetView screens.

**Not automated**
- The real REA studying a real program on the Mac stays a "try it" step for the owner.

## Out of Scope

- Buying, subscribing to or installing any paid program.
- Forking or changing REA itself.
- Any refusal, filter or confirmation layer on REA tasks (ADR 0001).
- Turning follow-up tasks into plan items automatically.
- Final cube pictures; the owner picks them later.
- Giving REA's tools to ordinary workers.
- Installing Node.js itself.
- Linux-only REA targets (ELF layout, recorded Linux crashes, firmware through Binwalk/Unblob), since neither machine runs Linux.

## Further Notes

- **Order:** the install, doctor and free tools come first (Mac, then PC), then the REA task and worker launch, then the screens.
- **The Mac's REA clone:** `~/Documents/GitHub/REA` is an unchanged upstream clone. It stays a separate project and is not what FleetCommand installs.
- **REA's own updater:** REA changes quickly and its own `rea update` would let the machines drift apart, so FleetCommand's upgrade owns the REA version.
