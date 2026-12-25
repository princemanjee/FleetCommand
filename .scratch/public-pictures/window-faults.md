# Where the window itself is wrong (P24.SS3.SH1.T6)

Seen while the manual pictures were taken. Nothing here is fixed: it is outside the Task. The made-up fleet is set up so that the pictures do not show the first five.

| File | What is wrong |
| --- | --- |
| `mods/fleet-view/artifacts.js` (Breakdown, Map) and the Epics tab | A decision in the plan is counted as a task and as blocked. Other pages leave decisions out (`isDecision` in `counts.js`). This gave 4/10 beside 4/12, 16 beside 19 tasks and Blocked 0 beside 3. |
| `mods/fleet-view/lib.js` (the agent of a Task whose Berth is in use) | The Task gets the agent "Commander", not the agent's own name. The agent's page (`workspace.js`) then says "No task in progress" beside "Working". |
| `mods/fleet-view/chat.js` (the header) | The agent's pill does not shrink, so in a narrow chat it runs over the strip beside it. |
| `mods/fleet-view/mapview.js` | The terminal that a peek opens is counted as one more agent: 8 and 10 against 7 and 9. |
| `mods/fleet-view/dashboard.js` (`refreshUsage`) | If the second machine does not answer yet at the first read, Tokens today and Tokens per day show one machine only for five minutes, and nothing says so. |

Still to be seen in the pictures:

| File | What is seen |
| --- | --- |
| `mods/fleet-view/lib.js`, same cause as above | The agent filter of a spacedock's Tasks page says "Commander 2" and 0 for the agents that have those Tasks. |
| The Plan page's board (file not looked up) | The agent's pill is wider than its card. |
| `mods/fleet-view/shipslog.js` | The Ship's Log says "5 waiting on you", the Mailbox and the Dashboard say 4. The log counts messages to the owner, the others count questions and decisions. |

## The two files under `src/`

- `src/verify-sectors.ts`: `bun run check` has the new step `check:public`, and a test (T101) requires the remote stages to run every step of the check.
- `src/supervisor-contract.generated.ts`: made by `bun run generate:contract` from `docs/supervisor-contract.md`, where private paths and names became examples.
