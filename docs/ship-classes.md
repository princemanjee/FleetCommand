# Ship Class adapters: what was proven

Plan task 44. A launched agent must reach the working state and then the idle state as reported by `fleetctl agent ls --json`, for both harnesses on Windows and on macOS. How the adapters work is in `docs/development.md` (Ship Class adapters).

## The four combinations

| Harness | Windows 11 | macOS (Apple silicon) |
| --- | --- | --- |
| Claude Code (`claude-code`) | **Proven.** Launched with `--model haiku`; `agent ls` went `working -> idle`. | **Proven.** Same run; the harness first asked "Is this a project you created or one you trust?" in the fresh clone and the adapter answered it. |
| Codex (`codex`) | **Not proven.** `codex` is not installed on this machine. | **Not proven.** `codex` is on `PATH`, but its native binary is missing, so even `codex --version` fails (`spawn .../codex ENOENT`) and a launch ends at once with exit code 1. |

Nothing was installed or signed in to for this task. The Codex entry (its program, `--model` flag, cheapest model `gpt-5.1-codex-mini` and trust prompt text) is written from the harness's documented behaviour and is untested against a running Codex; so is whether Codex reports its status to herdr-core the way Claude Code does. The adapter does not depend on the answer to the first: the launch waits for the core to report the terminal idle, and fails with `not_ready` after the timeout if it never does.

## How the proof was run

One command, the same in PowerShell and zsh, from the repository root after `bun install`:

```sh
FLEET_PROOF_LAUNCH=1 bun test --timeout 300000 test/ship-proof.test.ts
```

(In PowerShell: `$env:FLEET_PROOF_LAUNCH=1; bun test --timeout 300000 test/ship-proof.test.ts`.) It starts a private herdr-core under its own session name and state folder, launches each installed harness with its cheapest model and the single message "reply with the single word ready", polls `agent ls` until it has seen `working` and then `idle`, closes the agent and stops the private core. Test output on each machine:

```
proof claude-code win32: working -> idle
proof claude-code darwin: working -> idle
```

The default session of the cores in use was never touched. The test is skipped unless `FLEET_PROOF_LAUNCH` is set (a real launch costs model tokens), and a harness that is not on `PATH` is skipped.

## Things found while building it

- herdr-core recognises `claude` as an agent by itself and reports its status (`idle`, `working`, `done`, and `blocked` with kind `permission` while a trust prompt is open) with no configuration. After a turn Claude Code reports `done`; `agent ls` shows that as `idle` and keeps the raw word in `--json` as `status`.
- Claude Code's folder-trust prompt starts on "No, exit". Enter alone ends the program (exit code 1), so the adapter answers it with `down` and then `enter`, one key per call with a pause between them; sent together on macOS the Enter arrived first and the program exited.
- Answering that prompt records the folder as trusted in the harness's own settings, so a launch in a fresh folder leaves that record behind.

## Dispatch with Claude Code

Plan task 45 (`fleetctl dispatch`, see `docs/development.md`, Dispatch). A Commander dispatched to a trivial Task must appear under the labels the Herdr window reads and `hc get <terminal> --json` must show them, on Windows and on macOS. Proven with Claude Code only; Codex is not proven, for the reasons in the table above.

```sh
FLEET_PROOF_LAUNCH=claude-code bun test --timeout 300000 test/dispatch-proof.test.ts
```

Output on each machine (the labels are those `hc get --json` printed; the dispatch ran in a private core, never the default session):

```
proof dispatch claude-code win32: working -> idle; labels {"fleet.class":"claude-code","fleet.kind":"build","fleet.role":"commander","fleet.ship":"E1.F1.S1","fleet.spacedock":"dock","fleet.task":"E1.F1.S1.T1","herdr.space":"dock","herdr.tab":"E1.F1.S1.T1"}
proof dispatch claude-code darwin: working -> idle; labels {"fleet.class":"claude-code","fleet.kind":"build","fleet.role":"commander","fleet.ship":"E1.F1.S1","fleet.spacedock":"dock","fleet.task":"E1.F1.S1.T1","herdr.space":"dock","herdr.tab":"E1.F1.S1.T1"}
```

Not proven here: the Commander showing in the Fleet Admiral's own Herdr window under a space named for the spacedock. A private core is not the one the window shows, and a test never creates a terminal in the default session. That placement rests on the window's documented rule (a terminal with a `herdr.space` label is shown in that space) and on the Firstmate backend, which places terminals by the same two labels. The rename of the new space and tab is covered by tests against a fake `herdr-app` only.

Seen on Windows while proving it: launches in a row sometimes alternated, one reaching idle and the next ending at once with exit code 1 before the harness was ready, always at the folder-trust prompt. A dispatch that fails this way did what it should: no terminal, no berth, a `ship.dispatch_failed` record. The cause was in the adapter's answer to the prompt, and it is fixed (plan task 46). Claude Code draws the folder-trust prompt, then draws it again about 130 ms later with the selection back on "No, exit"; a `down` that landed in that window was lost and the `enter` after it chose "No, exit", which ends the program with exit code 1. Whether a launch hit the window depended on when the adapter's poll happened to see the prompt, so it alternated. On Windows, 3 of 12 back-to-back launches of real Claude Code ended this way before the fix, and 0 of 25 after it. The adapter now lets the prompt stay on screen for 400 ms before its first key, presses `down` only while the screen shows the selection off "Yes, I trust this folder", and presses `enter` only after it has seen that entry selected twice, 400 ms apart; if the menu will not hold the entry after 8 tries the launch fails with `not_ready` and no Enter is sent. The fake harness has a `--menu` mode that redraws the same way, and `test/adapters.test.ts` covers it.
