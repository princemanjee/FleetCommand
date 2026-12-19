# 04: Decide each page's keys and values: one value per thing, from the records

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** Feeding the store from the ledgers (decisions D2, D5). **Sprint:** The feed and the rebuild.

**Plan Task:** P26.SS2.SH1.T1

**What to build:** For every FleetView page, list the fields its model reads (from the screen check recorders and the page code) and map each to a bucket and key (<machine>.<spacedock>.<id>) and the ledger record kinds or plan fields that set it. Write the table into the spec as 'Keys and values', with the largest expected value size per bucket (each under 64 KB; the store's limit is 1 MB). Pure functions record -> key changes, with tests over real ledger samples copied into test fixtures (no private text).

**Priority:** urgent

**Blocked by:** None (can start immediately)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] Every field every page shows maps to a key and the records that set it
- [ ] Pure mapping functions with tests over fixture ledgers; the largest value per bucket is measured
- [ ] No page field is left without a source
- [ ] `bun run check` passes

## Try it

1. Read 'Keys and values' in .scratch/live-store/spec.md: every page is listed
2. bun test test/livestore-keys.test.ts passes

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS2.SH1.T1.TG1 | Field inventory per page from the recorders and page models | Mac · Antigravity · Gemini Neon |
| P26.SS2.SH1.T1.TG2 | Mapping functions record -> key changes, plan task -> key, with fixture tests | Mac · Claude Code · Opus |
