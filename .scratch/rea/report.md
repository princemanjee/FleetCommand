# REA in FleetCommand: decisions from the owner, 2026-11-25

These are the owner's answers from a question-and-answer session on 2026-11-25. They settle what "REA functionality" in FleetCommand means. The spec (`spec.md`) and tickets (`issues/`) are built from them.

## What REA is

REA ("Reverse Engineer Anything") is an open-source MCP server for reverse engineering (MIT licence). It is published as the npm package `rea-agents` from `github.com/morluto/rea`, and was at version 6.5.0 on this date.

- An agent calls REA's tools to inspect a program and returns findings with evidence. The kinds of program it covers include native binaries, JavaScript/Electron apps, websites, .NET, Android, firmware and network captures.
- `npx rea-agents setup` registers the MCP server with Claude Code, Codex, Gemini CLI and other agents.
- Native analysis needs an outside program: Ghidra (free), Hopper or IDA (paid). Some targets need others, such as Frida, JADX with a JDK, or Binwalk.
- The owner's Mac holds an unchanged clone of upstream at `~/Documents/GitHub/REA`.

## Decisions

| # | Question | Owner's answer |
| --- | --- | --- |
| 1 | What "REA functionality" means | Both: REA ships with the FleetCommand install, **and** there is a REA screen. The install comes first. |
| 2 | Own fork or upstream | Upstream's published `rea-agents` package at a fixed version. An upgrade moves the version on purpose. |
| 3 | Which machines | Both machines, the Mac first. |
| 4 | Who gets REA's tools | Only workers on a REA task, never every worker. |
| 5 | Name | Plain word **REA task**; screen name **Assimilation**. |
| 6 | What a REA task produces | A written findings report, not code changes: how the feature works, where in the program it lives, and how sure the worker is. |
| 7 | Where a REA task belongs | Under the project it serves; a REA task that serves no project goes under a standing "REA" project. |
| 8 | Which machine runs it | The machine that has the program being studied, chosen when the task is created. |
| 9 | Limits | **No refusals and no rails in FleetCommand.** A REA task goes to the worker with the owner's words, with no blocked-topic check and no confirmation step. See `docs/adr/0001-no-rails-on-rea-tasks.md`. |
| 10 | Starting one | Clicking the Borg-cube sector on the map opens "New Assimilation": what to understand, which program, which machine, which project. The First Mate then starts a worker. |
| 11 | Which worker runtime | Claude Sonnet by default. Small, narrow ones may run on the Mac's oMLX models through Codex. |
| 12 | Where the report goes | `.scratch/assimilations/<name>/report.md` in the project, committed. The Assimilation screen shows it. |
| 13 | On the map | Each Assimilation is a small cube in the Borg sector: lit while running, dimmed once its report is in. The owner picks the exact pictures later. |
| 14 | Analysis programs | FleetCommand installs the free ones itself. `fleetctl doctor` lists which paid ones each machine has and which it lacks. |
| 15 | When to build | Step one (REA in the install, doctor, free tools, Mac then PC) starts now, alongside the other work. |
| 16 | Paperwork | This report, then a spec, then tickets, handed to the First Mate. |
| 17 | After a report | The report ends with suggested follow-up tasks. They enter the plan only when the owner says so. |
| 18 | Record of "no rails" | A decision record (ADR 0001). |

## Standing rule recorded in this session

- **FleetCommand never pays for anything.** It may suggest a paid tool, but it never buys, subscribes to or installs paid software.

## Said plainly to the owner

The AI models doing the work (Claude, Gemini, Qwen) keep their own judgment, and no FleetCommand setting removes it. FleetCommand adds no layer of its own on top of that.
