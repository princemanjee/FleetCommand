# Agent programs that speak ACP run under an ACP host in a herdr terminal

Status: accepted. Decided for plan Task P10.SS1.SH1.T156 on 2026-12-19, from review item #6 of the cloudroom review. Spec: `.scratch/cloudroom-integration/spec-remaining.md`.

## What was the choice

The owner wants seven more agent programs as Ship Classes: Hermes, Droid, Kimi, Devin, OpenClaw, Agent Zero and Cursor. Cloudroom drives them through ACP, the Agent Client Protocol: JSON messages over the program's standard input and output, with no screen of its own.

Every Ship Class FleetCommand runs today is a program with a screen in a herdr-core terminal:

- dispatch types the brief into it;
- the inbox types messages into it;
- the stale check reads it;
- sleep and teleport close and reopen it;
- FleetView shows it.

Two ways were open:

- **Run ACP programs headless,** outside herdr. This needs a second way to see, steer, sleep and teleport an agent, beside the terminal.
- **Run them under an ACP host.** The host is a fleetctl process inside an ordinary herdr terminal. It speaks ACP to the program and looks like any other agent from outside.

## Decision

1. **An ACP program runs under an ACP host** (`fleetctl acp-host`) in a herdr-core terminal. The host:
   - prints the program's turns as text;
   - takes typed lines and inbox deliveries as prompts;
   - sends an interrupt as `session/cancel`;
   - reports OSC 7501 idle and working.
2. **One host, a data entry per program.** `ShipClass` gains an optional `acp` entry: launch command, environment, home folder and the program's quirks. Each program's command and flags are checked against its current version before its entry is added.
3. **The ACP session id is the native session** (ADR 0006). It is recorded in `ship.session`. Resume, sleep and teleport reopen it with `session/load`.
4. **Permission requests from an ACP program become pending items on the Decisions page,** the same as any other prompt.
5. **No account is bought for a program.** A program that is not installed or not signed in is refused at dispatch with a plain reason.

## What it rules out

- A headless agent session that FleetView, the inbox or the stale check cannot see.
- Moving OpenCode or Antigravity onto ACP as part of this plan.

## Consequences

- Every new ACP program is tested against a fake ACP program before a real proof. A real proof waits until the owner has installed and signed in to it (decision P10.SS1.SH1.T156.D1).
- Fork and rewind are refused for ACP programs, as cloudroom does: ACP has no fork.
