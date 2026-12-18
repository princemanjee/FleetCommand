# 19: One search across plan, ledger, decisions, MemPalace and Hindsight, plus deep search

**Feature:** Loops and search (review #15, #18). **Sprint:** Search and deep search.

**Plan Task:** P15.SS8.SH2.T1

**What to build:** fleetctl search ranks results from the plan, reports, held decisions, ledger kinds, MemPalace and Hindsight recall, labelled by source. --deep runs claude -p with Haiku on the owner's login whose only tools are read-only fleetctl commands, returning the answer with the record ids it used.

**Blocked by:** 04 (Lessons: corrections become rules kept in Hindsight and MemPalace)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec.md

- [ ] search finds a word in a plan title, a report, a decision and a MemPalace drawer in one list
- [ ] Hindsight recall results appear when the service is up and are skipped with a note when down
- [ ] --deep cannot run a writing command (test by asking it to)
- [ ] --deep answers with record ids
- [ ] `bun run check` passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P15.SS8.SH2.T1.TG1 | Search across plan, reports, decisions and ledger with ranking | PC · Claude Code · Sonnet |
| P15.SS8.SH2.T1.TG2 | MemPalace and Hindsight sources | PC · Antigravity · Gemini Neon |
| P15.SS8.SH2.T1.TG3 | Locked-down deep search (allowed tools, read-only fleetctl, Haiku on the owner's login) | Mac · Claude Code · Opus |
| P15.SS8.SH2.T1.TG4 | Docs | PC · Claude Code · Haiku |
