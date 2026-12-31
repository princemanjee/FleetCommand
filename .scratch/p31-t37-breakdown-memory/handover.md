# P31.SS1.SH1.T37: the plan under Artifacts and the window's memory

Handover note, 30 Dec 2026, 20:45. The work was paused on the supervisor's order (message 0004) before any building began.
Nothing in `mods/` or `src/` is changed by this Task yet. The branch holds T13.

## What was measured (step 1, in part)

One run each, on this branch and with main's `mods/fleet-view` (main at 745ea218; the rest of the program is this branch's).
A hidden throwaway window over a made-up fleet: 27 projects, the open one a plan of 3162 rows with details of 1700 characters
(`--tasks 1900 --text 1700`), 6149 store values, no work going on.

    bun dev/real.ts <out> --tasks 1900 --text 1700 --rounds 1 --settle 60 --trials artifacts:30,breakdown:90,idle:240 --shots
    (main: the same with --mod <a copy of main's mods/fleet-view>)

Script memory, MiB (least / most / at the end of each stand):

| stand                         | this branch         | main                |
| ----------------------------- | ------------------- | ------------------- |
| before (dashboard, 60 s)      | 14.4 / 38.5 / 33.4  | 14.4 / 63.8 / 44.2  |
| Artifacts, the plan (30 s)    | 34.2 / 82.8 / 63.2  | 50.4 / 81.5 / 73.9  |
| its Breakdown (90 s)          | 63.9 / 71.4 / 69.0  | 74.1 / 79.2 / 78.5  |
| four minutes after it is left | 50.6 / 69.3 / 54.8  | 60.0 / 79.2 / 64.3  |

The whole window (Windows' private bytes) stood at 199 to 233 MiB on this branch and 180 to 242 on main.
The window held 466 values before, 4749 with the plan open, and 466 again after ("let go of 4283 values no page needs").

## What this shows, and what it does not

- Opening Artifacts on a project's plan reads that whole plan into the window (4283 more values), on both. The peak comes
  with that read, not with the Breakdown tab: the tab itself added about 6 MiB.
- Four minutes after the page is left, about 21 MiB (this branch) and 20 MiB (main) more are held than before, though the
  values themselves went. So something made of the plan stays after one visit.
- The owner's case is NOT reproduced in size: 83 MiB at the peak here, against 219 to 255 in his window. His window began
  near 98 MiB and stood open for an evening. Not tried yet: several visits in a row, work going on in the plan, Expand all,
  scrolling to the end, the real store's values (`--snap`), and the reader off.
- The earlier agent's run of the Plan page (its scratchpad, `branch10/heap.txt`, a larger plan) shows the least memory after a
  visit rise from 58.7 to 73.5 MiB between rounds 1 and 2. That points at a hold per visit, which an evening of visits would
  add up. It is a reading of two rounds on another page, not a finding for Artifacts.
- What holds the 20 MiB is NOT established. No holder was looked for yet (`dev/p30-heap-holders.ts` is the tool for it).

## What the code says about the owner's design (read, not built)

- A project's plan under Artifacts is treated as a page of that project (`livestart.js` pageShown), so it reads
  `tasks <machine>.<project>.>`: every item with its details (`pagereads.js` OWN.project).
- The store's keys are `<machine>.<project>.<item id>`, and a read can be a pattern. `planReadsOf` already reads the top level
  alone (`<base>.*`), and `planetReadsOf` one level's whole branch (`<base>.<id>.>`). So "top level first, a level's children
  when it is opened" can be asked of the store as `<base>.*` and `<base>.<id>.*`, where the ids follow the tree. Whether every
  plan's ids do is not checked.
- A value holds the item with its details; there is no value without them. `pagecache.js` cuts the long texts out of what it
  saves (`cutTask`, TEXTS). Reading an item's details only when it is clicked needs either that cut at the read, or values of
  another shape from the watcher.
- A project's summary (`src/livestore-summary.ts`) counts items by level and status for the whole project, not under each
  level. The counts and progress of a closed level need more than it holds now: a change in the watcher, which is outside
  the Task's listed files. That is a decision for the supervisor.
- `artifacts.js` spacedockPlans asks `spacedockData` for the plan of every project in the list, and `wantFull` reads the open
  plan's own file whole when its rows are short ones.

## Next steps, in order

1. Finish step 1: `--rounds 4 --trials breakdown:30,idle:60`, then the same with work going on (`breakdown-work`), on both;
   one run with the reader off (the whole window's private bytes only).
2. Find the holder of what stays after a visit before building.
3. Write the plan for the owner's design here, with the decision above, and report the numbers.
4. Build it test-first; `dev/p31-t37-breakdown-memory.ts` is to print the numbers for main and this branch in one run
   (`dev/real.ts` is the earlier agent's general script it can be made from).

## Files

- `dev/real.ts`, `dev/mac-heap.ts`: the earlier agent's measuring script and its macOS reader, as they were found in this
  copy, untracked. Not reviewed, and not run through the lint.
