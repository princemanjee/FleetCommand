# Proof: teleport on the real machines (P16.SS3.SH1.T2, ticket 14)

Run from the PC (prince-desktop), 18 Dec 2026, from the berth `.fleet/spacedock/cmd-P16.SS3.SH1.T2`.

| Leg | Agent | Result |
| --- | --- | --- |
| PC to ROG | Claude Code 2.1.353 on the PC, 2.1.334 on the ROG, model `haiku` | **PASS** (run 4): the resumed agent on the ROG gave the code word |
| Mac to PC | Claude Code on the Mac (login valid to 17 Jan 2027), model `haiku` | **PASS** (20 Dec, runs 7 and 8, task P10.SS1.SH1.T188): run from the Mac, the PC's resumed agent gave the code word (section "Mac to PC, 20 Dec: PASS") |
| Mac to ROG | Claude Code on the Mac, model `haiku` | **PASS** (19 Dec, task P10.SS1.SH1.T181, `teleport-runs/mac-rog-t181.txt`) |

Every run log is in `.scratch/cloudroom-integration/teleport-runs/`, failures included.

## How the proof runs

`bun dev/p16-teleport-proof.ts --from <mac|pc|rog> --to <mac|pc|rog> --class <claude-code|codex> [--model M]`, run on the PC:

1. Compiles this branch's fleetctl (Windows x64, and macOS arm64 when the Mac takes part) into the run's temporary folder and copies it to each machine's temporary folder.
2. Starts a **private herdr-core on every machine in the run** (its own session name, never the default session), each with a **throwaway fleet home** in a temporary folder. The PC's private core adds the others under their private session, and the source's private core adds the target the same way, so the teleport's own calls to the target land in the target's private core and its throwaway fleet home. Checked on each run: `hc exec --on rog -- cmd /c echo %FLEET_HOME%` printed the run's temporary fleet home.
3. Makes a throwaway repository on the source with a throwaway bare origin in the target's temporary folder (the source pushes to it over ssh), clones it on the target, commissions both, and adds the Task to both plans. The code word goes only into the source's copy.
4. Dispatches a real agent on the source, waits for its first turn, then runs `fleetctl teleport <task> --to <target> --json` on the source.
5. Asks the agent the target resumed: "What was the code word in your task? Reply with only the code word, nothing else." Only the text after the question is read. The target's terminal was never sent the word, so a right answer can only come from the conversation that moved.
6. Runs the teleport again: it must change nothing. Then checks the source's old terminal is gone.
7. Pass or fail: tears the task down on both machines, removes this run's native session files (Claude project folders named after the run's folders, Codex rollouts with the session id), stops every private core and deletes every temporary folder and core state folder.

## PC to ROG: PASS (run 4)

```
+0s p16 teleport proof: pc -> rog, class claude-code, model haiku, private session p16tpmxtp8e35
+0s code word harbour6795
+7s compiled this branch's fleetctl (7c1d613 proof) for bun-windows-x64
+11s private core p16tpmxtp8e35 up on rog; fleet home %USERPROFILE%\AppData\Local\Temp\p16tpmxtp8e35\fleet-home
+12s rog's fleetctl 0.10.3 (8f4c0b69 2026-12-19); pc's fleetctl 0.10.3 (7c1d613 proof)
+21s dispatched claude-code on pc as t1 in %USERPROFILE%\AppData\Local\Temp\p16tpmxtp8e35\dock\.fleet\spacedock\cmd-E1.F1.S1.T1
+28s first turn done on pc (turn 1)
+37s fleetctl teleport: {"task":"E1.F1.S1.T1","id":"97f7e545-...","from":"windows","to":"rog","outcome":"moved",
     "stages":["checked","frozen","copied","arrived","done"],
     "berth":"%USERPROFILE%\\AppData\\Local\\Temp\\p16tpmxtp8e35\\dock\\.fleet\\spacedock\\cmd-E1.F1.S1.T1","terminal":"t1","how":"resume","warnings":[]}
+37s pc ledger: ship.teleport checked, frozen, copied, arrived, done (one id)
+37s rog ledger: ship.teleport arrived (the same id)
+37s pc's old terminal t1: gone
+43s the Commander on rog (rog/t1) finished the resume message (turn 1)
+45s after the question, rog's screen ends:
  | ❯ What was the code word in your task? Reply with only the code word, nothing else.
  | ● harbour6795
+45s the Commander on rog answered harbour6795, which rog was never sent: it kept its conversation
+45s repeat teleport exited 0: outcome already; E1.F1.S1.T1 was already teleported to rog; nothing changed
+49s RESULT PASS
```

