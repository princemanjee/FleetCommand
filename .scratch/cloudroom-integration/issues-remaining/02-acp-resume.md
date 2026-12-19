# 02: Resume, sleep and teleport for ACP programs through session/load

**Epic:** More agent programs, their token counts, status and skills. **Feature:** ACP host and seven more agent programs (review #6). **Sprint:** ACP host and seven more agent programs.

**Plan Task:** P20.SS1.SH1.T2

**What to build:** ACP classes get a resume entry that reopens the recorded session with session/load; the recovery preflight learns each flavour's session store (ready, empty, missing, unavailable); sleep and teleport accept ACP classes whose preflight is ready. Teleport copies the program's session store where it is a file, and refuses where the program keeps sessions on a server (OpenClaw gateway, Agent Zero).

**Priority:** urgent

**Blocked by:** 01 (ACP host: drive an ACP agent program from a herdr terminal)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] fleetctl resume <task> on a fake-ACP Commander reopens the same session id (session/load, not session/new)
- [ ] The preflight reports ready, empty or missing for the fake program's store
- [ ] Sleep closes an idle fake-ACP Commander and the next inbox message resumes it into the same session
- [ ] Teleport of a server-held flavour is refused before anything moves, with the reason
- [ ] `bun run check` passes

## Try it

1. In a throwaway fleet home on the Mac: dispatch to acp-fake, kill its terminal, run fleetctl resume <task> and see the old conversation continue
2. fleetctl recover shows the Task as ready before resuming

## Migration

- Moves: nothing. Kept: fleetctl resume, recover --resume, sleep and teleport and their ledger kinds (ship.resume, ship.sleep, ship.wake, ship.teleport) unchanged.
- Retired: nothing. Old records: none; ACP Tasks start recording ship.session when T1 lands.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS1.SH1.T2.TG1 | resume entry for ACP classes and preflight per flavour store, with tests | Mac · Claude Code · Sonnet |
| P20.SS1.SH1.T2.TG2 | Sleep and teleport accept ACP classes; teleport refusal for server-held sessions; tests | Mac · Claude Code · Sonnet |
| P20.SS1.SH1.T2.TG3 | Proof on the Mac with the fake program: kill, resume, sleep, wake; record the output | Mac · Claude Code · Haiku |
