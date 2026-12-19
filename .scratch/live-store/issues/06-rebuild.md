# 06: fleetctl livestore rebuild: throw the store away and fill it again from the records

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** Feeding the store from the ledgers (decisions D2, D5). **Sprint:** The feed and the rebuild.

**Plan Task:** P26.SS2.SH1.T3

**What to build:** fleetctl livestore rebuild [--machine <name>] [--dry-run] re-puts every key from the ledgers and plans (its own machine's, or every joined machine's through --fleet) and deletes keys no record backs. Run twice in a row, the second run changes nothing. Run once against a copy of a real fleet home with before-and-after key counts recorded in measurements.md (ADR 0010).

**Priority:** urgent

**Blocked by:** 05 (The watcher feeds the store: ledger records, plan changes and machine state within a second, resent after a break)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] Rebuild twice in a row: the second reports 0 changes
- [ ] After deleting the store's volume, rebuild brings back the same key counts as before
- [ ] Before-and-after counts from a copy of the Mac's fleet home recorded
- [ ] `bun run check` passes

## Try it

1. On the Mac: fleetctl livestore rebuild, then again: the second line says 0 keys changed
2. fleetctl livestore status: the key counts match the ones in measurements.md

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS2.SH1.T3.TG1 | rebuild command, dry run, stale-key removal, with the twice-in-a-row test | Mac · Claude Code · Sonnet |
| P26.SS2.SH1.T3.TG2 | Run against a copy of the Mac's fleet home and record counts | Mac · Claude Code · Haiku |
