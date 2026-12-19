# Proof: rewind a conversation, and the Berth when asked (P21.SS3.SH1.T2, ticket 17)

Run 19 Dec 2026 from the berth `.fleet/spacedock/cmd-P21.SS3.SH1.T2` on `LAPTOP-TP0NNL4L` (Windows, Claude Code 2.1.334, Haiku), with `bun dev/p21-rewind-proof.ts`. Not yet run on the Mac (work item TG3).

## How the run works

1. Starts a private herdr-core (its own `HC_SESSION` and state folder) and makes a throwaway fleet home, sample repository and bare origin in a temporary folder. The default core, the real fleet home and the owner's windows are never touched. `CLAUDE_CODE_CHILD_SESSION` is unset first (the fork proof's first run found that a Claude Code started from another one saves no transcript).
2. Dispatches a real Claude Code Commander on Haiku and tells it a first code word (`lantern` + 4 digits). The Berth gets a commit. A few seconds later the rewind point is noted (a time, as the Chat tab's "Rewind to here" on the next message gives it), then a second code word (`harbor` + 4 digits) and a second commit, pushed, and uncommitted work.
3. `fleetctl rewind <task> --to <time> --json`; the agent is asked to quote the last message it was sent before the question. The answer must hold the first word and not the second; the Berth must be unchanged.
4. `fleetctl rewind <task> --to <time> --berth --json`; the same question and answer, then: the Berth is at the first commit with no changes, the backup branch's parent is the second commit and it holds the uncommitted work, origin has the backup branch and the Task branch moved back.
5. Reads the two `ship.rewind` records, tears the Task down, stops the core, removes the temporary folder and the Claude project folder it made.

## Runs

| Run | Result | Cause |
| --- | --- | --- |
| 1 | FAIL | Real defect: the conversation part passed twice, but the Berth rewind (after the first rewind) stayed at the second commit. The commit recorded at a message is the last one before the next message the agent got; in the session the first rewind made, the next message after the cut point was the proof's later question, so the turn seemed to end after the second commit. Fixed: the turn is read in the oldest session file the message was first written in (`rewoundFrom` in `src/rewind.ts`, following `ship.session`'s `rewindOf`), and `test/rewind.test.ts` covers a rewind, more talk, then a Berth rewind. |
| 2 | **PASS** | |

### Run 2

```
+26s told both words; commits ce98fe0eda6e (first) and 93c51f1dbeea (second, pushed), work left uncommitted; rewind point 2026-12-19T14:02:37.351Z
+30s fleetctl rewind: to 58177023-..., session eccc23e4-... (from 296b702c-...), agent at t2
+36s rewind: after the question, the screen ends:
  | ❯ The first code word is lantern9147. Reply with only the word noted.
  | ● noted
  | ❯ Quote, word for word, the last message I sent you before this one. Reply with only that quote.
  | ● The first code word is lantern9147. Reply with only the word noted.
+36s rewind: the agent quoted lantern9147 and knows nothing of harbor2248
+36s without --berth the Berth is unchanged (same commit, same uncommitted work)
+40s fleetctl rewind --berth: to 58177023-..., Berth 93c51f1dbeea -> ce98fe0eda6e, backup fleet/backup/E1.F1.S1.T1-20261219-140253, pushed fleet/backup/E1.F1.S1.T1-20261219-140253, fleet/cmd/E1.F1.S1.T1, agent at t3
+44s rewind --berth: after the question, the screen ends:
  | ❯ The first code word is lantern9147. Reply with only the word noted.
  | ● noted
  | ❯ Quote, word for word, the last message I sent you before this one. Reply with only that quote.
  | ● The first code word is lantern9147. Reply with only the word noted.
+44s rewind --berth: the agent quoted lantern9147 and knows nothing of harbor2248
+45s with --berth the Berth is at the first commit; the backup branch holds the second commit and the work, on origin too
+45s ledger: {"task":"E1.F1.S1.T1","to":"58177023-...","asked":"2026-12-19T14:02:37.351Z","berth":false,"backup":null,"session":"eccc23e4-...","source":"296b702c-...","class":"claude-code"}
+45s ledger: {"task":"E1.F1.S1.T1","to":"58177023-...","asked":"2026-12-19T14:02:37.351Z","berth":true,"backup":"fleet/backup/E1.F1.S1.T1-20261219-140253","from":"93c51f1dbeea...","commit":"ce98fe0eda6e...","savedWork":true,"session":"21cf2922-...","source":"eccc23e4-...","class":"claude-code"}
+45s private core stopped
+45s RESULT PASS
```

## The Chat tab

`test/fleet-view-rewind-click.test.ts` draws the Task panel's Chat tab with FleetView's own code (recorded elements, no window): the message row has its menu button, the open menu lists Fork from here, Rewind to here and Rewind to here with the Berth, the first click on Rewind to here only asks, the second runs `fleetctl rewind P1.T2 --repo /w/dock --to <the message's time>`, and Fork from here runs `fleetctl fork P1.T2 --repo /w/dock --at <time>`. Not yet clicked in a real FleetView window: that is the owner's "Try it" step and work item TG3 on the Mac; the window here is the owner's live install.
