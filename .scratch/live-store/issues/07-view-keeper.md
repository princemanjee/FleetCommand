# 07: The view keeper: follow the store and keep <fleet home>/live/<page>.json and status.json

**Epic:** Live store: FleetView's pages read live values from one place. **Feature:** View keepers and page views (decisions D3). **Sprint:** Keeper and shadow reads.

**Plan Task:** P26.SS3.SH1.T1

**What to build:** A fleetctl process the watcher starts on every joined machine. It watches every bucket and, on each change, rewrites only the page views the change touches, each holding what that page's model needs for every fleet choice, written to a temporary file and renamed. status.json says connected or not and the time of the last change. Coalesces bursts (at most one write per page per 200 ms).

**Priority:** urgent

**Blocked by:** 01 (Prove the window's folder watch delay on the Mac, PC and ROG before anything depends on it), 05 (The watcher feeds the store: ledger records, plan changes and machine state within a second, resent after a break)

**Status:** needs-info (waits on the owner's answers to D1-D7 of P10.SS1.SH1.T166)

**Spec:** .scratch/live-store/spec.md

- [ ] A key change rewrites only the page views that use it, within 300 ms
- [ ] A reader polling a page view during 1000 writes never reads a partial file
- [ ] status.json flips to disconnected within 5 s of the store stopping
- [ ] `bun run check` passes

## Try it

1. On the Mac: ls -la "$HOME/Library/Application Support/FleetCommand/live" and see one file per page and status.json
2. Answer a held decision on the PC; on the Mac the decisions page view's time changes within 2 s

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P26.SS3.SH1.T1.TG1 | Keeper process: watch buckets, rebuild touched page views, write by rename, status file | Mac · Claude Code · Opus |
| P26.SS3.SH1.T1.TG2 | Page view builders per page (pure: keys -> page view), tests against the screen check recorders | Mac · Claude Code · Sonnet |
| P26.SS3.SH1.T1.TG3 | Watcher starts and restarts the keeper; tests | Mac · Claude Code · Sonnet |
