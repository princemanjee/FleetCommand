# Proof: fork at a message (P21.SS3.SH1.T1, ticket 16)

Run 19 Dec 2026 from the berth `.fleet/spacedock/cmd-P21.SS3.SH1.T1` on `LAPTOP-TP0NNL4L` (Windows, Claude Code 2.1.334, Haiku), with `bun dev/p21-fork-proof.ts`. Not yet run on the Mac (work item TG3).

## How the run works

1. Starts a private herdr-core (its own `HC_SESSION` and state folder) and makes a throwaway fleet home, sample repository and bare origin in a temporary folder. The default core, the real fleet home and the owner's windows are never touched.
2. Dispatches a real Claude Code Commander on Haiku, tells it a first code word (`lantern` + 4 digits), then a second (`harbor` + 4 digits), and pushes its branch.
3. Finds the reply to the first word in the session file and runs `fleetctl fork <task> --at <that reply's uuid> --json`.
4. Asks the fork to quote the last message it was sent before the question. The answer must hold the first word and not the second. The fork's terminal never sent either word.
5. Checks the fork's Berth is at the source's pushed commit, the source's Berth commit, working tree and session file are unchanged, and the ledger's `ship.fork` and `ship.session` (`forkOf`).
6. Tears down both Tasks, stops the core, removes the temporary folder and the two Claude project folders it made.

## Runs

| Run | Result | Cause |
| --- | --- | --- |
| 1 | FAIL | Not fork: the source Claude Code inherited `CLAUDE_CODE_CHILD_SESSION` from the Claude Code session running the proof and saved no transcript ("Transcript saving is off"). Rerun with it unset. |
| 2 | FAIL | Real defect: the fork quoted the second code word. An interactive Claude Code ignores `--resume-session-at` (it had worked only in a `-p` trial). Fixed: the copied session file now ends at the chosen message (`cutAt` in `src/fork.ts`), and `test/fork.test.ts` checks the copy ends there. |
| 3 | **PASS** | |

### Run 3

```
+15s fork point: reply 85dc9d9b-ba83-488e-aec3-f6d937a2fbbf "noted" to "The first code word is lantern1652. Reply with only the word noted."
+28s fleetctl fork: new task P1.SS1.SH1.T1 at t2 in ...\p21fork-828VwL\dock\.fleet\spacedock\cmd-P1.SS1.SH1.T1, at 85dc9d9b-..., commit 0dbca83b5c68
+34s after the question, the fork's screen ends:
  | ❯ The first code word is lantern1652. Reply with only the word noted.
  | ● noted
  | ❯ Quote, word for word, the last message I sent you before this one. Reply with only that quote.
  | ● The first code word is lantern1652. Reply with only the word noted.
+34s the fork quoted the chosen message (lantern1652) and knows nothing of harbor2852
+34s the source Task's Berth and session file are unchanged
+34s ledger: {"from":"E1.F1.S1.T1","to":"P1.SS1.SH1.T1","at":"85dc9d9b-...","session":"5fda2f97-...","source":"9a902252-...","commit":"0dbca83b5c68...","class":"claude-code","fresh":false}
+34s ledger: {"task":"P1.SS1.SH1.T1","class":"claude-code","session":"5fda2f97-...","berth":"...cmd-P1.SS1.SH1.T1","sector":"windows","model":"haiku","forkOf":"9a902252-..."}
+39s RESULT PASS
```
