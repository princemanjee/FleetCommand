# T183 try-it: the Projects page in the real FleetView window

Run with `bun dev/t183-projects-window.ts <out> --runs 6` (Mac) and the same with
`--fleet-home "W:/Code/Github/FleetCommand/.fleet/home"` on the PC. Both runs used commit 8749968f.
Each run starts the real Herdr window six times, straight onto Projects. It uses a private app
home and a private herdr-core, and it reads the real fleet home and plan files without writing
to them. The ROG was off. Each start is checked against the plan files themselves.

| start | Mac: first cards | Mac: every card counted | PC: first cards | PC: every card counted |
|---|---|---|---|---|
| 1 (nothing saved) | (none until counted) | 1150 ms (31) | 173 ms (27) | 1707 ms (31) |
| 2 | 2 ms (31, saved, "as of") | 596 ms | 4 ms (31, saved) | 1086 ms |
| 3 | 2 ms | 469 ms | 4 ms | 1329 ms |
| 4 | 2 ms | 656 ms | 4 ms | 1511 ms |
| 5 | 2 ms | 586 ms | 4 ms | 1296 ms |
| 6 | 2 ms | 649 ms | 5 ms | 1413 ms |

- Every registered project has one card (31 projects across the PC's and the Mac's registries).
  Container copies fold into one "Test containers" line.
- Every card matched its plan file's done/total.
  The "DIFFERENT FleetCommand 630/667" lines in the run logs are FleetCommand's own plan changing
  during the run: the script's expected count came from a read at the run's start, and the
  window's count matched the plan home's file as it was afterwards.
- The ROG was offline: its row says "offline" and it is never asked anything.
- Frames: `mac/run-N-3s.png` and `pc/run-N-3s.png`, each taken 3 s after the window starts.
  Traces: `*/projects-first.log`. Run output: `*/run-log.txt`.
- `mac-first-try/` holds an earlier run of a buggy build. It is kept because it shows the bug
  where the wrong fleet-home path was used inside the window.
