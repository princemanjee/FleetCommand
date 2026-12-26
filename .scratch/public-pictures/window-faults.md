# Where the window itself is wrong (P24.SS3.SH1.T6)

Seen while the manual pictures were taken. Nothing here is fixed: it is outside the Task. The made-up fleet is set up so that the pictures do not show those in the first table.

| File | What is wrong |
| --- | --- |
| `mods/fleet-view/artifacts.js` (Breakdown, Map) and the Epics tab | A decision in the plan is counted as a task and as blocked. Other pages leave decisions out (`isDecision` in `counts.js`). This gave 4/10 beside 4/12, 16 beside 19 tasks and Blocked 0 beside 3. |
| `mods/fleet-view/lib.js` (the agent of a Task whose Berth is in use) | The Task gets the agent "Commander", not the agent's own name. The agent's page (`workspace.js`) then says "No task in progress" beside "Working". |
| `mods/fleet-view/chat.js` (the header) | The agent's pill does not shrink, so in a narrow chat it runs over the strip beside it. |
| `mods/fleet-view/mapview.js` | The terminal that a peek opens is counted as one more agent: 8 and 10 against 7 and 9. |
| `mods/fleet-view/dashboard.js` (`refreshUsage`) | If the second machine does not answer yet at the first read, Tokens today and Tokens per day show one machine only for five minutes, and nothing says so. |
| `mods/fleet-view/lib.js`, same cause as the "Commander" line above | The agent filter of a spacedock's Tasks page said "Commander 2" and 0 for the agents that have those Tasks. In the pictures each agent's folder is a git clone, not a worktree, so the filter counts right. |
| `mods/fleet-view/shipslog.js` (`waitingOnOwner`) | The Ship's Log counts every message to the owner without an answer as "waiting on you"; the Mailbox and the Dashboard count questions and decisions. It said 5 beside 4. In the pictures one message goes to the First Mate instead, so both say 4. |
| `mods/fleet-view/spendview.js` (the MemPalace line) | The notes of all machines are joined without a machine's name, so two machines without a MemPalace give the same words twice. In the pictures both machines have an empty one. |
| `mods/fleet-view/lib.js` (the secrets' `shared_spacedocks`), `mods/fleet-view/secrets.js` (`projName`) | A secret shared with a project of another machine shows as `local:<project>`: the name is looked up as if the project were on this machine. In the pictures a machine's secrets are shared with its own projects only. |
| `mods/fleet-view/vmview.js` (Avg RAM, Avg CPU) | The average is taken from this machine's exact figure and the other machine's rounded one, so two windows can differ by 1 (63 and 62). The made-up figures are chosen so that both round the same. |

Still to be seen in the pictures:

| File | What is seen |
| --- | --- |
| The Plan page's board (file not looked up) | The agent's pill is wider than its card. |

## The one file under `src/`

- `src/verify-sectors.ts` is as on main again: main has the `check:public` step now.
- `src/supervisor-contract.generated.ts`: made by `bun run generate:contract` from `docs/supervisor-contract.md`, where private paths and names became examples.
