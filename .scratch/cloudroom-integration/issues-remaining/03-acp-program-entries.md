# 03: Ship Class entries for Hermes, Droid, Kimi, Devin, OpenClaw, Agent Zero and Cursor

**Epic:** More agent programs, their token counts, status and skills. **Feature:** ACP host and seven more agent programs (review #6). **Sprint:** ACP host and seven more agent programs.

**Plan Task:** P20.SS1.SH1.T3

**What to build:** Seven data entries with an acp entry each: launch command, environment, home folder and quirks (Kimi and OpenClaw empty turn, Agent Zero cumulative text, OpenClaw gateway, Cursor through a small driver that runs cursor-agent -p per prompt behind the ACP subset). Each gets versionFlags for doctor and a sign-in hint. Droid's key comes from the secret store, never a brief. Every command and flag is checked against the program's current version first. A program not installed or not signed in is refused at dispatch with a plain reason (D1: nothing bought).

**Priority:** urgent

**Blocked by:** 01 (ACP host: drive an ACP agent program from a herdr terminal)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] fleetctl dispatch --class <each of the seven> on a machine without the program is refused with 'not installed' and how to install it
- [ ] Each entry starts against the fake ACP program set to its flavour and passes the host's tests
- [ ] fleetctl doctor --fleet all lists each installed ACP program's version, and a missing one as not installed, not as drift
- [ ] The names Cloudroom and room-cli appear nowhere in the entries
- [ ] `bun run check` passes

## Try it

1. fleetctl dispatch <test task> --class hermes on the PC (not installed) and read the refusal
2. fleetctl doctor --fleet all and find the seven programs in the version table

## Migration

- Moves: nothing. Kept: the existing seven Ship Classes and doctor's version table; new rows only.
- Retired: nothing. Old records: none.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS1.SH1.T3.TG1 | Check each program's current ACP command, flags, environment and session store from its own docs; write the findings into the ticket | Mac · Antigravity · Gemini Neon |
| P20.SS1.SH1.T3.TG2 | Hermes, Droid, Kimi and Devin entries with versionFlags, sign-in hints and tests against the fake program | Mac · Claude Code · Sonnet |
| P20.SS1.SH1.T3.TG3 | OpenClaw (gateway), Agent Zero (server host) and Cursor (driver around cursor-agent -p) entries with tests | Mac · Claude Code · Sonnet |
| P20.SS1.SH1.T3.TG4 | Dispatch refusal for a program not installed or not signed in; doctor rows; docs | PC · Claude Code · Haiku |
