# 04: Lessons: corrections become rules kept in Hindsight and MemPalace

**Epic:** Supervisor: the First Mate takes in cloudroom's Director. **Feature:** Lessons (review #13). **Sprint:** Lessons.

**Plan Task:** P15.SS3.SH1.T1

**What to build:** A lesson is {id, scope fleet|project|task, target, words, meaning, source, created}. fleetctl lesson add|list|rm. Stored through a new Hindsight client (Mac service, reached from the PC and ROG over the Sector link, with an offline queue) plus a MemPalace drawer. Corrections (a decision answered against the recommendation, a rejected Task's words, the owner's words to the First Mate) become proposed lessons. Wake text carries a lessons block: full on the first wake and after compaction, then only deltas.

**Blocked by:** 02 (Supervisor log: every check, nudge, retry and hand-off with its reason)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [x] fleetctl lesson add/list/rm work and append memory.lesson / memory.lesson_removed
- [x] A lesson is retained in Hindsight and filed as a MemPalace drawer; with Hindsight down it queues and is sent when it returns
- [x] Answering a decision against the recommendation proposes a lesson
- [x] The next First Mate wake after a lesson is added carries a '+' line for it, and an unchanged set adds nothing
- [x] Proved on the Mac against the real Hindsight service, from the PC over the Sector link
- [x] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS3.SH1.T1.TG1 | Lesson model, ledger kinds and fleetctl lesson add|list|rm with tests | Mac · Claude Code · Opus |
| P15.SS3.SH1.T1.TG2 | Hindsight client (retain, recall) with Sector-link reach and offline queue, plus MemPalace drawer filing | Mac · Claude Code · Opus |
| P15.SS3.SH1.T1.TG3 | Corrections to proposed lessons: decisions answered against the recommendation, rejected Tasks, owner words to the First Mate | Mac · Claude Code · Opus |
| P15.SS3.SH1.T1.TG4 | Lessons block in the wake text: full set first and after compaction, then +/~/- deltas by content hash | Mac · Claude Code · Sonnet |
| P15.SS3.SH1.T1.TG5 | Proof: add a lesson on the PC, see it recalled in the Mac First Mate's next wake; record the output | PC · Claude Code · Sonnet |

## Findings (built 18 Dec 2026)

- **Built:** `src/lessons.ts` (model, ledger kinds `memory.lesson`, `memory.lesson_removed`, `memory.lesson_proposed`), `src/hindsight.ts` (client: retain, recall, list, delete; direct on the Mac, `ssh -N -L` from the PC and ROG; queue `<fleet home>/ledger/hindsight-queue.jsonl`, flushed by lesson commands and the watcher's memory pass), `src/lesson-cli.ts` (`fleetctl lesson add|list|rm|approve|recall|queue|flush|config`), `src/lesson-corrections.ts` (proposals from decisions against the recommendation, `task reject`, the owner's correcting words to `first-mate`), `src/lesson-wake.ts` (the wake block; `fleetctl wake compact` as the First Mate's SessionStart hook). Check: `bun test test/lessons.test.ts`.
- **Proved** on the real Hindsight on the Mac from the PC over the Sector link: retain, queue while it does not answer and send when it does, and the Mac's wake carrying the full set, then `+`, nothing, `-`, and the full set after compaction. Record: `proof-04-lessons.md`.
- **MemPalace drawer:** filed through the Memory Alpha client (decision `P15.SS3.SH1.T1.D1`, option 1). Proved against a scratch MemPalace hub on the Mac (MemPalace's own image, scratch palace): filed, read back, queued while the hub was stopped and sent when it returned. No Memory Alpha hub is set up on any machine yet, so in the live fleet the drawer is skipped until Memory Alpha is adopted.
- **Found, not changed:** the Mac's MemPalace `serve` has no `--idle-timeout`, which `hubArgv` (`src/memory-alpha.ts`) passes.
