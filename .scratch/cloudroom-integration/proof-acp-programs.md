# Real-program proofs for the ACP programs (P20.SS1.SH1.T4)

Checked 25 Dec 2026. **None of the seven programs is installed on the Mac, the PC or the ROG, so no real-program proof was run.** All seven are waiting on the owner (decision P10.SS1.SH1.T156.D1). None has failed. Nothing was installed or bought.

| Ship Class | Program looked for | Mac | PC | ROG | State |
| --- | --- | --- | --- | --- | --- |
| `hermes` | `hermes` | not found | not found | not found | waiting on the owner |
| `droid` | `droid` | not found | not found | not found | waiting on the owner |
| `kimi` | `kimi` | not found | not found | not found | waiting on the owner |
| `devin` | `devin` | not found | not found | not found | waiting on the owner |
| `openclaw` | `openclaw` | not found | not found | not found | waiting on the owner |
| `agent-zero` | `a0` | not found | not found | not found | waiting on the owner |
| `cursor` | `cursor-agent` | not found | not found | not found | waiting on the owner |

## What was run

**Mac.** `which hermes droid kimi devin openclaw a0 cursor-agent` and, in a login shell, `zsh -lic 'whence -p ...'`: nothing for any of the seven. `npm ls -g`, `~/.local/bin`, and the programs' home folders showed none of them.

**PC and ROG.** Over SSH, `where <program>` for each of the seven: `not-on-PATH` for all, on both. This is the PATH of an SSH session, and a listing of the usual user install folders showed none of them. The whole disk was not searched.

**Dispatch on the Mac** from this branch, in a throwaway fleet home and repository (`FLEET_HOME` set to a scratch folder), one Task, each class in turn:

```
$ fleetctl dispatch P1.SS1.SH1.T1 --class <class> --kind scout    (each exit 1)
```

Each was refused with `launch: dispatch of P1.SS1.SH1.T1 failed: <program> is not installed (not found on PATH), so <class> cannot start; to install it, <how>; then <how to sign in> (nothing was bought, and no other class was tried); discarded berth P1.SS1.SH1.T1; recorded in the ledger`. The Task stayed in `backlog` and no isolated copy was left.

`fleetctl doctor --fleet all` gave no version table: every Sector, this Mac included, timed out, so it is not evidence either way.

## To run a proof once a program is installed and signed in

The refusal above gives the install and sign-in step for each program. Then, on the Mac first:

1. `fleetctl dispatch <task> --class <class>`: it completes the brief; watch it answer in FleetView.
2. `fleetctl inbox send <task> "<line>"`: it answers the message.
3. Interrupt it during a long turn: the turn stops and the agent stays up.
4. Kill its terminal, then `fleetctl resume <task>`: the conversation continues.
5. Leave it idle past `sleep_after_minutes` (fleet `settings.json`, default 30): `fleetctl agent asleep` lists it. Send it a message: it wakes into the same conversation.

Then repeat on the PC and the ROG where the program runs. Record the commands and output here, one section per program.

Each proof must also settle what was written from documents only (`docs/development.md`, the ACP entries): Cursor's flags and binary name, the OpenClaw gateway commands, the home variables for Kimi and OpenClaw, and where Hermes, Droid, Kimi, Devin and Cursor keep their sessions.
