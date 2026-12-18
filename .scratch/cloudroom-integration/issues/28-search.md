# 28: One search across plan, ledger, decisions, MemPalace and Hindsight, plus deep search

**Epic:** Scheduled work, search and links between Sectors. **Feature:** Search and deep search (review #18). **Sprint:** Search and deep search.

**What to build:** fleetctl search ranks results from the plan, reports, held decisions, ledger kinds, MemPalace and Hindsight recall, labelled by source. --deep runs claude -p with Haiku on the owner's login whose only tools are read-only fleetctl commands, returning the answer with the record ids it used.

**Blocked by:** 04 (Lessons: corrections become rules kept in Hindsight and MemPalace)

**Status:** ready-for-review (proof: .scratch/cloudroom-integration/proof-28-search.md; a live MemPalace drawer is proven against a stand-in hub only, since no hub runs on any machine)

**Spec:** .scratch/cloudroom-integration/spec.md

- [x] search finds a word in a plan title, a report, a decision and a MemPalace drawer in one list
- [x] Hindsight recall results appear when the service is up and are skipped with a note when down
- [x] --deep cannot run a writing command (test by asking it to)
- [x] --deep answers with record ids
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| 1 | Search across plan, reports, decisions and ledger with ranking | PC · Claude Code · Sonnet |
| 2 | MemPalace and Hindsight sources | PC · Antigravity · Gemini Neon |
| 3 | Locked-down deep search (allowed tools, read-only fleetctl, Haiku on the owner's login) | Mac · Claude Code · Opus |
| 4 | Docs | PC · Claude Code · Haiku |
