# Proof: ticket 03, nudge limits (P15.SS2.SH1.T1)

Run 2026-12-18 on the Windows PC (not the Mac, which TG3 named; this worker runs on the PC), with the real `fleetctl` from this branch (`bun src/cli.ts`), a throwaway repository and a throwaway `FLEET_HOME` in a temporary folder. No herdr-core was reachable (`HC_SESSION` pointed at a session no core runs), so the stop fingerprint was the Commander's last report since dispatch; the screen half is covered by `test/nudge-limits.test.ts` with a stand-in Commander terminal.

1. The fake Commander reported `paused: tests fail, waiting`.
2. First nudge, `fleetctl inbox send P1.SS1.SH1.T1 "run the check and fix the test"`: exit 0, `sent 0001`.
3. Second nudge to the same stop, `fleetctl inbox send P1.SS1.SH1.T1 "run the check again"`: exit 1,
   `fleetctl inbox send: refused repeat nudge for P1.SS1.SH1.T1: Commander stopped the same way as last nudge; held decision P1.SS1.SH1.T1.D1 for the owner (recorded supervisor.left_for_owner 8c7df445-...)`.
   The line never reached the inbox (`inbox list` showed only 0001).
4. `fleetctl hold list` (what the Decisions page reads, `hold list --json`, `mods/fleet-view/decisions.js`):
   `P1.SS1.SH1.T1.D1  open  gates P1.SS1.SH1.T1  Commander P1.SS1.SH1.T1 stopped the same way after a nudge; how should it proceed?`
5. Ledger: `{"kind":"supervisor.left_for_owner","actor":"first-mate","data":{"task":"P1.SS1.SH1.T1","why":"refused repeat nudge: Commander stopped the same way as last nudge (\"run the check and fix the test\"); held decision P1.SS1.SH1.T1.D1 for owner"}}`
6. The Commander's stop changed (it reported `blocked: needs a key`); the next nudge went through: exit 0, `sent 0002`.

Not seen: the decision in a running FleetView window, since the proof kept off the real fleet home.
