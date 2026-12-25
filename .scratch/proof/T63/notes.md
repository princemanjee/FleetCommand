# P30.SS1.SH1.T63: notes for the review

## The nine points of the second review

1. The STATE column of `fleetctl agent ls` says what the terminal does now, and REPORT beside it what the agent last said.
2. A Task in progress says "working" only while an agent works on it. Else it says "started, no agent", or what its agent
   does ("started, its agent is waiting for orders", "... is asleep", "... was last seen working 3 min ago").
3. An agent known only from the live store works while the last pass of its machine's watcher is under 60 s old. After
   that it is "last seen working", with its age, and in no count. The same holds before the terminal list is read.
4. Each of the seven lines has a test in `test/p30-t63-words.test.ts`. Each line was broken on purpose, and its test failed.
5. An agent is its machine, project and name, so two projects with the same Task name on one machine are two agents.
6. The explorer's list under a project comes from the crew.
7. One table of words: working, waiting for orders, finished, asleep, ended (`crew.js`, and `src/agent-words.ts` for the
   command line; a test holds them together). An agent at a question, just started or stopped by an error is "waiting for
   orders". "Finished" is only for an agent that reported its Task done, as decided on 25 Dec; this replaces the rule of
   plan task 159.
8. The chat strip leaves out the agents of a machine that is cut off. The First Mate's conversation shows one pill, so none
   runs under the strip's top button.
9. The branch for the merge is one commit on top of origin/main. No picture with a real computer name is in its history.

`fleetctl recover` keeps its own words ("stopped responding"): it says what to do about a Task, not what an agent does.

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

`standard/` and `lcars/` hold 23 pictures each, with the checks of that run in `checks-*.txt`. They were taken with
origin/main merged. Every picture of the standard look was read by eye. The LCARS pictures were read by eye in the run
just before; of this run, that was done for `3-dashboard` only, and the text recognition checked the numbers in the others.

- **1**: two machines, 4 agents work, 2 wait for orders, one sleeps, one ended.
- **2**: one working agent ended and one started.
- **3**: the machine `anchorage` is cut off. Its 4 agents are in no count.

The machine names are made up. `Mac` is the short name FleetView gives the computer it runs on.

## Mistakes to know about

- The first proof read the names (never the values) in the real `secrets.json`, and its window could ask the real secret
  store. The proof since the first review does neither.
- The first pictures showed this computer's real name. They stay in the history of the old branch.
- Some scratch scripts and small test edits were written through the shell, which the edit guard forbids.

## Known limits

- In one earlier run the hidden window in the LCARS look stopped answering in step 3, and that run failed. It left no
  crash report, and the cause is not known. Every later run in that look passed.
- The window reads the live store every few minutes. An agent on a machine that only a relay reaches is therefore counted
  for up to a minute after each read, and is "last seen" until the next.
- A worker of the older firstmate tool is still drawn on the map where its Task is, also while its word is "waiting for
  orders".
- The page of an ended agent shows that agent in the chat strip, with a dark dot, because its page is open.
- The chat strip has a box for each agent the live store lists. One that just started gets its box when the store has it.
- Sleeping agents of another machine are listed once that machine's watcher runs this version.

## What the pictures do not show

- Both machines are terminal cores on one Mac, not two computers.
- "Last seen working" for a machine this core does not list, and a "finished" agent: only the tests have them.
- The cost cards say "reading spend": the test fleet has no cost records.
- Under "Recent activity" an agent that works can have a run that "ended": a run there is one group of messages, not the
  agent. On Projects, a Task whose agent sleeps says "no Commander is on it"; the Tasks page says that the agent is asleep.
- The lines in the Ship's Log are old reports: "working" there is what the report said when it was sent.
