# 01: Trial part 1: register, add a task, start an agent, see its state

**What to build:** The owner tries the first half of the slice by hand on the current build, on this PC, in a scratch repo made for the trial (never one of his real repos). The result is a written list of what worked and what broke, in his words, added to this file under Comments. Nothing is fixed in this ticket.

**Blocked by:** None (can start immediately)

**Status:** done (findings confirmed by the owner, 2026-11-24 09:28)

- [x] Every step below was tried and its result recorded as worked or broke, with what was seen
- [x] The scratch repo's own working tree was left unchanged by FleetCommand

## Try it (the owner runs these)

1. In a new PowerShell window, `fleetctl --version` prints a version.
2. Make an empty scratch repo with one commit, then register it with `fleetctl commission <folder>`. Run it a second time: it should change nothing.
3. Start a plan and add one small task in plain words, for example "add a line to the readme".
4. Start one agent on that task with `fleetctl dispatch <task>`. A terminal for it should appear in Herdr.
5. `fleetctl agent ls` shows the agent and whether it is working, waiting on you or finished.

## Comments

- 2026-11-24 09:10-09:15, run by the supervisor on the owner's "go", with the installed `fleetctl` (built 2026-11-21 16:31), in a scratch repo at W:/Code/fc-trial\scratch, one real agent on the cheapest model in the owner's Herdr. Each result below is pending the owner's word that it matches what he has seen.
  1. **Broke.** `fleetctl --version` in PowerShell: "not recognized". The installed copy is in the user's `bin` folder, which only Git Bash has on its path, and it is three days older than `main`.
  2. **Worked.** Registering the repo created `.fleet/` and registered it; a second run said "no changes"; the repo's own files were untouched (`git status` clean).
  3. **Worked, clumsily.** One task took five commands: `plan init`, then an epic, a feature and a sprint, then the task. `task add` without them says only "a task needs a parent", not which kind or how to make one.
  4. **Worked.** `fleetctl dispatch` started the agent in its own isolated copy with a terminal in Herdr, on Haiku; it did the task in about 20 seconds (about $0.02), committed it on its own branch and reported done. Every dispatch also warns "Ship ... is not launched; started from the default branch", which is noise for one task.
  5. **Partly worked.** `fleetctl agent ls` shows the finished agent as "idle", not finished; only `fleetctl recover` shows its done report. `recover` also listed a task from the Mac with the same task number (P1.SS1.SH1.T2, "orphan"), which is not this repo's. The plan still shows the task as "backlog" after the agent reported done.
- 2026-11-24 09:28, the owner: "yes", the findings match what he has seen.
