# MemPalace retrieval test set and baseline

Triage role: `ready-for-agent`

Source: the test set draft at `docs/qpu/p0.8-test-set.md` (2026-11-29), reviewed by the owner on 2026-12-02 with the words "yes to the draft". Parent spec: `docs/qpu/spec.md` (workstream B, stories 37 and 38).

## Problem Statement

The owner asks MemPalace questions about his own past work and cannot tell whether its search is good, or whether a change to it made it better or worse. There is no number. Every later retrieval change in the QPU work is meant to be merged only if it raises that number, so nothing in workstream B can be judged until the number exists.

A draft test set of 50 real questions was built, but it was marked "for the owner to review once", and it left 8 points open. Until those were settled, no baseline could be run against it.

## Solution

The draft becomes the reviewed test set, as it stands, with the 8 open points settled and written into it. One command runs today's search over those 50 rows and reports how often the right memory comes back in the top 5 and in the top 10. It also runs each query 10 times and reports whether the ranked results are identical every time. The first run of that command is recorded as the baseline that every later retrieval change is measured against.

## User Stories

1. As the owner, I want the 50-row draft accepted as the reviewed test set, so that measuring can start.
2. As the owner, I want my review recorded in the test set with its date and my words, so that nobody asks me to review it again.
3. As the owner, I want the status line changed from "draft" to "reviewed", so that a worker reading it knows the gate is passed.
4. As the owner, I want each of the 8 open points answered in the test set itself, so that the answers are not lost in a chat.
5. As the owner, I want a hit on any copy of the right content to count, so that the score is not punished because the same file was mined several times.
6. As the owner, I want row 6 kept as written, so that the one timed-out search still has a row.
7. As the owner, I want the six how-to rows kept, so that the set reflects what I really ask.
8. As the owner, I want the three time-relative rows kept and scored against the listed drawers, so that the set stays at 50 and stays comparable from run to run.
9. As the owner, I want the six rows with added project or topic names kept as rewritten, so that each query makes sense outside its session.
10. As the owner, I want to accept that some answers sit beside my own quoted question, so that the baseline measures the palace as it is.
11. As the owner, I want the rows where that is true counted and reported apart, so that I can see how much of the score comes from matching my own words.
12. As the owner, I want one command that runs the whole test set, so that anyone can repeat the measurement.
13. As the owner, I want recall at 5 and recall at 10 reported for the whole set, so that I have the number.
14. As the owner, I want the same two numbers reported per row, so that I can see which questions fail.
15. As the owner, I want the numbers split by source (agent search, owner question), so that I can see whether my own questions do worse.
16. As the owner, I want the numbers split by the draft's confidence mark, so that low-confidence rows do not hide in the total.
17. As the owner, I want each query run 10 times and the ranked IDs compared, so that I know the search is deterministic before anything is tuned.
18. As the owner, I want every row that differs between runs named, so that a flaky query can be found.
19. As the owner, I want the report to record the search strategy used, so that two baselines are never compared across different strategies without knowing it.
20. As the owner, I want the report to record whether the shared hub was up and whether a mine was running, so that a bad number can be traced to a bad day.
21. As the owner, I want every expected ID re-checked before the baseline, so that a re-mine that moved IDs does not read as bad search.
22. As the owner, I want an ID that no longer exists reported as "missing" and not counted as a miss, so that the score means search quality.
23. As the owner, I want the first run saved as the baseline with its date, so that later runs have something fixed to compare against.
24. As the owner, I want a later run to show its numbers beside the baseline, so that I see better or worse at a glance.
25. As the owner, I want the command to read the real palace only, never write to it, so that measuring cannot damage my memory.
26. As the owner, I want the command behind a config flag that is off by default, so that my fork behaves like upstream unless I turn it on.
27. As the owner, I want the work kept on a local branch of my fork and never pushed to the upstream MemPalace project without my word, so that nothing of mine lands in a public repo.
28. As a worker, I want the test set readable by the command straight from its table, so that there is one copy of the rows and not a second file to keep in step.
29. As a worker, I want the command's tests to use throwaway palaces and fake providers, so that the tests are fast and never touch the 26 GB palace.
30. As a later reader, I want the points settled by the supervisor's reading marked as that, so that I know which answers are the owner's words and which are an interpretation.

