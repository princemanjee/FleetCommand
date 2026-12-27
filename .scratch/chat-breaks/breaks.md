# The chat, used as the owner uses it: what is broken

Task P30.SS2.SH4.T7, step A, 27 December 2026. The chat was used in a hidden Herdr window on the PC with made-up data
(`dev/p30-sh4-t7-chat-window.ts`), LCARS look, 4096x2112 at 150%, on the Dashboard, a project page, a plan page and in the
Orchestrator's terminal tab. File and line are those of `main` at e2283191. The pictures are in the berth's
`.fleet/shots/`, which git ignores. They show the light colours: the dark theme did not take in these runs.

Breaks 1 to 8 are the eight of the Task's brief; 9 to 13 were found here.

All 13 are fixed on the Task's branch, each with a test (`test/fleet-view-chat-owner-use.test.ts`,
`test/p30-sh4-t7-typed-lines.test.ts`). Four more were seen in the pictures of the fixed chat, and are fixed too:

- 14: a sent line lost its mark ("Delivered") as soon as the shared history had it.
- 15: back from the full width, the list stood hours back and not at the newest line.
- 16: after a restart on a project page, the lines went to the team and no longer to the First Mate picked before.
- 17: the ring round a picked agent's icon ran through its name.

The review of 9fe7e6ef found four more, all fixed with a test:

- 18: a wake, a task notification, a nudge or an interrupt in the middle of the work took the answer to the owner's line away
  (30 of 64 lines in a real First Mate's transcript, 2 of 5 in the Orchestrator's; now none in either).
- 19: words of the owner's glued to a wake or a nudge in one prompt were lost, or kept with the program's words.
- 20: lines read hours late (the first stop after an install) stood in the chat as new.
- 21: notices covered who gets the line and the box. Herdr gives them one place, so with the chat open they open again beside it.

Seen in the pictures of those, and fixed:

- 22: an answer stood twice for a moment, until the window's own write of it came back.
- 23: a line that grew above it pushed the end of the newest answer under the box.

Not ours: Herdr's own "Updated to ..." note stands at the window's bottom right and touches the last line under the box in the
plain look. A mod cannot move it; it goes with its ×.

## 1. The full chat opens only through the First Mate button

- Does: on the Dashboard, or in a terminal tab, runs "Toggle chat full width".
- Sees: nothing happens. No chat, no strip, no button of the chat's own is on the page.
- Should see: the full chat, from the command, from the chat's own button, and from a click on the closed strip.
- Cause: `mods/fleet-view/palette.js:56` only flips `mp.chatFull`; a hidden chat draws an empty panel and a closed one
  returns before it looks (`chat.js:1822`, `chat.js:536`). `mods/fleet-view/toolbar.js:57` hides the whole column, strip
  included, on 15 of the 17 kinds of page.
- Pictures: `t7-list-a/01-dashboard-chat-full-command.png`, `t7-list-a/02-terminal-tab-chat-full-command.png`.

## 2. The Orchestrator's lines are not in the chat

- Does: reads the chat after the Orchestrator wrote to them.
- Sees: no line of it, though the ledger holds one.
- Should see: the line, under the Orchestrator's name.
- Cause: `chat.js:68` `mainVoices` names the First Mate and the Director only; `chatkept.js:18` `VOICES` likewise.
- Picture: `t7-list-b/12-after-both-answered.png`.

## 3. The Orchestrator's answers in its terminal never reach the chat

- Does: types a line in the Orchestrator's terminal; it answers there.
- Sees: neither the line nor the answer in the chat.
- Should see: both, once each.
- Cause: `src/orchestrator.ts` `prepareOrchestratorFolder` writes no `.claude/settings.json`, so no hook reads its
  transcript; `src/chat-answer.ts` writes every answer as `first-mate`.
- Picture: `t7-list-b/12-after-both-answered.png` (its terminal shows both).

## 4. An answer to a line that came in the middle of a turn is lost

