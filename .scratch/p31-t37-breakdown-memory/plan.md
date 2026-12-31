# P31.SS1.SH1.T37: what was measured on the Mac, and the plan for the build

30 Dec 2026, from 20:44, on the Mac (the ROG went offline). Follows `handover.md`.

## What the numbers are

On a Mac no program may read another's script memory (`dev/script-heap.ts` is Windows only). `dev/mac-heap.ts` reads all the
window's program has allocated (`vmmap`): script memory and drawing together, never less than the script memory. Every
number below is that one, in MiB, least / most / at the end of each stand. One run each, one hidden window at a time.

The plan in the window had the real plan's size and shape: 3158 rows, 5.6 MB of long texts in `desc`, `hold`, `detail`,
`detail_sources` and `notes`, 1132 decisions kept as Tasks under their Ship, 6 authorized Tasks that have not started.
The earlier made-up plan (ROG, 83 MiB) had 3.3 MB of texts on its Tasks only, and no authorized Task.

| run | what was done on main's page                                   | before      | Artifacts, the plan | Breakdown            | 4 min after |
| --- | -------------------------------------------------------------- | ----------- | ------------------- | -------------------- | ----------- |
| r1  | made-up plan (1900 Tasks, 1700 characters), as on the ROG      | 34.8 / 58.0 | 50.6 / 101.6        | 97.7 / 126.5         | (1 min) 102.8 |
| r2  | real-size plan, every level open, scrolled to the end           | 31.7 / 59.7 | 59.6 / 104.3        | 104.3 / 123.4        | 87.2 / 121.1 / 90.0 |
| r3  | r2, and a Task of the plan changes every 2 s for 3 minutes      | 31.7 / 59.0 | 58.8 / 103.7        | 103.7 / 157.1        | (90 s) 85.6 |
| r4  | r3, and every row drawn (each "N more rows" pressed)            | 31.8 / 58.9 | 58.9 / 91.5         | 116.8 / 164.0        | 96.0 / 157.1 / 102.0 |
| r5  | r2 without the open levels, the window's reads counted          | 31.7 / 64.7 | 64.6 / 114.5        | 107.6 / 150.6        | (1 min) 95.4 |

## What holds the memory

1. **The whole plan, several times over, for as long as the page stands.** Opening a project's plan under Artifacts makes
   the page one of that project (`livestart.js` pageShown), so the window reads every item with its details: 466 values
   before, 5117 with the plan. From them the project is built, Artifacts lays the plan out again (`planBody`: a copy of each
   row), and the tree and its counts are made of that. Together about 45 MiB on opening and 60 to 65 MiB with the
   Breakdown: the same on the made-up and the real-size plan.
2. **The whole plan file, read again every 10 to 15 s.** `followAuthorized` (`planeditview.js`) reads the plan's own file
   whenever an authorized Task of the plan has not started, every `FOLLOW_MS` (10 s), on every tab of the page. Counted
   in r5: 2 reads in 30 s on the Plan tab and 10 reads in 120 s on the Breakdown, 5.7 MiB of text each, 28.7 MiB a minute.
   On the dashboard: none. The real plan has had six such Tasks since 30 Dec 19:05 UTC (13:05 on this Mac's clock), hours
   before the first fall at 20:08. Each read is parsed whole (3158 items with their details) and laid out and counted again.
   The made-up plan has no authorized Task, which is why the ROG's trial never saw this.
3. **The collector's own rule.** It runs when the memory is 1.5 times what was live at its last run
   (`docs/development.md`, "The window's script heap"). The peak on the Breakdown is 1.5 times what the page holds: 103.7
   held, 157.1 at the peak (r3). A window that holds 98 to 108 MiB before the plan, as the owner's did, holds about 170 with
   it, and from 171 on the collector's next run lies past the 256 MiB limit and never comes.

Not established on this Mac: that the reads of 2 are what took the owner's window from 108 to 256 MiB in under three minutes.
Here the same reads raised the peak (123 without work, 150 to 164 with) but the memory fell back each time. The note in
`lib.js` (task P30.SS2.SH2.T8) says herdr-app 0.1.21 on Windows does not let go of such an answer (issue 1953) and that
3 MiB of answer raised the heap by about 25 MiB; ten answers of 5.7 MiB in two minutes would then fill it. That needs the
same trial on Windows, with `dev/script-heap.ts`.

Not tried: changing from plan to plan, the Priority sort, quick clicks before a page is ready.

## The build (the owner's design of 30 Dec 20:27)

All three causes go with the same change: the page no longer holds, or reads, a whole plan.

- `mods/fleet-view/plantree.js` (new): a plan's breakdown that holds
  - a **summary**: for every item its id, parent, level, status and what its counts, order and priority need; no title and
    no text. Counts and progress of a closed level are worked out from it;
  - the **rows** (the summary's fields and the title) of the top level and of the children of each open level, read when
    the level is opened and given back when it is closed;
  - the **details** of the one item that is clicked, read then and given back when it is closed.
  Expand all, "Show Tasks" and the Map ask for every row and give them back; a link to one item opens the levels above it;
  a sort works on the summary.
- Where it reads: the live store, through a reader of its own (`livestart.js`), beside the window's values and never in
  them. The summary is made by the window from one pass over the plan's values, each cut down as it arrives; after that
  only what changed comes. Rows and details are asked for by their exact keys.
- `artifacts.js`: a project's plan is drawn from that tree; the page is no page of the project any more (no whole read),
  never reads the plan's file for it (`wantFull`, `followAuthorized`), opens with the top level only, and gives the tree
  back when it is left or another plan is chosen.
- Without a live store (this machine's own records, the screen check's fleet) the plan still comes whole from
  `fleetctl`, as today, and is drawn the same way: top level first.

One thing is not as the Task's text has it: the summary is made in the window, by a pass over every item of the plan
(nothing of an item is kept but the fields above). A summary kept by each machine's watcher would spare that pass, and
needs a change to the watcher and the store's values on every machine: named in the report, not built here.

## T13, which lands with this Task (message 0004)

T13's window check was red on Artifacts and its Map ("Reading the whole plan…" after 10 s; a click on a plan not shown in
time). To prove at the end: 5 clean runs of `bun src/cli.ts window check --page artifacts --page plan-map`.
