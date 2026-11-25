# Ticket 33 report: the whole test suite runs on Windows

## What changed
- `bun run test` now runs `scripts/test-all.ts`. It splits the sorted test files (none left out) into 4 groups. Each group runs as its own `bun test --timeout 120000` process with the same `bunfig.toml` preload. Output streams as it runs, and one `TOTAL:` line is printed at the end.
- A group that dies without printing Bun's totals (a Bun crash) is run again, whole, up to 2 more times, and the total line notes it. A group that reports failing tests is never rerun. The runner exits non-zero if any group fails or still crashes, and names the group and its files.
- `test/test-all.test.ts` (4 tests, written first) covers the splitting, the count parsing, the totals and the rerun rule.
- `docs/development.md` records the cause: an intermittent Bun 1.4.2 segmentation fault in long single-process runs, with no test named. It is not reproducible by file, so the files are run in smaller processes instead.
- No test was skipped or deleted.

## Full Windows run of `bun run test` (after the owner warning)
- Group 1: 38 files, 338 tests. Group 2: 38 files, 395 tests. Group 3: 38 files, 340 tests. Group 4: 37 files, 392 tests.
- `TOTAL: 1451 pass, 14 skip, 0 fail across 4 groups`. Exit code 0. No Bun crash and no group rerun in this run.
- One clean run does not prove the crash is gone for good; the rerun rule is there for when it comes back.

## Checks
- `bunx biome lint src test scripts mods`: exit 0, 44 warnings, none in the new files.
- `bun run format:check` and `bun run typecheck`: clean.
- I did not run the full `bun run check` as one command, nor the macOS run.
