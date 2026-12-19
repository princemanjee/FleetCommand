# 01: ACP host: drive an ACP agent program from a herdr terminal

**Epic:** More agent programs, their token counts, status and skills. **Feature:** ACP host and seven more agent programs (review #6). **Sprint:** ACP host and seven more agent programs.

**Plan Task:** P20.SS1.SH1.T1

**What to build:** fleetctl acp-host runs an ACP program on stdio inside a herdr terminal: initialize (protocol 1, fs and terminal off, loadSession required), session/new with the Berth as cwd or session/load with the recorded id, session/prompt for each typed line or inbox delivery, session/cancel on interrupt. It prints turns as text and reports OSC 7501 idle and working. ShipClass gains an optional acp entry (launch, env, home, flavour). It records ship.session with the ACP session id. Tested with a fake ACP program in every flavour (normal, empty turn, cumulative text, gateway).

**Priority:** urgent

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] Dispatching a Task to a test Ship Class backed by the fake ACP program shows the brief's answer as text in the terminal and the terminal reports idle afterwards
- [ ] An inbox message to that Commander is delivered as one session/prompt and gets inbox receipts
- [ ] An interrupt sends session/cancel and the terminal goes idle
- [ ] ship.session holds the ACP session id; a program without loadSession is refused at start with a plain reason
- [ ] `bun run check` passes

## Try it

1. On the Mac: bun test test/acp-host.test.ts and see every flavour pass
2. fleetctl dispatch <test task> --class acp-fake in a throwaway fleet home, then fleetctl agent ls: the agent shows idle after its first turn
3. fleetctl inbox send <task> "say hello" and see the reply in the terminal and an inbox.completed record in fleetctl events

## Migration

- Moves: nothing; existing SHIP_CLASSES entries and fields are untouched.
- Kept: ship.session keeps its shape { task, class, session, berth, sector, model }; for an ACP class session is the ACP session id.
- Retired: nothing. Old records: none to convert.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS1.SH1.T1.TG1 | ACP client: JSON-RPC over stdio, initialize, session/new, session/load, session/prompt, session/cancel, updates; pure message handling with tests | Mac · Claude Code · Opus |
| P20.SS1.SH1.T1.TG2 | acp-host command: render turns as text, typed lines and inbox as prompts, OSC 7501 states, ship.session record | Mac · Claude Code · Opus |
| P20.SS1.SH1.T1.TG3 | Fake ACP program fixture with flavours (normal, empty turn, cumulative text, gateway) and the host's tests | Mac · Claude Code · Sonnet |
| P20.SS1.SH1.T1.TG4 | Docs: development guide section on the ACP host and the acp entry | Mac · Claude Code · Haiku |
