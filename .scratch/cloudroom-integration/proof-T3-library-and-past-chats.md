# Proof: lessons from the PRM library and past chats (task P15.SS3.SH1.T3)

Run on the PC, 19 Dec 2026, from the task's isolated copy, against the real PRM library
(`W:\Code\GitHub\PRMLLMLibrary`), the real Hindsight on the Mac and this machine's real Claude Code
transcripts. Nothing was written to the library.

## `fleetctl lesson list`

`bun src/cli.ts lesson list` printed 151 lines, every one a library lesson (the fleet has no other active
lessons now). By page:

```
     77 lib:rule-pack:
     15 lib:retro:fleetcommand
     32 lib:retro:fleetcommand-cloudroom
      7 lib:retro:gambitchess
     16 lib:retro:mps-open
      4 lib:failure-log:pattern
```

`lib:retro:fleetcommand-cloudroom` is a retrospective that landed in the library while this task ran
(library commit `1706b15`, 00:20 CST): it showed up at the next read without anything else being done.

Three of the lines:

```
lib:rule-pack:3.1  [fleet/fleet]  Loop until it works, then land: "Test, Review , Fix, repeat till its all working then Commit Push Merge, resolve conflicts." No reminder needed; if he has to remind you, you failed.  (source: library:skills/prm-rules/rule-pack.md#3. Finishing and landing work)
lib:retro:fleetcommand:1  [fleet/fleet]  Keep: Quote the owner's words exactly and keep the plan's reading apart [`docs\decisions.md`]. ...
lib:failure-log:pattern:1  [fleet/fleet]  Nearly every entry is the same shape at different scales: reasoning about what the code or the system should do, instead of reading what it does, and then reporting the reasoning as a result. ...
```

`lesson list --json` ended with:

```
  "hindsight_reachable": true,
  "library": {
    "reachable": true,
    "root": "W:\\Code\\GitHub\\PRMLLMLibrary"
  }
```

`bun src/cli.ts lesson rm lib:rule-pack:3.1` exited 1 with:

```
fleetctl lesson: lib:rule-pack:3.1 comes from the PRM library and is read-only here: remove or change it on its library page, and the next read follows
```

## A fact only in a past chat, found and cited by the Director

The command that starts the Gambit lobby server is not in FleetCommand's plan, reports, decisions, ledger,
team chat or Hindsight (`fleetctl search "lobby server health" --source plan,decision,report,ledger,mailbox,hindsight`
returned only unrelated health-check records). It is in the supervisor's own session transcript
(session `98d76fb8`, folder `W--Code-Github-FleetCommand--fleet-home-first-mate`).

First run (before the best-line change, commit `6201e3a`): the Director searched past chats and cited chat ids,
but answered that it could not find the command, because each hit showed only 160 characters from the start
of a long message. Commit `793f6f5` makes a chat hit show the message line holding the most query words.

Second run, `bun src/cli.ts search --deep "What command starts the Gambit lobby server on the Mac, and from which folder?" --root W:/Code/Github/FleetCommand`
(Claude Haiku on the owner's login, about 25 s):

```
The lobby is started with `python3 -u server/lobby/lobby.py --config server/lobby/config.public.json`, run from `~/Code/GitHub/GambitFighters` on the Mac. Its log goes to `.cache/lobby/lobby.log`. [chat:98d76fb8:431f744a] [chat:98d76fb8:04fcb68d]

Two later records conflict with this. One says the lobby was started by hand with `tools/online/start_lobby.sh`, which reads the secrets from the store. [chat:98d76fb8:f6d01408] The other says a launch agent now runs `fleetctl-services services ensure gambit-lobby` at login. [chat:98d76fb8:c5987fe4] Neither record gives the exact command or folder for that path, so I can't say which one is current.

record ids: chat:98d76fb8:431f744a, chat:98d76fb8:04fcb68d, chat:98d76fb8:f6d01408, chat:98d76fb8:c5987fe4
ran: fleetctl search Gambit lobby server
ran: fleetctl search Gambit lobby Mac
```

All four cited ids are "record ids", that is, ids a tool answer really held; none was listed as cited but not
found.

## Speed

`fleetctl search "rule pack library" --source chat --limit 5 --root W:/Code/Github/FleetCommand` took 4.4 s
on the PC (the newest transcripts first, at most 256 MiB read of about 1.2 GB held for this project).

## Not proven here

- The Mac and the ROG: the same code reads their own library clone and their own transcripts; it was run on
  the PC only. A chat held on another machine is found by a search run on that machine.
