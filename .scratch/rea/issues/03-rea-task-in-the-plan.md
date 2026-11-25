# 03: REA task in the plan

**What to build:**
- A plan task gains an optional kind.
- `fleetctl task add --kind rea` makes a REA task (screen name Assimilation). It carries the program to study, the feature to understand and the machine that runs it.
- A REA task with no project goes into a standing "REA" project. That project is created and commissioned on first use, on the machine that runs the task.
- Tasks with no kind behave exactly as today.

**Spec:** `.scratch/rea/spec.md`; decisions in `.scratch/rea/report.md`.

**Blocked by:** None (can start immediately)

**Status:** done (ready for review)

- [x] `task add --kind rea` stores the kind, program, feature and machine; `task list` and `--json` show them
- [x] With no project, the task lands in the REA project, which is created once and reused
- [x] Existing tasks and plans load and save unchanged
- [x] Tested at the `fleetctl` command line
- [ ] Try it: `fleetctl task add --kind rea --program "/Applications/Notes.app" --feature "how search works" --machine macstudios-mac-studio "Notes search"`, then `fleetctl task list` shows it as a REA task

## Result

- A plan task has an optional `kind`; `"rea"` marks a REA task. A REA task also stores `program`, `feature` and `machine`. Plans with no kind load and save unchanged; the kind keys on a non-task, or program/feature/machine on a task with no kind, fail plan validation.
- `fleetctl task add --kind rea --program <p> --feature <f> [--machine <m>] <title>` makes one. The program and the feature are required; the title can be `--title` or plain words. `task list` marks it `[REA]`, `task show` and `--json` carry the fields.
- With no `--root` and no `--parent`, the task goes into the standing REA project at `<fleet home>/projects/REA`, which is made (git repository), commissioned and registered the first time and reused after (`src/rea-project.ts`).
- Added no filter, refusal or confirmation on this path (ADR 0001).
- Tests: `test/rea-task.test.ts` (6 tests, in a scratch fleet home). Run by hand in a scratch fleet home: the try-it command added `P1.SS1.SH1.T1` and `task list --root <fleet home>/projects/REA` showed `Notes search [REA]`. The owner's real fleet was not touched.
- Not done here (later tickets): launching a worker with REA's tools, the brief, the findings report, screens.
