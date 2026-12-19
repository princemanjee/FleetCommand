# Proof: resume on the Mac, the PC and the ROG (P16.SS1.SH1.T4, ticket 11)

Run 18 Dec 2026 from the berth `.fleet/spacedock/cmd-P16.SS1.SH1.T4` (the PC), and on the ROG and the Mac from a throwaway detached worktree of this branch at `.fleet/proofs/p16-t4` inside each machine's own FleetCommand clone, removed afterwards.

## How each run works

`bun dev/p16-resume-proof.ts --class <claude-code|codex> [--model M]`, one run per Ship Class and machine:

1. Starts a **private herdr-core** (its own `HC_SESSION` and state folder, through `startCore` from the phase 1 gate) and makes a **throwaway fleet home** and sample repository in a temporary folder. The default core session, the real fleet home and the owner's windows are never touched.
2. Dispatches a real Commander on the class's cheap model. The Task holds a random code word (`lantern` + 4 digits) and asks for the one-word reply `noted`.
3. Waits for its first turn and reads the `ship.session` record dispatch wrote.
4. Runs `fleetctl recover --json` (task `running`), restarts the private core (`hc server stop`, `hc server start`: the Commander's terminal is lost mid-Task), and runs `fleetctl recover --json` again: the task must be `stopped responding` with its session `ready`.
5. Runs `fleetctl resume <task> --json`: `how` must be `resume`.
6. Waits for the resumed Commander's turn, then types "What was the code word in your task? Reply with only the code word, nothing else." The code word must appear in the text **after** that question. The model cannot see the screen's copy of the old conversation, and the new terminal never sent it the word, so a right answer can only come from the conversation it was resumed into.
7. Tears the task down (`fleetctl teardown --force`), stops the private core and deletes the temporary folder, whether the run passed or failed.

## Results

| Sector | Ship Class | Result |
| --- | --- | --- |
| PC (`PRINCE-Desktop`, Windows, Claude Code 2.1.353) | Claude Code (haiku) | **PASS** |
| ROG (`LAPTOP-TP0NNL4L`, Windows, Claude Code 2.1.334) | Claude Code (haiku) | **PASS** |
| Mac (`MacStudios-Mac-Studio`, macOS 27.2.1, Codex 0.172.0) | Codex (`gpt-6-luna`) | **Resumed into its own conversation and said the code word; the scripted question step did not finish** (see below) |
| Mac | Claude Code | **Waiting on the owner's login**: `claude auth status` on the Mac says `"loggedIn": false, "authMethod": "none"`. Only the owner can sign in again; not run. |

### PC: Claude Code, PASS

```
+0s p16 resume proof: class claude-code, model haiku, machine PRINCE-Desktop (win32)
+0s code word lantern8291
+0s private core fg12qkmxtnavba started; fleet home %TEMP%\p16resume-x6glnT\fleet-home
+5s dispatched claude-code at t1 in ...\p16resume-x6glnT\dock\.fleet\spacedock\cmd-E1.F1.S1.T1
+10s first turn done (turn 1)
+10s ledger: {"kind":"ship.session","data":{"task":"E1.F1.S1.T1","class":"claude-code","session":"ffcec0cf-f20c-4c0b-a97e-7006e38da4ef",...,"sector":"windows","model":"haiku"}}
+10s recover before the restart: running
+11s private core restarted: the Commander's terminal is gone mid-Task
+11s recover after the restart: {"state":"stopped responding",...,"session":{"status":"ready","class":"claude-code","id":"ffcec0cf-...","resume":["claude","--resume","ffcec0cf-..."]},"next":"its native session is ready: resume it (claude --resume ffcec0cf-...) in its isolated copy; ..."}
+14s fleetctl resume: how resume, preflight ready, session ffcec0cf-f20c-4c0b-a97e-7006e38da4ef, command ["claude","--resume","ffcec0cf-..."], terminal t2
+31s the resumed Commander finished the resume message (turn 1)
+33s after the question, the screen ends:
  | ❯ What was the code word in your task? Reply with only the code word, nothing else.
  | ● lantern8291
+33s the resumed Commander answered lantern8291, which this terminal never sent: it has its earlier conversation
+35s teardown exited 0: tore down E1.F1.S1.T1: closed t2; removed berth ...
+35s private core stopped
+41s RESULT PASS
```

### ROG: Claude Code, PASS

```
+0s p16 resume proof: class claude-code, model haiku, machine LAPTOP-TP0NNL4L (win32)
+0s code word lantern4694
+8s dispatched claude-code at t1 in %TEMP%\p16resume-VowkxV\dock\.fleet\spacedock\cmd-E1.F1.S1.T1
+13s ledger: {"kind":"ship.session","data":{"task":"E1.F1.S1.T1","class":"claude-code","session":"5a106684-e9cf-45b4-9c94-53b93465437c",...}}
+14s private core restarted: the Commander's terminal is gone mid-Task
+14s recover after the restart: {"state":"stopped responding",...,"session":{"status":"ready",...,"resume":["claude","--resume","5a106684-..."]},...}
+18s fleetctl resume: how resume, preflight ready, session 5a106684-e9cf-45b4-9c94-53b93465437c, command ["claude","--resume","5a106684-..."], terminal t2
+31s after the question, the screen ends:
  | ❯ What was the code word in your task? Reply with only the code word, nothing else.
  | ● lantern4694
+31s the resumed Commander answered lantern4694, which this terminal never sent: it has its earlier conversation
+33s teardown exited 0: tore down E1.F1.S1.T1: closed t2; ...
+33s private core stopped
+39s RESULT PASS
```

### Mac: Codex, resumed, question step unfinished

Run 7 (18:10, commit e51e39e) got through dispatch, `ship.session`, the core restart, `recover` (`ready`) and `fleetctl resume` (`how: resume`, `codex resume <id>`). The resumed Codex answered the resume message and, without being asked, put the code word into its report:

```
+12s ledger: {"kind":"ship.session","data":{"task":"E1.F1.S1.T1","class":"codex","session":"01a28ba3-3eb6-7492-96c5-6818eb188784",...,"sector":"macos","model":"gpt-6-luna"}}
+12s private core restarted: the Commander's terminal is gone mid-Task
+12s recover after the restart: {"state":"stopped responding",...,"session":{"status":"ready","class":"codex","id":"01a28ba3-...","detail":"session file ~/.codex/sessions/2026/12/18/rollout-2026-12-18T18-11-01-01a28ba3-....jsonl","resume":["codex","resume","01a28ba3-..."]},...}
+18s fleetctl resume: how resume, preflight ready, session 01a28ba3-3eb6-7492-96c5-6818eb188784, command ["codex","resume","01a28ba3-..."], terminal t2
  | › Your terminal stopped and you were resumed into your own conversation. Carry on with Task E1.F1.S1.T1 from where you left off, commit your work and report with fleetctl report.
  | • I retained the code word. This task has no file changes to commit, so I'll report the completed deliverable from the berth.
  | • Ran fleetctl report done "Remembered the code word lantern1439"
  |   └ reported done: da6587bf-2f5e-4e8d-b897-bae2b0066a02
+319s FAIL: still working after 300 s
```

The new terminal never sent `lantern1439`, so Codex had its own conversation back. The script still failed because herdr-core reported the resumed Codex terminal as `working` for 300 s while its screen sat at the idle `› Ask Codex to do anything` prompt, so the question was never typed. Runs 8 to 10 (18:16 to 18:32) never got past Codex's **first** turn: each stayed at `Working (5m 01s • esc to interrupt)` with no reply and no error in the rollout.

**Cause, found by task P10.SS1.SH1.T147 (corrects the earlier reading of connection failures):** the Mac's Codex account was out of quota. Codex's own log (`~/.codex/logs_2.sqlite`, thread `01a28ba3-3eb6-...`) shows the resumed turn ran `fleetctl report done` at 18:11:20, needed one more model reply, and at 18:11:25 logged `retrying response stream ... retries=1 max_retries=5 delay=222756.999737916s error_kind="rate_limit_exceeded"`: a retry 62 hours later. The turn never ended, so Codex really was still working and herdr-core reported it correctly; the composer line Codex draws under its output is there while it works too. Runs 8 to 10, and later turns up to 19:28, logged the same `rate_limit_exceeded` with retries 20 to 62 hours away. On the PC, a Codex 0.172 resumed in a private core with a throwaway Codex home reported `idle`, then `working` and `done` for each of two further turns, and answered the code word, so resume itself is sound. The fix: the watcher's quota pass now reads Codex's log and holds a Codex Commander waiting out a usage limit (`src/codex-limit.ts`, `test/codex-limit.test.ts`).

## Defects found and fixed on this branch

Each was found by these runs, and each has a test that fails without its fix.

1. **Claude Code 2.1.353's trust prompt was not answered.** It now asks "Trust this folder?", or "Trust this repository?" inside a git repository, in place of "Is this a project you created or one you trust". Dispatch into any new folder failed after 180 s as `still blocked`. Fix: two entries in `CLAUDE_START_PROMPTS` (`src/adapters.ts`) that select "Yes, I trust this ...". Test: `test/adapters.test.ts` ("Claude Code 2.1.353's wording ...").
2. **recover and resume found no session for any real dispatch.** Dispatch writes `ship.session` just *before* its `ship.dispatch` record, but `recover` (`src/teardown.ts`) and `resume`/`taskPreflight` (`src/resume.ts`) looked only *after* the dispatch record, so every real Task read `unavailable: no native session was recorded`. The T1 to T3 unit tests had written the records the other way round. Fix: `dispatchSession` (`src/session-preflight.ts`) also takes the session written just before the dispatch, never one from an earlier dispatch. Tests: `test/resume.test.ts` ("a session recorded just before its dispatch record ...").
3. **Codex's update menu was not answered.** Codex 0.172 opens on "Update available ... 1. Update now 2. Skip 3. Skip until next version" when a newer release (0.179) is out, and dispatch failed after 180 s as `still starting`. Fix: a Codex trust-prompt entry that presses Esc (skip); a worker never updates the program. Test: `test/adapters.test.ts` ("Codex's update menu is skipped with Esc, never updated").
4. **Codex's rollout id was never found.** Codex 0.172's first rollout line (`session_meta`) is 19,323 bytes, because it now carries the instructions. The finder read only the first 16,384 bytes, the JSON did not parse, and no Codex dispatch recorded its session. Fix: `firstLine` (`src/native-session.ts`) reads to the first newline (at most 4 MiB). Test: `test/native-session.test.ts` ("a session_meta line longer than one read ...").
5. **An answered Codex 0.172 session was called empty.** Codex 0.172 writes no `event_msg agent_message`; the answer is only a `response_item` message with role `assistant`. Fix: `transcriptStatus` (`src/session-preflight.ts`) counts that as a turn. Test: `test/recover-advice.test.ts` ("a Codex 0.172 rollout ...").

## Found, not fixed (for the supervisor)

- **Codex's cheap model is stale.** `cheapModel: "gpt-5.1-codex-mini"` for the `codex` class gets "The model `gpt-5.1-codex-mini` does not exist or you do not have access to it" on the Mac. The Mac's Codex lists `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6-luna` ("Fast and affordable model for easier tasks"), `gpt-5.6-luna` and others. The proof ran with `--model gpt-6-luna`. Choosing the class's default model was left to the supervisor.
- **A resumed Codex terminal stayed `working` to the core** while its screen was idle (run 7 above). Found by P10.SS1.SH1.T147: a usage-limit retry 62 hours away, not resume; now held by the watcher's quota pass. The cheap model is now `gpt-6-luna` (same task).

## Clean-up

Every run stopped its private core and removed its temporary folder (the PC's third run hit `EBUSY` on removal; the folder was deleted by hand and the script now retries). On each machine the throwaway worktree `.fleet/proofs/p16-t4` was removed, and the native-session files these runs made (`~/.claude/projects/*p16resume*` on the PC and the ROG, `~/.codex/sessions/.../rollout-*` whose `cwd` was a `p16resume-` folder on the Mac) were deleted. No terminal, core or agent process from these runs is left running.

## Check

`bun run check` on the branch: see the done report.
