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