Run 5, on the final script (its clean-up also finds Codex rollouts by the run's name), passed the same way: the ROG's agent answered `harbour3335` and the repeat changed nothing (`teleport-runs/pc-rog-5.txt`). Home folders in the logs are shown as `%USERPROFILE%` and `~`.

The ROG's half (`teleport check`, `sector push`, `teleport arrive`) ran the ROG's **installed** fleetctl (main at 8f4c0b6), not this branch's build. herdr-core on Windows builds the PATH of the programs it starts from the registry, so the copied build put first on the private core's PATH was not used there. The PC's half ran this branch's build.

## Mac to PC, 20 Dec: PASS (task P10.SS1.SH1.T188)

Run on the Mac from the berth `.fleet/spacedock/cmd-P10.SS1.SH1.T188`: `bun dev/p16-teleport-proof.ts --from mac --to pc --class claude-code`. Logs: `teleport-runs/mac-pc-7.txt`, `mac-pc-8.txt`.

**Where the refusal lived.** Not in `hc` and not in herdr-core's session code. With the same `hc` 0.1.23 on both machines, a private core on each and the add run on the Mac, `hc machine add princ@10.0.0.12 --name pc --session <private> --json` succeeds:

```
{"host":"prince-desktop",...,"name":"pc","session":"pmac84482","target":"princ@10.0.0.12",...,"version":"0.1.23","via":false}
```

Wrapping ssh with `--via` shows how: hc first sends its `sh -c '... HC_SESSION=<name> exec "$p" connect'` probe, which the PC's cmd cannot run, then falls back to `cmd /d /c "... herdr-core.exe connect --session <name> ..."`, which works. It also works when the add runs as a child of the Mac's private core (`hc exec -- hc machine add ... --session ...`). The 19 Dec failure came from the proof script as it was then: it ran only on the PC, and the PC had the Mac run the add through `hc exec --on mac`, on a Mac core the PC had started over ssh. Task P10.SS1.SH1.T181 (on main since 19 Dec) made the machine running the script the orchestrator, so on the Mac the Mac's own private core adds the PC. That old path was not reproduced exactly. Trying it showed that a private core started on the PC over ssh could not reach the Mac at all, with or without `--session` ("no answer within 20 s"). That is a separate limit of cores started over ssh on Windows, and the current proof does not use that path.

**Run 7** (script as on main, 4b384dbf):

```
+6s mac's private core reaches pc's private core
+22s fleetctl teleport: {...,"from":"macos","to":"pc","outcome":"moved","stages":["checked","frozen","copied","arrived","done"],...,"how":"resume","warnings":[]}
+22s mac's old terminal t1: gone
+29s after the question, pc's screen ends:
  | ❯ What was the code word in your task? Reply with only the code word, nothing else.
  | ● harbour3360
+29s the Commander on pc answered harbour3360, which pc was never sent: it kept its conversation
+29s repeat teleport exited 0: outcome already; E1.F1.S1.T1 was already teleported to pc; nothing changed
+33s RESULT PASS
```

Its clean-up left one file on the PC: `%TEMP%\remember-env-C--Users-USER-AppData-Local-Temp-p16tpmxw2hjiq-dock--fleet-spacedock-cmd-E1-F1-S1-T1`, the cache of the resumed agent's `remember` plugin (the clean-up section below says these were removed by hand before). Looking into it found a second fault. The Windows clean-up line joined its `for` loops with `&`, and cmd reads `for ... do (...) & next` as one loop whose body includes `next`. So when no Claude project folder matched, the Codex rollout loop never ran. Fixed in `dev/teleport-hosts.ts` (`sessionCleanup`): each loop is wrapped in its own parentheses, and a third loop deletes `%TEMP%\remember-*<session>*` (on the host, the script deletes `remember-*<session>*` in its temporary folder). The fixed line was run on the PC and removed run 7's leftover file. Check: `bun test test/teleport-hosts.test.ts` (on Unix the line runs in a throwaway home: it removes this run's files and leaves the others).

**Run 8** (with that fix, 4e602ec6): the PC's agent answered `harbour2604`, the repeat changed nothing, and the clean-up removed the PC's two Claude project folders and its `remember-env-*` file itself. Checked afterwards: no `p16tp` file or folder in the PC's `%TEMP%`, `.claude\projects` or `%LOCALAPPDATA%\herdr-core`, and none in the Mac's `/tmp`, `$TMPDIR`, `~/.local/state/herdr-core` or `~/.claude/projects`. On the PC's default herdr-core, only `hc machine ls` and `hc ls` were run, to read it; nothing was added to it, started in it or stopped.

## Mac to PC, 19 Dec: blocked by hc, not by Claude or Codex

(Superseded by the section above: the refusal came from the PC-orchestrated path, not from `hc`.)

The Mac's Claude Code login is valid again (`claude auth status`: loggedIn, expires 2027-01-17), and main now has the Codex model fix (P10.SS1.SH1.T147). Runs: `teleport-runs/mac-pc-5.txt`, `mac-pc-6.txt`.

1. Run 5: `mkdir on mac exited 255: Host key verification failed`. The script reached the Mac as `macstudio@MacStudios-Mac-Studio.local`, which has no known host key. Fixed: the script now uses `macstudio@10.0.0.214`, the target the fleet already registers.
2. Run 6: both private cores came up (PC and Mac). Then `hc machine add princ@10.0.0.12 --name pc --session <private>`, run on the Mac, failed: `cannot reach princ@10.0.0.12: operable program or batch file.` ssh from the Mac to the PC works by hand, and the same `hc machine add` **without** `--session` works. `--via` with a wrapper that sets `HC_SESSION` on the PC fails the same way (hc probes with an sh line, which the PC's cmd cannot run). So `hc` 0.1.23 run from a Unix machine cannot reach a Windows machine's private session. PC to ROG worked because both ends are Windows.

Without that, the Mac's teleport reaches the PC only through the PC's default herdr-core, which this task's rules forbid, so I did not. Both cores and temporary folders were removed; checked clean on the Mac and PC.

Needs: an `hc` that can add a Windows machine with `--session` from a Mac, or a decision to allow the PC's default core for the Mac leg.

## Earlier Mac to PC attempts (18 Dec): not proven

- Claude Code: the Mac's login has expired (First Mate note, 18 Dec); only the owner can renew it.
- Codex (the brief's fallback), three runs:
  1. Run 1 (installed fleetctl 0.10.3): Codex's update menu was not answered and its session was never found. Both are fixed by P16.SS1.SH1.T4, now merged into this branch.
  2. Run 2 (this branch): "The model `gpt-5.1-codex-mini` does not exist or you do not have access to it". The `codex` class's cheap model is stale, as T4 recorded.
  3. Run 3 (`--model gpt-6-luna`, the model T4 used): dispatch worked and recorded `ship.session`, but the first turn sat at `Working (5m 00s)` with no reply. Codex's own log on the Mac (`~/.codex/logs_2.sqlite`) shows `http/request send failed ... error_is_connect=true` and `WebSocket protocol error: Connection reset without closing handshake` in that window, the same as T4's runs 8 to 10. The Mac's Codex is set to the OmniRoute provider (`https://10.0.0.214:20128/v1`), which answers 401 to a request without a key, so it is up. Why the turns never complete was not found.
  4. Run 4 (19:28, after merging main with T4's fixes, `--model gpt-6-luna`): the same. Dispatch recorded `ship.session`, and the first turn sat at `Working (5m 01s)` with no reply (`teleport-runs/mac-pc-4.txt`). The Mac's Codex has not finished a turn from 18:16 (T4's run 8) to 19:33.
  5. Without fleetctl or herdr-core (19:39): `codex exec --skip-git-repo-check --model gpt-6-luna "Reply with the single word OK." < /dev/null` in a temporary folder on the Mac printed its header and the prompt, then nothing for 120 s. So the fault is in the Mac's Codex and its provider, not in dispatch or teleport. The probe's rollout and folder were deleted.
- OpenCode is not a class teleport can move (only `claude-code` and `codex` keep their conversation in one copyable file).

The Mac leg needs either the owner to renew Claude Code's login on the Mac, or the Mac's Codex able to finish a turn. Then run `bun dev/p16-teleport-proof.ts --from mac --to pc --class claude-code` (or `--class codex --model gpt-6-luna`).

## Defects found and fixed

1. **No real dispatch could be teleported.** Dispatch writes its `ship.session` just before its `ship.dispatch` record. `teleportTask` looked for the session only after the dispatch and refused every real Task with "its native session is unavailable: no native session was recorded" (run 3 of PC to ROG). The unit test's stand-in ledger wrote them the other way round, so the tests passed. Fix: `teleportTask` uses `dispatchSession` (from P16.SS1.SH1.T4, merged into this branch), which looks after the dispatch, then just before it. Test: `test/teleport.test.ts` now writes the records in a real dispatch's order, and a new case covers a session written after the dispatch (a resumed Task). With the old code, 8 of the file's 18 tests fail.
2. Proof-script mistakes of my own, fixed before the passing run: Claude Code's finished turn shows as `done`, which my waiter did not take as idle (run 2), and the clean-up of Claude project folders on the PC failed to quote its path (exit 123).

## Seen, not fixed (for the supervisor)

- The ROG's ledger records the arrival as `"from":"windows","to":"windows"`: both Windows machines call themselves `windows` in their own fleet settings, while the source records `to: "rog"`.
- The agent resumed on the ROG started in `manual mode`. The PC's agent was in `auto mode`, so the permission mode did not come across with the conversation.
- herdr-core on Windows ignores a PATH given to `hc server start`, so a private build cannot be put in front of the installed fleetctl for the target's half.

## Clean-up

Each run stopped every private core it started. Runs 2 and 3 of PC to ROG left two Claude project folders each on the PC (the quoting mistake above), and run 3 left its temporary folder there. The agents' `remember` plugin also left small `remember-*-p16tp*` cache files in the PC's temp folder. All of these were removed by hand. Checked after the last run: no `p16tp` file or folder in the temp folder, `.claude/projects` or herdr-core's state folder on the PC and the ROG; none in `/tmp`, `~/.local/state/herdr-core` or `~/.claude/projects` on the Mac; no Codex rollout of these runs left in the Mac's `~/.codex/sessions`. The only hc processes on the PC are the default core's, running since 16 Dec. No terminal, core or agent process from these runs is still running.
