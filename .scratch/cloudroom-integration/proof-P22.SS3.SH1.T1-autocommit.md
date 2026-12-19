# P22.SS3.SH1.T1 autocommit: real-core proof

Run on PRINCE-Desktop (PC), 19 Dec 2026, `bun dev/p22-autocommit-proof.ts`: private herdr-core, throwaway fleet home, throwaway repo and bare origin, real Claude Code (haiku) Commander, real watcher, `autocommit_after_minutes` = 0.25. RESULT PASS. Output:

```
+0s p22 autocommit proof: claude-code, model haiku, PRINCE-Desktop
+0s private core fg15fwmxu8vw70; fleet home <temp>\p22autocommit-MN4I9u\fleet-home
+1s settings.json: autocommit_after_minutes = 0.25 (15 s)
+6s dispatched claude-code at t1 in <temp>\p22autocommit-MN4I9u\dock\.fleet\spacedock\cmd-E1.F1.S1.T1
+9s first turn done (turn 1)
+9s left leftover.txt uncommitted in the Berth; HEAD 4e14f6c8d7
+12s   watcher: icon: a Herdr update put back the program icon, the program name; FleetCommand's name and insignia are back
+13s   watcher: dock: pushed fleet/cmd/E1.F1.S1.T1 to origin
+13s   ok: the Commander is working
+13s   ok: working 0 s: still no commit (setting is 15 s)
+23s   ok: working 10 s: still no commit (setting is 15 s)
+33s   ok: working 20 s: still no commit (setting is 15 s)
+43s   ok: working 30 s: still no commit (setting is 15 s)
+53s   ok: checked 4 times while it worked, more than 15 s past the setting
+53s   ok: leftover.txt still uncommitted after 40 s of work
+75s the Commander is idle again; waiting for the autocommit
+91s   watcher: dock: pushed fleet/cmd/E1.F1.S1.T1 to origin
+91s   watcher: dock: committed E1.F1.S1.T1's idle work (autocommit)
+91s git log on fleet/cmd/E1.F1.S1.T1:
68b973f WIP: E1.F1.S1.T1 autocommit

 leftover.txt | 1 +
 1 file changed, 1 insertion(+)
  4e14f6c init

 .gitignore | 2 ++
 a.txt      | 1 +
 2 files changed, 3 insertions(+)
+91s   ok: exactly one new commit
+91s   ok: the Berth is clean
+91s   ok: the commit holds leftover.txt
+91s origin (<temp>\p22autocommit-MN4I9u\origin.git) fleet/cmd/E1.F1.S1.T1 = 68b973f1ac
+91s   ok: the throwaway origin has the autocommit's tip
+91s ledger: {"v":1,"id":"37fef521-ec9f-438c-90ba-dfbf9b064383","ts":"2026-12-19T10:00:27.754Z","kind":"berth.autocommit","actor":"watcher","data":{"task":"E1.F1.S1.T1","files":["leftover.txt"],"sha":"68b973f1ac85f0432411a324cc94b7a747deed23"}}
+91s ledger: {"v":1,"id":"fafff33a-66ff-4cba-89ca-13401f296b38","ts":"2026-12-19T10:00:28.296Z","kind":"berth.push","actor":"watcher","data":{"task":"E1.F1.S1.T1","branch":"fleet/cmd/E1.F1.S1.T1","sha":"68b973f1ac85f0432411a324cc94b7a747deed23","by":"autocommit"}}
+91s   ok: berth.autocommit records the sha
+91s   ok: berth.push records the pushed sha
+112s   ok: 20 s later still one commit: no second autocommit
+112s Berth switched to main (tip 4e14f6c8d7) with on-main.txt uncommitted
+115s   watcher: dock: autocommit E1.F1.S1.T1: on main, never committed
+115s   watcher: dock: told E1.F1.S1.T1 to commit its uncommitted work
+116s   watcher: dock/E1.F1.S1.T1: delivered message 1
+126s   watcher: dock/E1.F1.S1.T1: completed message 1
+157s   ok: main did not move in 45 s
+157s   ok: on-main.txt is still uncommitted
+157s   ok: the watcher refused it: 'on main, never committed'
+157s inbox (the old nudge): Your berth has had uncommitted changes for 0 minutes. Commit them on your branch now (a WIP commit is fine); every fleetctl report then pushes the branch to origin.
+157s   ok: the old nudge was sent instead
+157s teardown exited 0: forced past: the Commander never reported done (its last report was blocked: "Untracked file on-main.txt (contents: 'must never be committed'); not created by this session, so left uncommitted. Need instruction on whether to commit, delete, or ignore it.")
+157s private core stopped
+157s RESULT PASS
done
```
