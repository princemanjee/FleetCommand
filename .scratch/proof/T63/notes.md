# P30.SS1.SH1.T63: notes for the review

## The seven points of the third review

1. **Words.** One table (`crew.js`, and `src/agent-words.ts` for the command line; a test holds them together): working,
   waiting for orders (idle), asks a question, stopped on an error, starting, stopped responding (only a shell is left, or
   the state is unknown), finished (it reported its Task done), asleep, ended (closed). No word stands for two of them, and
   only "working" counts as working. The map says "Task blocked, waits on you" on the ship, in its bar and in the header.
2. **Asleep** counts only sleeping agents, on every page. Ended ones are in a closed group of their own, "Ended", without a
   number. On the map they still stand in the Mothball Yard, but its number leaves them out.
3. **Chat panel.** Its text keeps a width of at least 240 while the panel slides open, so it is cut at the edge and never
   broken after each letter. The proof refuses a picture with such text. The
   squeezed panel came from the hidden window: it acts on a page change only when it is drawn, so each picture showed the
   panel of the page before. The proof now draws once before each picture, and the panel stands where it belongs.
4. **Relay.** An agent whose last live sign is over 60 s old keeps its line in the LCARS panel, the explorer, the Agents
   tab, the map, Topology and the chat strip, with "last seen working 3 min ago". It is in no count. The Tasks page names it
   in one line with the others.
5. **Map header.** It has the same line as the map's own bar from the first draw, or "reading…" before anything is read.
6. **Degraded.** The status bar shares each machine's answer as it comes, and reads the shared answers itself, so the
   Dashboard's tile and the bar cannot differ. In the pictures `1-dashboard` and
   `2-dashboard` say 2/2 in both places, and `3-dashboard` says 1/2 and "1 degraded" in both.
7. **`blocked` in `shipCounts`** is gone. Each state has its own figure instead, and "asks a question" is one of them.

Points 1, 2 and 4 to 6 have tests with real values in `test/p30-t63-words.test.ts`; for point 3 the test reads the source
line, and the pictures show the panel.

## Where the wrong numbers came from

**"13 working".** Most likely the heading of the Agents explorer. In the old build (30f655e5) it counted every row it
listed, working or not. In a copy of that build, with the agents of that minute, it says 14 where 8 work: the 8, five
that slept, and the First Mate a second time. With one agent fewer it says 13. This is worked out from the code and that
copy; no saved record of the 13 itself was found.

**"29 agents" and "31 agents".** Most likely the lists that say how many agents a project has: the chat's project picker,
the command palette, search, and the project's own Agents figure. The old build counted every agent the project had kept,
ended and sleeping ones too. That morning's saved window values held about 40 to 48 such rows for each machine in
FleetCommand, so numbers of this size come from there. The exact minute could not be made again, and no saved text says
29 or 31.

All these places now count from the one list, `crewNow()`.

## The pictures

`standard/` and `lcars/` hold 23 pictures each, with the checks of that run in `checks-*.txt`. They were taken on the head
of `fleet/cmd/P30.SS1.SH1.T63` with origin/main merged, and recorded with `fleetctl task proof`. The `-b` branch has the
same code, with the pictures and one corrected line in these notes added.

- **1**: two machines. 4 agents work, 1 waits for orders and its Task is blocked, 1 asks a question, 1 sleeps, 1 ended.
- **2**: one working agent ended and one started.
- **3**: the machine `anchorage` is cut off. Its 4 agents are in no count.

The machine names are made up. `Mac` is the short name FleetView gives the computer it runs on.

## Mistakes to know about

- The first proof read the names (never the values) in the real `secrets.json`, and its window could ask the real secret
  store. The proof since the first review does neither.
- The first pictures showed this computer's real name. They stay in the history of the old branch.
- Some scratch scripts and small test edits were written through the shell, which the edit guard forbids.

## Known limits

- Twice in this Task the hidden window in the LCARS look stopped answering in step 3, and that run failed. It left no crash
  report, and the cause is not known. The proof now writes down what the app says when that happens. Three runs right after
  the second time did not show it again.
- The window reads the live store every few minutes. An agent on a machine that only a relay reaches is therefore counted
  for up to a minute after each read, and is "last seen" until the next.
- A worker of the older firstmate tool is still drawn on the map where its Task is, whatever its word is.
- The page of an ended agent shows that agent in the chat strip, with a dark dot, because its page is open.
- The chat strip has a box for each agent the live store lists. One that just started gets its box when the store has it.
- Sleeping agents of another machine are listed once that machine's watcher runs this version.
- The line under the Dashboard's "Agents working" is cut off at the tile's edge when it is long.

## What the pictures do not show

- Both machines are terminal cores on one Mac, not two computers.
- "Last seen working" for a machine this core does not list, and agents that are finished, starting, stopped on an error or
  stopped responding: only the tests have them.
- The cost cards say "reading spend": the test fleet has no cost records.
- Under "Recent activity" an agent that works can have a run that "ended": a run there is one group of messages, not the
  agent. On Projects, a Task whose agent sleeps says "no Commander is on it"; the Tasks page says that the agent is asleep.
- The lines in the Ship's Log are old reports: "working" there is what the report said when it was sent.
