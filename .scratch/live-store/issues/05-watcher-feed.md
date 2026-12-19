# 05: The watcher feeds the store: ledger records, plan changes and machine state within a second, resent after a break

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** Feeding the store from the ledgers (decisions D2, D5). **Sprint:** The feed and the rebuild.

**Plan Task:** P26.SS2.SH1.T2

**What to build:** The watcher tails each spacedock's .fleet/ledger/events.jsonl from <fleet home>/live-store/positions.json and puts the key changes LS4 maps; the position moves only after the store confirms. On a plan.json change it puts every task whose hash differs from the last put. It puts machine and agent state it already reads each pass when changed. While the store is unreachable it keeps its position and retries with a back-off; once back it resends from there. A machine not joined does nothing.

**Priority:** urgent

**Blocked by:** 03 (Every machine joins the live store with its own key: fleetctl livestore join, doctor and status lines), 04 (Decide each page's keys and values: one value per thing, from the records)

**Status:** ready (D1-D7 answered 19 Dec; P26.SS1.SH1.T2 and T3 wait on D9, P26.SS5.SH1.T1 on D8 and D10)

**Spec:** .scratch/live-store/spec.md

- [ ] A record appended to a ledger is in the store within 1 s (test with a temporary nats-server)
- [ ] Store stopped, 50 records appended, store started: all 50 arrive, none twice in effect
- [ ] A plan task changed shows as one key put, not the whole plan
- [ ] fleetctl with no store configured behaves exactly as before (existing watcher tests pass unchanged)
- [ ] `bun run check` passes

## Try it

1. On the PC: fleetctl task note <a task> "live store test" and, on the Mac, fleetctl livestore status --json shows the PC's last put within 2 s
2. On the Mac: fleetctl livestore down, make a change on the ROG, fleetctl livestore up: the change arrives within 10 s

## Migration

- Moves: nothing; the ledgers and plan.json stay the record and are only read.
- Kept: every ledger record kind and file as it is.
- Retired: nothing. Old records: fed once by the first run from position 0 (that is the rebuild).

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS2.SH1.T2.TG1 | Ledger tail with kept positions and confirmed puts | Mac · Claude Code · Opus |
| P26.SS2.SH1.T2.TG2 | Plan change diff by task hash; machine and agent state puts | Mac · Claude Code · Sonnet |
| P26.SS2.SH1.T2.TG3 | Outage tests: stop, append, start; twice-sent records; no-store fleet unchanged | Mac · Claude Code · Sonnet |
| P26.SS2.SH1.T2.TG4 | Run the feed on the PC and the ROG for an hour and record lag in measurements.md | PC · Claude Code · Haiku |
