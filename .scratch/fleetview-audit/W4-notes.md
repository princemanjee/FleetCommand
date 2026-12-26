# W4 notes: messages 0007 to 0012, point by point

The proof is `bun dev/p30-w4-tools-window.ts <out folder>`. Its pictures and its `checks.txt` are kept
outside the repo.

## 0007

- Stand-in by full path for every class: **done**, not through a class setting, because there is none for
  a program. The script runs the window's `fleetctl` with a preload that sets all 21 classes.
- Stop unless the stand-in is what would start: **done** (`checks.txt`: "21 classes start the stand-in").
- No real claude, codex or agy: **done** for the runs after this change (only `stand-in.exe` seen, no new
  session records, 0 model replies). Runs before it did start the real claude six times and agy at
  least once.

## 0008

- 2, made-up home, machine and folder names; read every picture: **done**.
- 3, tests for the findings/REA rule and for Start agent sending build: **done** (see 0012).
- 4, one state and plain words: **done** (see 0012).

## 0009

- 5, merge main, new proof on the last head, few test files: **done** (6 files, 71 tests).

## 0010

- 1, HOME, USERPROFILE, APPDATA, LOCALAPPDATA: **done**. The window's LOCALAPPDATA is the private core's
  own throwaway folder.
- Made-up machine name and short project path: **done** (`sample-pc`, `<drive>\lantern-xxxxxx`). The
  computer's own host name was still in what the fleet page reads; the preload fakes it.
- Stop on the real user or machine name: **done for the data the pages read** (waste, sectors, agents,
  fleet screen). **Not done for page text**: the window gives none. `spend panel` exits 1 with the dead
  StarFleet Command address, so its check covers only the error text.

## 0011

- This file: **done**.
- Delete the old pictures with real figures: **done** (folders w4 to w4i of the session's scratch folder).
  None was committed.
- At most 6 test files: **done**.

## 0012 (and 0010's points 2 to 4)

- 2, each test fails when its rule is taken out: **done**, three changes tried and undone:
  the findings line removed from `mustChangeFiles` (1 fail); the Start agent button passing "build"
  (1 fail); `startTaskAgent` defaulting to "build" (1 fail).
- 3, "Starting" beside the refusal: **done**. No notice until fleetctl answers; the panel says
  "Starting…", then the refusal or "Started".
- 4, raw code and commands on the page: **done**. Plain words, and a **Use builder** button in place of
  the command.
- 5, "1 working" in the header and "0 working" in the status bar: the header
  (`mods/fleet-view/toolbar.js`, the project frame) and the status bar (`status.js`, `items`) each count
  the open project's working agents, the status bar leaving out watchers, and each redraws on its own.
  A frame between two redraws can differ. **Not proven**: the last pictures do not show it.

## Not done

- The full `bun run check`: not run (0001: the landing runs it).

## Seen in the pictures, not fixed (outside this Task)

- "agents: reading…" never clears in the status bar; Claude and Codex show "–".
- The notice says "Started dana" while the panel names the template or "Commander".
- The accepted Task "Built before" stays in Backlog.
- A Task card names its worker "windows".

## Left behind

- Failed runs left `lantern-xxxxxx` folders at the drive root (made-up data only). A safety check stopped
  their removal by wildcard; they are for a person to delete.
