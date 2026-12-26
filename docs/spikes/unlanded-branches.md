# Are the three unlanded branches still needed

Plan task P1.SS2.SH1.T1, a scout. Question: three branches hold one commit each that is not on `main`. Is each one superseded, partly landed or still needed?

Compared on 2026-11-21 against `main` at `2db635c`. Nothing was changed, merged or run: this is a reading of `git diff main...<branch>` against what `main` holds. No test of any branch was run here.

## Summary

| Branch | Commit | Verdict | Recommendation |
| --- | --- | --- | --- |
| `fm/fc-t152-mac` | `b2dba0c` FleetView must not start dozens of fleetctl programs at once | Superseded: the same change is on `main` as `e26a58e` | Drop |
| `fm/fc-t31-mac` | `92352a8` Add event subscription | Superseded: `main` holds another implementation of the same task, `77e59c9`, and builds on it | Drop |
| `fm/fc-t117-mac` | `b289bd5` Linux smoke tests through WSL | Still needed: nothing of it is on `main` | Rebase and land, after a run on Windows with WSL |

## fm/fc-t152-mac: superseded

The branch is one commit on `9a7ba8b` (20 Nov). `main` holds `e26a58e`, with the same title, committed the same day.

Evidence:

- For each of the 13 files the branch touches, the added and removed lines of `b2dba0c` were compared with those of `e26a58e`. Twelve are identical, including `mods/fleet-view/lib.js`, `src/screen-snapshot.ts` and the whole of `test/fleet-view-t152.test.ts` (584 lines).
- The thirteenth, `src/cli.ts`, differs only in the one-line usage text, because the two commits sit on different parents. The code lines (the `runScreenSnapshot` import and the `screen snapshot` route) are identical.
- `git cherry` does not mark the commit as landed only because of that usage line.
- `main` has since built on it: `f9fa45a` (at most one `fleetctl` program per spacedock per refresh) and `8a0b973` (the fleet-wide snapshot) both change `src/screen-snapshot.ts` and `test/fleet-view-t152.test.ts`. The "FleetView program starts (task 152)" section is in `docs/development.md` on `main`.
- A merge of the branch into `main` today conflicts in `lib.js`, `sidebar.js`, `status.js` and more, all against the newer form of the same code.

Nothing on the branch is missing from `main`. Recommendation: drop.

## fm/fc-t31-mac: superseded

The branch is one commit on `bad14cd` (19 Nov) and is 152 commits behind `main`. `main` holds `77e59c9` "Add event subscription: events.subscribe as a stream with reconnect, and fleetctl events", committed the same day for the same plan task. The two are separate implementations, not copies.

What both do, with tests on `main` in `test/events.test.ts`:

| Behaviour | Branch | `main` |
| --- | --- | --- |
| Snapshot first, then each change in order | `hcEvents` | `subscribeEvents`, tested |
| Filter by terminal, children and label | yes | yes, tested |
| Reconnect on a dropped connection and yield only the difference | yes | yes, tested |
| A reconnect that finds nothing different yields no diff | yes | yes, tested |
| A `missed` notice means reconnect and diff | yes | yes, tested |
| A connection quiet past 45 s is dead; heartbeats keep it alive | yes | yes, tested |
| Aborting ends the stream at once | yes | yes, tested |
| Notifications through the real `openSocketSession` against a fake socket server | yes | yes, tested |
| A label change and a 7501 blocked status from a second process arrive in order, on a private core | yes | yes, tested |
| After the core restarts the stream reconnects and says what changed | no | yes, tested |
| A command to follow events | `fleetctl hc watch` | `fleetctl events`, with `--count` and `--timeout` as well |

What only the branch has:

- `fleetctl hc watch`. `main` has `fleetctl events` with the same filters and `--json`, so this is a second name for the same thing.
- It keeps retrying when no core is running at the first connection. `main` chose the other behaviour on purpose: the first connection failing is thrown (so `fleetctl events` exits 1 with the kind), and only later ones are retried. `main` has a test for that choice.
- A test named for a terminal born and gone in a gap. `main` covers removed terminals in its reconnect diff test, but has no test with that exact case. It is a small test, not a missing behaviour as far as the code reads.

`main` depends on its own form: `src/watcher.ts`, `src/dev-gate.ts` and `src/events-cli.ts` all call `subscribeEvents`, and the transport on `main` uses `HcStreamSession` with `onClose`, where the branch uses `onclose` on `HcSession`. A merge conflicts add/add in `src/herdr/events.ts` and `test/events.test.ts`, and in `src/herdr/transport.ts`. Landing the branch would mean replacing working code that three callers use.

Recommendation: drop. If the born-and-gone case is wanted as a test, it is a few lines to add to `test/events.test.ts` on `main` as its own small task, not a reason to keep the branch.

## fm/fc-t117-mac: still needed

The branch is one commit on `9a7ba8b` (20 Nov), plan task 117, the Linux work decision D12 asks for ("After phase 5, with smoke tests through WSL").

Evidence that none of it is on `main`:

- None of its new files exist on `main`: `scripts/linux-smoke.ts`, `scripts/linux-smoke-run.ts`, `scripts/linux-smoke/fake-core.mjs`, `test/linux-smoke.test.ts`, `docs/spikes/linux-smoke.md`.
- `scripts/release-targets.ts` on `main` builds Windows x64 and macOS arm64 only. There is no `fleetctl-linux-x64`.
- `scripts/verify-binary.ts` on `main` treats every system that is not Windows as macOS.
- `package.json` on `main` has no `smoke:linux` script.
- A search of `main` for "linux-smoke", "linux smoke" and "wsl" finds nothing in the code, scripts, tests or `docs/development.md`.
- No commit on `main` mentions a Linux smoke test or WSL.

What it adds: a third release artifact (Linux x64); `bun run smoke:linux`, which on Windows builds that binary, copies it into a WSL distribution and runs twelve steps there (version, commission, charter, doctor, task, dispatch against a fake core, agents, inbox, report, teardown, clean); a skip with exit 0 where WSL is absent; and a spike note recording 12 of 12 steps passing on Windows 11 with WSL 2. The note is plain about its limits: no real herdr-core, no real harness and no test suite ran on Linux.

What landing it takes:

- The only merge conflict is `package.json` (the scripts list); it is one line. The other files merge cleanly.
- The smoke script imports `SAMPLE_PLAN`, `SHIP` and `TASK` from `src/dev-gate.ts`, which the branch exports. Those three are still private constants on `main`, so the same three-word change is needed after a rebase.
- `main` has moved 35 commits since the branch point, with changes to dispatch, agents and the usage text. The twelve steps and the fake core (which answers a fixed list of core calls) were proven against the older code. Whether they still pass is not known and cannot be checked on this Mac, where the smoke test skips. It needs one run of `bun run smoke:linux` and `FLEET_LINUX_SMOKE=1 bun test test/linux-smoke.test.ts` on the Windows machine with WSL after the rebase.
- The branch's note says the fake-core test crashed Bun with a segmentation fault when it ran in the default suite, which is why it is opt-in. That is worth a look when it lands.

Recommendation: rebase and land, with the Windows run above as its check. One thing for the owner to weigh: D12 places Linux after phase 5, so if phase 5 is not yet signed off this can wait on the branch without loss, but it should not be deleted.

## Not checked

- No tests were run for any branch. The verdicts rest on reading the diffs and the tests' names and bodies.
- The worktrees in the folder of that work were not opened. If any of them holds uncommitted work beyond these three commits, this note does not cover it.
