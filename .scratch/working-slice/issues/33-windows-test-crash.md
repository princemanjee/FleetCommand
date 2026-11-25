# 33: The whole test suite runs on Windows in one go

**What to build:** `bun run test` on Windows finishes without the test runner itself crashing. Today it crashes part way (plan task P8.SS1.SH1.T9); run in parts, every test passes. Find the test file or the combination that triggers the crash, fix the cause in the tests or the code (or, if it is a Bun bug that cannot be fixed here, make `bun run test` run the files in a way that does not crash and say why in docs/development.md).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] `bun run test` on Windows finishes and reports its totals
- [ ] The cause is written down in docs/development.md
- [ ] No test is skipped or deleted to get there

## Try it (the owner runs these)

1. On the PC, run `bun run test`: it finishes with a pass/fail count and no crash.
