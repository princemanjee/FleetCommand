# 08: fleetctl report tells herdr's pane, and agent ls shows a REPORT column

**Epic:** More agent programs, their token counts, status and skills. **Feature:** Reported status in herdr's panes and agent ls (review #25). **Sprint:** Reported status in herdr's panes and agent ls.

**Plan Task:** P20.SS3.SH1.T1

**What to build:** fleetctl report (and the ACP host) call herdr's pane report-agent command when the installed herdr has it: working to working; needs-decision, blocked and paused to blocked; done and failed to idle; the line as the message. Teardown releases the pane. Without the command nothing is sent and nothing fails. fleetctl agent ls gains a REPORT column (last ship.report state and age) beside STATE (OSC 7501).

**Priority:** low

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

**Spec:** .scratch/cloudroom-integration/spec-remaining.md

- [ ] With a herdr that has the command, a blocked report shows blocked in herdr's pane list
- [ ] With a herdr without it, fleetctl report works as before and prints no error
- [ ] fleetctl agent ls shows REPORT beside STATE for running agents, read from existing ship.report records
- [ ] `bun run check` passes

## Try it

1. fleetctl report blocked "test" --key t from a test Berth, then look at herdr's pane list and fleetctl agent ls

## Migration

- Moves: nothing; the reported state is a second signal.
- Kept: OSC 7501 as the source of STATE, AgentTerminal.state and the stale check; ship.report records unchanged.
- Retired: nothing. Old records: REPORT is read from the latest ship.report already in the ledger, so running agents show it at once.

## Work items

| Plan id | Work item | Machine · Ship Class · Model |
| --- | --- | --- |
| P20.SS3.SH1.T1.TG1 | Check herdr's current pane report-agent and release-agent commands and flags; write them into the ticket | Mac · Claude Code · Haiku |
| P20.SS3.SH1.T1.TG2 | report.ts and the ACP host call it with the state mapping, de-duplicated, 2 s timeout; release on teardown; tests with a fake herdr | Mac · Claude Code · Sonnet |
| P20.SS3.SH1.T1.TG3 | agent ls REPORT column from the ledger; tests | PC · Claude Code · Haiku |

## TG1 findings: herdr pane report-agent and release-agent

Checked 19 Dec 2026 against the official docs (https://herdr.dev/tui/docs/add-herdr-support/), the
`herdrdev/herdr` source (`src/cli/pane.rs`, `src/cli/pane/bindings.rs`,
`src/api/schema/panes.rs`) and herdr issues #6255 and #2824.

The integration target is the herdr TUI CLI `herdr` (0.8/0.9+). It is not herdr-core `hc` (0.1.23,
no pane `report-agent`) and not the `herdr-app` API. Neither `herdr` nor the command is installed on
the Mac, `prince-desktop` or `rog` today; herdr-core `hc` only speaks its terminal API.

**Environment gate** (docs, "Supporting agents inside Herdr"): only act when `HERDR_ENV=1` and
`HERDR_PANE_ID` (the pane the agent runs in) and `HERDR_BIN_PATH` (the herdr binary owning the
pane) are set; `HERDR_SOCKET_PATH` (herdr API socket) is also set by Herdr. "Only report when
HERDR_ENV=1 and the other variables are set. Outside Herdr, your integration should do nothing."
Send in the background or with a short timeout (2 s), ignore every failure, send only the latest
state (drop older queued ones), and check that the installed herdr has the command before using it.

**Commands** (confirmed in herdr 0.9.5, issue #6255):

```sh
"$HERDR_BIN_PATH" pane report-agent "$HERDR_PANE_ID" \
  --source <id> --agent <label> --state <working|blocked|idle> \
  --seq <increasing-number> [--message <line>]

"$HERDR_BIN_PATH" pane release-agent "$HERDR_PANE_ID" \
  --source <id> --agent <label> --seq <increasing-number>
```

- The pane id is a positional argument and MUST come first; options follow as `--option value`.
  The `--help` usage shows options before the pane id, but that order fails with
  `unknown option: <value>` (herdr #6255, 0.9.5). `--option=value` also fails.
- `--source <ID>` (required): stable id unique to the integration; must not start with `herdr:`
  (reserved for Herdr's own detectors). Planned value: `fleetcommand`.
- `--agent <LABEL>` (required): visible agent name; matches `[a-z][a-z0-9_-]{0,31}` and must be
  unique among live agents. Docs: "use your own agent's name, not the name of an agent Herdr
  already supports". Planned value: `fleetcommand`.
- `--state <working|blocked|idle>` (required for `report-agent`): the only three accepted states.
  Mapping from `fleetctl report`: `working` -> `working`; `needs-decision`, `blocked`, `paused`
  -> `blocked`; `done`, `failed` -> `idle`. The report line is `--message`.
- `--seq <u64>` (optional, recommended): must strictly increase across every report, including
  across sessions and restarts (epoch-ms timestamp works). Herdr ignores a report whose number is
  not higher than the last accepted one. Accepted by both `report-agent` and `release-agent`.
- `--message <TEXT>` (optional): shown with a blocked pane; "add --message to explain a block".
  The report line is passed here.
- `release-agent`: releases lifecycle authority for `--source` + `--agent` on the pane. Docs:
  release only when the user actually quits; Herdr clears unreleased agents shortly after the
  shell prompt returns. Teardown calls it.

**When the command is absent**: probe (e.g. `herdr pane report-agent --help`) or catch the
failure; send nothing and print no error. `fleetctl report` and the ACP host behave as before.
