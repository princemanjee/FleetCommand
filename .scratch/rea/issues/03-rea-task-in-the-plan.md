# 03: REA task in the plan

**What to build:**
- A plan task gains an optional kind.
- `fleetctl task add --kind rea` makes a REA task (screen name Assimilation). It carries the program to study, the feature to understand and the machine that runs it.
- A REA task with no project goes into a standing "REA" project. That project is created and commissioned on first use, on the machine that runs the task.
- Tasks with no kind behave exactly as today.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `task add --kind rea` stores the kind, program, feature and machine; `task list` and `--json` show them
- [ ] With no project, the task lands in the REA project, which is created once and reused
- [ ] Existing tasks and plans load and save unchanged
- [ ] Tested at the `fleetctl` command line
- [ ] Try it: `fleetctl task add --kind rea --program "/Applications/Notes.app" --feature "how search works" --machine macstudios-mac-studio "Notes search"`, then `fleetctl task list` shows it as a REA task
