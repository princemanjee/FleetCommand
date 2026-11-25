# 19: The page lists agents and opens their terminals

**What to build:** The page also lists each running agent with its task and state, and opens that agent's terminal when the owner clicks it, every time.

**Blocked by:** 17

**Status:** done (accepted by the supervisor, 2026-11-25)

- [x] Each running agent is listed with its task and state
- [x] Clicking an agent always opens that agent's terminal, also after a page change
- [x] Tested against the stand-in Herdr

## Try it (the owner runs these)

1. With one agent running, click it on the page: its terminal opens.
2. Switch page and back, click again: the same terminal opens.

## Comments

Ready for the owner's review. The Tasks page now starts with "Running agents": one row for each agent `fleetctl agent ls --json` lists (an ended one is left out), with its task id and title and its state in plain words (working, waiting, waiting on you, ready for you, starting, stopped with an error). The task is the one whose `fleetctl dispatch` gave the terminal its name (`cmd-<task id>`), or a task fleetctl names on the row. Clicking a row focuses that agent's terminal (`agent.focus`) and brings the terminals to the centre, every time, whatever page was shown before. When `fleetctl agent ls` cannot be read (for example no Herdr core is running) the section says so with fleetctl's own reason, not "no agents". Verified by `test/tasks-page.test.ts`: the state words and the task matching; against the stand-in Herdr, the agent rows with task and state, the plain reason when no core runs (from the real fleetctl), and a click that opens the same terminal before and after switching to the dashboard and back through the activity bar. Not run in the owner's window.