- Does: writes to the First Mate while it works.
- Sees: the line, and no answer; in the real chat of 27 December 00:14 the word "Read" stood as the answer.
- Should see: the First Mate's answer, once.
- Cause: `lib.js:5115` `TOOL_CALL` does not know a bare tool heading, so the window's screen reader kept "Read" as the
  answer; then `src/mailbox.ts` `alreadyAnswered` counts any answer in the thread, whatever its words, and the Stop hook
  leaves the real one out.
- Pictures: `t7-list-b/11-line-sent-mid-turn.png`, `t7-list-b/12-after-both-answered.png`.

## 5. A line typed in an agent's own terminal is kept nowhere

- Does: types in the Orchestrator's (or the First Mate's) terminal itself.
- Sees: the line is not in the chat and not in the kept inputs.
- Should see: every line they type, kept and listed.
- Cause: only the chat's own box writes to the backup (`ownerkeep.js`); nothing reads what is typed in a terminal.
- Evidence: `fleetctl owner-inputs` in the run listed one line, the one sent from the chat.

## 6. Lines between the First Mate and the Orchestrator fill the chat

- Does: reads the chat.
- Sees: "first-mate → orchestrator" reports between their own lines and the answers to them.
- Should see: those in the Orchestrator's own box.
- Cause: `chat.js:75` `mainLine` looks at who wrote a line, not at whom it is for.
- Picture: `t7-list-b/12-after-both-answered.png`.

## 7. A line that is not delivered

- Does: sends a line while it cannot be delivered.
- Sees: for the First Mate it is kept and tried again; for any other agent's terminal the words go back in the box and the
  chat shows no line. A send that never ends stays "Sending…" for good.
- Should see: the line at once with its state, "not delivered" when it fails or takes too long, and a new try.
- Cause: `chat.js:1566` `sendDirect` draws the line only after it was sent; `lib.js:4735` `sendToFirstMate` has no time limit.

## 8. The box does not say clearly who gets the line, and it cannot be changed there

- Does: opens the Orchestrator's tab and writes in the chat.
- Sees: "Message the First Mate…"; the line goes to the First Mate.
- Should see: who gets it, over the box, and one click to change it.
- Cause: `chat.js:1765` picks the First Mate whatever terminal is on show; there is no control for it.
- Picture: `t7-list-a/03-terminal-tab-first-mate-button.png`.

## 9. The full chat runs off the right edge, and "Earlier" is gone (new)

- Does: makes the chat full width in the LCARS look.
- Sees: the panel has no right edge and "Earlier" is out of view, so older lines cannot be reached.
- Should see: the whole panel, with "Earlier".
- Cause: `chat.js:480` `fullPx` takes the window's width less the sidebar, and leaves out the LCARS frame's own columns.
- Picture: `t7-list-a/04-full-chat-runs-off-the-right-edge.png`.

## 10. After a restart the chat is closed (new)

- Does: opens the chat on a page that hides it, closes the window and opens it again.
- Sees: no chat.
- Should see: the chat as it was left.
- Cause: opening it with the First Mate button is not remembered for the page (`toolbar.js` `talkFromHeader` calls
  `setChat` and not `rememberLayout`), and the page's own default is hidden.
- Picture: `t7-list-a/05-after-restart.png`.

## 11. The strip's name is cut without a mark (new)

- Sees: "orchest" under the Orchestrator's icon. Cause: `chat.js:216` cuts any name at 7 letters.
- Picture: `t7-list-b/13-project-page.png`.

## 12. Closing the full chat leaves the full width set (new)

- Does: runs the command on a closed chat, then opens the chat later.
- Sees: it opens at full width, unasked.
- Cause: the same flag as in break 1: it is set while nothing can act on it.

## 13. Full width is not kept over a restart (new, seen in the code; to be tried)

- Cause: `sidebar.js` `forceMode` sets the column to its open width at the start, and a hidden page clears `mp.chatFull`.