## Implementation Decisions

- **The review.** The owner's words were "yes to the draft". The test set is accepted as drafted. Its status line becomes "reviewed by the owner 2026-12-02".
- **The 8 open points.** The draft asks them without recommending answers. The answers below are the supervisor's reading of "the draft as it stands", and the test set records them as that:
  1. Duplicates: a hit on any copy of the right content counts. The command treats two drawers as the same content when their text matches after whitespace is normalised.
  2. Row 6 stands as written.
  3. The how-to rows (27, 28, 31, 41, 48, 50) stay.
  4. The time-relative rows (9, 29, 46) stay and are scored against the listed drawers.
  5. The context added in the rewrite (rows 18, 22, 35, 36, 41, 44) stays.
  6. Answers stored beside the owner's quoted question are accepted. Those rows are flagged and their recall is also reported apart.
  7. The report records the search strategy and whether the hub and a mine were running.
  8. Every expected ID is re-checked before the baseline.
- **One command, one entry point.** The command calls the single search entry point of the fork, the same one a user's search reaches. It does not call internal ranking functions.
- **Input.** The command parses the test set's table in place. The fields it needs are the row number, the query, the source, the confidence and the expected drawer IDs.
- **Recall.** A row scores a hit at k when at least one expected drawer, or a copy of its content, is in the top k. Recall at k is hits over rows scored. Rows whose expected IDs are all missing are left out of the count and listed.
- **Determinism.** Each query runs 10 times. The row passes when the ranked list of IDs is identical in all 10.
- **Output.** A report file with the totals, the splits, the per-row table, the determinism result and the run conditions. The first run is saved as the baseline; a later run prints its totals beside it.
- **Read only.** The command opens the palace for reading and makes no write.
- **Flag.** The command and anything it adds sit behind a config flag, off by default.
- **Where it lives.** In the owner's MemPalace fork, on a local branch. The test set and this spec stay in FleetCommand.

## Testing Decisions

A good test here checks what the command reports for a known palace. It does not check how search ranks internally.

- **One seam:** the command itself, run against a throwaway palace built in the test with a handful of drawers and a small test set table. This is the same seam the parent spec names for workstream B.
- Cases: a row whose expected drawer is ranked first; one ranked sixth (miss at 5, hit at 10); one absent; one found only through a duplicate copy; one whose expected ID does not exist; a fake search that returns a different order on the third run, to prove the determinism check catches it.
- A test asserts the palace's files are unchanged after a run.
- A test asserts the command does nothing with the flag off.
- Tests use fake providers and never the real palace. The real baseline is run by hand once and its report is kept as evidence.
- Prior art: the fork's existing search tests and their throwaway-palace helpers.

## Out of Scope

- Any change to how search ranks. This work measures only.
- The contradicted-results measure from the parent spec; it needs the triple mining work first.
- Rewriting, adding or dropping rows of the test set.
- Mining the sessions and repos the palace does not hold yet.
- Pushing anything to the upstream MemPalace project.
- QPU.js code.

## Further Notes

- The draft says most sessions after about 2026-11-16 and the FleetCommand repo were not mined when it was built. If they are mined before the baseline, IDs may have moved; point 8 covers that.
- The draft's risk note says some default searches returned unrelated pages while the union strategy found the right drawers. The baseline is run with the default strategy, since that is what a user gets; a second run with the union strategy is recorded beside it for comparison.
- A worker is already on the Task this spec describes (MemPalace plan, "Test set and baseline harness"). It follows this spec from here.
